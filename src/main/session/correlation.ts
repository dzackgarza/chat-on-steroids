import { readDurable, writeDurableSoon } from "../durable.js";
import { listAllSessions, readRecentEvents } from "./store.js";

export interface RequestCorrelation {
  requestId: string;
  conversationId: string;
  sessionId: string;
  messageId: string;
  tool: string;
  observedAt: number;
}

interface HeldCorrelation {
  value: RequestCorrelation | null;
  conflicted: boolean;
}

const MAX_CORRELATIONS = 50_000;
const CORRELATIONS_STATE = "request-correlations";
const CORRELATIONS_STATE_VERSION = 4;

const byRequest = new Map<string, HeldCorrelation>();
const waiters = new Map<string, Set<() => void>>();
let restored = false;
let restoring: Promise<void> | null = null;

interface PersistedCorrelation {
  requestId: string;
  value: RequestCorrelation | null;
  conflicted: boolean;
}

interface PersistedCorrelations {
  version: number;
  entries: PersistedCorrelation[];
}

function wake(requestId: string): void {
  const held = waiters.get(requestId);
  if (!held) return;
  waiters.delete(requestId);
  for (const resolve of held) resolve();
}

function trim(): void {
  while (byRequest.size > MAX_CORRELATIONS) {
    const first = byRequest.keys().next().value as string | undefined;
    if (!first) break;
    byRequest.delete(first);
    wake(first);
  }
}

function snapshot(): PersistedCorrelations {
  return {
    version: CORRELATIONS_STATE_VERSION,
    entries: [...byRequest].map(([requestId, held]) => ({
      requestId,
      value: held.value ? { ...held.value } : null,
      conflicted: held.conflicted,
    })),
  };
}

function persist(): void {
  writeDurableSoon(CORRELATIONS_STATE, snapshot());
}

function validCorrelation(value: unknown): value is RequestCorrelation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<RequestCorrelation>;
  return (
    typeof item.requestId === "string" &&
    item.requestId.length > 0 &&
    item.requestId.length <= 200 &&
    typeof item.conversationId === "string" &&
    item.conversationId.length > 0 &&
    item.conversationId.length <= 200 &&
    typeof item.sessionId === "string" &&
    /^[0-9a-z-]{8,64}$/i.test(item.sessionId) &&
    typeof item.messageId === "string" &&
    item.messageId.length > 0 &&
    item.messageId.length <= 300 &&
    typeof item.tool === "string" &&
    item.tool.length <= 100 &&
    typeof item.observedAt === "number" &&
    Number.isFinite(item.observedAt)
  );
}

function merge(input: RequestCorrelation): "stored" | "same" | "conflict" {
  const previous = byRequest.get(input.requestId);
  if (!previous) {
    byRequest.set(input.requestId, { value: { ...input }, conflicted: false });
    trim();
    wake(input.requestId);
    return "stored";
  }

  if (previous.conflicted || !previous.value) {
    previous.conflicted = true;
    previous.value = null;
    wake(input.requestId);
    return "conflict";
  }

  if (previous.value.conversationId === input.conversationId) {
    if (input.observedAt > previous.value.observedAt) {
      previous.value.observedAt = input.observedAt;
      byRequest.delete(input.requestId);
      byRequest.set(input.requestId, previous);
    }
    return "same";
  }

  previous.conflicted = true;
  previous.value = null;
  wake(input.requestId);
  return "conflict";
}

export async function restoreRequestCorrelations(): Promise<void> {
  if (restored) return;
  if (restoring) return restoring;
  restoring = restoreRequestCorrelationsOnce();
  try {
    await restoring;
    restored = true;
  } finally {
    restoring = null;
  }
}

async function restoreRequestCorrelationsOnce(): Promise<void> {
  const saved = await readDurable<PersistedCorrelations>(CORRELATIONS_STATE);
  let loaded = false;
  const migrateV3 = saved?.version === 3 && Array.isArray(saved.entries);
  if (
    (saved?.version === CORRELATIONS_STATE_VERSION || migrateV3) &&
    Array.isArray(saved.entries)
  ) {
    for (const raw of saved.entries.slice(-MAX_CORRELATIONS)) {
      if (!raw || typeof raw !== "object" || typeof raw.requestId !== "string")
        continue;
      if (raw.conflicted === true) {
        if (migrateV3) continue;
        byRequest.set(raw.requestId, { value: null, conflicted: true });
        loaded = true;
        continue;
      }
      if (!validCorrelation(raw.value) || raw.value.requestId !== raw.requestId)
        continue;
      merge(raw.value);
      loaded = true;
    }
    trim();
  }

  let sessions;
  try {
    sessions = await listAllSessions();
  } catch (error) {
    if (loaded) return;
    throw error;
  }
  for (const session of sessions.slice(0, 100)) {
    for (const event of await readRecentEvents(session.id, 1024, {
      kinds: ["tool_call"],
      maxBytes: 512 * 1024,
    })) {
      if (event.kind !== "tool_call") continue;
      const call = event.call;
      if (
        call.attributionMethod !== "request_id" ||
        !call.requestId ||
        !call.conversationId
      )
        continue;
      merge({
        requestId: call.requestId,
        conversationId: call.conversationId,
        sessionId: session.id,
        messageId: `stored:${call.callId}`,
        tool: call.tool,
        observedAt: event.time,
      });
    }
  }
  if (byRequest.size > 0 || loaded || migrateV3) persist();
}

export function observeRequestCorrelation(
  input: RequestCorrelation,
): "stored" | "same" | "conflict" {
  return observeRequestCorrelations([input])[0]!;
}

export function observeRequestCorrelations(
  inputs: readonly RequestCorrelation[],
): Array<"stored" | "same" | "conflict"> {
  let changed = false;
  const results = inputs.map((input) => {
    const previousObservedAt = byRequest.get(input.requestId)?.value
      ?.observedAt;
    const result = merge(input);
    if (
      result !== "same" ||
      (previousObservedAt !== undefined &&
        input.observedAt > previousObservedAt)
    )
      changed = true;
    return result;
  });
  if (changed) persist();
  return results;
}

export function requestCorrelation(
  requestId: string | null | undefined,
): RequestCorrelation | null {
  if (!requestId) return null;
  const held = byRequest.get(requestId);
  return held && !held.conflicted && held.value ? { ...held.value } : null;
}

export function requestCorrelationConflicted(requestId: string): boolean {
  return byRequest.get(requestId)?.conflicted === true;
}

export async function awaitRequestCorrelation(
  requestId: string | null | undefined,
  timeoutMs: number,
): Promise<RequestCorrelation | null> {
  if (!requestId) return null;
  const immediate = requestCorrelation(requestId);
  if (immediate || requestCorrelationConflicted(requestId) || timeoutMs <= 0)
    return immediate;

  let timer: NodeJS.Timeout | null = null;
  await new Promise<void>((resolve) => {
    const set = waiters.get(requestId) ?? new Set<() => void>();
    set.add(resolve);
    waiters.set(requestId, set);
    timer = setTimeout(() => {
      set.delete(resolve);
      if (set.size === 0) waiters.delete(requestId);
      resolve();
    }, timeoutMs);
    timer.unref?.();
  });
  if (timer) clearTimeout(timer);
  return requestCorrelation(requestId);
}
