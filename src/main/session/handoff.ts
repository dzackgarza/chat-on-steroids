import { randomUUID } from 'node:crypto';
import type { Handoff } from '../../shared/session.js';
import { logInfo } from '../logger.js';
import { getSession, saveHandoff } from './store.js';
import { inheritedExecutionRecord } from '../workstream-inheritance.js';
import { workstreamForSession } from '../workstreams.js';
import { conversationKeyInstruction } from './conversation-key.js';

export interface PrepareHandoffInput {
  sessionId: string;
  text: string;
  notes?: readonly string[];
  sourceEvents?: number;
  sourceTokens?: number;
}

export function handoffBody(handoff: Pick<Handoff, 'text' | 'record'>): string {
  return handoff.record ? `${handoff.text}\n\n${handoff.record}` : handoff.text;
}

export function resumeBootstrapText(summary: string): string {
  return (
    'Continue the work described below.\n\n' +
    summary
  );
}

export function resumeBootstrapMatches(recorded: string, summary: string): boolean {
  const canonical = (value: string): string =>
    value.replace(/\u00c2\u00a0/g, ' ').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
  const actual = canonical(recorded);
  const bases = [
    canonical(resumeBootstrapText(summary)),
    canonical('Continuing a Chat On Steroids session that was compacted. This is the brief the previous chat wrote about its own work; carry on from it rather than starting again.\n\n' + summary),
  ];
  return bases.some(base => {
    if (actual === base) return true;
    if (!actual.startsWith(base)) return false;
    const suffix = actual.slice(base.length);
    const key = suffix.match(/^\n\nChat On Steroids conversation_key: (ck_[A-Za-z0-9_-]{43})\n/)?.[1];
    return key !== undefined && suffix === `\n\n${conversationKeyInstruction(key)}`;
  });
}

const MIN_BRIEF_CHARS = 200;
const SUBSTANTIAL_SESSION_TOKENS = 20_000;
const MIN_SUBSTANTIAL_BRIEF_CHARS = 1_000;

export function briefShortfall(text: string, sourceTokens: number): string | null {
  const brief = text.trim();
  if (!brief) return 'ChatGPT answered the compaction request with nothing.';
  if (brief.length < MIN_BRIEF_CHARS) {
    return `ChatGPT wrote only ${brief.length} characters before its compaction turn looked finished, which is too little to continue any session from.`;
  }
  if (sourceTokens >= SUBSTANTIAL_SESSION_TOKENS && brief.length < MIN_SUBSTANTIAL_BRIEF_CHARS) {
    return `The brief is ${brief.length} characters for a session carrying about ${Math.round(sourceTokens / 1000)}k tokens of work, so it cannot be the whole handoff.`;
  }
  return null;
}

export function newHandoffId(now: Date = new Date()): string {
  return `${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
}

export async function prepareHandoff(input: PrepareHandoffInput): Promise<Handoff> {
  const text = input.text.trim();
  if (!text) throw new Error('A handoff cannot be empty');
  const summary = await getSession(input.sessionId);
  if (!summary) throw new Error('That session no longer exists');
  const shortfall = briefShortfall(text, input.sourceTokens ?? summary.estimatedTokens);
  if (shortfall) throw new Error(shortfall);
  const handoff: Handoff = {
    id: newHandoffId(),
    sessionId: input.sessionId,
    createdAt: Date.now(),
    text,
    sourceEvents: input.sourceEvents ?? summary.events,
    sourceTokens: input.sourceTokens ?? summary.estimatedTokens,
    notes: [...(input.notes ?? [])]
  };
  const record = await inheritedExecutionRecord(workstreamForSession(input.sessionId), input.sessionId);
  if (record) handoff.record = record;
  await saveHandoff(handoff);
  logInfo(`handoff ${handoff.id} prepared (${handoff.text.length} characters)`);
  return handoff;
}
