import { createHash } from 'node:crypto';
import { getConfig } from './config.js';
import { writeDurableNow, writeDurableSoon } from './durable.js';
import { logInfo, logWarn } from './logger.js';
import { getSecret } from './secrets.js';
import { getSession, readEvents, readHandoff, readRecentEvents } from './session/store.js';
import { handoffBody, resumeBootstrapMatches, resumeBootstrapText } from './session/handoff.js';
import {
  GOAL_OBJECTIVE_OPENING_TURN,
  GOAL_OBJECTIVE_TRAILER,
  GOAL_SYSTEM_TRAILER,
  MAX_GOAL_OBJECTIVE_CHARS,
  goalObjectiveMessage
} from '../shared/goal.js';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

const ATTRIBUTION_HEADERS: Record<string, string> = {
  'HTTP-Referer': 'https://github.com/chat-on-steroids',
  'X-Title': 'Chat On Steroids'
};

const MAX_CONTEXT_MESSAGES = 120;
const MAX_CONTEXT_CHARS = 120_000;
const MAX_MESSAGE_CHARS = 12_000;
const REQUEST_TIMEOUT_MS = 180_000;
const MODEL_LIST_TIMEOUT_MS = 30_000;
const MAX_SSE_RECORD_CHARS = 64_000;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_GOAL_BODY_BYTES = 64 * 1024;
const MAX_MODEL_LIST_BODY_BYTES = 8 * 1024 * 1024;
const MAX_MODELS = 5_000;
const MAX_MODEL_FIELD_CHARS = 500;
const DRAFT_TTL_MS = 10 * 60_000;
const MODEL_CACHE_MS = 5 * 60_000;
export const MODEL_PAGE_SIZE = 20;

const NO_REPLY = /^no[\s_-]?reply[\s.!]*$/i;
const NO_REPLY_TOKEN = /(?:^|[^\p{L}\p{N}])no[\s_-]?reply[\s.!]*(?=$|[^\p{L}\p{N}])/iu;
const MODEL_CONTROL_TOKEN = /<\|[^|\r\n]{1,100}\|>|<\/?s>|\[\/?INST\]|<<\/?SYS>>/giu;
const UNSAFE_REASONING_TAG = /<\/?(?:think|analysis|reasoning)\b[^>]*>/iu;

const GOAL_OUTPUT_PROTOCOL =
  'Return only the app decision described by the response schema. Use action "stop" when the editable instruction would say NO_REPLY. ' +
  'Use action "continue" only with the exact short user message in reply. Put no reasoning, counting, labels, tokenizer markers, or protocol words in reply.';

const GOAL_RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'goal_decision',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['stop', 'continue'],
          description:
            'stop only when the whole requested job is clearly complete; continue while concrete requested work or questions are not yet clearly completed or answered'
        },
        reply: {
          type: 'string',
          description: 'empty for stop; for continue, only the short message to send as the user'
        }
      },
      required: ['action', 'reply'],
      additionalProperties: false
    }
  }
} as const;

export function goalSystemPrompt(): string {
  return getConfig().goal.prompt;
}

export function goalObjectivePrompt(): string {
  return getConfig().goal.objectivePrompt;
}

export type GoalStage =
  | 'sending'
  | 'answering'
  | 'ready'
  | 'no-reply'
  | 'failed';

type GoalDelivery = 'sent' | 'unconfirmed' | 'occupied' | 'failed' | 'superseded' | 'cancelled' | 'complete';

export interface GoalDraftView {
  delivery: GoalDelivery | null;
  token: string;
  conversationId: string;
  turnId: string;
  stage: GoalStage;
  model: string;
  text: string;
  reply: string;
  error: string | null;
}

interface GoalDraft extends GoalDraftView {
  sessionId: string;
  systemPrompt: string;
  objectiveSystemPrompt: string;
  objective: string;
  clientId: string;
  startedAt: number;
  settledAt: number;
  acknowledged: boolean;
  work: Promise<void> | null;
  abort: AbortController | null;
}

const drafts = new Map<string, GoalDraft>();

export const GOAL_OBJECTIVES_STATE = 'goal-objectives';

export interface GoalObjectivesSnapshot {
  version: 1;
  savedAt: number;
  objectives: Array<{ conversationId: string; objective: string }>;
}

const goalObjectives = new Map<string, string>();

export function snapshotGoalObjectives(): GoalObjectivesSnapshot {
  return {
    version: 1,
    savedAt: Date.now(),
    objectives: [...goalObjectives.entries()].map(([conversationId, objective]) => ({ conversationId, objective }))
  };
}

function persistGoalObjectives(): void {
  writeDurableSoon(GOAL_OBJECTIVES_STATE, snapshotGoalObjectives());
}

export function restoreGoalObjectives(snapshot: GoalObjectivesSnapshot | null): void {
  goalObjectives.clear();
  if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.objectives)) return;
  for (const raw of snapshot.objectives) {
    if (!raw || typeof raw.conversationId !== 'string' || !/^[0-9a-z-]{8,256}$/i.test(raw.conversationId)) continue;
    if (typeof raw.objective !== 'string') continue;
    const objective = raw.objective.trim().slice(0, MAX_GOAL_OBJECTIVE_CHARS);
    if (!objective) continue;
    goalObjectives.set(raw.conversationId, objective);
  }
}

export function goalObjectiveFor(conversationId: string): string {
  return goalObjectives.get(conversationId) ?? '';
}

export function setGoalObjective(conversationId: string, text: string): string {
  const goal = text.trim().slice(0, MAX_GOAL_OBJECTIVE_CHARS);
  goalObjectives.delete(conversationId);
  if (goal) goalObjectives.set(conversationId, goal);
  persistGoalObjectives();
  return goal;
}

export async function setGoalObjectiveNow(conversationId: string, text: string): Promise<string> {
  const before = goalObjectives.get(conversationId);
  const goal = text.trim().slice(0, MAX_GOAL_OBJECTIVE_CHARS);
  goalObjectives.delete(conversationId);
  if (goal) goalObjectives.set(conversationId, goal);
  try {
    await writeDurableNow(GOAL_OBJECTIVES_STATE, snapshotGoalObjectives());
    return goal;
  } catch (error) {
    goalObjectives.delete(conversationId);
    if (before) goalObjectives.set(conversationId, before);
    writeDurableSoon(GOAL_OBJECTIVES_STATE, snapshotGoalObjectives());
    throw error;
  }
}

export function clearGoalObjective(conversationId: string): void {
  if (goalObjectives.delete(conversationId)) persistGoalObjectives();
}

export function moveGoalObjective(fromConversationId: string, toConversationId: string): boolean {
  if (!fromConversationId || !toConversationId || fromConversationId === toConversationId) return false;
  const objective = goalObjectives.get(fromConversationId);
  if (!objective) return false;
  goalObjectives.delete(fromConversationId);
  goalObjectives.delete(toConversationId);
  goalObjectives.set(toConversationId, objective);
  persistGoalObjectives();
  return true;
}

export function goalSettings(): { enabled: boolean; model: string; reasoning: string } {
  const goal = getConfig().goal;
  return { enabled: goal.enabled, model: goal.model, reasoning: goal.reasoning };
}

export async function goalKeyPresent(): Promise<boolean> {
  return (await getSecret('openRouterApiKey')) !== null;
}

function view(draft: GoalDraft): GoalDraftView {
  return {
    delivery: draft.delivery,
    token: draft.token,
    conversationId: draft.conversationId,
    turnId: draft.turnId,
    stage: draft.stage,
    model: draft.model,
    text: draft.text,
    reply: draft.stage === 'ready' && !draft.acknowledged ? draft.reply : '',
    error: draft.error
  };
}

function expireDraftPayload(draft: GoalDraft): void {
  if (draft.settledAt === 0 || Date.now() - draft.settledAt <= DRAFT_TTL_MS) return;
  draft.acknowledged = true;
  draft.text = '';
  draft.reply = '';
  if (draft.delivery !== 'occupied' && draft.delivery !== 'unconfirmed') draft.error = null;
  draft.work = null;
}

export function goalViewFor(conversationId: string, clientId?: string): GoalDraftView | null {
  const draft = drafts.get(conversationId);
  if (!draft) return null;
  expireDraftPayload(draft);
  if (clientId !== undefined && draft.clientId !== clientId) return null;
  if (draft.acknowledged && draft.delivery !== 'occupied' && draft.delivery !== 'unconfirmed') return null;
  return view(draft);
}

export function ackGoalDraft(conversationId: string, token: string, clientId: string, outcome: GoalDelivery): boolean {
  const draft = drafts.get(conversationId);
  if (!draft || draft.token !== token) return false;
  if (clientId !== undefined && draft.clientId !== clientId) return false;
  if (draft.acknowledged) return false;
  draft.delivery = outcome;
  if (outcome === 'occupied' || outcome === 'unconfirmed') {
    draft.stage = 'failed';
    draft.error = outcome === 'occupied' ? 'Composer remained occupied' : 'ChatGPT submission was not confirmed';
  }
  draft.acknowledged = true;
  draft.abort?.abort();
  if (draft.settledAt === 0) draft.settledAt = Date.now();
  return true;
}

export function retireGoalDrafts(): number {
  let retired = 0;
  for (const draft of drafts.values()) {
    if (draft.acknowledged) continue;
    draft.acknowledged = true;
    draft.abort?.abort();
    if (draft.settledAt === 0) draft.settledAt = Date.now();
    draft.text = '';
    draft.reply = '';
    retired += 1;
  }
  return retired;
}

export function retireGoalDraftsFor(conversationId: string): boolean {
  const draft = drafts.get(conversationId);
  if (!draft || draft.acknowledged) return false;
  draft.acknowledged = true;
  draft.abort?.abort();
  if (draft.settledAt === 0) draft.settledAt = Date.now();
  draft.text = '';
  draft.reply = '';
  return true;
}

export interface StartGoalDraftInput {
  sessionId: string;
  conversationId: string;
  turnId: string;
  clientId?: string;
}

export function startGoalDraft(input: StartGoalDraftInput): GoalDraftView {
  const existing = drafts.get(input.conversationId);
  const clientId = input.clientId ?? '';
  if (existing) expireDraftPayload(existing);
  if (existing && !existing.acknowledged && existing.clientId !== clientId) {
    throw new Error('goal_owned_elsewhere');
  }
  if (existing && existing.turnId === input.turnId) return view(existing);
  if (existing) {
    existing.abort?.abort();
    drafts.delete(input.conversationId);
  }
  const settings = getConfig().goal;
  const draft: GoalDraft = {
    token: `goal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    conversationId: input.conversationId,
    sessionId: input.sessionId,
    systemPrompt: settings.prompt,
    objectiveSystemPrompt: settings.objectivePrompt,
    objective: goalObjectiveFor(input.conversationId),
    clientId,
    turnId: input.turnId,
    stage: 'sending',
    model: settings.model,
    text: '',
    reply: '',
    error: null,
    startedAt: Date.now(),
    settledAt: 0,
    delivery: null,
    acknowledged: false,
    work: null,
    abort: null
  };
  drafts.set(input.conversationId, draft);
  draft.work = run(draft).catch((err: Error) => {
    settle(draft, 'failed', `goal_failed: ${err.message}`);
  });
  return view(draft);
}

function settle(draft: GoalDraft, stage: GoalStage, error: string | null = null): void {
  if (drafts.get(draft.conversationId) !== draft) return;
  draft.stage = stage;
  draft.error = error;
  draft.settledAt = Date.now();
}

interface GoalRequest {
  key: string;
  model: string;
  system: string[];
  messages: ChatMessage[];
  trailer: string;
  signal: AbortSignal;
  publish?: (text: string) => void;
}

async function requestGoalDecision(request: GoalRequest): Promise<GoalDecision | { action: 'http'; error: string }> {
  const settings = getConfig().goal;
  const body: Record<string, unknown> = {
    model: request.model,
    stream: false,
    messages: [
      ...request.system.map((content) => ({ role: 'system', content })),
      { role: 'system', content: GOAL_OUTPUT_PROTOCOL },
      ...request.messages,
      { role: 'system', content: request.trailer }
    ],
    response_format: GOAL_RESPONSE_FORMAT,
    plugins: [{ id: 'response-healing' }],
    provider: { require_parameters: true }
  };
  body['reasoning'] = {
    ...(settings.reasoning === 'default' ? {} : { effort: settings.reasoning }),
    exclude: true
  };

  const response = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${request.key}`,
      'content-type': 'application/json',
      ...ATTRIBUTION_HEADERS
    },
    body: JSON.stringify(body),
    signal: request.signal
  });
  if (!response.ok || !response.body) return { action: 'http', error: await httpFailure(response) };
  const completion = await readGoalCompletion(response, request.publish);
  return normalizeGoalDecision(completion.text, completion.legacy);
}

async function run(draft: GoalDraft): Promise<void> {
  const key = await getSecret('openRouterApiKey');
  if (draft.acknowledged || drafts.get(draft.conversationId) !== draft) return;
  if (!key) return settle(draft, 'failed', 'no_api_key');
  const messages = await conversationMessages(draft.sessionId);
  if (draft.acknowledged || drafts.get(draft.conversationId) !== draft) return;
  if (!draft.objective && (messages.length === 0 || !messages.some((message) => message.role === 'user'))) {
    return settle(draft, 'failed', 'no_conversation');
  }

  const abort = new AbortController();
  draft.abort = abort;
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    const decision = await requestGoalDecision({
      key,
      model: draft.model,
      system: draft.objective
        ? [draft.objectiveSystemPrompt, goalObjectiveMessage(draft.objective)]
        : [draft.systemPrompt],
      messages: messages.length > 0 ? messages : [{ role: 'user', content: GOAL_OBJECTIVE_OPENING_TURN }],
      trailer: draft.objective ? GOAL_OBJECTIVE_TRAILER : GOAL_SYSTEM_TRAILER,
      signal: abort.signal,
      publish: (text) => {
        draft.stage = 'answering';
        if (drafts.get(draft.conversationId) === draft) draft.text = text;
      }
    });
    if (draft.acknowledged || drafts.get(draft.conversationId) !== draft) return;
    if (decision.action === 'http') return settle(draft, 'failed', decision.error);
    if (decision.action === 'invalid') return settle(draft, 'failed', decision.error);
    if (decision.action === 'stop') {
      logInfo(`goal: ${draft.model} says the goal is met in ${draft.conversationId}; nothing was sent`);
      draft.reply = '';
      return settle(draft, 'no-reply');
    }
    draft.reply = humanReply(decision.reply);
    logInfo(`goal: drafted ${decision.reply.length} characters for ${draft.conversationId} with ${draft.model}`);
    settle(draft, 'ready');
  } catch (err) {
    const detail = (err as Error).message;
    const failure = abort.signal.aborted
      ? 'timeout_or_cancelled'
      : detail === 'reply_too_long' || detail === 'stream_record_too_long'
        ? detail
        : `request_failed: ${detail}`;
    logWarn(`goal: draft for ${draft.conversationId} failed — ${failure}`);
    settle(draft, 'failed', failure);
  } finally {
    clearTimeout(timer);
    draft.abort = null;
  }
}

export async function draftOpeningMessage(
  objective: string
): Promise<{ reply: string; model: string } | { error: string }> {
  const goal = objective.trim().slice(0, MAX_GOAL_OBJECTIVE_CHARS);
  if (!goal) return { error: 'no_objective' };
  const key = await getSecret('openRouterApiKey');
  if (!key) return { error: 'no_api_key' };
  const model = getConfig().goal.model;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    const decision = await requestGoalDecision({
      key,
      model,
      system: [getConfig().goal.objectivePrompt, goalObjectiveMessage(goal)],
      messages: [{ role: 'user', content: GOAL_OBJECTIVE_OPENING_TURN }],
      trailer: GOAL_OBJECTIVE_TRAILER,
      signal: abort.signal
    });
    if (decision.action === 'http') return { error: decision.error };
    if (decision.action === 'invalid') return { error: decision.error };
    if (decision.action === 'stop') return { error: 'nothing_to_open_with' };
    logInfo(`goal: drafted an opening message of ${decision.reply.length} characters with ${model}`);
    return { reply: humanReply(decision.reply), model };
  } catch (err) {
    const detail = (err as Error).message;
    return { error: abort.signal.aborted ? 'timeout_or_cancelled' : `request_failed: ${detail}` };
  } finally {
    clearTimeout(timer);
  }
}

async function httpFailure(response: Response): Promise<string> {
  let detail = '';
  try {
    const raw = await boundedResponseText(response, MAX_ERROR_BODY_BYTES);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const message =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? (parsed as { error?: { message?: unknown } }).error?.message
        : null;
    detail = typeof message === 'string' ? message.slice(0, 200) : raw.slice(0, 200);
  } catch (error) {
    if (error instanceof Error && error.message === 'response_body_too_large') detail = 'response body too large';
  }
  if (response.status === 401 || response.status === 403) return `auth_rejected: ${detail || 'the OpenRouter key was refused'}`;
  if (response.status === 402) return `out_of_credit: ${detail || 'the OpenRouter account is out of credit'}`;
  if (response.status === 404) return `unknown_model: ${detail || 'OpenRouter does not know that model id'}`;
  if (response.status === 429) return `rate_limited: ${detail || 'OpenRouter is rate-limiting this key'}`;
  return `http_${response.status}${detail ? `: ${detail}` : ''}`;
}

async function boundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('response_body_too_large');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('response_body_too_large');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
    }
    throw error;
  }
}

interface GoalCompletion {
  text: string;
  legacy: boolean;
}

async function readGoalCompletion(
  response: Response,
  publish?: (text: string) => void
): Promise<GoalCompletion> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    if (!response.body) return { text: '', legacy: true };
    return { text: await readStream(response.body, publish), legacy: true };
  }

  const raw = await boundedResponseText(response, MAX_GOAL_BODY_BYTES);
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    throw new Error('malformed_completion_response');
  }
  if (parsed && typeof parsed === 'object' && 'error' in parsed && (parsed as { error?: unknown }).error) {
    throw new Error('provider_completion_error');
  }
  const choices = parsed && typeof parsed === 'object' ? (parsed as { choices?: unknown }).choices : null;
  const choice = Array.isArray(choices) ? choices[0] : null;
  const message = choice && typeof choice === 'object' ? (choice as { message?: unknown }).message : null;
  const content = message && typeof message === 'object' ? (message as { content?: unknown }).content : null;
  if (typeof content !== 'string') throw new Error('malformed_completion_response');
  if (content.length > MAX_MESSAGE_CHARS + 2_048) throw new Error('reply_too_long');
  return { text: content, legacy: false };
}

type GoalDecision =
  | { action: 'stop' }
  | { action: 'continue'; reply: string }
  | { action: 'invalid'; error: string };

function cleanGoalReply(value: string): { text: string; hadControl: boolean } {
  const normalized = value.normalize('NFKC');
  const withoutInvisible = normalized.replace(/[\u0000\u200B-\u200D\u2060\uFEFF]/g, '');
  const withoutControl = withoutInvisible.replace(MODEL_CONTROL_TOKEN, '');
  return { text: withoutControl.trim(), hadControl: withoutControl !== withoutInvisible };
}

function normalizeGoalDecision(raw: string, legacy: boolean): GoalDecision {
  const trimmed = raw.trim();
  if (!trimmed) return { action: 'invalid', error: 'empty_reply' };

  if (legacy) {
    if (NO_REPLY_TOKEN.test(trimmed) || NO_REPLY.test(trimmed)) return { action: 'stop' };
    const cleaned = cleanGoalReply(trimmed);
    if (!cleaned.text) return { action: 'invalid', error: cleaned.hadControl ? 'control_tokens_only' : 'empty_reply' };
    if (cleaned.text.includes('<|') || cleaned.text.includes('|>') || UNSAFE_REASONING_TAG.test(cleaned.text)) {
      return { action: 'invalid', error: 'unsafe_control_tokens' };
    }
    return { action: 'continue', reply: cleaned.text };
  }

  let decision: unknown;
  try {
    decision = JSON.parse(trimmed);
  } catch {
    return { action: 'invalid', error: 'invalid_goal_decision_json' };
  }
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) {
    return { action: 'invalid', error: 'invalid_goal_decision_schema' };
  }
  const object = decision as Record<string, unknown>;
  if (Object.keys(object).some((key) => key !== 'action' && key !== 'reply')) {
    return { action: 'invalid', error: 'invalid_goal_decision_schema' };
  }
  if ((object.action !== 'stop' && object.action !== 'continue') || typeof object.reply !== 'string') {
    return { action: 'invalid', error: 'invalid_goal_decision_schema' };
  }
  if (object.action === 'stop') return { action: 'stop' };
  if (NO_REPLY_TOKEN.test(object.reply) || NO_REPLY.test(object.reply)) return { action: 'stop' };
  const cleaned = cleanGoalReply(object.reply);
  if (!cleaned.text) return { action: 'invalid', error: cleaned.hadControl ? 'control_tokens_only' : 'empty_reply' };
  if (cleaned.text.includes('<|') || cleaned.text.includes('|>') || UNSAFE_REASONING_TAG.test(cleaned.text)) {
    return { action: 'invalid', error: 'unsafe_control_tokens' };
  }
  if (cleaned.text.length > MAX_MESSAGE_CHARS) return { action: 'invalid', error: 'reply_too_long' };
  return { action: 'continue', reply: cleaned.text };
}

async function readStream(
  body: ReadableStream<Uint8Array>,
  publish?: (text: string) => void
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let text = '';
  const consume = (rawLine: string): boolean => {
    if (rawLine.length > MAX_SSE_RECORD_CHARS) throw new Error('stream_record_too_long');
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) return false;
    const payload = line.slice(5).trim();
    if (!payload) return false;
    if (payload === '[DONE]') return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('malformed_stream_record');
    }
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const rawError = (parsed as { error?: unknown }).error;
      if (rawError) {
        const rawMessage =
          typeof rawError === 'string'
            ? rawError
            : rawError && typeof rawError === 'object' && 'message' in rawError
              ? (rawError as { message?: unknown }).message
              : null;
        const detail =
          typeof rawMessage === 'string'
            ? rawMessage.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200)
            : '';
        throw new Error(`provider_stream_error${detail ? `: ${detail}` : ''}`);
      }
    }
    const delta = deltaOf(parsed);
    if (!delta) return false;
    if (text.length + delta.length > MAX_MESSAGE_CHARS) throw new Error('reply_too_long');
    text += delta;
    publish?.(text);
    return false;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let cut = buffered.indexOf('\n');
      while (cut >= 0) {
        const line = buffered.slice(0, cut);
        buffered = buffered.slice(cut + 1);
        if (consume(line)) {
          await reader.cancel().catch(() => undefined);
          return text;
        }
        cut = buffered.indexOf('\n');
      }
      if (buffered.length > MAX_SSE_RECORD_CHARS) throw new Error('stream_record_too_long');
    }
    buffered += decoder.decode();
    if (buffered.length > MAX_SSE_RECORD_CHARS) throw new Error('stream_record_too_long');
    if (buffered) consume(buffered);
    return text;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function deltaOf(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object') return '';
  const choices = (parsed as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const choice = choices[0] as { delta?: { content?: unknown }; message?: { content?: unknown } };
  const content = choice?.delta?.content ?? choice?.message?.content;
  return typeof content === 'string' ? content : '';
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

const firstUserCache = new Map<string, ChatMessage>();
const legacyCommittedResumeCache = new Map<string, string>();

async function firstUserMessage(sessionId: string): Promise<ChatMessage | null> {
  const cached = firstUserCache.get(sessionId);
  if (cached) return cached;
  const [event] = await readEvents(sessionId, { kinds: ['user_message'], limit: 1 });
  if (!event || event.kind !== 'user_message') return null;
  const content = clip(event.message.text);
  if (!content) return null;
  const message: ChatMessage = { role: 'user', content };
  firstUserCache.set(sessionId, message);
  while (firstUserCache.size > 128) {
    const oldest = firstUserCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    firstUserCache.delete(oldest);
  }
  return message;
}

async function committedResumeHandoffId(
  sessionId: string,
  summary: Awaited<ReturnType<typeof getSession>>
): Promise<string | null> {
  if (!summary) return null;
  if (summary.lastCommittedResumeHandoffId) return summary.lastCommittedResumeHandoffId;
  if (summary.chatIds.length <= 1) return null;
  const cached = legacyCommittedResumeCache.get(sessionId);
  if (cached) return cached;

  const [users, handoffEvents] = await Promise.all([
    readEvents(sessionId, { kinds: ['user_message'] }),
    readEvents(sessionId, { kinds: ['handoff'] })
  ]);
  const authored: string[] = [];
  for (const event of users) {
    if (event.kind !== 'user_message' || event.message.truncated || !event.message.text) continue;
    authored.push(event.message.text);
  }
  for (let at = handoffEvents.length - 1; at >= 0; at--) {
    const event = handoffEvents[at];
    if (!event || event.kind !== 'handoff') continue;
    const handoff = await readHandoff(sessionId, event.handoffId);
    if (!handoff) continue;
    if (authored.some((text) => resumeBootstrapMatches(text, handoffBody(handoff)))) {
      legacyCommittedResumeCache.set(sessionId, handoff.id);
      while (legacyCommittedResumeCache.size > 128) {
        const oldest = legacyCommittedResumeCache.keys().next().value as string | undefined;
        if (!oldest) break;
        legacyCommittedResumeCache.delete(oldest);
      }
      return handoff.id;
    }
  }
  return null;
}

export async function conversationMessages(sessionId: string): Promise<ChatMessage[]> {
  const recentLimit = MAX_CONTEXT_MESSAGES * 2;
  const events = await readRecentEvents(sessionId, recentLimit, {
    kinds: ['user_message', 'assistant_message']
  });
  const ordered: ChatMessage[] = [];
  const byStableMessage = new Map<string, number>();
  for (const event of events) {
    let next: ChatMessage | null = null;
    if (event.kind === 'user_message') {
      const content = clip(event.message.text);
      if (content) next = { role: 'user', content };
    } else if (event.kind === 'assistant_message' && event.final) {
      const content = clip(event.message.text);
      if (content) next = { role: 'assistant', content };
    }
    if (!next) continue;

    const stableId = 'messageId' in event && typeof event.messageId === 'string' && event.messageId ? event.messageId : null;
    const key = stableId ? `${event.kind}\u0000${stableId}` : null;
    const existingAt = key ? byStableMessage.get(key) : undefined;
    if (existingAt !== undefined) ordered[existingAt] = next;
    else {
      if (key) byStableMessage.set(key, ordered.length);
      ordered.push(next);
    }
  }
  let firstUserAt = ordered.findIndex((message) => message.role === 'user');
  let firstUser = firstUserAt >= 0 ? ordered[firstUserAt]! : null;
  if (events.length >= recentLimit) {
    const original = await firstUserMessage(sessionId);
    if (original) {
      firstUser = original;
      if (firstUserAt < 0 || ordered[firstUserAt]?.content !== original.content) firstUserAt = -1;
    }
  }

  const summary = await getSession(sessionId);
  const committedHandoffId = await committedResumeHandoffId(sessionId, summary);
  const committedHandoff = committedHandoffId ? await readHandoff(sessionId, committedHandoffId) : null;
  const committedHandoffMessage = committedHandoff
    ? ({ role: 'user', content: clip(resumeBootstrapText(handoffBody(committedHandoff))) } as ChatMessage)
    : null;
  let committedHandoffAt = -1;
  if (committedHandoffMessage?.content && committedHandoff) {
    for (let at = ordered.length - 1; at >= 0; at--) {
      if (ordered[at]?.role === 'user' && resumeBootstrapMatches(ordered[at]!.content, handoffBody(committedHandoff))) {
        committedHandoffAt = at;
        break;
      }
    }
  }

  const totalChars = ordered.reduce((sum, message) => sum + message.content.length, 0);
  if (
    firstUserAt >= 0 &&
    (!committedHandoffMessage || committedHandoffAt >= 0) &&
    ordered.length <= MAX_CONTEXT_MESSAGES &&
    totalChars <= MAX_CONTEXT_CHARS
  ) {
    return ordered;
  }

  const anchors: Array<{ at: number; message: ChatMessage }> = [];
  if (firstUser) anchors.push({ at: firstUserAt >= 0 ? firstUserAt : -2, message: firstUser });
  if (committedHandoffMessage?.content) {
    const duplicateFirst = firstUser?.role === 'user' && firstUser.content === committedHandoffMessage.content;
    if (!duplicateFirst) {
      anchors.push({
        at: committedHandoffAt >= 0 ? committedHandoffAt : -1,
        message: committedHandoffMessage
      });
    }
  }
  const anchorIndexes = new Set(anchors.filter((anchor) => anchor.at >= 0).map((anchor) => anchor.at));
  let chars = anchors.reduce((sum, anchor) => sum + anchor.message.content.length, 0);
  const tailSlots = Math.max(0, MAX_CONTEXT_MESSAGES - anchors.length);
  const selected: Array<{ at: number; message: ChatMessage }> = [];
  for (let at = ordered.length - 1; at >= 0 && selected.length < tailSlots; at--) {
    if (anchorIndexes.has(at)) continue;
    const message = ordered[at]!;
    if (chars + message.content.length > MAX_CONTEXT_CHARS) break;
    chars += message.content.length;
    selected.push({ at, message });
  }
  return [...anchors, ...selected]
    .sort((left, right) => left.at - right.at)
    .map((entry) => entry.message);
}

function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0 || 1;
}

function stepped(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
}

function undash(text: string): string {
  return text.replace(/[^\S\r\n]*[—–][^\S\r\n]*/g, (match, at: number, whole: string) => {
    const before = at > 0 ? whole[at - 1] : '';
    const after = whole[at + match.length] ?? '';
    if (!before || before === '\n') return '';
    if (!after || after === '\n') return '';
    if (/[0-9]/.test(before) && /[0-9]/.test(after)) return '-';
    if (/[,;:]/.test(before) || /[,;:.!?]/.test(after)) return ' ';
    return ', ';
  });
}

const PROTECTED = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|\S+[\\/@]\S+|[\w-]+\.[\w-]+/g;

const CANDIDATE = /(?<![\w'’-])[a-z][a-z'’]{2,}[a-z](?![\w'’-])/g;

function mistyped(word: string): string | null {
  if (/['’]/.test(word)) {
    const dropped = word.replace(/['’]/g, '');
    if (dropped.length >= 3 && dropped !== word) return dropped;
  }
  if (word.length >= 5) {
    const doubled = /([a-z])\1/.exec(word);
    if (doubled) return word.slice(0, doubled.index) + word.slice(doubled.index + 1);
  }
  if (word.length >= 5) {
    for (let at = Math.floor((word.length - 1) / 2); at >= 1; at--) {
      if (at + 1 <= word.length - 2 && word[at] !== word[at + 1]) {
        return word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2);
      }
    }
  }
  return null;
}

function typoSites(text: string): Array<{ at: number; word: string; typo: string }> {
  const guarded: Array<[number, number]> = [];
  PROTECTED.lastIndex = 0;
  for (let found = PROTECTED.exec(text); found; found = PROTECTED.exec(text)) {
    guarded.push([found.index, found.index + found[0].length]);
  }
  const out: Array<{ at: number; word: string; typo: string }> = [];
  CANDIDATE.lastIndex = 0;
  for (let found = CANDIDATE.exec(text); found; found = CANDIDATE.exec(text)) {
    const at = found.index;
    const word = found[0];
    if (guarded.some(([from, to]) => at < to && at + word.length > from)) continue;
    const typo = mistyped(word);
    if (typo) out.push({ at, word, typo });
  }
  return out;
}

export function humanReply(reply: string): string {
  const text = undash(reply);
  const sites = typoSites(text);
  if (sites.length === 0) return text;
  const wanted = Math.min(3, 1 + Math.floor(text.length / 220));
  const next = stepped(seedOf(text));
  const chosen = new Set<number>();
  const bucket = sites.length / wanted;
  for (let index = 0; index < wanted; index++) {
    const from = Math.floor(index * bucket);
    const to = Math.max(from + 1, Math.min(sites.length, Math.floor((index + 1) * bucket)));
    chosen.add(from + (next() % (to - from)));
  }
  let out = text;
  for (const index of [...chosen].sort((a, b) => b - a)) {
    const site = sites[index]!;
    out = out.slice(0, site.at) + site.typo + out.slice(site.at + site.word.length);
  }
  return out;
}

function clip(text: string): string {
  const trimmed = (text ?? '').trim();
  if (trimmed.length <= MAX_MESSAGE_CHARS) return trimmed;
  const marker = '\n[… cut …]\n';
  const contentBudget = MAX_MESSAGE_CHARS - marker.length;
  const head = Math.ceil(contentBudget / 2);
  const tail = contentBudget - head;
  return `${trimmed.slice(0, head)}${marker}${trimmed.slice(-tail)}`;
}

export interface GoalModel {
  id: string;
  name: string;
  created: number;
  contextLength: number;
}

let modelCache: { at: number; keyScope: string; models: GoalModel[] } | null = null;

export async function listGoalModels(offset = 0, limit = MODEL_PAGE_SIZE): Promise<{ models: GoalModel[]; total: number }> {
  const models = await allGoalModels();
  const from = Math.max(0, Math.floor(offset));
  const count = Math.max(1, Math.min(100, Math.floor(limit)));
  return { models: models.slice(from, from + count), total: models.length };
}

async function allGoalModels(): Promise<GoalModel[]> {
  const key = await getSecret('openRouterApiKey');
  const keyScope = key ? createHash('sha256').update(key).digest('hex') : 'public';
  if (modelCache && modelCache.keyScope === keyScope && Date.now() - modelCache.at < MODEL_CACHE_MS) {
    return modelCache.models;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), MODEL_LIST_TIMEOUT_MS);
  let response: Response;
  let parsed: unknown;
  try {
    response = await fetch(`${OPENROUTER_BASE}/models`, {
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...ATTRIBUTION_HEADERS
      },
      signal: abort.signal
    });
    if (!response.ok) throw new Error(`OpenRouter would not list its models (HTTP ${response.status})`);
    const raw = await boundedResponseText(response, MAX_MODEL_LIST_BODY_BYTES);
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      throw new Error('OpenRouter returned a model list this app could not read');
    }
  } catch (error) {
    if (abort.signal.aborted) throw new Error('OpenRouter model list request timed out');
    if (error instanceof Error && error.message === 'response_body_too_large') {
      throw new Error('OpenRouter model list response body was too large');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const raw = parsed && typeof parsed === 'object' ? (parsed as { data?: unknown }).data : null;
  if (!Array.isArray(raw)) throw new Error('OpenRouter returned a model list this app could not read');
  const models: GoalModel[] = [];
  for (const entry of raw) {
    if (models.length >= MAX_MODELS) break;
    if (!entry || typeof entry !== 'object') continue;
    const model = entry as { id?: unknown; name?: unknown; created?: unknown; context_length?: unknown };
    if (typeof model.id !== 'string' || model.id === '' || model.id.length > MAX_MODEL_FIELD_CHARS) continue;
    models.push({
      id: model.id,
      name:
        typeof model.name === 'string' && model.name
          ? model.name.slice(0, MAX_MODEL_FIELD_CHARS)
          : model.id,
      created: typeof model.created === 'number' && Number.isFinite(model.created) ? model.created : 0,
      contextLength:
        typeof model.context_length === 'number' && Number.isFinite(model.context_length) ? model.context_length : 0
    });
  }
  models.sort((a, b) => (b.created - a.created) || a.id.localeCompare(b.id));
  modelCache = { at: Date.now(), keyScope, models };
  return models;
}
