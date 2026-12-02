import { z } from "zod";
import { CdpConnection, CdpPage, type Json, type JsonObject } from "./cdp.js";
import { composerDecoded, messageDigest } from "./composer.js";
import { holdTab, releaseTab } from "./tabs.js";

export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "browser_not_reachable"; message: string }
  | { ok: false; kind: "not_signed_in"; status: number }
  | { ok: false; kind: "rate_limited"; retryAt: number; limits: Record<string, string> | null }
  | { ok: false; kind: "http_error"; status: number; body: string }
  | { ok: false; kind: "page_error"; message: string };

const READER_URL = "https://chatgpt.com/robots.txt";
const READER_IDLE_MS = 120_000;
const READ_WAIT_MS = 45_000;

let reader: { connection: CdpConnection; page: CdpPage; idle: NodeJS.Timeout | null } | null = null;
let opening: Promise<Read<CdpPage>> | null = null;
let historyBlockedUntil = 0;
let historyQueue: Promise<void> = Promise.resolve();

async function closeReader(): Promise<void> {
  const current = reader;
  reader = null;
  if (!current) return;
  if (current.idle) clearTimeout(current.idle);
  releaseTab(current.page.targetId);
  await current.page.close();
  current.connection.close();
}

export function historyReadsBlockedUntil(): number {
  return historyBlockedUntil;
}

export function holdHistoryReads(until: number): void {
  historyBlockedUntil = until;
}

export const WAIT_WITHOUT_RETRY_AFTER_MS = 60_000;

export function retryTime(limits: Record<string, string>, now: number): number {
  const seconds = Number(limits["retry-after"] ?? "");
  return now + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : WAIT_WITHOUT_RETRY_AFTER_MS);
}

export const LIMIT_HEADER = /retry|rate|limit/i;

export async function shutdownReader(): Promise<void> {
  await closeReader();
}

async function readerPage(): Promise<Read<CdpPage>> {
  if (reader) {
    if (reader.idle) clearTimeout(reader.idle);
    reader.idle = setTimeout(() => void closeReader(), READER_IDLE_MS);
    reader.idle.unref?.();
    return { ok: true, value: reader.page };
  }
  if (opening) return opening;
  opening = (async (): Promise<Read<CdpPage>> => {
    const connected = await CdpConnection.open();
    if (!connected.ok) return { ok: false, kind: "browser_not_reachable", message: connected.message };
    const made = await CdpPage.open(connected.connection);
    if (!made.ok) {
      connected.connection.close();
      return { ok: false, kind: "browser_not_reachable", message: made.message };
    }
    holdTab(made.page.targetId, "reader");
    const loaded = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { stop(); resolve(false); }, 30_000);
      const stop = made.page.subscribe((event) => {
        if (event.method !== "Page.loadEventFired" && event.method !== "Connection.closed") return;
        clearTimeout(timer);
        stop();
        resolve(event.method === "Page.loadEventFired");
      });
    });
    const navigated = await made.page.send("Page.navigate", { url: READER_URL });
    if (!navigated.ok || !(await loaded)) {
      releaseTab(made.page.targetId);
      await made.page.close();
      connected.connection.close();
      return { ok: false, kind: "browser_not_reachable", message: "the reader page did not load" };
    }
    const idle = setTimeout(() => void closeReader(), READER_IDLE_MS);
    idle.unref?.();
    reader = { connection: connected.connection, page: made.page, idle };
    return { ok: true, value: made.page };
  })();
  const result = await opening;
  opening = null;
  return result;
}

const pageAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("no_session"), status: z.number() }),
  z.object({ kind: z.literal("http"), status: z.number(), limits: z.record(z.string(), z.string()), body: z.string() }),
  z.object({ kind: z.literal("ok"), value: z.json() }),
]);

async function inPage(body: string, args: JsonObject): Promise<Read<Json>> {
  const page = await readerPage();
  if (!page.ok) return page;
  const expression = `(async () => {
    const cache = (globalThis.__cosReader ??= { token: null, at: 0 });
    if (!cache.token || Date.now() - cache.at > 240000) {
      const session = await fetch('/api/auth/session', { credentials: 'include' });
      if (session.status !== 200) return { kind: 'no_session', status: session.status };
      const token = (await session.json()).accessToken;
      if (typeof token !== 'string') return { kind: 'no_session', status: 200 };
      cache.token = token; cache.at = Date.now();
    }
    class Stop { constructor(answer) { this.answer = answer; } }
    const call = async (path, init = {}) => {
      const response = await fetch('/backend-api/' + path, {
        ...init, credentials: 'include',
        headers: { authorization: 'Bearer ' + cache.token, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      });
      if (response.status === 401) cache.token = null;
      if (response.status !== 200) {
        const limits = {};
        response.headers.forEach((value, name) => { if (${LIMIT_HEADER}.test(name)) limits[name.toLowerCase()] = value; });
        throw new Stop({ kind: 'http', status: response.status, limits, body: (await response.text()).slice(0, 600) });
      }
      return response.json();
    };
    try {
      return { kind: 'ok', value: await (${body})(call, ${JSON.stringify(args)}) };
    } catch (stop) {
      if (stop instanceof Stop) return stop.answer;
      throw stop;
    }
  })()`;
  let timer: NodeJS.Timeout | null = null;
  const evaluated = await Promise.race([
    page.value.evaluate(expression),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), READ_WAIT_MS); }),
  ]);
  if (timer) clearTimeout(timer);
  if (evaluated === null) {
    await closeReader();
    return { ok: false, kind: "browser_not_reachable", message: "the reader page did not answer" };
  }
  if (!evaluated.ok) {
    if (evaluated.kind === "protocol_error") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: `the reader page is gone: ${evaluated.message}` };
    }
    if (evaluated.kind === "connection_closed" || evaluated.kind === "page_gone" || evaluated.kind === "no_answer") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: evaluated.message };
    }
    return { ok: false, kind: "page_error", message: evaluated.message };
  }
  const answer = pageAnswer.parse(evaluated.value);
  switch (answer.kind) {
    case "no_session": return { ok: false, kind: "not_signed_in", status: answer.status };
    case "http":
      if (answer.status === 429)
        return { ok: false, kind: "rate_limited", retryAt: retryTime(answer.limits, Date.now()), limits: answer.limits };
      return { ok: false, kind: "http_error", status: answer.status, body: answer.body };
    case "ok": return { ok: true, value: answer.value };
  }
}

function historyRead(body: string, args: JsonObject): Promise<Read<Json>> {
  const turn = historyQueue.then(async (): Promise<Read<Json>> => {
    if (Date.now() < historyBlockedUntil) return { ok: false, kind: "rate_limited", retryAt: historyBlockedUntil, limits: null };
    const result = await inPage(body, args);
    if (!result.ok && result.kind === "rate_limited") historyBlockedUntil = result.retryAt;
    return result;
  });
  historyQueue = turn.then(() => undefined, () => undefined);
  return turn;
}

function parsed<T>(result: Read<Json>, schema: z.ZodType<T>): Read<T> {
  return result.ok ? { ok: true, value: schema.parse(result.value) } : result;
}

export async function messageExists(conversation: string, messageId: string): Promise<Read<boolean>> {
  const result = await inPage(
    `async (call, a) => (await call('conversation/' + a.c + '/messages/' + a.m + '/existence')).status`,
    { c: conversation, m: messageId });
  return parsed(result, z.enum(["present", "absent"]).transform((status) => status === "present"));
}

export type StreamStatus = "IS_STREAMING" | "IS_STOP_REQUESTED" | "COMPLETE";

export async function streamStatus(conversation: string): Promise<Read<StreamStatus>> {
  const result = await inPage(
    `async (call, a) => (await call('conversation/' + a.c + '/stream_status')).status`, { c: conversation });
  return parsed(result, z.enum(["IS_STREAMING", "IS_STOP_REQUESTED", "COMPLETE"]));
}

const batchItem = z.object({
  id: z.string(), title: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(),
  asyncStatus: z.number().nullable(),
});
export type ConversationFacts = z.infer<typeof batchItem>;

export async function conversationFacts(conversations: string[]): Promise<Read<ConversationFacts[]>> {
  const result = await inPage(
    `async (call, a) => (await call('conversations/batch', { method: 'POST',
        body: JSON.stringify({ conversation_ids: a.ids, include_full_history: false }) }))
      .map((item) => ({ id: item.id, title: item.title ?? null, createdAt: Date.parse(item.create_time),
        updatedAt: Date.parse(item.update_time), asyncStatus: item.async_status ?? null }))`,
    { ids: conversations });
  return parsed(result, z.array(batchItem));
}

const listed = z.object({ id: z.string(), createdAt: z.number() });

export async function conversationsSince(since: number): Promise<Read<Array<z.infer<typeof listed>>>> {
  const result = await inPage(
    `async (call, a) => {
      const found = [];
      for (let offset = 0; offset < 200; offset += 100) {
        const page = await call('conversations?offset=' + offset + '&limit=100&order=updated&is_archived=false');
        for (const item of page.items) {
          const createdAt = Date.parse(item.create_time);
          if (createdAt >= a.since) found.push({ id: item.id, createdAt });
        }
        if (page.items.length < 100 || page.items.every((item) => Date.parse(item.update_time) < a.since)) break;
      }
      return found;
    }`, { since });
  return parsed(result, z.array(listed));
}

const BRANCH = `(body) => {
  const chain = [];
  for (let id = body.current_node; id; id = body.mapping[id]?.parent) {
    const message = body.mapping[id]?.message;
    if (message) chain.unshift(message);
  }
  return chain;
}`;
const TEXT = `(message) => message.content?.content_type === 'text' && Array.isArray(message.content.parts)
  ? message.content.parts.filter((part) => typeof part === 'string').join('') : ''`;

const firstMessage = z.object({ id: z.string(), text: z.string() }).nullable();

export async function firstUserMessage(conversation: string): Promise<Read<{ id: string; digest: string; length: number } | null>> {
  const result = await historyRead(
    `async (call, a) => {
      const first = (${BRANCH})(await call('conversation/' + a.c)).find((message) => message.author?.role === 'user');
      if (!first) return null;
      return { id: first.id, text: (${TEXT})(first) };
    }`, { c: conversation });
  const read = parsed(result, firstMessage);
  if (!read.ok) return read;
  if (read.value === null) return { ok: true, value: null };
  return { ok: true, value: { id: read.value.id, digest: messageDigest(composerDecoded(read.value.text)), length: read.value.text.length } };
}

const turnFacts = z.object({
  updatedAt: z.number(),
  endedAt: z.number().nullable(),
  messages: z.number(),
  messageIds: z.array(z.string().min(1)).min(1),
  last: z.object({
    role: z.string(), status: z.string().nullable(), endTurn: z.boolean().nullable(),
    finishType: z.string().nullable(), contentType: z.string().nullable(), at: z.number().nullable(),
  }).nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  errorCode: z.string().nullable(),
  finalAnswer: z.string(),
});
export type TurnFacts = z.infer<typeof turnFacts>;

const FACTS = `(body, chain, m) => {
      const start = chain.findIndex((message) => message.id === m);
      if (start < 0 || chain[start].author?.role !== 'user') return null;
      const rest = chain.slice(start + 1);
      const next = rest.findIndex((message) => message.author?.role === 'user');
      const after = next < 0 ? rest : rest.slice(0, next);
      const last = after.at(-1) ?? null;
      const times = after.map((message) => message.update_time ?? message.create_time).filter((value) => typeof value === 'number');
      const assistant = after.filter((message) => message.author?.role === 'assistant');
      const named = assistant.find((message) => message.metadata?.model_slug);
      const answers = assistant.filter((message) => (${TEXT})(message) !== '' && message.recipient === 'all');
      const final = answers.filter((message) => message.channel === 'final' || message.end_turn === true).at(-1) ?? answers.at(-1);
      const failed = after.find((message) => message.content?.content_type === 'system_error');
      return {
        updatedAt: Math.round((body.update_time ?? 0) * 1000),
        endedAt: times.length > 0 ? Math.round(Math.max(...times) * 1000) : null,
        messages: after.length,
        messageIds: [chain[start], ...after].map((message) => message.id),
        last: last && { role: last.author?.role ?? '', status: last.status ?? null, endTurn: last.end_turn ?? null,
          finishType: last.metadata?.finish_details?.type ?? null, contentType: last.content?.content_type ?? null,
          at: last.create_time ? Math.round(last.create_time * 1000) : null },
        model: named?.metadata?.model_slug ?? null,
        effort: named?.metadata?.thinking_effort ?? null,
        errorCode: failed ? String(failed.content?.name ?? 'system_error') : null,
        finalAnswer: final ? (${TEXT})(final).slice(0, 20000) : '',
      };
}`;

export async function turnFactsOf(conversation: string, messageIds: string[]): Promise<Read<Record<string, TurnFacts | null>>> {
  const result = await historyRead(
    `async (call, a) => {
      const body = await call('conversation/' + a.c);
      const chain = (${BRANCH})(body);
      return Object.fromEntries(a.m.map((m) => [m, (${FACTS})(body, chain, m)]));
    }`, { c: conversation, m: messageIds });
  return parsed(result, z.record(z.string(), turnFacts.nullable()));
}

const LEFTOVER_KEY = "^codex\\.dictation-history:.*:pending-binding:local-chatgpt:";
const storageFacts = z.object({ keys: z.number(), keyChars: z.number(), leftover: z.number(), leftoverChars: z.number() });

export async function browserStorage(): Promise<Read<z.infer<typeof storageFacts>>> {
  const result = await inPage(
    `async (call, a) => {
      const keys = Object.keys(localStorage);
      const leftover = keys.filter((key) => new RegExp(a.p).test(key));
      return { keys: keys.length, keyChars: keys.reduce((sum, key) => sum + key.length, 0),
        leftover: leftover.length, leftoverChars: leftover.reduce((sum, key) => sum + key.length, 0) };
    }`, { p: LEFTOVER_KEY });
  return parsed(result, storageFacts);
}

export async function removeLeftoverKeys(): Promise<Read<number>> {
  const result = await inPage(
    `async (call, a) => {
      let removed = 0;
      for (const key of Object.keys(localStorage))
        if (new RegExp(a.p).test(key)) { localStorage.removeItem(key); removed++; }
      return removed;
    }`, { p: LEFTOVER_KEY });
  return parsed(result, z.number());
}

const sendBlock = z.object({ blocked: z.boolean(), resetsAt: z.number().nullable(), feature: z.string().nullable() });

export async function sendLimit(): Promise<Read<z.infer<typeof sendBlock>>> {
  const result = await inPage(
    `async (call) => {
      const init = await call('conversation/init', { method: 'POST', body: JSON.stringify({
        gizmo_id: null, requested_default_model: null, conversation_id: null, timezone_offset_min: 0 }) });
      const block = (init.blocked_features ?? []).find((feature) => feature.name === 'send');
      return { blocked: Boolean(block), feature: block ? block.name : null,
        resetsAt: block && block.resets_after ? Date.parse(block.resets_after) : null };
    }`, {});
  return parsed(result, sendBlock);
}

export async function archiveConversation(conversation: string): Promise<Read<boolean>> {
  const result = await inPage(
    `async (call, a) => {
      await call('conversation/' + a.c, { method: 'PATCH', body: JSON.stringify({ is_archived: true }) });
      return true;
    }`, { c: conversation });
  return parsed(result, z.boolean());
}

const chatId = z.uuid();
const chatSummary = z.object({ id: chatId, title: z.string().nullable(), updatedAt: z.string().nullable() });
const chatPage = z.object({ items: z.array(chatSummary), nextOffset: z.number().int().nonnegative().nullable() });
const chatCursorPage = z.object({ items: z.array(chatSummary), nextCursor: z.string().nullable() });
const CHAT_SUMMARY = `(item) => ({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null })`;

export async function browserChatList(offset: number, archived: boolean) {
  return parsed(await inPage(
    `async (call, a) => {
      const page = await call('conversations?order=updated&limit=50&offset=' + a.offset + '&is_archived=' + a.archived);
      const next = page.offset + page.items.length;
      return { items: page.items.map(${CHAT_SUMMARY}), nextOffset: page.items.length && next < page.total ? next : null };
    }`, { offset, archived }), chatPage);
}

const projectPage = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  nextCursor: z.string().nullable(),
});

export async function browserChatProjects(cursor: string) {
  return parsed(await inPage(
    `async (call, a) => {
      const page = await call('gizmos/snorlax/sidebar?limit=50&conversations_per_gizmo=0' + (a.cursor === '0' ? '' : '&cursor=' + encodeURIComponent(a.cursor)));
      return { items: page.items.map(({gizmo}) => ({ id: gizmo.gizmo.id, name: gizmo.gizmo.display.name })),
        nextCursor: page.cursor ?? null };
    }`, { cursor }), projectPage);
}

export async function browserChatProject(id: string, cursor: string) {
  return parsed(await inPage(
    `async (call, a) => {
      const page = await call('gizmos/' + encodeURIComponent(a.id) + '/conversations?cursor=' + encodeURIComponent(a.cursor));
      return { items: page.items.map(${CHAT_SUMMARY}), nextCursor: page.cursor ?? null };
    }`, { id, cursor }), chatCursorPage);
}

const browserChat = z.object({
  id: chatId, title: z.string().nullable(), updatedAt: z.number().nullable(), readOnly: z.boolean(),
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "assistant"]), text: z.string() })),
});

export async function browserChatBody(id: string) {
  const read = await historyRead(
    `async (call, a) => {
      const body = await call('conversation/' + a.id);
      if (body.conversation_id !== a.id) throw new Error('Unexpected conversation identity');
      const seen = new Set(), messages = [];
      for (let nodeId = body.current_node; nodeId != null;) {
        if (seen.has(nodeId) || !body.mapping[nodeId]) throw new Error('Invalid conversation branch');
        seen.add(nodeId);
        const node = body.mapping[nodeId], m = node.message;
        nodeId = node.parent;
        if (!m || !['user', 'assistant'].includes(m.author?.role) || m.metadata?.is_visually_hidden_from_conversation ||
          m.metadata?.is_visually_hidden || m.metadata?.is_user_system_message || m.channel === 'analysis' ||
          (m.author.role === 'assistant' && m.recipient !== 'all')) continue;
        const c = m.content;
        if (!c || !['text','multimodal_text','code','system_error'].includes(c.content_type)) continue;
        const text = Array.isArray(c.parts) ? c.parts.map(p => typeof p === 'string' ? p : '[Attachment]').join('\u005cn')
          : typeof c.text === 'string' ? c.text : '';
        if (text) messages.push({ id: m.id, role: m.author.role, text });
      }
      return { id: body.conversation_id, title: body.title ?? null,
        updatedAt: typeof body.update_time === 'number' ? Math.round(body.update_time * 1000) : null,
        readOnly: body.is_read_only === true, messages: messages.reverse() };
    }`, { id });
  return parsed(read, browserChat);
}
