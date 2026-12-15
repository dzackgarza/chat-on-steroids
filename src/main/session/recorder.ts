import { randomUUID } from "node:crypto";
import type {
  ActivitySummary,
  AgentMessage,
  AssetRef,
  CallAttribution,
  SessionEvent,
  SessionOrigin,
  SessionSummary,
  StoredText,
  ToolCallRecord,
  ToolOutcome,
  TurnOutcome,
} from "../../shared/session.js";
import { estimateTokens, originTitle } from "../../shared/session.js";
import { getConfig } from "../config.js";
import { logInfo, logWarn } from "../logger.js";
import {
  currentCall,
  emptyEvidence,
  runningToolCalls,
  type CallEvidence,
} from "../mcp/call-context.js";
import {
  MAX_MESSAGE_CHARS,
  MAX_TOOL_ARGS_CHARS,
  MAX_TOOL_RESULT_CHARS,
  MAX_USER_MESSAGE_CHARS,
  MAX_ASSET_BYTES,
  appendEvent,
  createSession,
  deleteSession,
  detachSessionConversation,
  endSession,
  findSessionByConversation,
  getSession,
  listAllSessions,
  noteSessionConversationLineage,
  readAsset,
  readEvents,
  readRecentEvents,
  renameSession,
  reopenSession,
  rewriteUnattributedToolCalls,
  setSessionOrigin,
  upsertMessageEvent,
  writeAsset,
  writeOverflowText,
} from "./store.js";
import {
  awaitRequestCorrelation,
  observeRequestCorrelations,
  requestCorrelation,
  requestCorrelationConflicted,
} from "./correlation.js";
import {
  learnSessionBinding,
  noteSessionKeySeen,
  sessionBindingDetail,
  type SessionBindingMethod,
} from "./connector-session.js";
import {
  claimPushCorrelation,
  isSleptWithBoundKey,
  noteConnectorActivity,
  noteOutOfBandSend,
  noteObservedTurnEnd,
  noteObservedTurnStart,
  pendingSendMatches,
  sleepStateFor,
} from "./sleep-wake.js";
import { classifySendOrigin, recordOutOfBandSend } from "./send-origin.js";
import { resumeOpeningChat } from "./resume-gate.js";
import { summarizeToolCall } from "./summarize.js";
import {
  repairMissingWorkstreamRecordingSession,
  setWorkstreamRecordingSession,
  workstreamForConversation,
  workstreamRecordingSession,
} from "../workstreams.js";

interface LiveConversation {
  conversationId: string;
  sessionId: string;
  turnStartedAt: number | null;
  turnId: string | null;
  openTurns: Set<string>;
  knownTurnStarts: Set<string>;
  knownTurnEnds: Set<string>;
  pageTools: Map<string, ProgressRecord>;
  lastContactAt: number | null;
  restoredWithoutContactAt?: number;
  observerLostAt: number | null;
  quiescentSince: number | null;
}

const OBSERVER_SILENCE_MS = 5 * 60_000;

const OBSERVER_LOST_UNCERTAINTY_MS = 15 * 60_000;

const detachedWhileGenerating = new Map<string, number>();
const MAX_DETACHED_GENERATING = 200;

function pruneDetachedGenerating(now: number): void {
  for (const [conversationId, at] of detachedWhileGenerating) {
    if (now - at >= OBSERVER_LOST_UNCERTAINTY_MS)
      detachedWhileGenerating.delete(conversationId);
  }
  while (detachedWhileGenerating.size > MAX_DETACHED_GENERATING) {
    const oldest = detachedWhileGenerating.keys().next();
    if (oldest.done) break;
    detachedWhileGenerating.delete(oldest.value);
  }
}

interface ProgressRecord {
  seq: number;
  time: number;
  updatedAt: number;
  text: string;
  turnId?: string;
}

const conversations = new Map<string, LiveConversation>();
const sessionInitializations = new Map<string, Promise<string | null>>();
const pendingOrigins = new Map<string, SessionOrigin>();
const MAX_PENDING_ORIGINS = 50;
let unattributedSessionId: string | null = null;
let lastActiveSessionId: string | null = null;

const REOPEN_NOTICE_MS = 60_000;

const listeners = new Set<() => void>();
let notifyTimer: NodeJS.Timeout | null = null;

export function onSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyChanged(): void {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    for (const listener of listeners) listener();
  }, 400);
  notifyTimer.unref?.();
}

export function recordingEnabled(): boolean {
  return getConfig().sessions.record;
}

export async function sessionForConversation(
  conversationId: string | null,
  source: ObservationSource,
  title?: string,
): Promise<string | null> {
  if (!conversationId)
    return initializeSessionForConversation(conversationId, source, title);

  const pending = sessionInitializations.get(conversationId);
  if (pending) {
    const sessionId = await pending;
    if (sessionId) {
      if (pendingOrigins.has(conversationId))
        await applyOrigin(sessionId, conversationId);
      await promoteGenericTitle(sessionId, title);
    }
    return sessionId;
  }

  const initializing = initializeSessionForConversation(conversationId, source, title);
  sessionInitializations.set(conversationId, initializing);
  try {
    const sessionId = await initializing;
    if (sessionId) {
      if (pendingOrigins.has(conversationId))
        await applyOrigin(sessionId, conversationId);
      await promoteGenericTitle(sessionId, title);
    }
    return sessionId;
  } finally {
    if (sessionInitializations.get(conversationId) === initializing) {
      sessionInitializations.delete(conversationId);
    }
  }
}

export async function restoreRecordedConversation(
  conversationId: string,
  source: "page" | "startup" = "page",
): Promise<string | null> {
  if (!recordingEnabled() || !conversationId) return null;
  const existing = conversations.get(conversationId);
  if (existing) return existing.sessionId;
  const row = workstreamForConversation(conversationId);
  if (source === "startup") {
    if (!row?.sessionId || !(await getSession(row.sessionId))?.activeTurnId) return null;
    const id = await sessionForConversation(conversationId, "extension");
    const live = conversations.get(conversationId);
    if (live) {
      live.restoredWithoutContactAt = Date.now();
      live.lastContactAt = null;
    }
    return id;
  }
  if (row) return sessionForConversation(conversationId, "extension");
  const known = await findSessionByConversation(conversationId);
  if (!known) return null;
  return sessionForConversation(conversationId, "extension");
}

const RESUME_COMMIT_SETTLE_MS = 5_000;

async function settleResumeCommit(): Promise<void> {
  const deadline = Date.now() + RESUME_COMMIT_SETTLE_MS;
  while (resumeOpeningChat() && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 50);
      timer.unref?.();
    });
  }
}

async function initializeSessionForConversation(
  conversationId: string | null,
  source: ObservationSource,
  title?: string,
): Promise<string | null> {
  if (!recordingEnabled()) return null;
  if (!conversationId) return ensureUnattributedSession();
  const existing = conversations.get(conversationId);
  if (existing) {
    lastActiveSessionId = existing.sessionId;
    if (pendingOrigins.has(conversationId))
      await applyOrigin(existing.sessionId, conversationId);
    await promoteGenericTitle(existing.sessionId, title);
    return existing.sessionId;
  }

  const routedWorkstream = workstreamForConversation(conversationId);
  if (routedWorkstream) {
    const sessionId = await ensureWorkstreamRecordingSession(
      routedWorkstream.id,
      routedWorkstream.sessionId,
    );
    if (!sessionId) return null;
    let summary = await getSession(sessionId);
    if (!summary) return null;
    await noteSessionConversationLineage(sessionId, conversationId).catch(
      (err: Error) =>
        logWarn(
          `workstream ${routedWorkstream.id}: could not record frontend conversation lineage ${conversationId} — ${err.message}`,
        ),
    );
    if (summary.endedAt !== null) {
      await reopenSession(sessionId).catch(() => undefined);
      summary = (await getSession(sessionId)) ?? summary;
    }
    const history = await storedHistory(sessionId);
    conversations.set(conversationId, {
      conversationId,
      sessionId,
      turnStartedAt: history.activeTurnStartedAt,
      turnId: history.activeTurnId,
      openTurns: history.openTurns,
      knownTurnStarts: history.knownTurnStarts,
      knownTurnEnds: history.knownTurnEnds,
      pageTools: history.pageTools,
      lastContactAt: Date.now(),
      observerLostAt: null,
      quiescentSince:
        history.activeTurnStartedAt === null && history.knownTurnEnds.size > 0
          ? Date.now()
          : null,
    });
    if (summary.events === 0) {
      await appendEvent(sessionId, {
        time: Date.now(),
        source,
        kind: "session_start",
        conversationId,
        title: summary.title,
      });
    }
    lastActiveSessionId = sessionId;
    notifyChanged();
    return sessionId;
  }

  let known = await findSessionByConversation(conversationId);
  if (!known && resumeOpeningChat()) {
    await settleResumeCommit();
    const moved = conversations.get(conversationId);
    if (moved) {
      lastActiveSessionId = moved.sessionId;
      return moved.sessionId;
    }
    known = await findSessionByConversation(conversationId);
  }
  const origin = pendingOrigins.get(conversationId) ?? null;
  const summary =
    known ??
    (await createSession({
      conversationId,
      title: origin ? await titleForOrigin(origin) : title,
      origin,
    }));
  if (origin && !known) pendingOrigins.delete(conversationId);
  if (known && known.endedAt !== null) {
    const closedFor = Date.now() - known.endedAt;
    await reopenSession(known.id).catch(() => undefined);
    if (closedFor >= REOPEN_NOTICE_MS) {
      logInfo(
        `session ${known.id} reopened — its ChatGPT conversation is active again`,
      );
    }
  }
  const history = known
    ? await storedHistory(summary.id)
    : {
        openTurns: new Set<string>(),
        knownTurnStarts: new Set<string>(),
        knownTurnEnds: new Set<string>(),
        activeTurnId: null,
        activeTurnStartedAt: null,
        pageTools: new Map<string, ProgressRecord>(),
      };

  if (known) {
    const current = await getSession(summary.id);
    if (!current || current.conversationId !== conversationId) {
      logInfo(
        `session ${summary.id} moved away from conversation ${conversationId} while that conversation was being restored; discarded stale live initialization`,
      );
      return null;
    }
  }
  conversations.set(conversationId, {
    conversationId,
    sessionId: summary.id,
    turnStartedAt: history.activeTurnStartedAt,
    turnId: history.activeTurnId,
    openTurns: history.openTurns,
    knownTurnStarts: history.knownTurnStarts,
    knownTurnEnds: history.knownTurnEnds,
    pageTools: history.pageTools,
    lastContactAt: Date.now(),
    observerLostAt: null,
    quiescentSince:
      history.activeTurnStartedAt === null && history.knownTurnEnds.size > 0
        ? Date.now()
        : null,
  });
  if (!known) {
    await appendEvent(summary.id, {
      time: Date.now(),
      source,
      kind: "session_start",
      conversationId,
      title: summary.title,
    });
    logInfo(`session started for a ChatGPT conversation (${summary.id})`);
  }
  if (origin && known) await applyOrigin(summary.id, conversationId);
  if (known) await promoteGenericTitle(summary.id, title);
  if (known) {
    const current = await getSession(summary.id);
    if (!current || current.conversationId !== conversationId) {
      const published = conversations.get(conversationId);
      if (published?.sessionId === summary.id)
        conversations.delete(conversationId);
      logInfo(
        `session ${summary.id} moved away from conversation ${conversationId} before restore completed; retracted stale live initialization`,
      );
      return null;
    }
  }
  lastActiveSessionId = summary.id;
  notifyChanged();
  return summary.id;
}

async function promoteGenericTitle(
  sessionId: string,
  title?: string,
): Promise<void> {
  const next = title?.trim();
  if (!next) return;
  const summary = await getSession(sessionId);
  if (!summary || summary.origin || summary.title !== "ChatGPT session") return;
  await renameSession(sessionId, next);
  notifyChanged();
}

async function promoteConversationTitle(
  sessionId: string,
  title?: string,
): Promise<void> {
  const next = title?.trim().slice(0, 200);
  if (!next) return;
  const summary = await getSession(sessionId);
  if (!summary || summary.origin || summary.title === next) return;
  if (summary.title === "ChatGPT session") {
    await renameSession(sessionId, next);
    notifyChanged();
    return;
  }
  const [firstUser] = await readEvents(sessionId, {
    kinds: ["user_message"],
    limit: 1,
  });
  const fallback =
    firstUser?.kind === "user_message"
      ? firstUser.message.text.trim().slice(0, 80)
      : "";
  if (!fallback || summary.title !== fallback) return;
  await renameSession(sessionId, next);
  notifyChanged();
}

export async function noteChatOrigin(
  conversationId: string,
  origin: SessionOrigin,
): Promise<void> {
  if (!conversationId) return;
  pendingOrigins.set(conversationId, origin);
  while (pendingOrigins.size > MAX_PENDING_ORIGINS) {
    const oldest = pendingOrigins.keys().next();
    if (oldest.done) break;
    pendingOrigins.delete(oldest.value);
  }
  if (!recordingEnabled()) return;
  const live = conversations.get(conversationId);
  const sessionId =
    live?.sessionId ??
    (await findSessionByConversation(conversationId))?.id ??
    null;
  if (sessionId) await applyOrigin(sessionId, conversationId);
}

async function titleForOrigin(origin: SessionOrigin): Promise<string> {
  const source = origin.fromSessionId
    ? await getSession(origin.fromSessionId)
    : null;
  return originTitle(origin, source?.title ?? null);
}

async function applyOrigin(
  sessionId: string,
  conversationId: string,
): Promise<void> {
  const origin = pendingOrigins.get(conversationId);
  if (!origin) return;
  pendingOrigins.delete(conversationId);
  const summary = await getSession(sessionId);
  if (!summary || summary.origin) return;
  await setSessionOrigin(sessionId, origin, await titleForOrigin(origin)).catch(
    (err: Error) =>
      logWarn(`could not name the ${origin.kind} session: ${err.message}`),
  );
  logInfo(
    `session ${sessionId} named for the ${origin.kind} chat this app opened`,
  );
  notifyChanged();
}

interface StoredHistory {
  openTurns: Set<string>;
  knownTurnStarts: Set<string>;
  knownTurnEnds: Set<string>;
  activeTurnId: string | null;
  activeTurnStartedAt: number | null;
  pageTools: Map<string, ProgressRecord>;
}

async function storedHistory(sessionId: string): Promise<StoredHistory> {
  const openTurns = new Set<string>();
  const knownTurnStarts = new Set<string>();
  const knownTurnEnds = new Set<string>();
  const turnStarts = new Map<string, number>();
  const pageTools = new Map<string, ProgressRecord>();
  try {
    const events = await readRecentEvents(sessionId, 4096, {
      kinds: ["turn_start", "turn_end", "page_tool"],
      maxBytes: 2 * 1024 * 1024,
    });
    for (const event of events) {
      if (event.kind === "turn_start") {
        if (event.turnId) {
          knownTurnStarts.add(event.turnId);
          openTurns.add(event.turnId);
          turnStarts.set(event.turnId, event.time);
        }
      } else if (event.kind === "turn_end") {
        if (event.turnId) {
          if (event.outcome !== "observer_lost") {
            knownTurnEnds.add(event.turnId);
            openTurns.delete(event.turnId);
          }
        }
      } else if (event.kind === "page_tool" && event.messageId) {
        const held = pageTools.get(event.messageId);
        if (!held) {
          pageTools.set(event.messageId, {
            seq: event.origin ?? event.seq,
            time: event.time,
            updatedAt: event.time,
            text: event.label,
            ...(event.turnId ? { turnId: event.turnId } : {}),
          });
        } else {
          held.updatedAt = Math.max(held.updatedAt, event.time);
          held.text = event.label;
          if (!held.turnId && event.turnId) held.turnId = event.turnId;
        }
      }
    }
  } catch (err) {
    logWarn(`could not read stored session history: ${(err as Error).message}`);
  }
  let activeTurnId: string | null = null;
  let activeTurnStartedAt: number | null = null;
  for (const turnId of openTurns) {
    const startedAt = turnStarts.get(turnId) ?? null;
    if (startedAt === null) continue;
    if (activeTurnStartedAt === null || startedAt > activeTurnStartedAt) {
      activeTurnId = turnId;
      activeTurnStartedAt = startedAt;
    }
  }
  return {
    openTurns,
    knownTurnStarts,
    knownTurnEnds,
    activeTurnId,
    activeTurnStartedAt,
    pageTools,
  };
}

async function ensureUnattributedSession(): Promise<string | null> {
  if (!recordingEnabled()) return null;
  if (unattributedSessionId) return unattributedSessionId;
  const summary = await createSession({ title: "Unattributed activity" });
  unattributedSessionId = summary.id;
  lastActiveSessionId = summary.id;
  await appendEvent(summary.id, {
    time: Date.now(),
    source: "app",
    kind: "session_start",
    conversationId: null,
    title: summary.title,
  });
  notifyChanged();
  return summary.id;
}

export function activeSessionId(): string | null {
  return lastActiveSessionId;
}

export function sessionIdForConversation(
  conversationId: string | null,
): string | null {
  if (!conversationId) return null;
  return conversations.get(conversationId)?.sessionId ?? null;
}

export function unattributedSession(): string | null {
  return unattributedSessionId;
}

export function liveConversations(): Array<{
  conversationId: string;
  sessionId: string;
  generating: boolean;
  activeTurnId: string | null;
}> {
  return [...conversations.values()].map((entry) => ({
    conversationId: entry.conversationId,
    sessionId: entry.sessionId,
    generating: entry.turnStartedAt !== null,
    activeTurnId: entry.turnStartedAt !== null ? entry.turnId : null,
  }));
}

const lastStored = new Map<
  string,
  {
    at: number;
    kind: string;
    pageToolAt: number | null;
    lastTurnEnd: {
      at: number;
      turnId: string;
      outcome: TurnOutcome;
      detail: string | null;
    } | null;
    lastChatError: { at: number; text: string } | null;
  }
>();
const MAX_TRACKED_PROGRESS = 256;

function noteStoredObservation(
  conversationId: string,
  item: ChatObservation,
): void {
  const at = Date.now();
  const previous = lastStored.get(conversationId);
  lastStored.set(conversationId, {
    at,
    kind: item.kind,
    pageToolAt: item.kind === "page_tool" ? at : (previous?.pageToolAt ?? null),
    lastTurnEnd:
      item.kind === "turn_end" && item.turnId
        ? {
            at: item.time,
            turnId: item.turnId,
            outcome: item.outcome ?? "unknown",
            detail: item.detail?.slice(0, 2_000) ?? null,
          }
        : (previous?.lastTurnEnd ?? null),
    lastChatError:
      item.kind === "chat_error"
        ? { at: item.time, text: (item.text ?? "").slice(0, 2_000) }
        : (previous?.lastChatError ?? null),
  });
  if (lastStored.size <= MAX_TRACKED_PROGRESS) return;
  for (const key of lastStored.keys()) {
    if (lastStored.size <= MAX_TRACKED_PROGRESS) break;
    lastStored.delete(key);
  }
}

export interface ConversationTurnState {
  conversationId: string;
  known: boolean;
  sessionId: string | null;
  generating: boolean;
  activeTurnId: string | null;
  turnStartedAt: number | null;
  generatingForMs: number | null;
  lastStoredAt: number | null;
  lastStoredKind: string | null;
  noProgressForMs: number | null;
  lastPageToolAt: number | null;
  lastContactAt: number | null;
  observerLostAt: number | null;
  lastTurnEnd: {
    at: number;
    turnId: string;
    outcome: TurnOutcome;
    detail: string | null;
  } | null;
  lastChatError: { at: number; text: string } | null;
}

export function conversationTurnState(
  conversationId: string,
): ConversationTurnState {
  const entry = conversations.get(conversationId) ?? null;
  const progress = lastStored.get(conversationId) ?? null;
  const now = Date.now();
  return {
    conversationId,
    known: entry !== null,
    sessionId: entry?.sessionId ?? null,
    generating: entry?.turnStartedAt != null,
    activeTurnId: entry && entry.turnStartedAt !== null ? entry.turnId : null,
    turnStartedAt: entry?.turnStartedAt ?? null,
    generatingForMs:
      entry?.turnStartedAt != null ? now - entry.turnStartedAt : null,
    lastStoredAt: progress?.at ?? null,
    lastStoredKind: progress?.kind ?? null,
    noProgressForMs: progress ? now - progress.at : null,
    lastPageToolAt: progress?.pageToolAt ?? null,
    lastContactAt: entry?.lastContactAt ?? null,
    observerLostAt: entry?.observerLostAt ?? null,
    lastTurnEnd: progress?.lastTurnEnd ?? null,
    lastChatError: progress?.lastChatError ?? null,
  };
}

export function soleGeneratingConversation(): string | null {
  const now = Date.now();
  pruneDetachedGenerating(now);
  for (const conversationId of detachedWhileGenerating.keys()) {
    if (!isSleptWithBoundKey(conversationId)) return null;
  }
  let sole: string | null = null;
  for (const entry of conversations.values()) {
    if (entry.observerLostAt !== null) {
      if (isSleptWithBoundKey(entry.conversationId)) {
      } else if (now - entry.observerLostAt < OBSERVER_LOST_UNCERTAINTY_MS) {
        return null;
      } else {
        entry.observerLostAt = null;
      }
    }
    if (entry.turnStartedAt === null) continue;
    if (sole !== null) return null;
    sole = entry.conversationId;
  }
  return sole;
}

export function mayOwnUnattributedCall(
  conversationId: string,
  arrivedAt: number,
  now = Date.now(),
): boolean {
  const entry = conversations.get(conversationId);
  if (!entry) return true;
  if (entry.turnStartedAt !== null) return true;
  const detachedAt = detachedWhileGenerating.get(conversationId);
  if (
    detachedAt !== undefined &&
    now - detachedAt < OBSERVER_LOST_UNCERTAINTY_MS
  )
    return true;
  if (
    entry.observerLostAt !== null &&
    now - entry.observerLostAt < OBSERVER_LOST_UNCERTAINTY_MS
  )
    return true;
  if (entry.quiescentSince === null) return true;
  return entry.quiescentSince >= arrivedAt;
}

export function inferDegradedCaller(sessionKey: string | null): {
  conversationId: string;
  method: SessionBindingMethod | "connector_session";
} | null {
  if (sessionKey) noteConnectorActivity(sessionKey);
  const firstSeenAt = sessionKey ? noteSessionKeySeen(sessionKey) : null;
  const held = sessionBindingDetail(sessionKey);
  if (held && isSleptWithBoundKey(held.conversationId)) {
    return {
      conversationId: held.conversationId,
      method:
        held.method === "push_correlated"
          ? "push_correlated"
          : "connector_session",
    };
  }
  if (sessionKey && !held) {
    const claim = claimPushCorrelation(
      sessionKey,
      soleGeneratingConversation(),
      firstSeenAt,
    );
    if (claim === "contradicted") return null;
    if (claim) return { conversationId: claim, method: "push_correlated" };
  }
  const sole = soleGeneratingConversation();
  if (
    sessionKey &&
    sole &&
    learnSessionBinding(sessionKey, sole) === "conflict"
  ) {
    return null;
  }
  if (held) {
    return {
      conversationId: held.conversationId,
      method:
        held.method === "push_correlated"
          ? "push_correlated"
          : "connector_session",
    };
  }
  if (sole) return { conversationId: sole, method: "temporal_unique" };
  return null;
}

const REQUEST_ID_GRACE_MS = 15_000;

let attributionRepairTimer: NodeJS.Timeout | null = null;
let attributionRepairRequested = false;
let attributionRepairChain: Promise<void> = Promise.resolve();

function startAttributionRepair(): void {
  if (!attributionRepairRequested) return;
  attributionRepairRequested = false;
  const run = attributionRepairChain.then(async () => {
    try {
      await repairDeterministicAttribution();
    } catch (err) {
      logWarn(
        `late request attribution repair failed: ${(err as Error).message}`,
      );
    }
    if (attributionRepairRequested) startAttributionRepair();
  });
  attributionRepairChain = run.then(
    () => undefined,
    () => undefined,
  );
}

export function queueDeterministicAttributionRepair(): void {
  attributionRepairRequested = true;
  if (attributionRepairTimer) {
    clearTimeout(attributionRepairTimer);
    attributionRepairTimer = null;
  }
  startAttributionRepair();
}

function scheduleAttributionRepair(): void {
  attributionRepairRequested = true;
  if (attributionRepairTimer) return;
  attributionRepairTimer = setTimeout(() => {
    attributionRepairTimer = null;
    startAttributionRepair();
  }, 250);
  attributionRepairTimer.unref?.();
}

function noteCallEvidence(
  conversationId: string,
  sessionId: string,
  fiberConversationId: string | null | undefined,
  calls: readonly PageCallEvidence[],
  at: number,
): void {
  if (fiberConversationId && fiberConversationId !== conversationId) {
    const dropped = calls
      .map((call) => call.requestId)
      .filter((id): id is string => !!id);
    logWarn(
      `request attribution: ignoring ${calls.length} sighting(s) — URL conversation ${conversationId} disagrees ` +
        `with Fiber conversation ${fiberConversationId}. Later agreeing evidence can still prove these calls.` +
        (dropped.length > 0
          ? ` Discarded request ids: ${dropped.join(", ")}.`
          : ""),
    );
    return;
  }
  const observedAt = Math.min(at, Date.now());
  const evidencedCalls = calls.filter(
    (call): call is PageCallEvidence & { requestId: string } =>
      !!call.requestId,
  );
  const alreadyConflicted = new Set(
    evidencedCalls
      .map((call) => call.requestId)
      .filter((requestId) => requestCorrelationConflicted(requestId)),
  );
  const priorOwners = new Map(
    evidencedCalls.map(
      (call) =>
        [
          call.requestId,
          requestCorrelation(call.requestId)?.conversationId ?? null,
        ] as const,
    ),
  );
  const results = observeRequestCorrelations(
    evidencedCalls.map((call) => ({
      requestId: call.requestId,
      conversationId,
      sessionId,
      messageId: call.messageId,
      tool: call.tool,
      observedAt,
    })),
  );
  const warnedConflicts = new Set<string>();
  for (const [index, call] of evidencedCalls.entries()) {
    const result = results[index]!;
    if (result === "conflict") {
      if (
        !alreadyConflicted.has(call.requestId) &&
        !warnedConflicts.has(call.requestId)
      ) {
        warnedConflicts.add(call.requestId);
        const prior = priorOwners.get(call.requestId);
        logWarn(
          `request attribution conflict for ${call.requestId}` +
            (prior ? `: conversation ${prior} vs ${conversationId}` : "") +
            "; ownership will remain unattributed",
        );
      }
    } else if (result === "stored") {
      logInfo(
        `request attribution: ${call.requestId} -> conversation ${conversationId}`,
      );
      if (unattributedSessionId) scheduleAttributionRepair();
    }
  }
}

export function soleConversationForSession(sessionId: string): string | null {
  const owners = [...conversations.values()].filter(
    (entry) => entry.sessionId === sessionId,
  );
  return owners.length === 1 ? owners[0]!.conversationId : null;
}

export function freshCallOrigin(
  tool: string,
  after: number,
  requestId: string | null = null,
): string | null {
  void tool;
  void after;
  return requestCorrelation(requestId)?.conversationId ?? null;
}

export async function awaitFreshCallOrigin(
  tool: string,
  after: number,
  within: number,
  options: { exact?: boolean; requestId?: string | null } = {},
): Promise<string | null> {
  void tool;
  void after;
  void options.exact;
  const correlation = await awaitRequestCorrelation(
    options.requestId ?? null,
    within,
  );
  return correlation?.conversationId ?? null;
}

export async function repairDeterministicAttribution(): Promise<{
  sessions: number;
  calls: number;
}> {
  if (!recordingEnabled()) return { sessions: 0, calls: 0 };
  let repairedSessions = 0;
  let repairedCalls = 0;

  for (const summary of await listAllSessions()) {
    if (
      summary.conversationId !== null ||
      summary.title !== "Unattributed activity"
    )
      continue;
    const events = await readEvents(summary.id);
    const scannedThroughSeq = events.reduce(
      (highest, event) => Math.max(highest, event.seq),
      0,
    );
    const tools = events.filter(
      (event): event is Extract<SessionEvent, { kind: "tool_call" }> =>
        event.kind === "tool_call",
    );
    if (tools.length === 0) continue;
    if (
      events.some(
        (event) => event.kind !== "session_start" && event.kind !== "tool_call",
      )
    )
      continue;

    const owned = new Map<
      string,
      Array<{
        event: Extract<SessionEvent, { kind: "tool_call" }>;
        conversationId: string;
      }>
    >();
    const unknown: Extract<SessionEvent, { kind: "tool_call" }>[] = [];
    for (const event of tools) {
      const requestId = event.call.requestId;
      const correlation = requestId ? requestCorrelation(requestId) : null;
      if (!correlation) {
        unknown.push(event);
        continue;
      }
      const group = owned.get(correlation.sessionId);
      const placed = { event, conversationId: correlation.conversationId };
      if (group) group.push(placed);
      else owned.set(correlation.sessionId, [placed]);
    }
    if (owned.size === 0) continue;

    const destinations = new Map<string, string>();
    let assetsComplete = true;
    try {
      for (const [targetSessionId, group] of owned) {
        const target = await getSession(targetSessionId);
        if (!target || targetSessionId === summary.id) {
          assetsComplete = false;
          break;
        }
        destinations.set(targetSessionId, targetSessionId);

        const assets = new Map<string, string>();
        for (const { event } of group) {
          if (event.call.args.assetId)
            assets.set(event.call.args.assetId, "text/plain");
          if (event.call.result.assetId)
            assets.set(event.call.result.assetId, "text/plain");
          for (const asset of event.call.assets ?? [])
            assets.set(asset.id, asset.mimeType);
        }
        for (const [assetId, mimeType] of assets) {
          const data = await readAsset(summary.id, assetId);
          if (!data) {
            assetsComplete = false;
            break;
          }
          await writeAsset(targetSessionId, data, mimeType);
        }
        if (!assetsComplete) break;
      }
    } catch (err) {
      assetsComplete = false;
      logWarn(
        `could not repair unattributed session ${summary.id}: ${(err as Error).message}`,
      );
    }
    if (!assetsComplete) continue;

    let firstTargetSessionId: string | null = null;
    for (const [sessionKey, group] of owned) {
      const targetSessionId = destinations.get(sessionKey)!;
      firstTargetSessionId ??= targetSessionId;
      const existingCallIds = new Set(
        (await readEvents(targetSessionId, { kinds: ["tool_call"] }))
          .filter(
            (event): event is Extract<SessionEvent, { kind: "tool_call" }> =>
              event.kind === "tool_call",
          )
          .map((event) => event.call.callId),
      );
      for (const { event, conversationId } of group) {
        if (existingCallIds.has(event.call.callId)) continue;
        await appendEvent(targetSessionId, {
          time: event.time,
          source: "mcp",
          kind: "tool_call",
          call: {
            ...event.call,
            attribution: "request_id",
            conversationId,
            attributionMethod: "request_id",
          },
          ...(event.agent ? { agent: event.agent } : {}),
          ...(event.turnId ? { turnId: event.turnId } : {}),
        });
        existingCallIds.add(event.call.callId);
        repairedCalls += 1;
      }
    }

    if (unknown.length === 0) {
      await deleteSession(summary.id);
      if (unattributedSessionId === summary.id) unattributedSessionId = null;
      if (lastActiveSessionId === summary.id)
        lastActiveSessionId = firstTargetSessionId;
    } else {
      await rewriteUnattributedToolCalls(
        summary.id,
        unknown,
        scannedThroughSeq,
      );
      if (unattributedSessionId === null) unattributedSessionId = summary.id;
    }
    repairedSessions += 1;
    logInfo(
      `repaired ${tools.length - unknown.length} deterministically attributed call(s) from session ${summary.id}; ` +
        `${unknown.length} remain unknown`,
    );
  }

  if (repairedSessions > 0) notifyChanged();
  return { sessions: repairedSessions, calls: repairedCalls };
}

async function storeText(
  sessionId: string,
  text: string,
  cap: number,
): Promise<StoredText> {
  const value = redactClaimTokens(typeof text === "string" ? text : String(text ?? ""));
  if (value.length <= cap)
    return { text: value, truncated: false, chars: value.length };
  const assetId = await writeOverflowText(sessionId, value);
  const note = assetId
    ? `\n…[${value.length - cap} more characters stored in full as ${assetId}]`
    : `\n…[${value.length - cap} more characters were too large to store and are lost]`;
  return {
    text: `${value.slice(0, cap)}${note}`,
    truncated: true,
    chars: value.length,
    ...(assetId ? { assetId } : {}),
  };
}

const CREDENTIAL_FIELDS = new Set(["secret", "claim_token"]);

function redactClaimTokens(text: string): string {
  return text.replace(/\bct_[A-Za-z0-9_-]{43}\b/g, "ct_***");
}

function redactArgs(tool: string, args: unknown): unknown {
  if (!args || typeof args !== "object") return args;
  const copy: Record<string, unknown> = {
    ...(args as Record<string, unknown>),
  };
  if (copy["env"] && typeof copy["env"] === "object") {
    copy["env"] = Object.fromEntries(
      Object.keys(copy["env"] as object).map((key) => [key, "***"]),
    );
  }
  if (typeof copy["dataBase64"] === "string") {
    copy["dataBase64"] =
      `<${(copy["dataBase64"] as string).length} base64 characters not stored>`;
  }
  if (tool === "computer" && Array.isArray(copy["actions"])) {
    copy["actions"] = (copy["actions"] as unknown[]).map((action) => {
      if (!action || typeof action !== "object") return action;
      const step = action as Record<string, unknown>;
      if (
        step["type"] !== "write_clipboard" ||
        typeof step["text"] !== "string"
      )
        return action;
      return {
        ...step,
        text: `<${(step["text"] as string).length} characters not stored>`,
      };
    });
  }
  for (const field of Object.keys(copy)) {
    if (CREDENTIAL_FIELDS.has(field)) copy[field] = "<removed>";
  }
  return copy;
}

function redactResult(tool: string, text: string): string {
  const clean = redactClaimTokens(text);
  if (tool === "computer" && clean.includes("Clipboard read ")) {
    return clean
      .split("\n")
      .map((line) =>
        line.startsWith("Clipboard read ")
          ? `${line.slice(0, line.indexOf(":") + 1)} <clipboard text not stored>`
          : line,
      )
      .join("\n");
  }
  return clean;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 0) ?? "null";
  } catch {
    return '"<arguments could not be serialised>"';
  }
}

export interface ToolContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolCallInput {
  tool: string;
  args: unknown;
  content: readonly ToolContentPart[];
  outcome: ToolOutcome;
  durationMs: number;
  startedAt: number;
  evidence?: CallEvidence;
  agent?: string | null;
  requestId?: string | null;
  conversationId?: string | null;
  nested?: boolean;
  workstreamId?: string | null;
  workstreamSessionId?: string | null;
  attributionMethod?: "workstream" | "conversation_key";
  inferredConversationId?: string | null;
  inferredMethod?:
    "push_correlated" | "temporal_unique" | "connector_session" | null;
}

let recordChain: Promise<void> = Promise.resolve();

function queueRecording(write: () => Promise<ToolCallRecord | null>): void {
  recordChain = recordChain.then(write).then(
    () => undefined,
    (error: Error) => logWarn(`session recorder could not store a tool call: ${error.message}`),
  );
}

export function recordToolCall(record: ToolCallInput): void {
  if (!recordingEnabled()) return;
  const input = structuredClone(record);
  if (input.attributionMethod === "workstream" && input.workstreamId) {
    const turnId = input.conversationId ? conversations.get(input.conversationId)?.turnId ?? null : null;
    queueRecording(async () => {
      const sessionId = await ensureWorkstreamRecordingSession(
        input.workstreamId!,
        input.workstreamSessionId ?? null,
      );
      if (!sessionId) return null;
      return fileToolCall(input, {
        conversationId: input.conversationId ?? null,
        sessionId,
        attribution: "workstream",
        turnId,
      });
    });
    return;
  }
  if (input.conversationId) {
    const live = conversations.get(input.conversationId);
    const correlation = input.requestId
      ? requestCorrelation(input.requestId)
      : null;
    const target: Target = {
      conversationId: input.conversationId,
      sessionId:
        input.attributionMethod === "conversation_key" ||
        input.attributionMethod === "workstream"
          ? null
          : correlation?.conversationId === input.conversationId
            ? correlation.sessionId
            : null,
      attribution: input.attributionMethod ?? "request_id",
      turnId: live?.turnId ?? null,
    };
    queueRecording(() => fileToolCall(input, target));
    return;
  }

  const inferredTarget = (): Target | null => {
    const conversationId = input.inferredConversationId ?? null;
    const method = input.inferredMethod ?? null;
    if (!conversationId || !method) return null;
    const live = conversations.get(conversationId);
    return {
      conversationId,
      sessionId: live?.sessionId ?? null,
      attribution: method,
      turnId: live?.turnId ?? null,
    };
  };

  const attributing = input.requestId
    ? awaitRequestCorrelation(input.requestId, REQUEST_ID_GRACE_MS).then(
        (correlation) => {
          const conversationId = correlation?.conversationId ?? null;
          if (!conversationId) {
            const inferred = inferredTarget();
            if (inferred) {
              logInfo(
                `request attribution: no page evidence for ${input.requestId} within ${REQUEST_ID_GRACE_MS}ms; ` +
                  `filing ${input.tool} under conversation ${inferred.conversationId} by ${inferred.attribution}`,
              );
              return inferred;
            }
            logWarn(
              `request attribution: no page evidence for ${input.requestId} within ` +
                `${REQUEST_ID_GRACE_MS}ms; filing ${input.tool} under Unattributed activity`,
            );
          }
          return {
            conversationId,
            sessionId: correlation?.sessionId ?? null,
            attribution: conversationId
              ? ("request_id" as const)
              : ("unattributed" as const),
            turnId: conversationId
              ? (conversations.get(conversationId)?.turnId ?? null)
              : null,
          };
        },
      )
    : (() => {
        const inferred = inferredTarget();
        if (inferred) {
          logInfo(
            `request attribution: no usable x-request-id; filing ${input.tool} under ` +
              `conversation ${inferred.conversationId} by ${inferred.attribution}`,
          );
          return Promise.resolve<Target>(inferred);
        }
        logWarn(
          `request attribution: no usable x-request-id; filing ${input.tool} under ` +
            "Unattributed activity — no usable correlation join key reached the recorder " +
            "and the degraded temporal/session tiers could not place the call",
        );
        return Promise.resolve<Target>({
          conversationId: null,
          sessionId: null,
          attribution: "unattributed",
          turnId: null,
        });
      })();
  queueRecording(async () => fileToolCall(input, await attributing));
}

async function ensureWorkstreamRecordingSession(
  workstreamId: string,
  admittedSessionId: string | null,
): Promise<string | null> {
  const remembered =
    workstreamRecordingSession(workstreamId) ?? admittedSessionId;
  if (remembered) {
    const summary = await getSession(remembered);
    if (summary) {
      if (
        summary.conversationId !== null &&
        !(await detachSessionConversation(
          summary.id,
          summary.conversationId,
        ))
      ) {
        logWarn(
          `workstream ${workstreamId} recorder session ${summary.id} could not detach from legacy browser conversation ${summary.conversationId}`,
        );
        return null;
      }
      return summary.id;
    }
    logWarn(
      `workstream ${workstreamId} references missing recorder session ${remembered}`,
    );
    const recovered = await createSession({
      title: `Workstream · ${workstreamId} (recording recovered; missing predecessor ${remembered})`,
    });
    if (await repairMissingWorkstreamRecordingSession(workstreamId, remembered, recovered.id)) {
      logWarn(
        `workstream ${workstreamId}: replaced unrecoverable recorder ${remembered} with ${recovered.id}; prior history is unavailable and was not reconstructed`,
      );
      return recovered.id;
    }
    const current = workstreamRecordingSession(workstreamId);
    await deleteSession(recovered.id).catch(() => undefined);
    if (current && (await getSession(current))) return current;
    return null;
  }

  const candidate = await createSession({
    title: `Workstream · ${workstreamId}`,
  });

  if (await setWorkstreamRecordingSession(workstreamId, candidate.id))
    return candidate.id;

  const canonical = workstreamRecordingSession(workstreamId);
  await deleteSession(candidate.id).catch(() => undefined);
  if (canonical && (await getSession(canonical))) return canonical;
  return null;
}

export async function flushRecorder(): Promise<void> {
  await recordChain.catch(() => undefined);
  if (attributionRepairTimer) {
    clearTimeout(attributionRepairTimer);
    attributionRepairTimer = null;
    startAttributionRepair();
  }
  await attributionRepairChain.catch(() => undefined);
}

async function fileToolCall(
  input: ToolCallInput,
  target: Target,
): Promise<ToolCallRecord | null> {
  if (!recordingEnabled()) return null;
  try {
    const evidence =
      input.evidence ?? currentCall()?.evidence ?? emptyEvidence();
    const sessionId = await targetSession(target);
    if (!sessionId) return null;
    let eventAgent = input.agent ?? null;
    if (target.conversationId) {
      const summary = await getSession(sessionId);
      const origin = summary?.origin;
      if (
        origin?.kind === "worker" &&
        origin.agentId &&
        /^worker-\d+$/.test(origin.agentId)
      ) {
        eventAgent = origin.agentId;
      }
    }

    const textParts = input.content
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "");
    const resultText = redactResult(input.tool, textParts.join("\n"));
    const assets: AssetRef[] = [...evidence.assets];
    for (const part of input.content) {
      if (part.type !== "image" || !part.data) continue;
      const asset = await storeImage(
        sessionId,
        part.data,
        part.mimeType ?? "image/png",
      );
      if (asset) assets.push(asset);
    }

    const summary: ActivitySummary = summarizeToolCall({
      tool: input.tool,
      args: input.args,
      evidence,
      outcome: input.outcome,
      durationMs: input.durationMs,
      resultHead: resultText.split("\n", 1)[0] ?? "",
    });

    const call: ToolCallRecord = {
      callId: randomUUID(),
      tool: input.tool,
      attribution: target.attribution,
      requestId: input.requestId ?? null,
      conversationId: target.conversationId,
      workstreamId:
        target.attribution === "workstream"
          ? (input.workstreamId ?? null)
          : null,
      attributionMethod:
        target.attribution === "workstream" ||
        target.attribution === "conversation_key" ||
        target.attribution === "push_correlated" ||
        target.attribution === "temporal_unique" ||
        target.attribution === "connector_session"
          ? target.attribution
          : target.conversationId && input.requestId
            ? "request_id"
            : "unattributed",
      args: await storeText(
        sessionId,
        safeJson(redactArgs(input.tool, input.args)),
        MAX_TOOL_ARGS_CHARS,
      ),
      result: await storeText(sessionId, resultText, MAX_TOOL_RESULT_CHARS),
      outcome: input.outcome,
      durationMs: input.durationMs,
      summary,
      ...(input.nested ? { nested: true } : {}),
      ...(evidence.changes.length > 0 ? { changes: evidence.changes } : {}),
      ...(assets.length > 0 ? { assets } : {}),
    };

    await appendEvent(sessionId, {
      time: input.startedAt,
      source: "mcp",
      kind: "tool_call",
      call,
      ...(eventAgent ? { agent: eventAgent } : {}),
      ...(target.turnId ? { turnId: target.turnId } : {}),
    });
    notifyChanged();
    return call;
  } catch (err) {
    logWarn(
      `session recorder could not store a tool call: ${(err as Error).message}`,
    );
    return null;
  }
}

interface Target {
  conversationId: string | null;
  sessionId: string | null;
  attribution: CallAttribution;
  turnId: string | null;
}

async function targetSession(target: Target): Promise<string | null> {
  if (target.attribution === "workstream" && target.sessionId) {
    const exact = await getSession(target.sessionId);
    return exact?.id ?? null;
  }
  if (target.conversationId) {
    if (target.sessionId) {
      const exact = await getSession(target.sessionId);
      if (exact && exact.chatIds.includes(target.conversationId))
        return exact.id;
      logWarn(
        `request attribution session ${target.sessionId} for conversation ${target.conversationId} is unavailable; refusing to downgrade to a newer conversation epoch`,
      );
      return null;
    }
    const live = conversations.get(target.conversationId);
    if (live) return live.sessionId;
    const durable = await findSessionByConversation(target.conversationId, {
      includeHistorical: true,
    });
    if (durable) return durable.id;
    return sessionForConversation(target.conversationId, "extension");
  }
  return ensureUnattributedSession();
}

async function storeImage(
  sessionId: string,
  base64: string,
  mimeType: string,
): Promise<AssetRef | null> {
  try {
    const data = Buffer.from(base64, "base64");
    if (data.length === 0 || data.length > MAX_ASSET_BYTES) return null;
    const asset = await writeAsset(sessionId, data, mimeType);
    return asset;
  } catch (err) {
    logWarn(`session asset not stored: ${(err as Error).message}`);
    return null;
  }
}

export interface ChatObservation {
  kind:
    | "conversation_title"
    | "user_message"
    | "assistant_message"
    | "page_tool"
    | "turn_start"
    | "turn_end"
    | "chat_error"
    | "tool_evidence"
    | "workstream_claim";
  time: number;
  authoredTime?: boolean;
  text?: string;
  renderedHtml?: string;
  messageId?: string;
  turnId?: string;
  final?: boolean;
  state?: "streaming" | "final";
  fiberConversationId?: string;
  outcome?: TurnOutcome;
  detail?: string;
  errorCode?: string;
  stopCause?: "owner" | "controller" | "unknown";
  commandId?: string;
  calls?: PageCallEvidence[];
}

export interface PageCallEvidence {
  messageId: string;
  tool: string;
  order: number;
  answered: boolean;
  requestId?: string | null;
  createTime?: number | null;
}

async function recordPageTool(
  sessionId: string,
  live: LiveConversation | undefined,
  item: ChatObservation,
  base: { time: number; source: ObservationSource; turnId?: string; agent?: string },
): Promise<boolean> {
  const id = item.messageId;
  const label = (item.text ?? "").slice(0, 300).trim();
  if (!id || !label) return false;
  if (!live) {
    await appendEvent(sessionId, {
      ...base,
      kind: "page_tool",
      messageId: id,
      label,
    });
    return true;
  }

  const held = live.pageTools.get(id);
  if (held && held.text === label) return false;

  const event = await appendEvent(sessionId, {
    ...base,
    time: held ? held.time : base.time,
    kind: "page_tool",
    messageId: id,
    label,
    ...(held ? { origin: held.seq } : {}),
  });
  live.pageTools.set(id, {
    seq: held ? held.seq : event.seq,
    time: held ? held.time : base.time,
    updatedAt: base.time,
    text: label,
  });
  return true;
}

const observationChains = new Map<string, Promise<void>>();

export type ObservationSource = "extension" | "app";

export function recordChatObservations(
  conversationId: string,
  observations: readonly ChatObservation[],
  source: ObservationSource,
  agent?: string | null,
): Promise<{ sessionId: string | null; stored: number }> {
  const prior = observationChains.get(conversationId) ?? Promise.resolve();
  const work = prior.then(() =>
    recordChatObservationsNow(conversationId, observations, source, agent),
  );
  const tracked = work.then(
    () => undefined,
    () => undefined,
  );
  observationChains.set(conversationId, tracked);
  void tracked.finally(() => {
    if (observationChains.get(conversationId) === tracked)
      observationChains.delete(conversationId);
  });
  return work;
}

async function recordChatObservationsNow(
  conversationId: string,
  observations: readonly ChatObservation[],
  source: ObservationSource,
  agent?: string | null,
): Promise<{ sessionId: string | null; stored: number }> {
  if (!recordingEnabled()) return { sessionId: null, stored: 0 };
  let firstUser: ChatObservation | undefined;
  let pageTitle: ChatObservation | undefined;
  const explicitEnds = new Set<string>();
  for (const item of observations) {
    if (!firstUser && item.kind === "user_message") firstUser = item;
    if (!pageTitle && item.kind === "conversation_title") pageTitle = item;
    if (item.kind === "turn_end" && item.turnId) explicitEnds.add(item.turnId);
  }
  const sessionId = await sessionForConversation(
    conversationId,
    source,
    pageTitle?.text?.trim() ||
      (firstUser?.text ? firstUser.text.slice(0, 80) : undefined),
  );
  if (!sessionId) return { sessionId: null, stored: 0 };
  const live = conversations.get(conversationId);
  if (live) live.lastContactAt = Date.now();
  let stored = 0;
  let recoveredFinal: ChatObservation | undefined;
  for (let index = observations.length - 1; index >= 0; index -= 1) {
    const item = observations[index]!;
    if (
      item.kind === "assistant_message" &&
      item.final === true &&
      item.turnId &&
      !explicitEnds.has(item.turnId) &&
      live?.openTurns.has(item.turnId) === true
    ) {
      recoveredFinal = item;
      break;
    }
  }

  for (const item of observations) {
    const base = {
      time: item.time,
      source,
      conversationId,
      ...(item.turnId ? { turnId: item.turnId } : {}),
      ...(agent ? { agent } : {}),
    };
    switch (item.kind) {
      case "conversation_title":
        await promoteConversationTitle(sessionId, item.text);
        break;
      case "user_message": {
        if (!item.messageId) continue;
        const written = await upsertMessageEvent(
          sessionId,
          {
            ...base,
            kind: "user_message",
            message: await storeText(
              sessionId,
              item.text ?? "",
              MAX_USER_MESSAGE_CHARS,
            ),
            messageId: item.messageId,
          },
          { preferTime: item.authoredTime === true },
        );
        if (!written.changed) continue;
        break;
      }
      case "assistant_message": {
        if (!item.messageId) continue;
        const state =
          item.state ?? (item.final === true ? "final" : "streaming");
        const written = await upsertMessageEvent(
          sessionId,
          {
            ...base,
            kind: "assistant_message",
            message: await storeText(sessionId, item.text ?? "", 256_000),
            ...(item.renderedHtml
              ? {
                  renderedHtml: await storeText(
                    sessionId,
                    item.renderedHtml,
                    120_000,
                  ),
                }
              : {}),
            messageId: item.messageId,
            state,
            final: state === "final",
          },
          { preferTime: item.authoredTime === true },
        );
        if (!written.changed && item !== recoveredFinal) continue;
        if (item === recoveredFinal && item.turnId) {
          await appendEvent(sessionId, {
            time: item.time,
            source,
            kind: "turn_end",
            conversationId,
            turnId: item.turnId,
            outcome: "completed",
            detail:
              "recovered from a final assistant message after the ChatGPT page reloaded",
            ...(agent ? { agent } : {}),
          });
          if (live) {
            live.openTurns.delete(item.turnId);
            if (live.turnId === item.turnId) {
              live.turnStartedAt = null;
              live.turnId = null;
            }
            if (live.turnStartedAt === null) live.quiescentSince = item.time;
          }
          if (live) {
            live.knownTurnEnds.add(item.turnId);
            live.observerLostAt = null;
          }
          detachedWhileGenerating.delete(conversationId);
          noteObservedTurnEnd(
            conversationId,
            item.turnId,
            "completed",
            item.time,
          );
          stored++;
        }
        break;
      }
      case "page_tool": {
        const written = await recordPageTool(sessionId, live, item, base);
        if (!written) continue;
        break;
      }
      case "chat_error":
        await appendEvent(sessionId, {
          ...base,
          kind: "chat_error",
          message: await storeText(sessionId, item.text ?? "", 2000),
        });
        break;
      case "turn_start": {
        if (!item.turnId) continue;
        if (
          live?.knownTurnStarts.has(item.turnId) ||
          live?.knownTurnEnds.has(item.turnId)
        )
          continue;
        const sendOrigin = classifySendOrigin(conversationId, item.time, {
          verifiedBySleepWake: pendingSendMatches(conversationId, item.time),
          sleepState: sleepStateFor(conversationId),
          observerLost: live !== undefined && live.observerLostAt !== null,
          detachedMidTurn: detachedWhileGenerating.has(conversationId),
          firstTurnForConversation:
            live === undefined ||
            (live.knownTurnStarts.size === 0 && live.knownTurnEnds.size === 0),
        });
        await appendEvent(sessionId, {
          ...base,
          kind: "turn_start",
          sendOrigin,
        });
        if (live) {
          live.knownTurnStarts.add(item.turnId);
          live.turnStartedAt = item.time;
          live.turnId = item.turnId;
          live.openTurns.add(item.turnId);
          live.quiescentSince = null;
          live.observerLostAt = null;
        }
        detachedWhileGenerating.delete(conversationId);
        if (sendOrigin === "out_of_band") {
          const sleepCancelled = noteOutOfBandSend(conversationId, item.time);
          recordOutOfBandSend(conversationId, item.time, sleepCancelled);
        }
        noteObservedTurnStart(conversationId, item.time);
        break;
      }
      case "workstream_claim":
        continue;
      case "tool_evidence":
        if (item.calls && item.calls.length > 0) {
          noteCallEvidence(
            conversationId,
            sessionId,
            item.fiberConversationId,
            item.calls,
            item.time,
          );
        }
        continue;
      case "turn_end":
        if (!item.turnId) continue;
        detachedWhileGenerating.delete(conversationId);
        if (live) live.observerLostAt = null;
        if (live?.knownTurnEnds.has(item.turnId)) continue;
        await appendEvent(sessionId, {
          ...base,
          kind: "turn_end",
          outcome: item.outcome ?? "unknown",
          ...(item.detail ? { detail: item.detail } : {}),
          ...(item.errorCode ? { errorCode: item.errorCode } : {}),
          ...(item.stopCause ? { stopCause: item.stopCause } : {}),
          ...(item.commandId ? { commandId: item.commandId } : {}),
        });
        if (live) {
          live.knownTurnEnds.add(item.turnId);
          live.openTurns.delete(item.turnId);
          if (live.turnId === item.turnId) {
            live.turnStartedAt = null;
            live.turnId = null;
          }
          if (live.turnStartedAt === null) live.quiescentSince = item.time;
        }
        noteObservedTurnEnd(
          conversationId,
          item.turnId,
          item.outcome ?? "unknown",
          item.time,
        );
        break;
    }
    stored++;
    noteStoredObservation(conversationId, item);
  }
  notifyChanged();
  return { sessionId, stored };
}

export async function recordNote(
  sessionId: string,
  text: string,
): Promise<void> {
  if (!recordingEnabled()) return;
  await appendEvent(sessionId, {
    time: Date.now(),
    source: "app",
    kind: "note",
    message: await storeText(sessionId, text, 4000),
  }).catch(() => undefined);
  notifyChanged();
}

export async function recordAgentMessage(
  message: AgentMessage,
  delivery: "sent" | "delivered",
): Promise<void> {
  if (!recordingEnabled()) return;
  const owner = delivery === "sent" ? message.from : message.to;
  const ownerWorkstreamId =
    delivery === "sent"
      ? message.fromWorkstreamId
      : message.toWorkstreamId;
  try {
    const sessionId = await ensureWorkstreamRecordingSession(
      ownerWorkstreamId,
      workstreamRecordingSession(ownerWorkstreamId),
    );
    if (!sessionId) return;
    await appendEvent(sessionId, {
      time: delivery === "sent" ? message.time : Date.now(),
      source: "app",
      kind: "agent_message",
      agent: owner,
      messageId: message.id,
      from: message.from,
      to: message.to,
      message: await storeText(sessionId, message.text, MAX_MESSAGE_CHARS),
      delivery,
    });
    notifyChanged();
  } catch (err) {
    logWarn(
      `session recorder could not store an agent message: ${(err as Error).message}`,
    );
  }
}

export async function recordHandoff(
  sessionId: string,
  handoffId: string,
  chars: number,
  reason: string,
): Promise<void> {
  await appendEvent(sessionId, {
    time: Date.now(),
    source: "app",
    kind: "handoff",
    handoffId,
    chars,
    reason,
  });
  notifyChanged();
}

export async function ensureHandoffRecorded(
  sessionId: string,
  handoffId: string,
  chars: number,
  reason: string,
): Promise<boolean> {
  const existing = await readEvents(sessionId, { kinds: ["handoff"] });
  if (
    existing.some(
      (event) => event.kind === "handoff" && event.handoffId === handoffId,
    )
  )
    return false;
  await recordHandoff(sessionId, handoffId, chars, reason);
  return true;
}

export async function closeConversation(conversationId: string): Promise<void> {
  const live = conversations.get(conversationId);
  if (!live) return;
  if (live.turnStartedAt !== null) {
    await appendEvent(live.sessionId, {
      time: Date.now(),
      source: "extension",
      kind: "turn_end",
      conversationId,
      ...(live.turnId ? { turnId: live.turnId } : {}),
      outcome: "observer_lost",
      detail:
        "the ChatGPT page detached while generating; outcome may be recovered when the chat reopens",
    }).catch(() => undefined);
    detachedWhileGenerating.set(conversationId, Date.now());
    pruneDetachedGenerating(Date.now());
  }
  conversations.delete(conversationId);
  await endSession(live.sessionId).catch(() => undefined);
  notifyChanged();
}

export function noteConversationContact(conversationId: string): void {
  const live = conversations.get(conversationId);
  if (live) live.lastContactAt = Date.now();
}

export async function closeStaleObserverTurns(
  now = Date.now(),
): Promise<number> {
  let closed = 0;
  for (const live of conversations.values()) {
    if (live.turnStartedAt === null) continue;
    if (now - (live.lastContactAt ?? live.restoredWithoutContactAt ?? live.turnStartedAt) < OBSERVER_SILENCE_MS) continue;
    if (
      runningToolCalls(
        live.conversationId,
        (conversationId, arrivedAt) =>
          mayOwnUnattributedCall(conversationId, arrivedAt),
      ) > 0
    )
      continue;
    const turnId = live.turnId;
    try {
      await appendEvent(live.sessionId, {
        time: now,
        source: "app",
        kind: "turn_end",
        conversationId: live.conversationId,
        ...(turnId ? { turnId } : {}),
        outcome: "observer_lost",
        detail:
          "no page observer has reported for this conversation in over five minutes while this turn was open; " +
          "closed by the app — whether ChatGPT actually finished is unknown",
      });
    } catch (err) {
      logWarn(
        `stale observer turn for ${live.conversationId} could not be closed: ${(err as Error).message}`,
      );
      continue;
    }
    live.turnStartedAt = null;
    live.turnId = null;
    live.observerLostAt = now;
    logInfo(
      `session ${live.sessionId}: open turn ${turnId ?? "(unnamed)"} closed as observer_lost — ` +
        "its page observer went silent mid-turn",
    );
    closed += 1;
  }
  if (closed > 0) notifyChanged();
  return closed;
}

export function rebindConversation(
  sessionId: string,
  fromConversationId: string,
  toConversationId: string,
): void {
  const previous = conversations.get(fromConversationId);
  if (previous?.sessionId === sessionId)
    conversations.delete(fromConversationId);
  conversations.set(toConversationId, {
    conversationId: toConversationId,
    sessionId,
    turnStartedAt: null,
    turnId: null,
    openTurns: new Set<string>(),
    knownTurnStarts: new Set<string>(),
    knownTurnEnds: new Set<string>(),
    pageTools: new Map(),
    lastContactAt: Date.now(),
    observerLostAt: null,
    quiescentSince: null,
  });
  lastActiveSessionId = sessionId;
  notifyChanged();
}

export function forgetSession(sessionId: string): string[] {
  const affected: string[] = [];
  for (const [conversationId, entry] of conversations) {
    if (entry.sessionId !== sessionId) continue;
    conversations.delete(conversationId);
    affected.push(conversationId);
  }
  if (unattributedSessionId === sessionId) unattributedSessionId = null;
  if (lastActiveSessionId === sessionId) lastActiveSessionId = null;
  if (affected.length > 0) {
    logInfo(
      `session ${sessionId} deleted while live; ${affected.length} conversation(s) will start a new session`,
    );
  }
  return affected;
}

export async function sessionTokens(sessionId: string): Promise<number> {
  const summary = await getSession(sessionId);
  return summary?.estimatedTokens ?? 0;
}

export function estimate(text: string): number {
  return estimateTokens(text);
}

export function markSessionActive(sessionId: string): void {
  lastActiveSessionId = sessionId;
}

export type { SessionSummary, SessionEvent };
