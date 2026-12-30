import { noteUsageLimitSignal, sendBlockedUntil } from "./chatgpt-limits.js";
import {
  chatGPTBackendRequestHistory,
  chatGPTBackendRequestResult,
  parseChatGPTBackendRequest,
  startChatGPTBackendRequest,
} from "./chatgpt-backend.js";
import {
  scheduledStarted,
  startScheduled,
  stopScheduled,
} from "./scheduled/engine.js";
import { scheduledRoute } from "./scheduled/routes.js";
import { listRuns, noteIsolationTransition } from "./scheduled/runs.js";
import {
  IsolationError,
  appendWorkstreamIsolationEvidence,
  assertWorkspaceIsolationExclusive,
  beginIsolationTransition,
  createIsolationRecord,
  isolatedRoot,
  materializeIsolation,
  probeBwrap,
  resolveIsolatedPath,
  transitionIsolation,
  validateIsolationSpec,
  type IsolatedWorkspaceRecord,
  type IsolationSpec,
} from "./isolation.js";
import { chatClaim, conversationFacts } from "./scheduled/reader.js";
import { drivenRoute } from "./driven/routes.js";
import { startDriver, stopDriver } from "./driven/driver.js";
import {
  scheduledTabTargets,
  setBridgeTabsInUse,
  tryInProgress,
} from "./scheduled/tabs.js";
import {
  schemaState,
  workstreamSendsHeldBySchema,
} from "./connector-schema.js";
import { provisionalRoute } from "./workstreams.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  bindCommandConversationKey,
  bindObservedConversationKey,
  persistConversationKeys,
  restoreConversationKeys,
} from "./session/conversation-key.js";
import {
  acknowledgeWorkstreamArchiveCleanup,
  autoAdvancingWorkstreamForCommand,
  bindWorkstreamConversation,
  claimedWorkstreamOf,
  bindWorkstreamReplacement,
  completeWorkstreamReplacementReceipt,
  blockWorkstreamAction,
  configureWorkstream,
  currentWorkstreamAction,
  finishWorkstreamArchive,
  invalidateWorkstreamConversation,
  nextWorkstreamActions,
  managedWorkstreamForConversation,
  pauseWorkstream,
  pendingWorkstreamArchives,
  prepareArchivedWorkstreamRecovery,
  queueFailedBootstrapArchive,
  promoteWorkstreamConversation,
  recordWorkstreamCommand,
  recoverWorkstreamNow,
  releaseFailedWorkstreamDelivery,
  noteWorkstreamRecoveryDelivered,
  observeWorkstreamTerminalError,
  releaseFailedWorkstreamReplacementBind,
  releaseUnredeemedBlockedBootstrap,
  reopenUnsentWorkstreamReplacement,
  replaceWorkstream,
  retireWorkstream,
  reserveWorkstream,
  restoreWorkstreams,
  retryFailedWorkstreamReplacementDelivery,
  resumeWorkstream,
  scheduleWorkstreamAfterTurn,
  observeWorkstreamTurnStart,
  reconcileWorkstreamRequests,
  setWorkstreamRole,
  setWorkstreamMaxWorkers,
  workstreamMaxWorkersSchema,
  workstreamClaimTokenSuffix,
  workstreamExecutionReference,
  updateWorkstreamIsolation,
  workstreamRoleSchema,
  setWorkstreamAutoAdvance,
  terminalizeUnboundWorkstreamClaimant,
  RECOVERY_BACKOFF_MS,
  ORCHESTRATOR_WORKSTREAM_ID,
  WORKSTREAM_LEASE_MS,
  workstreamIdSchema,
  WORKSTREAM_CLAIM_LINE,
  workstreamPrompt,
  workstreamStatus,
  type Workstream,
  type WorkstreamBinding,
} from "./workstreams.js";
import { inheritedExecutionRecord } from "./workstream-inheritance.js";
import { truncateMiddleChars } from "./codex/truncate.js";
import {
  drivenWorkstreams,
  sameChatConversation,
  sameChatWorkstreams,
} from "./scheduled/tasks.js";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { BridgeStatus } from "../shared/types.js";
import type { SessionOrigin } from "../shared/session.js";
import { effectiveCapabilities, getConfig, updateConfig } from "./config.js";
import { resolvePath } from "./sandbox.js";
import { workstreamRulesRead } from "./rules-gate.js";
import { getSecret, secureStorageStatus, setSecret } from "./secrets.js";
import {
  ackGoalDraft,
  draftOpeningMessage,
  goalKeyPresent,
  goalObjectiveFor,
  goalViewFor,
  retireGoalDrafts,
  retireGoalDraftsFor,
  setGoalObjectiveNow,
  startGoalDraft,
} from "./goal.js";
import { logInfo, logWarn } from "./logger.js";
import {
  closeConversation,
  closeStaleObserverTurns,
  conversationTurnState,
  liveConversations,
  mayOwnUnattributedCall,
  noteChatOrigin,
  noteConversationContact,
  recordAgentMessage,
  recordChatObservations,
  restoreRecordedConversation,
  type ChatObservation,
  type PageCallEvidence,
} from "./session/recorder.js";
import {
  autoCompactionReady,
  claimAutoCompaction,
  findSessionByConversation,
  getSession,
  readRecentEvents,
  sessionDurableModifiedAt,
} from "./session/store.js";
import {
  cancelOverlongTerminalCalls,
  inFlightCallCensus,
  inFlightCallsForWorkstream,
  inFlightMcpRequests,
  runningToolCalls,
  runningToolCallsForWorkstream,
  settlingToolCalls,
  type InFlightCall,
} from "./mcp/call-context.js";
import { nativeHandoffPrompt } from "./session/handoff-prompt.js";
import { briefShortfall, resumeBootstrapText } from "./session/handoff.js";
import {
  PRIME_ID,
  agentForConversation,
  agentInfoForOwnedConversation,
  agentForOwnedConversation,
  bindConversation,
  workerAwaitsChat,
  claimWorkerRevival,
  runIsActive,
  activeRunIds,
  runIdForConversation,
  swarmStateForRun,
  failAgent,
  failWorkerRevival,
  finishWorkerConversation,
  noteWorkerRevived,
  onReviveRequest,
  onSpawnRequest,
  onSwarmEnd,
  pendingWorkerRevivals,
  pendingWorkerSpawns,
  primeConversationGone,
  requestWorkerRevivals,
  rollbackWorkerRevivalClaim,
  releaseQuiescentRun,
  retiredWorkerForConversation,
  sleepSilentDetachedWorkers,
  sleepWorker,
  stageQueuedWorkerRevivals,
  swarmTransferActive,
  noteAgentAlive,
  noteAgentContextTokens,
  persistCriticalSwarmNow,
  stageWorkerConversationFinish,
  workerConversationGone,
  workerRevivalDeliveredSince,
  liveAgentConversations,
  workerOwnsWorkstream,
  workerStateForWorkstream,
  promoteWorkerConversation,
  failUnroutableSleepingWorkers,
  expireSleepingWorkers,
  type WorkerRevival,
} from "./agents.js";
import {
  abortContinuation,
  abortContinuationNow,
  armContinuationNow,
  attachSummary,
  claimContinuationNow,
  commitContinuationResult,
  continuationByToken,
  continuationForSession,
  openContinuationNow,
  repairPrimeFromResumeShadow,
} from "./session/continuation.js";
import { noteResumeOpening } from "./session/resume-gate.js";
import {
  keepConversationAwake,
  notePushTyped,
  sendRefusalFor,
  sleepWakeStatus,
} from "./session/sleep-wake.js";
import {
  noteAppOriginatedSend,
  rebindAppOriginatedSend,
  sendOriginStatus,
  setAppSendInFlightProvider,
} from "./session/send-origin.js";
import {
  durableRoot,
  readDurable,
  writeDurableNow,
  writeDurableSoon,
} from "./durable.js";
import { APP_VERSION, BRIDGE_PROTOCOL } from "./version.js";
import { requestCorrelation } from "./session/correlation.js";
import { MAX_GOAL_OBJECTIVE_CHARS } from "../shared/goal.js";

function mayOwnUnattributedWorkstreamCall(
  conversationId: string,
  arrivedAt: number,
  workstreamId?: string | null,
): boolean {
  if (workstreamId) {
    const target = workstreamStatus().find(
      (row) => row.conversationId === conversationId && row.phase !== "paused",
    );
    if (target && target.id !== workstreamId) return false;
    const claimed = claimedWorkstreamOf(conversationId);
    if (!target && claimed && claimed !== workstreamId) return false;
  }
  return mayOwnUnattributedCall(conversationId, arrivedAt);
}

function pendingToolsFor(conversationId: string | null): number {
  return runningToolCalls(conversationId, mayOwnUnattributedWorkstreamCall);
}

function settlingToolsFor(conversationId: string | null): number {
  return settlingToolCalls(conversationId, mayOwnUnattributedWorkstreamCall);
}

function inFlightCallsFor(
  conversationId: string | null,
  limit = 20,
): InFlightCall[] {
  return inFlightCallCensus(
    conversationId,
    limit,
    mayOwnUnattributedWorkstreamCall,
  );
}

interface ToolClock {
  workstream: { id: string; phase: Workstream["phase"] } | null;
  running: { tool: string; startedAt: number }[];
  lastCall: { tool: string; endedAt: number } | null;
}

async function newestFinishedCall(
  sessionId: string,
): Promise<ToolClock["lastCall"]> {
  const [event] = await readRecentEvents(sessionId, 1, {
    kinds: ["tool_call"],
  });
  if (event?.kind !== "tool_call") return null;
  return { tool: event.call.tool, endedAt: event.time + event.call.durationMs };
}

async function toolClockFor(
  conversationId: string,
  sessionId: string,
): Promise<ToolClock> {
  const row = workstreamStatus().find(
    (candidate) => candidate.conversationId === conversationId,
  );
  const now = Date.now();
  const calls = [
    ...(row ? inFlightCallsForWorkstream(row.id) : []),
    ...inFlightCallsFor(conversationId).filter(
      (call) => call.attribution === "exact" && call.workstreamId !== row?.id,
    ),
  ];
  const finished = await Promise.all(
    [...new Set([sessionId, row?.sessionId ?? sessionId])].map(
      newestFinishedCall,
    ),
  );
  const lastCall = finished.reduce<ToolClock["lastCall"]>(
    (newest, call) =>
      call && (!newest || call.endedAt > newest.endedAt) ? call : newest,
    null,
  );
  return {
    workstream: row ? { id: row.id, phase: row.phase } : null,
    running: calls.map((call) => ({
      tool: call.tool,
      startedAt: now - call.ageMs,
    })),
    lastCall,
  };
}

async function bindWorkstreamFrontend(
  commandId: string,
  conversationId: string,
): Promise<void> {
  await bindWorkstreamReplacement(
    commandId,
    currentBrowserRoute(conversationId),
  );
}

const pendingChatClaims = new Map<string, Promise<void>>();

async function reconcileChatClaim(conversation: string): Promise<void> {
  const row = workstreamStatus().find(
    (candidate) =>
      candidate.conversationId === conversation &&
      !candidate.currentClaimant &&
      !candidate.claimReleased &&
      candidate.phase === "active" &&
      candidate.sessionId,
  );
  if (!row) return;
  const pending = pendingChatClaims.get(row.lock);
  if (pending) return pending;
  const read = chatClaim(conversation, row.lock)
    .then(async (result) => {
      if (result.ok && result.value)
        await bindWorkstreamConversation(row.lock, conversation, "chat");
    })
    .finally(() => pendingChatClaims.delete(row.lock));
  pendingChatClaims.set(row.lock, read);
  return read;
}

const browserRoutePromotions = new Map<string, string>();
const browserRoutePromotionAt = new Map<string, number>();
const ROUTE_PROMOTIONS_STATE = "browser-route-promotions";
function noteBrowserRoutePromotion(from: string, to: string): void {
  browserRoutePromotionAt.set(from, Date.now());
  if (browserRoutePromotions.get(from) === to) return;
  browserRoutePromotions.delete(from);
  browserRoutePromotions.set(from, to);
  while (browserRoutePromotions.size > 512)
    browserRoutePromotions.delete(browserRoutePromotions.keys().next().value!);
  writeDurableSoon(ROUTE_PROMOTIONS_STATE, {
    version: 1,
    promotions: [...browserRoutePromotions.entries()],
  });
}
async function restoreBrowserRoutePromotions(): Promise<void> {
  const saved = await readDurable<{ version?: number; promotions?: unknown }>(
    ROUTE_PROMOTIONS_STATE,
  );
  if (!saved || saved.version !== 1 || !Array.isArray(saved.promotions)) return;
  browserRoutePromotions.clear();
  for (const entry of saved.promotions as unknown[]) {
    if (!Array.isArray(entry)) continue;
    const from = conversationId(entry[0]);
    const to = conversationId(entry[1]);
    if (from && to && from !== to) browserRoutePromotions.set(from, to);
  }
}
function forgetEarlierBrowserRoutePromotion(
  route: string,
  since: number,
): boolean {
  if (
    !/^(?:WEB|local-chatgpt):/i.test(route) ||
    !browserRoutePromotions.has(route)
  )
    return false;
  if ((browserRoutePromotionAt.get(route) ?? 0) >= since) return false;
  browserRoutePromotions.delete(route);
  browserRoutePromotionAt.delete(route);
  writeDurableSoon(ROUTE_PROMOTIONS_STATE, {
    version: 1,
    promotions: [...browserRoutePromotions.entries()],
  });
  return true;
}

function opensFreshChat(spec: CommandSpec): boolean {
  if (spec.type === "worker" || spec.type === "resume") return true;
  return spec.type === "send" && spec.conversationId === null;
}

function currentBrowserRoute(conversationId: string): string {
  let current = conversationId;
  for (let hop = 0; hop < 8; hop++) {
    const next = browserRoutePromotions.get(current);
    if (!next || next === current) break;
    if (provisionalRoute(current)) {
      const rebound = workstreamStatus().find(
        (row) =>
          row.conversationId === current &&
          row.retiredConversations.includes(next),
      );
      if (rebound) {
        browserRoutePromotions.delete(current);
        browserRoutePromotionAt.delete(current);
        writeDurableSoon(ROUTE_PROMOTIONS_STATE, {
          version: 1,
          promotions: [...browserRoutePromotions.entries()],
        });
        logWarn(
          `bridge: discarded stale promotion of reused frontend ${current} to retired chat ${next} for ${rebound.id}`,
        );
        break;
      }
    }
    current = next;
  }
  return current;
}

export const DEFAULT_PORTS = [8765, 8766, 8767, 8768, 8769];
const PORTS = ((): number[] => {
  const raw = process.env.CLF_BRIDGE_PORTS;
  if (!raw) return DEFAULT_PORTS;
  const parsed = raw
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 65535);
  return parsed.length > 0 ? parsed : DEFAULT_PORTS;
})();
const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const STALE_SWARM_MS = 2 * 60_000;
const ABANDONED_TURN_MS = 2 * 60_000;
const STALE_SWARM_SWEEP_MS = 30_000;
let observationWritesInFlight = 0;
const RATE_LIMIT = 900;

const COMMAND_DEADLINE_MS = 90_000;
const BROWSER_VERIFICATION_PAGE =
  'The automation browser showed "Just a moment..." while this command was waiting for ChatGPT.';
const PAGE_REPORTING_MS = 60_000;

function pageReporting(conversationId: string, now: number): boolean {
  const state = conversationTurnState(conversationId);
  return (
    state.observerLostAt === null &&
    state.lastContactAt !== null &&
    now - state.lastContactAt < PAGE_REPORTING_MS
  );
}
const WORKSTREAM_COMMAND_DEADLINE_MS = 60_000;
const WORKSTREAM_SENT_IDENTITY_DEADLINE_MS = 60_000;
const SENT_WAITING_FOR_CONVERSATION = "sent_waiting_for_conversation";
function commandAckDeadlineMs(spec: CommandSpec): number {
  return spec.type === "send" &&
    /^(advance|revive|replace)-wl_/.test(spec.nonce)
    ? WORKSTREAM_COMMAND_DEADLINE_MS
    : COMMAND_DEADLINE_MS;
}
const COMMAND_TTL_MS = 30 * 60_000;
const MAX_DELIVERY_ERROR_CHARS = 300;
function deliveryErrorText(reason: string): string {
  if (reason.length <= MAX_DELIVERY_ERROR_CHARS) return reason;
  return truncateMiddleChars(reason, MAX_DELIVERY_ERROR_CHARS - 32);
}
const REVIVAL_WAIT_CEILING_MS = 2 * 60 * 60_000;
const MAX_COMMANDS = 20;
const MAX_SEND_CHARS = 4_000;
const SEND_VERIFY_HORIZON_MS = 90_000;
const MIN_SEND_VERIFY_HORIZON_MS = 5_000;
const MAX_SEND_VERIFY_HORIZON_MS = 10 * 60_000;
const LOCAL_TOKEN_FILE = "local-token";
const MAX_COMMAND_RECEIPTS = 64;
const COMMANDS_STATE = "bridge-commands";
const BROWSER_DISCONNECTED = "!browser-disconnected";

const BROWSER_PRESENT_MS = 60_000;

const MAX_BRIEF_CHARS = 256_000;

function boundBrief(text: string): string {
  if (text.length <= MAX_BRIEF_CHARS) return text;
  const marker =
    "\n\n[… the middle of this brief was longer than the app carries across and was left out …]\n\n";
  const room = MAX_BRIEF_CHARS - marker.length;
  const headRoom = Math.floor(room * 0.4);
  const head = text.slice(0, headRoom);
  const tail = text.slice(text.length - (room - headRoom));
  const headBreak = head.lastIndexOf("\n");
  const tailBreak = tail.indexOf("\n");
  return (
    (headBreak > headRoom - 400 ? head.slice(0, headBreak) : head) +
    marker +
    (tailBreak >= 0 && tailBreak < 400 ? tail.slice(tailBreak + 1) : tail)
  );
}

type CommandSpec =
  | {
      type: "worker";
      agent: string;
      task: string;
      runId: string;
      workstreamId: string;
    }
  | { type: "revive"; agent: string; conversationId: string; runId: string }
  | { type: "resume"; sessionId: string; token: string }
  | {
      type: "send";
      conversationId: string | null;
      text: string;
      nonce: string;
      stopFirst: boolean;
      reloadFirst: boolean;
      requiredThinkingEffort?: "Extra High";
    };

interface Command {
  id: string;
  spec: CommandSpec;
  createdAt: number;
  claimedAt: number | null;
  timer: NodeJS.Timeout | null;
  lastError: string | null;
  owner: string | null;
}

type CommandPhase = "queued" | "leased";
type CommandReceiptOutcome = "committed" | "terminal-failure";

interface CommandReceipt {
  id: string;
  client: string | null;
  conversationId: string | null;
  outcome: CommandReceiptOutcome;
  messageId?: string;
  preSubmissionFailure?: true;
  committed: boolean;
  error: string | null;
  completedAt: number;
}

interface DurableCommandRecord {
  id: string;
  spec: CommandSpec;
  createdAt: number;
  phase: CommandPhase;
  claimedAt: number | null;
  owner: string | null;
  lastError: string | null;
}

interface DurableCommandSnapshot {
  version: 6;
  commands: DurableCommandRecord[];
  receipts: CommandReceipt[];
}

export interface BridgeCommand {
  id: string;
  workstreamActionId?: string;
  requiredThinkingEffort?: "Extra High";
  kind: "open-chat";
  type: CommandSpec["type"];
  text: string;
  agent: string | null;
  conversationId: string | null;
  composerWaitMs?: number;
}

let server: http.Server | null = null;
let port: number | null = null;
let lastSeenAt: number | null = null;
let browserPresenceTimer: NodeJS.Timeout | null = null;
let commands: Command[] = [];
let commandReceipts: CommandReceipt[] = [];
const commandRetirementsAwaitingBroker = new Map<string, Command>();
const commandLeaseWrites = new Map<string, Promise<boolean>>();
const commandRedeems = new Map<string, Promise<void>>();
let requestWindow = { start: Date.now(), count: 0 };
const listeners = new Set<() => void>();
let extensionVersion: string | null = null;
let versionWarned = false;

export function onBridgeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  for (const listener of listeners) listener();
}

export async function bridgeStatus(): Promise<BridgeStatus> {
  const stored = await getSecret("bridgeToken");
  return {
    running: server !== null,
    port,
    paired: stored !== null && stored !== BROWSER_DISCONNECTED,
    present: browserPresent(),
    lastSeenAt,
  };
}

export function browserPresent(): boolean {
  return (
    server !== null &&
    lastSeenAt !== null &&
    Date.now() - lastSeenAt < BROWSER_PRESENT_MS
  );
}

function noteBrowserSeen(): boolean {
  const wasPresent = browserPresent();
  lastSeenAt = Date.now();
  if (browserPresenceTimer) clearTimeout(browserPresenceTimer);
  browserPresenceTimer = setTimeout(() => {
    browserPresenceTimer = null;
    if (!browserPresent()) changed();
  }, BROWSER_PRESENT_MS + 1);
  browserPresenceTimer.unref?.();
  return !wasPresent;
}

export async function unpair(): Promise<void> {
  await setSecret("bridgeToken", BROWSER_DISCONNECTED);
  logInfo("bridge: browser disconnected");
  changed();
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  origin: string | null,
): void {
  const payload = JSON.stringify(body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload)),
    "cache-control": "no-store",
  };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "authorization, content-type";
    headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(payload);
}

function originOf(req: http.IncomingMessage): {
  ok: boolean;
  origin: string | null;
} {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || origin === "")
    return { ok: true, origin: null };
  if (origin.startsWith("chrome-extension://")) return { ok: true, origin };
  return { ok: false, origin: null };
}

async function readLocalToken(): Promise<string | null> {
  const root = durableRoot();
  if (!root) return null;
  try {
    const raw = await fs.readFile(path.join(root, LOCAL_TOKEN_FILE), "utf8");
    const token = raw.trim();
    return token === "" ? null : token;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code && code !== "ENOENT")
      logWarn(
        `bridge: could not read the local send token — ${(err as Error).message}`,
      );
    return null;
  }
}

async function ensureLocalToken(): Promise<void> {
  const root = durableRoot();
  if (!root || (await readLocalToken()) !== null) return;
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, LOCAL_TOKEN_FILE),
      `${randomBytes(32).toString("base64url")}\n`,
      {
        encoding: "utf8",
        mode: 0o600,
      },
    );
    logInfo("bridge: wrote a token for local senders");
  } catch (err) {
    logWarn(
      `bridge: could not write the local send token — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function localSenderAuthorised(
  req: http.IncomingMessage,
): Promise<boolean> {
  const expected = await readLocalToken();
  if (!expected) return false;
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  return safeEqual(header.slice(7), expected);
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function extensionProtocol(req: http.IncomingMessage): number | null {
  const value = Number(req.headers["x-extension-protocol"] ?? NaN);
  return Number.isSafeInteger(value) ? value : null;
}

function protocolCompatible(req: http.IncomingMessage): boolean {
  return extensionProtocol(req) === BRIDGE_PROTOCOL;
}

function noteExtensionVersion(req: http.IncomingMessage): void {
  const version = req.headers["x-extension-version"];
  const protocol = extensionProtocol(req);
  if (typeof version === "string" && version !== extensionVersion) {
    extensionVersion = version.slice(0, 32);
    logInfo(`bridge: browser extension ${extensionVersion} connected`);
  }
  if (!versionWarned && protocol !== null && protocol !== BRIDGE_PROTOCOL) {
    versionWarned = true;
    logWarn(
      `bridge: the browser extension speaks protocol ${protocol} but this app speaks ${BRIDGE_PROTOCOL}. ` +
        `Reload the extension from the folder shipped with app ${APP_VERSION}.`,
    );
  }
}

async function authorised(req: http.IncomingMessage): Promise<boolean> {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const token = await getSecret("bridgeToken");
  if (!token || token === BROWSER_DISCONNECTED) return false;
  return safeEqual(header.slice(7), token);
}

async function browserDisconnected(): Promise<boolean> {
  return (await getSecret("bridgeToken")) === BROWSER_DISCONNECTED;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let overflowed = false;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (overflowed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        overflowed = true;
        chunks.length = 0;
        reject(new Error("body_too_large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function tooLarge(res: http.ServerResponse, origin: string | null): void {
  json(res, 413, { error: "body_too_large" }, origin);
}

function rateLimited(): boolean {
  const now = Date.now();
  if (now - requestWindow.start > 60_000)
    requestWindow = { start: now, count: 0 };
  requestWindow.count += 1;
  return requestWindow.count > RATE_LIMIT;
}

const OBSERVATION_KINDS = new Set([
  "conversation_title",
  "user_message",
  "assistant_message",
  "page_tool",
  "turn_start",
  "turn_end",
  "chat_error",
  "tool_evidence",
  "workstream_claim",
]);
const OUTCOMES = new Set([
  "completed",
  "failed",
  "stopped",
  "interrupted",
  "stalled",
  "unknown",
]);
const MAX_OBSERVATIONS = 200;
const MAX_CALL_EVIDENCE = 200;
const TOOL_NAME = /^[a-z0-9_.-]{1,64}$/i;

function parseCallEvidence(
  input: unknown,
  untooled = false,
): PageCallEvidence[] {
  if (!Array.isArray(input)) return [];
  const out: PageCallEvidence[] = [];
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const raw of input.slice(0, MAX_CALL_EVIDENCE)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const tool =
      typeof item["tool"] === "string" && TOOL_NAME.test(item["tool"])
        ? item["tool"]
        : "";
    const messageId =
      typeof item["messageId"] === "string"
        ? item["messageId"].slice(0, 120)
        : "";
    const bare = untooled && typeof item["requestId"] === "string";
    if ((!tool && !bare) || !messageId) continue;
    if (seen.has(messageId)) {
      duplicated.add(messageId);
      continue;
    }
    seen.add(messageId);
    out.push({
      messageId,
      tool,
      order:
        typeof item["order"] === "number" && Number.isFinite(item["order"])
          ? Math.max(0, Math.min(MAX_CALL_EVIDENCE, Math.floor(item["order"])))
          : out.length,
      answered: item["answered"] === true,
      requestId:
        typeof item["requestId"] === "string" &&
        /^[a-z0-9_-]{1,100}$/i.test(item["requestId"])
          ? item["requestId"]
          : null,
      createTime:
        typeof item["createTime"] === "number" &&
        Number.isFinite(item["createTime"])
          ? item["createTime"]
          : null,
    });
  }
  return out.filter((call) => !duplicated.has(call.messageId));
}

function parseObservations(input: unknown): ChatObservation[] {
  if (!Array.isArray(input)) return [];
  const now = Date.now();
  const earliestChatGpt = Date.UTC(2022, 10, 30);
  const out: ChatObservation[] = [];
  for (const raw of input.slice(0, MAX_OBSERVATIONS)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const kind = typeof item["kind"] === "string" ? item["kind"] : "";
    if (!OBSERVATION_KINDS.has(kind)) continue;
    const time =
      typeof item["time"] === "number" && Number.isFinite(item["time"])
        ? item["time"]
        : now;
    const observation: ChatObservation = {
      kind: kind as ChatObservation["kind"],
      time: time > now + 60_000 || time < earliestChatGpt ? now : time,
    };
    if (item["authoredTime"] === true) observation.authoredTime = true;
    if (typeof item["text"] === "string")
      observation.text = item["text"].slice(0, 256_000);
    if (typeof item["messageId"] === "string")
      observation.messageId = item["messageId"].slice(0, 100);
    if (typeof item["turnId"] === "string")
      observation.turnId = item["turnId"].slice(0, 100);
    if (typeof item["renderedHtml"] === "string")
      observation.renderedHtml = item["renderedHtml"].slice(0, 120_000);
    if (item["state"] === "streaming" || item["state"] === "final")
      observation.state = item["state"];
    if (typeof item["fiberConversationId"] === "string") {
      const fiberId = conversationId(item["fiberConversationId"]);
      if (fiberId) observation.fiberConversationId = fiberId;
    }
    if (item["final"] === true) observation.final = true;
    if (typeof item["outcome"] === "string" && OUTCOMES.has(item["outcome"])) {
      observation.outcome = item["outcome"] as ChatObservation["outcome"];
    }
    if (
      item["stopCause"] === "owner" ||
      item["stopCause"] === "controller" ||
      item["stopCause"] === "unknown"
    )
      observation.stopCause = item["stopCause"];
    if (typeof item["commandId"] === "string")
      observation.commandId = item["commandId"].slice(0, 100);
    if (typeof item["detail"] === "string")
      observation.detail = item["detail"].slice(0, 500);
    if (
      (item["kind"] === "turn_end" || item["kind"] === "chat_error") &&
      (item["errorCode"] === "conversation_too_large" ||
        item["errorCode"] === "conversation_length_exceeds_limit")
    )
      observation.errorCode = item["errorCode"];
    if (Array.isArray(item["calls"]))
      observation.calls = parseCallEvidence(item["calls"]);
    out.push(observation);
  }
  return out;
}

async function workerFinalAcrossBatches(
  sessionId: string,
  agent: string,
  observations: readonly ChatObservation[],
): Promise<string | null> {
  const touched = new Set<string>();
  for (const entry of observations) {
    if (!entry.turnId) continue;
    if (entry.kind === "turn_end") touched.add(entry.turnId);
    else if (
      entry.kind === "assistant_message" &&
      entry.final === true &&
      entry.text
    )
      touched.add(entry.turnId);
  }
  if (touched.size === 0) return null;

  const recent = await readRecentEvents(sessionId, 256, {
    kinds: ["turn_start", "turn_end", "assistant_message"],
    agent,
  });
  let best: { endSeq: number; text: string } | null = null;
  for (const turnId of touched) {
    const end = [...recent]
      .reverse()
      .find((entry) => entry.kind === "turn_end" && entry.turnId === turnId);
    if (!end) continue;
    if (
      recent.some(
        (entry) =>
          entry.kind === "turn_start" &&
          entry.turnId !== turnId &&
          entry.seq > end.seq,
      )
    )
      continue;
    const final = [...recent]
      .reverse()
      .find(
        (entry) =>
          entry.kind === "assistant_message" &&
          entry.turnId === turnId &&
          entry.final === true &&
          Boolean(entry.message.text),
      );
    if (!final || final.kind !== "assistant_message") continue;
    if (!best || end.seq > best.endSeq)
      best = { endSeq: end.seq, text: final.message.text };
  }
  return best?.text ?? null;
}

function conversationId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^(?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64}$/i.test(value)
    ? value
    : null;
}

function goalWorkerChat(id: string): boolean {
  const agent = agentForOwnedConversation(id);
  return (
    (agent !== null && agent !== PRIME_ID) ||
    retiredWorkerForConversation(id) !== null
  );
}

function goalEnabledFor(id: string): boolean {
  if (goalWorkerChat(id)) return false;
  return getConfig().goal.enabled;
}

function goalActiveFor(id: string): boolean {
  if (goalWorkerChat(id)) return false;
  return getConfig().goal.enabled || goalObjectiveFor(id) !== "";
}

function chatIsWorking(conversationId: string): boolean {
  const current = liveConversations().find(
    (entry) => entry.conversationId === conversationId,
  );
  return Boolean(current && (current.generating || current.activeTurnId));
}

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const { ok: originAllowed, origin } = originOf(req);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const route = url.pathname;

  if (req.method === "OPTIONS") {
    if (!origin) return json(res, 403, { error: "forbidden_origin" }, null);
    res.writeHead(204, {
      "access-control-allow-origin": origin,
      "access-control-allow-headers":
        "authorization, content-type, x-extension-version, x-extension-protocol",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-private-network": "true",
      "access-control-max-age": "600",
    });
    res.end();
    return;
  }

  if (!originAllowed)
    return json(res, 403, { error: "forbidden_origin" }, null);

  noteExtensionVersion(req);

  if (route === "/hello") {
    const stored = await getSecret("bridgeToken");
    return json(
      res,
      200,
      {
        app: "chat-on-steroids",
        version: APP_VERSION,
        bridge: BRIDGE_PROTOCOL,
        compatible: protocolCompatible(req),
        paired: stored !== null && stored !== BROWSER_DISCONNECTED,
        disconnected: stored === BROWSER_DISCONNECTED,
      },
      origin,
    );
  }

  if (route === "/pair" && req.method === "POST") {
    if (!protocolCompatible(req)) {
      return json(
        res,
        426,
        {
          error: "incompatible_extension",
          bridge: BRIDGE_PROTOCOL,
          version: APP_VERSION,
        },
        origin,
      );
    }
    if (rateLimited()) return json(res, 429, { error: "rate_limited" }, origin);
    let body: unknown;
    try {
      body = await readBody(req);
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const reconnect = Boolean(
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      (body as Record<string, unknown>)["reconnect"] === true,
    );
    if ((await browserDisconnected()) && !reconnect) {
      return json(res, 409, { error: "browser_disconnected" }, origin);
    }
    const storage = await secureStorageStatus();
    if (!storage.available) {
      return json(
        res,
        503,
        {
          error: "secure_storage_unavailable",
          message:
            storage.detail ?? "Secure credential storage is unavailable.",
        },
        origin,
      );
    }
    const token = randomBytes(32).toString("base64url");
    await setSecret("bridgeToken", token);
    noteBrowserSeen();
    logInfo("bridge: browser extension connected and provisioned");
    changed();
    return json(res, 200, { token }, origin);
  }

  if (route === "/recurring-tasks" || route.startsWith("/recurring-tasks/")) {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    if (!scheduledStarted())
      return json(
        res,
        503,
        { error: "Scheduled work has not started. Try again in some seconds." },
        origin,
      );
    const answer = await scheduledRoute(
      req.method ?? "GET",
      route.slice("/recurring-tasks".length),
      url.searchParams,
      () => readBody(req),
    );
    return json(res, answer.status, answer.body, origin);
  }

  if (route === "/driven-tasks" || route.startsWith("/driven-tasks/")) {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    if (!scheduledStarted())
      return json(
        res,
        503,
        { error: "The driver has not started. Try again in some seconds." },
        origin,
      );
    const answer = await drivenRoute(
      req.method ?? "GET",
      route.slice("/driven-tasks".length),
      url.searchParams,
      () => readBody(req),
    );
    return json(res, answer.status, answer.body, origin);
  }

  if (
    route === "/workstreams" ||
    route === "/workstreams/start" ||
    route === "/workstreams/cleanup-isolation" ||
    route === "/workstreams/open" ||
    route === "/workstreams/auto-advance" ||
    route === "/workstreams/pause" ||
    route === "/workstreams/retire" ||
    route === "/workstreams/resume" ||
    route === "/workstreams/recover" ||
    route === "/workstreams/cancel-overlong" ||
    route === "/workstreams/replace" ||
    route === "/workstreams/context" ||
    route === "/workstreams/max-workers" ||
    route === "/workstreams/role"
  ) {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    if (route === "/workstreams" && req.method === "GET") {
      const { roots } = getConfig();
      const paths = new Map<string, Promise<string>>();
      const directories = new Map<string, Promise<boolean>>();
      const resolveReal = (path: string) => {
        const cached = paths.get(path);
        if (cached) return cached;
        const pending = resolvePath(roots, path).then(({ real }) => real);
        paths.set(path, pending);
        return pending;
      };
      const executions = workstreamStatus();
      const current = await Promise.all(
        executions.map(async ({ ownerKey, lock, retiredKeys, claimToken: _claimToken, ...row }) => {
          let canonicalWorkspace: string | null = null;
          let workspaceError: string | null = null;
          let orientationComplete = false;
          if (row.isolation) {
            const isolation = row.isolation;
            if (isolation.state === "active" || isolation.state === "retained") {
              canonicalWorkspace = isolation.workspacePath;
              try {
                if (!(await fs.stat(isolation.workspacePath)).isDirectory())
                  throw new Error("workspace_not_directory");
                orientationComplete = await workstreamRulesRead(
                  row.id,
                  async (file) =>
                    (await resolveIsolatedPath(isolation, file)).real,
                );
              } catch (error) {
                canonicalWorkspace = null;
                workspaceError =
                  error instanceof Error
                    ? error.message
                    : "workspace_unavailable";
              }
            } else if (isolation.state === "failed") {
              workspaceError = "isolation_failed";
            }
          } else if (row.workspace) {
            try {
              canonicalWorkspace = await resolveReal(row.workspace);
              let directory = directories.get(canonicalWorkspace);
              if (!directory) {
                directory = fs
                  .stat(canonicalWorkspace)
                  .then((entry) => entry.isDirectory());
                directories.set(canonicalWorkspace, directory);
              }
              if (!(await directory)) throw new Error("workspace_not_directory");
              orientationComplete = await workstreamRulesRead(
                row.id,
                resolveReal,
              );
            } catch (error) {
              canonicalWorkspace = null;
              workspaceError =
                error instanceof Error
                  ? error.message
                  : "workspace_unavailable";
            }
          }
          return {
            ...row,
            logicalWorkstream: row.logicalWorkstream ?? row.id,
            executionReference: workstreamExecutionReference(row.id),
            activeWorkers: executions.filter(
              (peer) =>
                (peer.logicalWorkstream ?? peer.id) ===
                  (row.logicalWorkstream ?? row.id) && !peer.claimReleased,
            ).length,
            canonicalWorkspace,
            workspaceError,
            orientationComplete,
            targetId: row.provisioning?.commandId
              ? (commandTabTargets.get(row.provisioning.commandId) ?? null)
              : null,
            expiresAt: row.claimReleased
              ? null
              : row.lastActivity + WORKSTREAM_LEASE_MS,
          };
        }),
      );
      return json(
        res,
        200,
        {
          machineId:
            process.platform === "linux"
              ? await fs.readFile("/etc/machine-id", "utf8").then(
                  (value) => value.trim(),
                  () => null,
                )
              : null,
          capabilities: effectiveCapabilities(getConfig()),
          workstreams: current.filter(
            (row) => workerStateForWorkstream(row.id) === null,
          ),
          workers: current.flatMap((row) => {
            const agentState = workerStateForWorkstream(row.id);
            return agentState === null ? [] : [{ ...row, agentState }];
          }),
          connectorSchema: schemaState(),
        },
        origin,
      );
    }
    if (req.method !== "POST")
      return json(res, 405, { error: "method_not_allowed" }, origin);
    const body = (await readBody(req)) as Record<string, unknown>;
    const id = workstreamIdSchema.safeParse(body["id"]);
    if (!id.success)
      return json(res, 400, { error: "invalid_workstream_id" }, origin);
    const hasExpected =
      Object.prototype.hasOwnProperty.call(body, "expectedConversationId") ||
      Object.prototype.hasOwnProperty.call(body, "expectedLastActivity");
    if (
      hasExpected &&
      (!Object.prototype.hasOwnProperty.call(body, "expectedConversationId") ||
        !Object.prototype.hasOwnProperty.call(body, "expectedLastActivity") ||
        !(
          body["expectedConversationId"] === null ||
          (typeof body["expectedConversationId"] === "string" &&
            body["expectedConversationId"].length > 0)
        ) ||
        typeof body["expectedLastActivity"] !== "number" ||
        !Number.isSafeInteger(body["expectedLastActivity"]))
    )
      return json(
        res,
        400,
        { error: "invalid_expected_workstream_observation" },
        origin,
      );
    const expected = hasExpected
      ? {
          conversationId: body["expectedConversationId"] as string | null,
          lastActivity: body["expectedLastActivity"] as number,
        }
      : undefined;
    if (route === "/workstreams/cleanup-isolation") {
      const row = workstreamStatus().find(
        (candidate) => candidate.id === id.data,
      );
      if (!row?.isolation)
        return json(res, 404, { error: "workstream_not_found" }, origin);
      if (runningToolCallsForWorkstream(id.data) > 0)
        return json(res, 409, { error: "workstream_active" }, origin);
      if (row.isolation.state === "cleaned")
        return json(res, 200, { cleaned: true, state: "cleaned" }, origin);
      if (row.isolation.state !== "retained")
        return json(res, 409, { error: "workstream_active" }, origin);
      const record = row.isolation;
      await fs.rm(record.rootPath, { recursive: true, force: true });
      const result = transitionIsolation(
        record,
        { workstream: id.data },
        "cleaned",
        "cleanup",
        { via: "cleanup-isolation" },
      );
      await updateWorkstreamIsolation(id.data, result.record);
      const run = listRuns().find(
        (candidate) => candidate.workstream === id.data,
      );
      if (run) {
        await noteIsolationTransition(run.id, result.transition, {
          isolation: result.record,
        });
      } else {
        await appendWorkstreamIsolationEvidence(result.transition);
      }
      return json(res, 200, { cleaned: true, state: "cleaned" }, origin);
    }
    if (route === "/workstreams/open") {
      const row = workstreamStatus().find(
        (candidate) => candidate.id === id.data,
      );
      const target = conversationId(body["conversationId"]);
      if (
        !row?.workspace ||
        !target ||
        row.conversationId !== target ||
        typeof body["workspace"] !== "string"
      )
        return json(
          res,
          409,
          { error: "workstream_association_mismatch" },
          origin,
        );
      try {
        const requested = await resolvePath(
          getConfig().roots,
          body["workspace"],
        );
        const owned = await resolvePath(getConfig().roots, row.workspace);
        if (
          requested.real !== owned.real ||
          !(await fs.stat(owned.real)).isDirectory()
        )
          return json(
            res,
            409,
            { error: "workstream_workspace_mismatch" },
            origin,
          );
      } catch {
        return json(res, 403, { error: "workspace_not_approved" }, origin);
      }
      if (!openInBrowser)
        return json(res, 503, { error: "browser_driver_unavailable" }, origin);
      if (await browserDisconnected())
        return json(res, 409, { error: "browser_disconnected" }, origin);
      const targetId = await openInBrowser(
        `https://chatgpt.com/c/${encodeURIComponent(target)}`,
      );
      if (
        typeof targetId === "string" &&
        targetId &&
        row.provisioning?.commandId
      )
        commandTabTargets.set(row.provisioning.commandId, targetId);
      await reconcileChatClaim(target);
      return json(
        res,
        200,
        {
          opened: true,
          id: row.id,
          conversationId: target,
          targetId: typeof targetId === "string" ? targetId : null,
        },
        origin,
      );
    }
    if (route === "/workstreams/cancel-overlong") {
      const expectedConversation = body["conversationId"];
      const minAgeMs = body["minimumAgeMs"];
      if (
        (expectedConversation !== null &&
          (typeof expectedConversation !== "string" ||
            !expectedConversation)) ||
        typeof minAgeMs !== "number" ||
        !Number.isSafeInteger(minAgeMs) ||
        minAgeMs < 300_000
      )
        return json(
          res,
          400,
          { error: "invalid_cancellation_preconditions" },
          origin,
        );
      const row = workstreamStatus().find((entry) => entry.id === id.data);
      if (
        !row ||
        row.id === ORCHESTRATOR_WORKSTREAM_ID ||
        !row.autoAdvance ||
        row.phase === "paused" ||
        row.conversationId !== expectedConversation
      )
        return json(
          res,
          409,
          { error: "workstream_changed_or_not_eligible" },
          origin,
        );
      const result = cancelOverlongTerminalCalls(row.id, minAgeMs);
      return json(res, 200, result, origin);
    }
    if (route === "/workstreams/resume") {
      const resumed = await resumeWorkstream(id.data);
      return json(res, resumed ? 200 : 409, { resumed }, origin);
    }
    if (route === "/workstreams/pause") {
      if (id.data === ORCHESTRATOR_WORKSTREAM_ID)
        return json(res, 409, { error: "orchestrator_not_pausable" }, origin);
      const paused = await pauseWorkstream(id.data);
      await sweepWorkstreams();
      return json(res, paused ? 200 : 404, { paused }, origin);
    }
    if (route === "/workstreams/retire") {
      const retired = await retireWorkstream(id.data);
      return json(res, retired ? 200 : 409, { retired }, origin);
    }
    if (route === "/workstreams/role") {
      const role = workstreamRoleSchema.safeParse(body["role"]);
      if (!role.success)
        return json(res, 400, { error: "invalid_workstream_role" }, origin);
      const configured = await setWorkstreamRole(id.data, role.data);
      return json(
        res,
        configured ? 200 : 409,
        { configured, role: role.data },
        origin,
      );
    }
    if (route === "/workstreams/max-workers") {
      const maxWorkers = workstreamMaxWorkersSchema.safeParse(
        body["maxWorkers"],
      );
      if (!maxWorkers.success)
        return json(res, 400, { error: "invalid_max_workers" }, origin);
      const configured = await setWorkstreamMaxWorkers(
        id.data,
        maxWorkers.data,
      );
      return json(
        res,
        configured ? 200 : 409,
        { configured, maxWorkers: maxWorkers.data },
        origin,
      );
    }
    if (route === "/workstreams/context") {
      if (
        typeof body["context"] !== "string" ||
        body["context"].length > 40_000
      )
        return json(res, 400, { error: "context_required_max_40000" }, origin);
      const configured = await configureWorkstream(id.data, body["context"]);
      return json(res, configured ? 200 : 404, { configured }, origin);
    }
    if (route === "/workstreams/replace") {
      const requestId = body["requestId"];
      if (requestId !== undefined) {
        if (
          typeof requestId !== "string" ||
          !/^[A-Za-z0-9._-]{1,128}$/.test(requestId) ||
          !expected ||
          typeof body["workspace"] !== "string"
        )
          return json(
            res,
            400,
            { error: "invalid_workspace_provisioning" },
            origin,
          );
        const row = workstreamStatus().find(
          (candidate) => candidate.id === id.data,
        );
        if (!row?.workspace)
          return json(
            res,
            409,
            { error: "workstream_association_mismatch" },
            origin,
          );
        if (row.isolation) {
          if (
            (body["workspace"] !== row.workspace &&
              body["workspace"] !== row.isolation.workspacePath) ||
            row.isolation.state !== "active"
          )
            return json(
              res,
              409,
              { error: "workstream_workspace_mismatch" },
              origin,
            );
          const workspaceStat = await fs.stat(row.isolation.workspacePath).then(
            (entry) => entry,
            () => null,
          );
          if (!workspaceStat?.isDirectory())
            return json(
              res,
              409,
              { error: "workstream_workspace_mismatch" },
              origin,
            );
        } else {
          try {
            const requested = await resolvePath(
              getConfig().roots,
              body["workspace"],
            );
            const owned = await resolvePath(getConfig().roots, row.workspace);
            if (
              requested.real !== owned.real ||
              !(await fs.stat(owned.real)).isDirectory()
            )
              return json(
                res,
                409,
                { error: "workstream_workspace_mismatch" },
                origin,
              );
          } catch {
            return json(res, 403, { error: "workspace_not_approved" }, origin);
          }
        }
      }
      const replacing = await replaceWorkstream(
        id.data,
        expected,
        typeof requestId === "string" ? requestId : undefined,
      );
      await sweepWorkstreams();
      return json(
        res,
        replacing ? 202 : 409,
        {
          replacing,
          ...(requestId !== undefined
            ? {
                id: id.data,
                requestId,
                ...(!replacing ? { error: "workstream_replace_refused" } : {}),
              }
            : {}),
        },
        origin,
      );
    }
    if (route === "/workstreams/recover") {
      const reason = body["reason"];
      if (typeof reason !== "string" || !reason.trim() || reason.length > 500)
        return json(
          res,
          400,
          { error: "recovery_reason_required_max_500" },
          origin,
        );
      const verified = body["verifiedUnarchivedClaimant"];
      if (verified !== undefined && typeof verified !== "string")
        return json(
          res,
          400,
          { error: "verified_unarchived_claimant_must_be_string" },
          origin,
        );
      const recovering = await recoverWorkstreamNow(
        id.data,
        reason,
        Date.now(),
        expected,
        typeof verified === "string" ? verified : undefined,
      );
      if (recovering) await sweepWorkstreams();
      return json(res, recovering ? 202 : 409, { recovering }, origin);
    }
    if (route === "/workstreams/auto-advance") {
      if (typeof body["enabled"] !== "boolean")
        return json(res, 400, { error: "enabled_boolean_required" }, origin);
      const configured = await setWorkstreamAutoAdvance(
        id.data,
        body["enabled"],
      );
      if (configured && body["enabled"] === true) {
        const row = workstreamStatus().find(
          (candidate) => candidate.id === id.data,
        );
        if (row?.conversationId && row.phase !== "opening") {
          await keepConversationAwake(
            row.conversationId,
            "managed workstream auto-advance keeps the page observer mounted",
          );
        }
      }
      return json(
        res,
        configured ? 200 : 404,
        { configured, autoAdvance: body["enabled"] },
        origin,
      );
    }
    if (
      typeof body["context"] !== "string" ||
      body["context"].length > 40_000
    ) {
      return json(res, 400, { error: "context_required_max_40000" }, origin);
    }
    const maxWorkers =
      body["maxWorkers"] === undefined
        ? undefined
        : workstreamMaxWorkersSchema.safeParse(body["maxWorkers"]);
    if (maxWorkers && !maxWorkers.success)
      return json(res, 400, { error: "invalid_max_workers" }, origin);
    let isolationSpec: IsolationSpec | null = null;
    if (body["isolation"] !== undefined) {
      try {
        assertWorkspaceIsolationExclusive(
          body["workspace"],
          body["isolation"],
        );
        isolationSpec = await validateIsolationSpec(
          body["isolation"],
          getConfig().roots,
        );
        if (
          !getConfig().requirePreProvisionedWorkstreams &&
          !isolationSpec.allowCooperativeMode
        ) {
          throw new IsolationError(
            "strict_admission_required",
            "requirePreProvisionedWorkstreams is disabled; set isolation.allowCooperativeMode: true to run cooperatively.",
          );
        }
        await probeBwrap();
      } catch (error) {
        if (error instanceof IsolationError) {
          const status =
            error.code === "isolation_unavailable"
              ? 503
              : error.code === "strict_admission_required"
                ? 409
                : 400;
          return json(
            res,
            status,
            { error: error.code, message: error.message },
            origin,
          );
        }
        throw error;
      }
    }
    if (!openInBrowser)
      return json(res, 503, { error: "browser_driver_unavailable" }, origin);
    if (await browserDisconnected())
      return json(res, 409, { error: "browser_disconnected" }, origin);
    let isolationRecord: IsolatedWorkspaceRecord | null = null;
    if (isolationSpec) {
      const enforcement = getConfig().requirePreProvisionedWorkstreams
        ? "strict"
        : "cooperative";
      const rootPath = path.join(isolatedRoot(), id.data);
      let materialized;
      try {
        materialized = await materializeIsolation(
          isolationSpec,
          id.data,
          getConfig().roots,
          enforcement,
        );
      } catch (error) {
        if (error instanceof IsolationError) {
          const failedRecord = createIsolationRecord(
            isolationSpec,
            rootPath,
            enforcement,
          );
          const failed = transitionIsolation(
            failedRecord,
            { workstream: id.data },
            "failed",
            "materialization",
            { code: error.code, message: error.message },
          );
          await appendWorkstreamIsolationEvidence(failed.transition);
          return json(
            res,
            400,
            { error: error.code, message: error.message },
            origin,
          );
        }
        throw error;
      }
      const begin = beginIsolationTransition(
        materialized.record,
        { workstream: id.data },
        "materialization",
        {
          copy: isolationSpec.copy.length,
          roBinds: isolationSpec.roBinds.length,
        },
      );
      await appendWorkstreamIsolationEvidence(begin);
      const active = transitionIsolation(
        materialized.record,
        { workstream: id.data },
        "active",
        "materialization",
        {
          copy: isolationSpec.copy.length,
          roBinds: isolationSpec.roBinds.length,
        },
      );
      await appendWorkstreamIsolationEvidence(active.transition);
      isolationRecord = active.record;
    }
    let binding: WorkstreamBinding | undefined;
    if (
      body["workspace"] !== undefined ||
      body["requestId"] !== undefined ||
      body["conversationId"] !== undefined
    ) {
      if (
        typeof body["workspace"] !== "string" ||
        typeof body["requestId"] !== "string" ||
        !/^[A-Za-z0-9._-]{1,128}$/.test(body["requestId"]) ||
        body["autoAdvance"] !== false
      )
        return json(
          res,
          400,
          { error: "invalid_workspace_provisioning" },
          origin,
        );
      const target =
        body["conversationId"] === undefined || body["conversationId"] === null
          ? null
          : conversationId(body["conversationId"]);
      if (
        body["conversationId"] !== undefined &&
        body["conversationId"] !== null &&
        !target
      )
        return json(res, 400, { error: "bad_conversation_id" }, origin);
      const role = workstreamRoleSchema.safeParse(body["role"] ?? "worker");
      if (!role.success)
        return json(res, 400, { error: "invalid_workstream_role" }, origin);
      try {
        const resolved = await resolvePath(
          getConfig().roots,
          body["workspace"],
        );
        if (!(await fs.stat(resolved.real)).isDirectory())
          return json(res, 400, { error: "workspace_not_directory" }, origin);
        binding = {
          workspace: resolved.virtual,
          requestId: body["requestId"],
          conversationId: target,
          role: role.data,
          canonicalize: async (workspace) =>
            (await resolvePath(getConfig().roots, workspace)).real,
        };
      } catch {
        return json(res, 403, { error: "workspace_not_approved" }, origin);
      }
    }
    const commandId = randomBytes(8).toString("hex");
    const reserved = await reserveWorkstream(
      id.data,
      body["context"],
      commandId,
      body["autoAdvance"] !== false,
      Date.now(),
      {
        maxWorkers: maxWorkers?.data,
        binding,
        ...(isolationRecord
          ? { workspace: "/workspace", isolation: isolationRecord }
          : {}),
      },
    );
    if (!reserved.ok) {
      if (isolationRecord) {
        await fs.rm(isolationRecord.rootPath, { recursive: true, force: true });
        const cleanup = transitionIsolation(
          isolationRecord,
          { workstream: id.data },
          "cleaned",
          "cleanup",
          { reason: "reserve_refused", code: reserved.code },
        );
        await appendWorkstreamIsolationEvidence(cleanup.transition);
      }
      return json(res, 409, { error: reserved.code }, origin);
    }
    const command = queue(
      {
        type: "send",
        conversationId: binding?.conversationId ?? null,
        text: `${body["context"]}\n\nBefore using ordinary connector tools, call workstream with action="continue" and workstream="${workstreamExecutionReference(reserved.id)}"${workstreamClaimTokenSuffix(reserved.id)}. Use the returned workstream_id on ordinary connector calls.`,
        nonce: `open-${commandId}`,
        stopFirst: false,
        reloadFirst: false,
        requiredThinkingEffort: "Extra High",
      },
      commandId,
    );
    await configureWorkstream(reserved.id, body["context"]);
    await persistConversationKeys();
    await writeDurableNow(COMMANDS_STATE, commandSnapshot());
    void deliver();
    return json(
      res,
      202,
      {
        id: id.data,
        executionId: reserved.id,
        commandId: command.id,
        ...(binding ? { requestId: binding.requestId } : {}),
      },
      origin,
    );
  }

  if (route === "/send" && req.method === "POST") {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    if (await browserDisconnected())
      return json(res, 409, { error: "browser_disconnected" }, origin);
    const target =
      body["conversationId"] === undefined || body["conversationId"] === null
        ? null
        : conversationId(body["conversationId"]);
    if (
      body["conversationId"] !== undefined &&
      body["conversationId"] !== null &&
      !target
    ) {
      return json(res, 400, { error: "bad_conversation_id" }, origin);
    }
    if (target) {
      const refusal = sendRefusalFor(target);
      if (refusal) {
        return json(
          res,
          409,
          {
            state: "refused",
            error:
              refusal.reason === "waking"
                ? "conversation_waking"
                : "conversation_sleeping",
            reason: refusal.reason,
            conversationId: target,
            nextCheckHintMs: refusal.nextCheckHintMs,
            message:
              refusal.reason === "waking"
                ? "This conversation is being woken to record its finished turn. Poll GET /sleep/status and push again once its woke_ready event appears."
                : "This conversation is sleeping: its tab was discarded after a verified push and its turn is running server-side. The app will wake it to record the finished turn; poll GET /sleep/status for the woke_ready event before pushing again.",
          },
          origin,
        );
      }
    }
    const text = typeof body["text"] === "string" ? body["text"] : "";
    if (!text.trim()) return json(res, 400, { error: "no_text" }, origin);
    if (text.trim().length > MAX_SEND_CHARS) return tooLarge(res, origin);
    const rawMode = body["ifGenerating"];
    const ifGenerating =
      rawMode === undefined || rawMode === null ? "refuse" : rawMode;
    if (ifGenerating !== "refuse" && ifGenerating !== "stop_first") {
      return json(
        res,
        400,
        {
          error: "bad_if_generating",
          message:
            "ifGenerating must be 'refuse' (the default: never interrupt a running turn) or 'stop_first' (press Stop in that chat, then type).",
        },
        origin,
      );
    }
    const rawReload = body["reloadFirst"];
    if (
      rawReload !== undefined &&
      rawReload !== null &&
      typeof rawReload !== "boolean"
    ) {
      return json(
        res,
        400,
        {
          error: "bad_reload_first",
          message: "reloadFirst must be a boolean.",
        },
        origin,
      );
    }
    const reloadFirst = rawReload === true;
    if ((ifGenerating === "stop_first" || reloadFirst) && !target) {
      return json(
        res,
        400,
        {
          error: "needs_conversation",
          message:
            "ifGenerating:'stop_first' and reloadFirst act on the tab holding an existing chat. Name a conversationId, or drop them to open a fresh chat.",
        },
        origin,
      );
    }
    const state = target ? conversationTurnState(target) : null;
    if (
      target &&
      ifGenerating === "refuse" &&
      !reloadFirst &&
      state?.generating
    ) {
      return json(
        res,
        409,
        {
          state: "refused",
          error: "conversation_generating",
          reason: "generating",
          conversationId: target,
          activeTurnId: state.activeTurnId,
          generatingForMs: state.generatingForMs,
          noProgressForMs: state.noProgressForMs,
          message:
            "That chat is already generating. No send was queued and no browser tab was opened. Wait for the current turn to finish, or explicitly use ifGenerating:'stop_first' to interrupt it.",
        },
        origin,
      );
    }
    const command = queueSend(target, text, {
      stopFirst: ifGenerating === "stop_first",
      reloadFirst,
    });
    if (!command) return json(res, 400, { error: "no_text" }, origin);
    if (ifGenerating === "stop_first") {
      logWarn(
        state?.generating
          ? `bridge: send ${command.id} was asked to stop the running turn in ${target} first — turn ${state.activeTurnId ?? "unnamed"}, open for ${state.generatingForMs}ms, recording last changed ${state.noProgressForMs === null ? "never this run" : `${state.noProgressForMs}ms ago`}`
          : `bridge: send ${command.id} asked to stop a running turn in ${target} first, but this app has no open turn recorded there; nothing will be stopped unless the page still shows one`,
      );
    }
    if (reloadFirst) {
      logInfo(
        `bridge: send ${command.id} will reload the page holding ${target} once before typing`,
      );
    }
    const rawHorizon = body["verifyHorizonMs"];
    const horizon =
      typeof rawHorizon === "number" && Number.isFinite(rawHorizon)
        ? Math.min(
            MAX_SEND_VERIFY_HORIZON_MS,
            Math.max(MIN_SEND_VERIFY_HORIZON_MS, Math.floor(rawHorizon)),
          )
        : SEND_VERIFY_HORIZON_MS;
    sendVerifyHorizons.set(command.id, horizon);
    pruneSendVerifyHorizons();
    return json(
      res,
      200,
      {
        command,
        pendingTools: pendingToolsFor(target),
        inFlightCalls: inFlightCallsFor(target),
        verifyHorizonMs: horizon,
        ifGenerating,
        reloadFirst,
        conversation: state,
        outcome: `/send/outcome?id=${encodeURIComponent(command.id)}`,
      },
      origin,
    );
  }

  if (route === "/send/outcome" && req.method === "GET") {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    const id = url.searchParams.get("id") ?? "";
    if (!id) return json(res, 400, { error: "bad_request" }, origin);
    const receipt = receiptFor(id);
    if (receipt) {
      if (receipt.committed && receipt.conversationId) {
        const conversation = currentBrowserRoute(receipt.conversationId);
        const horizon = sendVerifyHorizon(id);
        const turnStartTs = await turnStartAfter(
          conversation,
          receipt.completedAt,
        );
        if (turnStartTs !== null) {
          return json(
            res,
            200,
            {
              state: "sent_verified",
              commandId: id,
              conversationId: conversation,
              typedAt: receipt.completedAt,
              turnStartTs,
              message: "Delivered: the recording shows the turn starting.",
            },
            origin,
          );
        }
        const waitedMs = Date.now() - receipt.completedAt;
        if (waitedMs < horizon) {
          return json(
            res,
            200,
            {
              state: "typed",
              commandId: id,
              conversationId: conversation,
              typedAt: receipt.completedAt,
              waitedMs,
              horizonMs: horizon,
              message:
                "The page typed and ChatGPT accepted the message; waiting for the recording to show the turn starting.",
            },
            origin,
          );
        }
        return json(
          res,
          200,
          {
            state: "typed_unverified",
            commandId: id,
            conversationId: conversation,
            typedAt: receipt.completedAt,
            waitedMs,
            horizonMs: horizon,
            message:
              "The page reported the text typed and accepted, but no turn_start reached the recording within the horizon. Treat this as NOT delivered: check the tab for a wedged draft or a frozen page, then retry.",
          },
          origin,
        );
      }
      const reason = receipt.error ?? "the command failed without a reason";
      const classified = classifySendFailure(reason);
      return json(
        res,
        200,
        {
          state: classified.state,
          commandId: id,
          conversationId: receipt.conversationId,
          reason,
          message: classified.hint,
        },
        origin,
      );
    }
    const pending = commands.find((command) => command.id === id) ?? null;
    if (pending) {
      const conversation =
        pending.spec.type === "send" || pending.spec.type === "revive"
          ? pending.spec.conversationId
          : null;
      const inFlight = pendingToolsFor(conversation);
      return json(
        res,
        200,
        {
          state: pending.claimedAt === null ? "queued" : "delivering",
          commandId: id,
          conversationId: conversation,
          pendingTools: inFlight,
          inFlightCalls: inFlightCallsFor(conversation),
          ...(pending.spec.type === "send"
            ? {
                ifGenerating: pending.spec.stopFirst ? "stop_first" : "refuse",
                reloadFirst: pending.spec.reloadFirst,
                reloadHandedToPage: pending.spec.reloadFirst
                  ? reloadAdvertised.has(id)
                  : false,
              }
            : {}),
          ...(conversation
            ? { conversation: conversationTurnState(conversation) }
            : {}),
          message:
            inFlight > 0
              ? `${inFlight} local tool call(s) are in flight; the page refuses to type while any are running, and an unattributed call counts against every chat. The send waits — poll again once they settle.`
              : "The browser has not acknowledged this command yet; poll again.",
        },
        origin,
      );
    }
    return json(
      res,
      200,
      {
        state: "unknown_command",
        commandId: id,
        message:
          "No queued command or receipt carries this id. Receipts live 30 minutes; past that, or for an id from a previous run, re-send instead of polling.",
      },
      origin,
    );
  }

  if (route === "/conversation/status" && req.method === "GET") {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    const asked = url.searchParams.get("conversationId") ?? "";
    const id = conversationId(asked);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    const state = conversationTurnState(id);
    return json(
      res,
      200,
      {
        ...state,
        pendingTools: pendingToolsFor(id),
        inFlightCalls: inFlightCallsFor(id),
        sleeping: sendRefusalFor(id),
      },
      origin,
    );
  }

  if (route === "/sleep/status" && req.method === "GET") {
    if (!(await localSenderAuthorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    return json(
      res,
      200,
      {
        ...sleepWakeStatus(),
        sendOrigin: sendOriginStatus(),
        inFlightCalls: inFlightCallsFor(null, 50),
      },
      origin,
    );
  }

  const localBackend =
    route === "/chatgpt-backend/request" && (await localSenderAuthorised(req));
  if (!localBackend) {
    if (await browserDisconnected())
      return json(res, 401, { error: "browser_disconnected" }, origin);
    if (!(await authorised(req)))
      return json(res, 401, { error: "unauthorised" }, origin);
    if (!protocolCompatible(req)) {
      return json(
        res,
        426,
        {
          error: "incompatible_extension",
          bridge: BRIDGE_PROTOCOL,
          version: APP_VERSION,
        },
        origin,
      );
    }
    if (rateLimited()) return json(res, 429, { error: "rate_limited" }, origin);
    if (noteBrowserSeen()) changed();
  }

  if (route === "/sidebar/metrics" && req.method === "POST") {
    let request: unknown;
    try {
      request = await readBody(req);
    } catch (error) {
      return (error as Error).message === "body_too_large"
        ? tooLarge(res, origin)
        : json(res, 400, { error: "bad_request" }, origin);
    }
    const values =
      request && typeof request === "object" && !Array.isArray(request)
        ? (request as Record<string, unknown>)["conversationIds"]
        : null;
    if (
      !Array.isArray(values) ||
      values.length > 10 ||
      values.length === 0 ||
      values.some(
        (value) => typeof value !== "string" || conversationId(value) !== value,
      ) ||
      new Set(values).size !== values.length
    )
      return json(res, 400, { error: "bad_conversation_ids" }, origin);
    const metrics = await Promise.all(
      values.map(async (id: string) => {
        const session = await findSessionByConversation(id, {
          requireUnique: true,
        });
        const live = conversationTurnState(id);
        return {
          id,
          recorded: session !== null,
          contextTokens: session?.contextTokens ?? null,
          userMessages: session?.userMessages ?? null,
          toolCalls: session?.toolCalls ?? null,
          lastTurnOutcome: session?.lastTurnOutcome ?? null,
          updatedAt: session?.updatedAt ?? null,
          generating: live.known ? live.generating : null,
          lastStoredAt: live.lastStoredAt,
          lastStoredKind: live.lastStoredKind,
          inFlightCalls: inFlightCallsFor(id).length,
        };
      }),
    );
    return json(res, 200, { rows: metrics }, origin);
  }

  if (route === "/workstreams/archive" && req.method === "GET") {
    await sweepWorkstreams();
    return json(
      res,
      200,
      {
        actions: workstreamStatus()
          .filter(
            (row) =>
              getConfig().autoContinue &&
              row.phase === "archiving" &&
              row.conversationId &&
              runningToolCallsForWorkstream(row.id) === 0,
          )
          .map((row) => ({
            id: row.id,
            actionId: row.actionId,
            conversationId: row.conversationId,
          })),
      },
      origin,
    );
  }

  if (route === "/chatgpt-backend/request" && req.method === "POST") {
    let body: unknown;
    try {
      body = await readBody(req);
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const request = parseChatGPTBackendRequest(
      body,
      localBackend ? "browser_chat" : undefined,
    );
    if (!request)
      return json(res, 400, { error: "bad_chatgpt_backend_request" }, origin);
    if (
      localBackend &&
      chatGPTBackendRequestResult(request.id) !== undefined &&
      chatGPTBackendRequestResult(request.id, "browser_chat") === undefined
    )
      return json(res, 409, { error: "request_id_unavailable" }, origin);
    startChatGPTBackendRequest(request);
    return json(res, 202, { id: request.id, state: "pending" }, origin);
  }
  if (route === "/chatgpt-backend/request" && req.method === "GET") {
    const result = chatGPTBackendRequestResult(
      url.searchParams.get("id") ?? "",
      localBackend ? "browser_chat" : undefined,
    );
    if (result === undefined)
      return json(res, 404, { error: "unknown_request" }, origin);
    return result === null
      ? json(res, 202, { state: "pending" }, origin)
      : json(res, 200, { state: "done", result }, origin);
  }
  if (route === "/chatgpt-backend/requests" && req.method === "GET") {
    const since = Number(url.searchParams.get("since") ?? 0);
    if (!Number.isSafeInteger(since) || since < 0)
      return json(res, 400, { error: "bad_since" }, origin);
    return json(
      res,
      200,
      { requests: chatGPTBackendRequestHistory(since) },
      origin,
    );
  }
  if (route === "/workstreams/archive-cleanup" && req.method === "GET") {
    return json(res, 200, { actions: pendingWorkstreamArchives() }, origin);
  }
  if (route === "/workstreams/archive-cleanup" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    if (
      typeof body["id"] !== "string" ||
      typeof body["conversationId"] !== "string"
    )
      return json(res, 400, { error: "bad_request" }, origin);
    const accepted = await acknowledgeWorkstreamArchiveCleanup(
      body["id"],
      body["conversationId"],
    );
    return json(res, accepted ? 200 : 409, { accepted }, origin);
  }
  if (route === "/workstreams/routes" && req.method === "GET") {
    const rows = workstreamStatus();
    const recoveryCandidates = rows.flatMap((row) => {
      const candidate = row.claimedBy.at(-1);
      if (
        row.claimReleased ||
        ((!getConfig().autoContinue || !row.autoAdvance) &&
          row.id !== ORCHESTRATOR_WORKSTREAM_ID) ||
        !["active", "blocked"].includes(row.phase) ||
        row.conversationId !== null ||
        row.actionId !== null ||
        row.commandId !== null ||
        !candidate ||
        !/^[0-9a-f-]{8,64}$/i.test(candidate) ||
        runningToolCallsForWorkstream(row.id) > 0 ||
        rows.some(
          (other) => other.id !== row.id && other.conversationId === candidate,
        )
      )
        return [];
      return [
        {
          id: row.id,
          conversationId: candidate,
          lastActivity: row.lastActivity,
          currentClaimProven: row.currentClaimant === candidate,
        },
      ];
    });
    const candidateIds = new Set(
      recoveryCandidates.map((row) => row.conversationId),
    );
    const eligibleRecoveryCandidates = recoveryCandidates.filter(
      (candidate) => {
        const turn = conversationTurnState(candidate.conversationId);
        const leaseElapsed =
          Date.now() >= candidate.lastActivity + WORKSTREAM_LEASE_MS;
        return (
          candidate.currentClaimProven ||
          (leaseElapsed &&
            !turn.generating &&
            !(
              turn.observerLostAt &&
              Date.now() - turn.observerLostAt < WORKSTREAM_LEASE_MS
            ))
        );
      },
    );
    const currentRoutes = rows
      .filter(
        (row) =>
          row.conversationId && !["archiving", "opening"].includes(row.phase),
      )
      .map((row) => ({
        id: row.id,
        conversationId: row.conversationId!,
      }));
    const currentIds = new Set(currentRoutes.map((row) => row.conversationId));
    const retired = [
      ...new Set(
        rows.flatMap((row) =>
          row.retiredConversations.filter(
            (conversationId) =>
              !currentIds.has(conversationId) &&
              !candidateIds.has(conversationId),
          ),
        ),
      ),
    ];
    return json(
      res,
      200,
      {
        routes: currentRoutes,
        recoveryCandidates: eligibleRecoveryCandidates.map(
          ({ currentClaimProven: _proven, ...candidate }) => candidate,
        ),
        retired,
      },
      origin,
    );
  }
  if (route === "/workstreams/routes" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    const recoveries = Array.isArray(body["recoveries"])
      ? body["recoveries"].slice(0, 16)
      : [];
    const promotionRaw = Array.isArray(body["promotions"])
      ? body["promotions"]
      : [];
    const promotions = promotionRaw.slice(0, 64).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const raw = entry as Record<string, unknown>;
      const from =
        typeof raw["from"] === "string" ? conversationId(raw["from"]) : null;
      const to =
        typeof raw["to"] === "string" ? conversationId(raw["to"]) : null;
      return from && to && from !== to ? [{ from, to }] : [];
    });
    const raw = Array.isArray(body["invalid"]) ? body["invalid"] : [body];
    const invalid = raw
      .slice(0, 64)
      .filter(
        (entry): entry is { id: string; conversationId: string } =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof (entry as Record<string, unknown>)["id"] === "string" &&
          typeof (entry as Record<string, unknown>)["conversationId"] ===
            "string",
      );
    if (
      invalid.length === 0 &&
      promotions.length === 0 &&
      recoveries.length === 0
    )
      return json(res, 400, { error: "bad_request" }, origin);
    let recovered = 0;
    let terminalized = 0;
    const restoreArchived: Array<{
      id: string;
      conversationId: string;
      lastActivity: number;
    }> = [];
    for (const candidate of recoveries) {
      if (!candidate || typeof candidate !== "object") continue;
      const item = candidate as Record<string, unknown>;
      const id = item["id"];
      const conversation = item["conversationId"];
      const lastActivity = item["lastActivity"];
      const backendState = item["backendState"];
      if (
        typeof id !== "string" ||
        typeof conversation !== "string" ||
        !/^[0-9a-f-]{8,64}$/i.test(conversation) ||
        typeof lastActivity !== "number" ||
        !Number.isSafeInteger(lastActivity) ||
        (backendState !== "unarchived" &&
          backendState !== "archived" &&
          backendState !== "terminal")
      )
        continue;
      const row = workstreamStatus().find(
        (entry) =>
          ((getConfig().autoContinue && entry.autoAdvance) ||
            entry.id === ORCHESTRATOR_WORKSTREAM_ID) &&
          entry.id === id &&
          ["active", "blocked"].includes(entry.phase) &&
          entry.conversationId === null &&
          entry.commandId === null &&
          entry.actionId === null &&
          entry.claimedBy.at(-1) === conversation &&
          entry.lastActivity === lastActivity &&
          (Date.now() >= entry.lastActivity + WORKSTREAM_LEASE_MS ||
            (backendState === "terminal" &&
              entry.currentClaimant === conversation)) &&
          (backendState === "terminal" ||
            !conversationTurnState(conversation).generating) &&
          runningToolCallsForWorkstream(entry.id) === 0,
      );
      if (!row) continue;
      if (backendState === "terminal") {
        if (item["errorCode"] !== "conversation_length_exceeds_limit") continue;
        if (
          await terminalizeUnboundWorkstreamClaimant(
            id,
            conversation,
            lastActivity,
            item["errorCode"],
          )
        )
          terminalized++;
        continue;
      }
      if (!row.autoAdvance && id !== ORCHESTRATOR_WORKSTREAM_ID) continue;
      if (backendState === "archived") {
        if (
          await prepareArchivedWorkstreamRecovery(
            id,
            conversation,
            lastActivity,
          )
        )
          restoreArchived.push({
            id,
            conversationId: conversation,
            lastActivity,
          });
        continue;
      }
      const expected = { conversationId: null, lastActivity };
      if (
        await recoverWorkstreamNow(
          id,
          "authenticated ChatGPT backend confirmed the last claimant is unarchived; resume this chat",
          Date.now(),
          expected,
          conversation,
        )
      )
        recovered++;
    }
    let promoted = 0;
    for (const entry of promotions) {
      noteBrowserRoutePromotion(entry.from, entry.to);
      const workerPromoted = promoteWorkerConversation(entry.from, entry.to);
      if (
        (await promoteWorkstreamConversation(entry.from, entry.to)) ||
        workerPromoted
      ) {
        rebindAppOriginatedSend(entry.from, entry.to);
        promoted++;
      }
    }
    let invalidated = 0;
    for (const entry of invalid) {
      if (
        await invalidateWorkstreamConversation(entry.id, entry.conversationId)
      )
        invalidated++;
    }
    if (invalidated > 0 || promoted > 0 || recovered > 0 || terminalized > 0)
      await sweepWorkstreams();
    return json(
      res,
      200,
      { invalidated, promoted, recovered, terminalized, restoreArchived },
      origin,
    );
  }
  if (route === "/workstreams/archive" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    if (
      typeof body["id"] !== "string" ||
      typeof body["actionId"] !== "string" ||
      (body["error"] !== null && typeof body["error"] !== "string")
    )
      return json(res, 400, { error: "bad_request" }, origin);
    const accepted = await finishWorkstreamArchive(
      body["id"],
      body["actionId"],
      typeof body["error"] === "string" ? body["error"].slice(0, 500) : null,
    );
    await sweepWorkstreams();
    return json(res, accepted ? 200 : 409, { accepted }, origin);
  }

  if (route === "/status") {
    const live = liveConversations();
    return json(
      res,
      200,
      { ok: true, conversations: live, commands: commands.length },
      origin,
    );
  }

  if (route === "/correlations" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    const calls = parseCallEvidence(body["calls"], true).filter(
      (call) => call.requestId !== null,
    );
    if (calls.length === 0)
      return json(res, 400, { error: "bad_request_evidence" }, origin);

    const requestIds = [
      ...new Set(
        calls
          .map((call) => call.requestId)
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const conflicts = requestIds.filter((requestId) => {
      const held = requestCorrelation(requestId);
      return held !== null && held.conversationId !== id;
    });
    const blocked = new Set(conflicts);
    const unresolved = calls.filter(
      (call) =>
        call.requestId &&
        !blocked.has(call.requestId) &&
        requestCorrelation(call.requestId) === null,
    );
    const observations: ChatObservation[] =
      unresolved.length > 0
        ? [{ kind: "tool_evidence", time: Date.now(), calls: unresolved }]
        : [];
    const result = await recordChatObservations(
      id,
      observations,
      "extension",
      agentForOwnedConversation(id),
    );
    await reconcileWorkstreamRequests();
    const confirmed = requestIds.filter(
      (requestId) => requestCorrelation(requestId)?.conversationId === id,
    );
    return json(
      res,
      200,
      {
        ok: true,
        conversationId: id,
        sessionId: result.sessionId,
        requestIds,
        confirmed,
        conflicts,
        complete:
          conflicts.length === 0 && confirmed.length === requestIds.length,
      },
      origin,
    );
  }
  if (route === "/events" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    const reportedAgent =
      typeof body["agent"] === "string" &&
      /^[a-z0-9-]{1,40}$/i.test(body["agent"])
        ? body["agent"]
        : null;
    const reportedCommandId =
      typeof body["agentCommandId"] === "string"
        ? body["agentCommandId"]
        : null;
    if (reportedAgent && reportedCommandId) {
      const pending = commands.find(
        (command) =>
          command.id === reportedCommandId &&
          command.spec.type === "worker" &&
          command.spec.agent === reportedAgent &&
          runIsActive(command.spec.runId) &&
          command.claimedAt !== null,
      );
      const bound =
        pending?.spec.type === "worker"
          ? bindConversation(reportedAgent, id, pending.spec.runId)
          : null;
      if (bound !== true && workerAwaitsChat(reportedAgent))
        logWarn(
          `bridge: worker ${reportedAgent} reported conversation ${id} for command ${reportedCommandId}; ` +
            `${
              pending
                ? "binding refused"
                : `no current worker command matches (commands: ${
                    commands
                      .filter((command) => command.spec.type === "worker")
                      .map((command) => command.id)
                      .join(",") || "none"
                  })`
            }`,
        );
    }
    const revived = noteAgentAlive(id, "page");
    if (revived?.report) await recordAgentMessage(revived.report, "sent");
    const observations = parseObservations(body["events"]);
    for (const item of observations) {
      if (item.kind !== "assistant_message" || !item.text) continue;
      const key = item.text.match(
        /^Chat On Steroids identity: (ck_[A-Za-z0-9_-]{43})$/m,
      )?.[1];
      if (key && (await bindObservedConversationKey(key, id))) {
        await bindWorkstreamFrontend("", id);
      }
    }
    const workstreamCommandId =
      typeof body["workstreamCommandId"] === "string"
        ? body["workstreamCommandId"]
        : null;
    if (workstreamCommandId) {
      const replaced = await bindWorkstreamReplacement(workstreamCommandId, id);
      if (replaced)
        logInfo(
          `workstream ${replaced.id}: bound to chat ${id} by its opening command`,
        );
    }
    for (const item of observations) {
      if (item.kind !== "assistant_message" && item.kind !== "workstream_claim")
        continue;
      if (!item.text) continue;
      for (const [, lock] of item.text.matchAll(WORKSTREAM_CLAIM_LINE)) {
        if (!lock) continue;
        const bound = await bindWorkstreamConversation(lock, id, "chat");
        if (bound) logInfo(`workstream ${bound}: held by chat ${id}`);
      }
    }
    observationWritesInFlight += 1;
    try {
      const agent = agentForOwnedConversation(id);
      if (agent && agent !== "prime") {
        const worker = agentInfoForOwnedConversation(id);
        if (worker?.role === "worker") {
          await noteChatOrigin(id, {
            kind: "worker",
            fromSessionId: null,
            agentId: worker.id,
            task: worker.task,
          });
        }
      }
      const result = await recordChatObservations(
        id,
        observations,
        "extension",
        agent,
      );
      await reconcileWorkstreamRequests();
      if (observations.some((item) => item.kind === "turn_end"))
        await reconcileChatClaim(id);

      const terminalErrorObserved = observations.some(
        (item) =>
          item.kind === "chat_error" &&
          (item.errorCode === "conversation_too_large" ||
            item.errorCode === "conversation_length_exceeds_limit"),
      );
      const terminalRecovery =
        terminalErrorObserved &&
        (await observeWorkstreamTerminalError(
          id,
          observations.find(
            (item) => item.kind === "chat_error" && item.errorCode,
          )?.errorCode ?? "",
        ));
      if (agent && result.sessionId) {
        const summary = await getSession(result.sessionId).catch(() => null);
        if (summary) noteAgentContextTokens(id, summary.contextTokens);
      }
      const workerAgent =
        typeof agent === "string" && agent !== PRIME_ID ? agent : null;
      let finalText: string | null = null;
      if (workerAgent !== null && result.sessionId) {
        finalText = await workerFinalAcrossBatches(
          result.sessionId,
          workerAgent,
          observations,
        );
      }
      if (
        finalText &&
        workerAgent &&
        workstreamStatus().some(
          (row) => row.conversationId === id && row.claimReleased &&
            row.lastCompletion?.episode === row.assignment.episode,
        )
      ) {
        const staged = stageWorkerConversationFinish(id, finalText);
        if (staged?.report) {
          try {
            if (!(await persistCriticalSwarmNow())) {
              staged.rollback();
              return json(
                res,
                503,
                { error: "worker_state_not_durable", retryable: true },
                origin,
              );
            }
          } catch (err) {
            staged.rollback();
            logWarn(
              `bridge: final state for worker conversation ${id} is not durable yet — ${err instanceof Error ? err.message : String(err)}`,
            );
            return json(
              res,
              503,
              { error: "worker_state_not_durable", retryable: true },
              origin,
            );
          }
          staged.commit();
          await recordAgentMessage(staged.report, "sent");
          await wakeQueuedStoppedWorkers(
            [workerAgent],
            runIdForConversation(id),
          );
          releaseQuiescentRun();
        }
      }
      const turnState = conversationTurnState(id);
      if (
        result.sessionId &&
        workstreamStatus().some((row) => row.conversationId === id)
      ) {
        const recent = await readRecentEvents(result.sessionId, 256, {
          kinds: [
            "turn_start",
            "turn_end",
            "assistant_message",
            "user_message",
          ],
        });
        const latest = [...recent]
          .reverse()
          .find(
            (item) => item.kind === "turn_start" || item.kind === "turn_end",
          );
        const relevantTurn = turnState.activeTurnId ?? latest?.turnId;
        const start = [...recent]
          .reverse()
          .find(
            (item) =>
              item.kind === "turn_start" && item.turnId === relevantTurn,
          );
        const user = [...recent]
          .reverse()
          .find(
            (item) =>
              item.kind === "user_message" && item.turnId === relevantTurn,
          );
        if (start && relevantTurn)
          await observeWorkstreamTurnStart(
            id,
            relevantTurn,
            start.time,
            user?.kind === "user_message" ? user.message.text : undefined,
          );
        if (
          turnState.activeTurnId === null &&
          latest?.kind === "turn_end" &&
          latest.turnId
        ) {
          const final = [...recent]
            .reverse()
            .find(
              (item) =>
                item.kind === "assistant_message" &&
                item.turnId === latest.turnId &&
                item.final === true,
            );
          const errorCode = latest.errorCode;
          if (
            await scheduleWorkstreamAfterTurn(
              id,
              latest.turnId,
              latest.outcome,
              latest.time,
              Date.now(),
              errorCode === "conversation_too_large" ||
                errorCode === "conversation_length_exceeds_limit",
              {
                source: "page",
                finalText:
                  final?.kind === "assistant_message"
                    ? final.message.text
                    : undefined,
                errorCode,
                stopCause: latest.stopCause ?? "unknown",
                commandId: latest.commandId,
              },
            )
          )
            void sweepWorkstreams().catch((err: Error) =>
              logWarn("workstream transition delivery failed: " + err.message),
            );
        }
      }
      if (terminalRecovery)
        void sweepWorkstreams().catch((err: Error) =>
          logWarn("workstream terminal error recovery failed: " + err.message),
        );
      return json(
        res,
        200,
        { sessionId: result.sessionId, stored: result.stored },
        origin,
      );
    } finally {
      observationWritesInFlight -= 1;
    }
  }

  if (route === "/closed" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (id && closedForBackgroundTurn.delete(currentBrowserRoute(id))) {
      await closeConversation(id);
    } else if (id) {
      await closeConversation(id);
      if (primeConversationGone(id))
        logInfo(`bridge: the prime chat ${id} closed, so its run ended`);
      else if (workerConversationGone(id)) {
        logInfo(
          `bridge: worker chat ${id} closed — its slot is detached, not ended, until it also goes quiet`,
        );
      }
    }
    return json(res, 200, { ok: true }, origin);
  }

  if (route === "/activity") {
    const id = conversationId(url.searchParams.get("conversationId"));
    const since = Number(url.searchParams.get("since") ?? 0);
    const goalClient = (url.searchParams.get("goalClient") ?? "").slice(0, 100);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    const retiredWorker = retiredWorkerForConversation(id);
    let live = liveConversations().find((entry) => entry.conversationId === id);
    if (!live) {
      await restoreRecordedConversation(id);
      live = liveConversations().find((entry) => entry.conversationId === id);
      if (live) await reconcileChatClaim(id);
    }
    if (live) noteConversationContact(id);
    if (!live) {
      const workerBlocked = goalWorkerChat(id);
      const scheduleBlocked = sameChatConversation(id);
      return json(
        res,
        200,
        {
          sessionId: null,
          entries: [],
          stream: [],
          userAnchors: [],
          nextSince: Number.isFinite(since) ? Math.max(0, since) : 0,
          job: null,
          ...(workerBlocked || scheduleBlocked
            ? {
                context: contextView(false),
                autoCompactReady: false,
                goal: {
                  enabled: false,
                  hasKey: await goalKeyPresent(),
                  model: getConfig().goal.model,
                  objective: "",
                  blocked: scheduleBlocked ? "cron" : "worker",
                  draft: null,
                },
              }
            : {}),
          ...(retiredWorker ? { retiredWorker } : {}),
        },
        origin,
      );
    }
    if (!goalWorkerChat(id) && !goalObjectiveFor(id)) {
      try {
        await repairPrimeFromResumeShadow(id);
      } catch (err) {
        logWarn(
          `bridge: resume-shadow repair for ${id} failed — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const summary = await getSession(live.sessionId);
    const workerBlocked = goalWorkerChat(id);
    const scheduleBlocked = sameChatConversation(id);
    const requestedSince = Number.isFinite(since) ? Math.max(0, since) : 0;
    const recent = await readRecentEvents(live.sessionId, 1200);
    const firstAvailable = recent.reduce(
      (first, event) => Math.min(first, event.seq),
      Number.MAX_SAFE_INTEGER,
    );
    const resetActivity =
      firstAvailable !== Number.MAX_SAFE_INTEGER &&
      requestedSince < firstAvailable &&
      !(requestedSince === 0 && firstAvailable === 1);
    const events = recent.filter(
      (event) => resetActivity || event.seq >= requestedSince,
    );
    const stream = events.flatMap((event) => {
      const base = {
        seq: event.seq,
        time: event.time,
        turnId: event.turnId ?? null,
        agent: event.agent ?? null,
      };
      switch (event.kind) {
        case "tool_call":
          return [
            {
              ...base,
              kind: "tool_call",
              tool: event.call.tool,
              callId: event.call.callId,
              requestId: event.call.requestId ?? null,
              attribution: event.call.attribution,
              outcome: event.call.outcome,
              durationMs: event.call.durationMs,
              summary: event.call.summary,
              changes: event.call.changes ?? [],
            },
          ];
        case "progress":
          return [
            {
              ...base,
              seq: event.origin ?? event.seq,
              kind: "progress",
              text: event.message.text,
              progressId: event.progressId ?? null,
            },
          ];
        case "page_tool":
          return [
            {
              ...base,
              seq: event.origin ?? event.seq,
              kind: "page_tool",
              label: event.label,
              messageId: event.messageId,
            },
          ];
        case "assistant_message":
          return [
            {
              ...base,
              kind: "assistant_message",
              text: event.message.text,
              renderedHtml: event.renderedHtml?.text ?? "",
              state: event.state ?? (event.final ? "final" : "streaming"),
              final: event.final,
              messageId: event.messageId ?? null,
              origin: event.origin ?? event.seq,
            },
          ];
        case "agent_message":
          return [
            {
              ...base,
              kind: "agent_message",
              from: event.from,
              to: event.to,
              text: event.message.text,
              delivery: event.delivery,
              messageId: event.messageId,
            },
          ];
        case "chat_error":
          noteUsageLimitSignal(event.message.text, event.time);
          return [{ ...base, kind: "chat_error", text: event.message.text }];
        case "turn_start":
          return [{ ...base, kind: "turn_start" }];
        case "turn_end":
          return [
            {
              ...base,
              kind: "turn_end",
              outcome: event.outcome,
              detail: event.detail ?? "",
            },
          ];
        default:
          return [];
      }
    });
    const userAnchors = events.flatMap((event) =>
      event.kind === "user_message" && event.messageId
        ? [
            {
              seq: event.origin ?? event.seq,
              time: event.time,
              messageId: event.messageId,
            },
          ]
        : [],
    );

    const nextSince = events.reduce(
      (next, event) => Math.max(next, event.seq + 1),
      requestedSince,
    );

    const entries = events.flatMap((event) =>
      event.kind === "tool_call"
        ? [
            {
              seq: event.seq,
              time: event.time,
              tool: event.call.tool,
              callId: event.call.callId,
              turnId: event.turnId ?? null,
              requestId: event.call.requestId ?? null,
              attribution: event.call.attribution,
              outcome: event.call.outcome,
              durationMs: event.call.durationMs,
              summary: event.call.summary,
              changes: event.call.changes ?? [],

              agent: event.agent ?? null,
            },
          ]
        : [],
    );
    return json(
      res,
      200,
      {
        sessionId: live.sessionId,
        generating: live.generating,
        tokens: summary?.contextTokens ?? 0,
        autoCompactReady:
          !workerBlocked &&
          !scheduleBlocked &&
          autoCompactionReady(summary) &&
          chatIsWorking(live.conversationId),
        context: contextView(!workerBlocked && !scheduleBlocked),
        bootstrap: summary?.origin?.kind ?? null,
        entries,
        stream,
        userAnchors,
        resetActivity,
        truncatedFrom: resetActivity ? firstAvailable : null,
        nextSince,
        job: resumeJobFor(live.sessionId),
        goal: {
          enabled: !scheduleBlocked && goalEnabledFor(id),
          hasKey: await goalKeyPresent(),
          model: getConfig().goal.model,
          objective:
            workerBlocked || scheduleBlocked ? "" : goalObjectiveFor(id),
          blocked: scheduleBlocked ? "cron" : workerBlocked ? "worker" : "",
          draft: scheduleBlocked ? null : goalViewFor(id, goalClient),
        },
        pendingTools: pendingToolsFor(live.conversationId),
        autoContinue: getConfig().autoContinue,
        managedWorkstream:
          scheduleBlocked ||
          managedWorkstreamForConversation(live.conversationId),
        toolClock: await toolClockFor(live.conversationId, live.sessionId),
        stopTurn: stopTurnDirective(live.conversationId),
        reloadPage: reloadDirective(live.conversationId),
        settlingTools: settlingToolsFor(live.conversationId),
        activeTurnId: live.activeTurnId ?? null,
        ...(retiredWorker ? { retiredWorker } : {}),
      },
      origin,
    );
  }

  if (route === "/compact/claim-auto" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    if (sameChatConversation(id))
      return json(
        res,
        409,
        {
          error: "cron_compaction_disabled",
          message:
            "This conversation gets scheduled messages. It cannot be compacted or replaced by hand. When it reaches ChatGPT's maximum length, the app starts its next conversation.",
        },
        origin,
      );
    if (goalWorkerChat(id)) {
      return json(
        res,
        409,
        {
          error: "worker_compaction_disabled",
          message:
            "Worker chats stay in their existing conversation so the prime can revive them safely.",
        },
        origin,
      );
    }
    const live = liveConversations().find(
      (entry) => entry.conversationId === id,
    );
    const known = live
      ? null
      : await findSessionByConversation(id, { requireUnique: true });
    const sessionId = live?.sessionId ?? known?.id ?? null;
    if (!sessionId) {
      return json(
        res,
        409,
        {
          error: "session_not_recorded",
          message: "This chat has no recorded local session to compact.",
        },
        origin,
      );
    }
    if (!chatIsWorking(id))
      return json(res, 200, { claimed: false, sessionId }, origin);
    const claimed = await claimAutoCompaction(sessionId, id, () =>
      chatIsWorking(id),
    );
    return json(res, 200, { claimed, sessionId }, origin);
  }

  if (route === "/compact" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    if (sameChatConversation(id))
      return json(
        res,
        409,
        {
          error: "cron_compaction_disabled",
          message:
            "This conversation gets scheduled messages. It cannot be compacted or replaced by hand. Remove its schedules first (cron action=disable), or let the app start its next conversation when this one reaches ChatGPT's maximum length.",
        },
        origin,
      );
    if (goalWorkerChat(id)) {
      return json(
        res,
        409,
        {
          error: "worker_compaction_disabled",
          message:
            "Worker chats stay in their existing conversation so the prime can revive them safely.",
        },
        origin,
      );
    }
    const live = liveConversations().find(
      (entry) => entry.conversationId === id,
    );
    const known = live
      ? null
      : await findSessionByConversation(id, { requireUnique: true });
    const sessionId = live?.sessionId ?? known?.id ?? null;
    if (!sessionId) {
      return json(
        res,
        409,
        {
          error: "session_not_recorded",
          message: "This chat has no recorded local session to compact.",
        },
        origin,
      );
    }

    if (body["cancel"] === true) {
      let cancelled = false;
      try {
        cancelled = await cancelResumeNow(sessionId);
      } catch (err) {
        logWarn(
          `bridge: could not durably cancel Compact & Resume for ${sessionId} — ${err instanceof Error ? err.message : String(err)}`,
        );
        return json(
          res,
          503,
          { error: "resume_cancel_not_durable", retryable: true, sessionId },
          origin,
        );
      }
      return json(
        res,
        200,
        { cancelled, sessionId, job: resumeJobFor(sessionId) },
        origin,
      );
    }

    if (typeof body["summary"] === "string") {
      const token = typeof body["token"] === "string" ? body["token"] : "";
      const entry = continuationByToken(token);
      if (!entry || entry.sessionId !== sessionId)
        return json(res, 409, { error: "no_such_continuation" }, origin);
      const brief = boundBrief(String(body["summary"]));
      const source = known ?? (await getSession(sessionId));
      const shortfall = entry.handoffId
        ? null
        : briefShortfall(brief, source?.estimatedTokens ?? 0);
      if (shortfall) {
        logWarn(
          `bridge: refused the compaction brief for ${sessionId} — ${shortfall}`,
        );
        try {
          await cancelResumeNow(sessionId);
        } catch (err) {
          logWarn(
            `bridge: could not durably withdraw the refused compaction for ${sessionId} — ${err instanceof Error ? err.message : String(err)}`,
          );
          return json(
            res,
            503,
            {
              error: "resume_cancel_not_durable",
              retryable: true,
              message:
                "The handoff was incomplete, but cancelling this compaction was not stored yet. Retrying…",
              sessionId,
              job: resumeJobFor(sessionId),
            },
            origin,
          );
        }
        return json(
          res,
          409,
          {
            error: "brief_incomplete",
            message: `${shortfall} Nothing was compacted — this chat still has its session.`,
            sessionId,
            job: resumeJobFor(sessionId),
          },
          origin,
        );
      }
      const handoff = await attachSummary(token, brief);
      if (!handoff) {
        const after = continuationByToken(token);
        const retryable =
          after?.sessionId === sessionId && after.state === "awaiting-summary";
        return json(
          res,
          retryable ? 503 : 409,
          {
            error: "brief_not_stored",
            ...(retryable ? { retryable: true } : {}),
            sessionId,
            job: resumeJobFor(sessionId),
          },
          origin,
        );
      }
      const command = queueResumeCommand(sessionId, token);
      await deliver();
      logInfo(
        `bridge: captured the compaction brief for ${sessionId}; opening the replacement chat`,
      );
      return json(
        res,
        200,
        {
          stored: true,
          sessionId,
          handoffId: handoff.id,
          commandId: command?.id ?? null,
          job: resumeJobFor(sessionId),
        },
        origin,
      );
    }

    const already = continuationForSession(sessionId);
    if (already && already.state !== "awaiting-summary") {
      return json(
        res,
        200,
        {
          started: false,
          sessionId,
          token: already.token,
          job: resumeJobFor(sessionId),
        },
        origin,
      );
    }

    let opened;
    try {
      opened = await openContinuationNow(sessionId, id);
    } catch (err) {
      logWarn(
        `bridge: could not durably open Compact & Resume for ${sessionId} — ${err instanceof Error ? err.message : String(err)}`,
      );
      return json(
        res,
        503,
        { error: "continuation_not_durable", retryable: true, sessionId },
        origin,
      );
    }
    rememberToken(sessionId, opened.token);
    changed();
    let armed = false;
    try {
      armed = await armContinuationNow(opened.token);
    } catch (err) {
      logWarn(
        `bridge: could not durably arm Compact & Resume for ${sessionId} — ${err instanceof Error ? err.message : String(err)}`,
      );
      return json(
        res,
        503,
        { error: "continuation_arm_not_durable", retryable: true, sessionId },
        origin,
      );
    }
    logInfo(
      armed
        ? `bridge: browser started Compact & Resume for ${sessionId} (${opened.token.slice(0, 8)})`
        : `bridge: browser asked again for a compaction already under way for ${sessionId}`,
    );
    return json(
      res,
      armed ? 202 : 200,
      {
        started: armed,
        armed: !armed,
        sessionId,
        token: opened.token,
        prompt: armed ? nativeHandoffPrompt() : null,
        job: resumeJobFor(sessionId),
      },
      origin,
    );
  }

  if (route === "/goal/draft" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    const turnId =
      typeof body["turnId"] === "string" ? body["turnId"].slice(0, 200) : "";
    const clientId =
      typeof body["clientId"] === "string"
        ? body["clientId"].slice(0, 100)
        : "";
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    if (!turnId) return json(res, 400, { error: "bad_turn_id" }, origin);
    if (!goalActiveFor(id))
      return json(res, 409, { error: "goal_disabled" }, origin);
    if (!(await goalKeyPresent()))
      return json(res, 409, { error: "no_api_key" }, origin);
    const live = liveConversations().find(
      (entry) => entry.conversationId === id,
    );
    const known = live
      ? null
      : await findSessionByConversation(id, { requireUnique: true });
    const sessionId = live?.sessionId ?? known?.id ?? null;
    if (!sessionId) {
      return json(
        res,
        409,
        {
          error: "session_not_recorded",
          message: "This chat has no recorded local session to continue from.",
        },
        origin,
      );
    }
    let draft;
    try {
      draft = startGoalDraft({
        sessionId,
        conversationId: id,
        turnId,
        clientId,
      });
    } catch (err) {
      if (err instanceof Error && err.message === "goal_owned_elsewhere") {
        return json(
          res,
          409,
          {
            error: "goal_owned_elsewhere",
            message: "Another tab is already handling Goal Mode for this chat.",
          },
          origin,
        );
      }
      throw err;
    }
    return json(res, 200, { goal: draft, sessionId }, origin);
  }

  if (route === "/goal/ack" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    const token = typeof body["token"] === "string" ? body["token"] : "";
    const clientId =
      typeof body["clientId"] === "string"
        ? body["clientId"].slice(0, 100)
        : "";
    const outcome = body["outcome"];
    if (
      outcome !== "sent" &&
      outcome !== "unconfirmed" &&
      outcome !== "occupied" &&
      outcome !== "failed" &&
      outcome !== "superseded" &&
      outcome !== "cancelled" &&
      outcome !== "complete"
    )
      return json(res, 400, { error: "bad_goal_delivery_outcome" }, origin);
    const acknowledged = ackGoalDraft(id, token, clientId, outcome);
    if (acknowledged && outcome === "sent") {
      noteAppOriginatedSend(id, Date.now(), SEND_VERIFY_HORIZON_MS);
    }
    return json(res, 200, { acknowledged }, origin);
  }

  if (route === "/goal/objective" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = conversationId(body["conversationId"]);
    if (!id) return json(res, 400, { error: "bad_conversation_id" }, origin);
    if (goalWorkerChat(id))
      return json(res, 409, { error: "goal_worker_chat" }, origin);
    const text = typeof body["text"] === "string" ? body["text"] : "";
    if (text.length > MAX_GOAL_OBJECTIVE_CHARS * 2)
      return tooLarge(res, origin);
    const objective = await setGoalObjectiveNow(id, text);
    retireGoalDraftsFor(id);
    logInfo(
      objective
        ? `bridge: chat ${id} was given a specific goal`
        : `bridge: the specific goal for chat ${id} was cleared`,
    );
    return json(res, 200, { objective }, origin);
  }

  if (route === "/goal/open" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const text = typeof body["text"] === "string" ? body["text"] : "";
    if (text.length > MAX_GOAL_OBJECTIVE_CHARS * 2)
      return tooLarge(res, origin);
    if (!text.trim()) return json(res, 400, { error: "no_objective" }, origin);
    if (!(await goalKeyPresent()))
      return json(res, 409, { error: "no_api_key" }, origin);
    const drafted = await draftOpeningMessage(text);
    if ("error" in drafted)
      return json(res, 502, { error: drafted.error }, origin);
    return json(res, 200, drafted, origin);
  }

  if (route === "/settings" && req.method === "GET") {
    return json(
      res,
      200,
      {
        context: contextView(),
        goal: {
          enabled: getConfig().goal.enabled,
          hasKey: await goalKeyPresent(),
          model: getConfig().goal.model,
          objective: "",
          blocked: "",
        },
      },
      origin,
    );
  }

  if (route === "/settings" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const auto =
      typeof body["autoCompact"] === "boolean"
        ? (body["autoCompact"] as boolean)
        : null;
    const goal =
      typeof body["goal"] === "boolean" ? (body["goal"] as boolean) : null;
    const settingsConversation = conversationId(body["conversationId"]);
    if (auto === null && goal === null)
      return json(res, 400, { error: "nothing_to_change" }, origin);
    if (
      settingsConversation &&
      sameChatConversation(settingsConversation) &&
      (auto === true || goal === true)
    )
      return json(
        res,
        409,
        {
          error: "cron_continuation_disabled",
          message:
            "This chat gets scheduled messages. Remove its schedules first (cron action=disable) to turn on automatic compaction or Goal-driven continuation.",
        },
        origin,
      );
    if (
      auto !== null &&
      settingsConversation &&
      goalWorkerChat(settingsConversation)
    ) {
      return json(
        res,
        409,
        {
          error: "worker_compaction_disabled",
          message:
            "Worker chats never auto-compact and cannot change Compact & Resume from their composer.",
        },
        origin,
      );
    }
    const next = await updateConfig((config) => ({
      ...config,
      compaction:
        auto === null ? config.compaction : { ...config.compaction, auto },
      goal: goal === null ? config.goal : { ...config.goal, enabled: goal },
    }));
    if (goal === false) retireGoalDrafts();
    changed();
    logInfo(
      `bridge: browser set ${[
        auto === null ? "" : `automatic compaction ${auto ? "on" : "off"}`,
        goal === null ? "" : `the goal loop ${goal ? "on" : "off"}`,
      ]
        .filter(Boolean)
        .join(" and ")}`,
    );
    return json(
      res,
      200,
      {
        context: contextView(),
        goal: {
          enabled: next.goal.enabled,
          hasKey: await goalKeyPresent(),
          model: next.goal.model,
        },
      },
      origin,
    );
  }

  if (route === "/commands/live" && req.method === "GET") {
    tidyCommands();
    const held = sendBlockedUntil() > 0;
    return json(
      res,
      200,
      {
        ids: commands
          .filter(
            (command) =>
              !held ||
              (command.spec.type !== "send" && command.spec.type !== "revive"),
          )
          .map((command) => command.id),
      },
      origin,
    );
  }

  if (route === "/commands/redeem" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    tidyCommands();
    const wanted = typeof body["id"] === "string" ? body["id"] : "";
    const client =
      typeof body["client"] === "string" ? body["client"].slice(0, 64) : "";
    const reportedConversation =
      body["conversationId"] === undefined
        ? null
        : conversationId(body["conversationId"]);
    if (body["conversationId"] !== undefined && !reportedConversation) {
      return json(res, 400, { error: "bad_conversation_id" }, origin);
    }
    const command = commands.find((entry) => entry.id === wanted);
    if (!command) {
      return json(res, 404, { error: "no_such_command" }, origin);
    }
    const heldUntil = sendBlockedUntil();
    if (
      heldUntil &&
      (command.spec.type === "send" || command.spec.type === "revive")
    ) {
      return json(
        res,
        503,
        { error: "usage_limit_hold", retryAt: heldUntil },
        origin,
      );
    }
    if (!workstreamCommandCurrent(command)) {
      drop(command, "workstream action superseded");
      return json(res, 409, { error: "workstream_action_superseded" }, origin);
    }
    if (
      command.spec.type === "revive" &&
      !revivalFor(command.spec.agent, command.spec.runId)
    ) {
      return json(res, 404, { error: "no_such_command" }, origin);
    }
    if (
      command.spec.type === "worker" &&
      reportedConversation &&
      client &&
      command.owner !== null &&
      command.owner !== client &&
      command.claimedAt !== null
    ) {
      const bound = bindConversation(
        command.spec.agent,
        reportedConversation,
        command.spec.runId,
      );
      logWarn(
        `bridge: ${specKey(command.spec)}: the page that sent it was loaded again as chat ${reportedConversation}; ` +
          (bound
            ? "the worker's chat is bound and the command is delivered"
            : "binding that chat to the worker was refused"),
      );
      if (bound) {
        const delivered: CommandReceipt = {
          id: command.id,
          client: command.owner,
          conversationId: reportedConversation,
          outcome: "committed",
          committed: true,
          error: null,
          completedAt: Date.now(),
        };
        if (!(await finalizeCommand(command, delivered)))
          return json(
            res,
            503,
            { error: "command_receipt_not_durable", retryable: true },
            origin,
          );
        void deliver();
      }
      return json(
        res,
        409,
        { error: bound ? "command_delivered" : "command_taken" },
        origin,
      );
    }
    const claimsThisChat =
      (command.spec.type === "revive" || command.spec.type === "send") &&
      command.spec.conversationId === reportedConversation;
    if (reportedConversation && !claimsThisChat) {
      return json(res, 409, { error: "command_wrong_conversation" }, origin);
    }
    if (!client) return json(res, 400, { error: "bad_client" }, origin);
    if (command.owner && command.owner !== client) {
      return json(res, 409, { error: "command_taken" }, origin);
    }
    const claimedAt = Date.now();
    if (command.spec.type === "revive") {
      const claimed = await persistRevivalRedeem(command, client, claimedAt);
      if (claimed === "stale") {
        retire(
          command,
          "its worker became active before the browser claimed the wake",
        );
        return json(res, 404, { error: "no_such_command" }, origin);
      }
      if (claimed === "taken")
        return json(res, 409, { error: "command_taken" }, origin);
      if (claimed === "broker-not-durable") {
        return json(
          res,
          503,
          { error: "worker_revival_claim_not_durable", retryable: true },
          origin,
        );
      }
      if (claimed === "lease-not-durable") {
        return json(
          res,
          503,
          { error: "command_lease_not_durable", retryable: true },
          origin,
        );
      }
    } else if (!(await persistCommandLease(command, client, claimedAt))) {
      if (command.owner && command.owner !== client) {
        return json(res, 409, { error: "command_taken" }, origin);
      }
      return json(
        res,
        503,
        { error: "command_lease_not_durable", retryable: true },
        origin,
      );
    }
    armDeadline(command);
    changed();
    let claimedSummary: string | undefined;
    if (command.spec.type === "resume") {
      try {
        const claimed = await claimContinuationNow(
          command.spec.token,
          `${command.id}:${client}`,
        );
        if (!claimed)
          return json(
            res,
            409,
            { error: "continuation_not_claimable" },
            origin,
          );
        claimedSummary = claimed.summary;
      } catch (err) {
        logWarn(
          `bridge: could not durably claim ${specKey(command.spec)} — ${err instanceof Error ? err.message : String(err)}`,
        );
        return json(
          res,
          503,
          { error: "continuation_claim_not_durable", retryable: true },
          origin,
        );
      }
    }
    const described = describe(command, client, claimedSummary);
    await persistConversationKeys();
    if (!workstreamCommandCurrent(command))
      return json(res, 409, { error: "workstream_action_superseded" }, origin);
    if (!commands.includes(command) || !workstreamCommandCurrent(command))
      return json(res, 409, { error: "workstream_action_superseded" }, origin);
    return json(res, 200, { command: described }, origin);
  }

  if (route === "/commands/ack" && req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if ((err as Error).message === "body_too_large")
        return tooLarge(res, origin);
      return json(res, 400, { error: "bad_request" }, origin);
    }
    const id = typeof body["id"] === "string" ? body["id"] : "";
    const raw = typeof body["status"] === "string" ? body["status"] : "sent";
    const status: AckStatus = raw === "failed" ? "failed" : "sent";
    const error =
      typeof body["error"] === "string"
        ? deliveryErrorText(body["error"])
        : null;
    const client =
      typeof body["client"] === "string" ? body["client"].slice(0, 64) : "";
    const conversation = conversationId(body["conversationId"]);
    const known = commands.find((command) => command.id === id) ?? null;
    logWarn(
      `bridge: receipt ${id}: status ${status}, conversation ${conversation ?? "none"}, client ${client || "none"}, ` +
        (known
          ? `${specKey(known.spec)}${known.claimedAt === null ? ", not leased" : ""}`
          : receiptFor(id)
            ? "already receipted"
            : "no such command") +
        (error ? `, error ${error}` : ""),
    );
    const priorReceipt = receiptFor(id);
    if (priorReceipt) {
      if ((priorReceipt.client ?? "") !== client) {
        return json(res, 409, { error: "receipt_client_changed" }, origin);
      }
      if ((priorReceipt.conversationId ?? null) !== conversation) {
        return json(
          res,
          409,
          { error: "receipt_conversation_changed" },
          origin,
        );
      }
      return json(res, 200, receiptReply(priorReceipt), origin);
    }
    const ownedCommand = commands.find((command) => command.id === id) ?? null;
    if (!ownedCommand && client) {
      return json(res, 404, { error: "no_such_command" }, origin);
    }
    if (!ownedCommand) {
      return json(res, 200, { ok: true }, origin);
    }
    if (ownedCommand && client && ownedCommand.owner !== client) {
      return json(res, 409, { error: "command_owner_changed" }, origin);
    }
    if (ownedCommand && client && ownedCommand.claimedAt === null) {
      return json(res, 409, { error: "command_not_leased" }, origin);
    }
    const agent =
      ownedCommand?.spec.type === "worker" ? ownedCommand.spec.agent : null;
    const agentRunId =
      ownedCommand?.spec.type === "worker" ? ownedCommand.spec.runId : null;
    const opened = status === "sent" ? commandOrigin(id) : null;
    if (conversation && opened) {
      await noteChatOrigin(conversation, opened).catch((err: Error) =>
        logWarn(`could not record the origin of a fresh chat: ${err.message}`),
      );
    }
    const afterOriginReceipt = receiptFor(id);
    if (afterOriginReceipt) {
      if (
        (afterOriginReceipt.client ?? "") !== client ||
        (afterOriginReceipt.conversationId ?? null) !== conversation
      ) {
        return json(res, 409, { error: "receipt_identity_changed" }, origin);
      }
      return json(res, 200, receiptReply(afterOriginReceipt), origin);
    }
    const command = commands.find((entry) => entry.id === id) ?? null;
    if (!command || command !== ownedCommand) {
      return json(res, 404, { error: "no_such_command" }, origin);
    }
    if (client && command.owner !== client) {
      return json(res, 409, { error: "command_owner_changed" }, origin);
    }

    let receipt: CommandReceipt;
    if (status === "sent") {
      if (!conversation && command.spec.type !== "worker") {
        const managedFreshSend =
          command.spec.type === "send" &&
          command.spec.conversationId === null &&
          /^(advance|revive|replace)-wl_/.test(command.spec.nonce);
        if (
          managedFreshSend &&
          command.lastError !== SENT_WAITING_FOR_CONVERSATION
        ) {
          const previousClaimedAt = command.claimedAt;
          const previousLastError = command.lastError;
          command.claimedAt = Date.now();
          command.lastError = SENT_WAITING_FOR_CONVERSATION;
          try {
            await writeDurableNow(COMMANDS_STATE, commandSnapshot());
          } catch (err) {
            command.claimedAt = previousClaimedAt;
            command.lastError = previousLastError;
            return json(
              res,
              503,
              {
                error: "sent_identity_wait_not_durable",
                retryable: true,
                detail: err instanceof Error ? err.message : String(err),
              },
              origin,
            );
          }
          armDeadline(command);
          changed();
        }
        return json(
          res,
          503,
          { error: "conversation_required", retryable: true },
          origin,
        );
      }
      if (command.spec.type === "revive") {
        if (!conversation)
          return json(
            res,
            503,
            { error: "conversation_required", retryable: true },
            origin,
          );
        const revive = command.spec;
        const wrongChat = conversation !== revive.conversationId;
        const staleRun = !runIsActive(revive.runId);
        const revival =
          wrongChat || staleRun ? null : revivalFor(revive.agent, revive.runId);
        const alreadySent =
          !wrongChat &&
          !staleRun &&
          command.claimedAt !== null &&
          workerRevivalDeliveredSince(
            revive.agent,
            conversation,
            command.id,
            command.claimedAt,
          );
        const woke = revival
          ? noteWorkerRevived(
              revive.agent,
              conversation,
              revival.messageIds,
              command.id,
            )
          : alreadySent;
        if (woke) {
          receipt = {
            id,
            client: client || command.owner,
            conversationId: conversation,
            outcome: "committed",
            committed: true,
            error: null,
            completedAt: Date.now(),
          };
        } else {
          const why = wrongChat
            ? "the page that was opened for it was showing a different conversation"
            : staleRun
              ? "the worker run that owns this chat has ended"
              : "it was no longer waiting to be woken by the time the browser answered";
          failWorkerRevival(revive.agent, why, revive.runId);
          receipt = {
            id,
            client: client || command.owner,
            conversationId: conversation,
            outcome: "terminal-failure",
            committed: false,
            error: why,
            completedAt: Date.now(),
          };
        }
      } else if (command.spec.type === "send") {
        if (!conversation)
          return json(
            res,
            503,
            { error: "conversation_required", retryable: true },
            origin,
          );
        if (
          command.spec.conversationId &&
          command.spec.conversationId !== conversation
        )
          return json(res, 409, { error: "send_conversation_changed" }, origin);
        receipt = {
          id,
          client: client || command.owner,
          conversationId: conversation,
          ...(typeof body["messageId"] === "string" &&
          body["messageId"].length <= 200
            ? { messageId: body["messageId"] }
            : {}),
          outcome: "committed",
          committed: true,
          error: null,
          completedAt: Date.now(),
        };
        if (
          !autoAdvancingWorkstreamForCommand(id) &&
          !managedWorkstreamForConversation(conversation)
        ) {
          notePushTyped(
            conversation,
            receipt.completedAt,
            sendVerifyHorizon(id),
          );
        }
      } else if (command.spec.type === "resume") {
        if (!conversation)
          return json(
            res,
            503,
            { error: "conversation_required", retryable: true },
            origin,
          );
        const result = await commitContinuationResult(
          command.spec.token,
          conversation,
        );
        if (result.status === "retryable") {
          logWarn(
            `bridge: resume commit for ${command.spec.sessionId} remains retryable — ${result.reason}`,
          );
          return json(
            res,
            503,
            { error: "resume_commit_retryable", retryable: true },
            origin,
          );
        }
        if (result.status === "rejected") {
          const state = continuationByToken(command.spec.token);
          if (state?.state === "committing" || state?.state === "committed") {
            return json(
              res,
              503,
              { error: "resume_commit_not_abortable", retryable: true },
              origin,
            );
          }
          try {
            const aborted = await abortContinuationNow(
              command.spec.token,
              result.reason,
            );
            const afterAbort = continuationByToken(command.spec.token);
            if (!aborted && afterAbort?.state !== "aborted") {
              if (
                afterAbort?.state === "committing" ||
                afterAbort?.state === "committed"
              ) {
                return json(
                  res,
                  503,
                  { error: "resume_commit_not_abortable", retryable: true },
                  origin,
                );
              }
              return json(
                res,
                503,
                { error: "resume_abort_retryable", retryable: true },
                origin,
              );
            }
          } catch (err) {
            logWarn(
              `bridge: could not durably abort rejected resume ${command.spec.sessionId} — ${err instanceof Error ? err.message : String(err)}`,
            );
            return json(
              res,
              503,
              { error: "resume_abort_not_durable", retryable: true },
              origin,
            );
          }
          receipt = {
            id,
            client: client || command.owner,
            conversationId: conversation,
            outcome: "terminal-failure",
            committed: false,
            error: result.reason,
            completedAt: Date.now(),
          };
        } else {
          receipt = {
            id,
            client: client || command.owner,
            conversationId: result.conversationId,
            outcome: "committed",
            committed: true,
            error: null,
            completedAt: Date.now(),
          };
        }
      } else {
        if (!conversation) {
          const why =
            "the chat this app opened for it never said which conversation it was";
          if (agent) failAgent(agent, why, undefined, { runId: agentRunId });
          receipt = {
            id,
            client: client || command.owner,
            conversationId: null,
            outcome: "terminal-failure",
            committed: false,
            error: why,
            completedAt: Date.now(),
          };
          if (!(await finalizeCommand(command, receipt))) {
            return json(
              res,
              503,
              { error: "command_receipt_not_durable", retryable: true },
              origin,
            );
          }
          logInfo(
            `bridge: ${specKey(command.spec)} completed with ${receipt.outcome}`,
          );
          void deliver();
          return json(res, 200, receiptReply(receipt), origin);
        }
        if (!runIsActive(command.spec.runId)) {
          const parkedBound =
            agent !== null && bindConversation(agent, conversation, agentRunId);
          receipt = {
            id,
            client: client || command.owner,
            conversationId: conversation,
            outcome: parkedBound ? "committed" : "terminal-failure",
            committed: parkedBound,
            error: parkedBound
              ? null
              : "the worker run that opened this chat has ended",
            completedAt: Date.now(),
          };
        } else {
          if (agent && /^[a-z0-9-]{1,40}$/i.test(agent)) {
            const bound = bindConversation(agent, conversation, agentRunId);
            if (!bound)
              logWarn(
                `bridge: the receipt of ${specKey(command.spec)} named conversation ${conversation}; binding worker ${agent} was refused`,
              );
          }
          const bound = agent
            ? !pendingWorkerSpawns().some(
                (worker) => worker.id === agent && worker.runId === agentRunId,
              )
            : false;
          if (!bound) {
            const why =
              "the chat this app opened for the worker could not be bound to that slot";
            if (agent) failAgent(agent, why, undefined, { runId: agentRunId });
            receipt = {
              id,
              client: client || command.owner,
              conversationId: conversation,
              outcome: "terminal-failure",
              committed: false,
              error: why,
              completedAt: Date.now(),
            };
          } else {
            receipt = {
              id,
              client: client || command.owner,
              conversationId: conversation,
              outcome: "committed",
              committed: true,
              error: null,
              completedAt: Date.now(),
            };
          }
        }
      }
    } else if (command.spec.type === "resume") {
      const state = continuationByToken(command.spec.token);
      if (state?.state === "committed") {
        receipt = {
          id,
          client: client || command.owner,
          conversationId: state.to,
          outcome: "committed",
          committed: true,
          error: null,
          completedAt: Date.now(),
        };
      } else {
        const why = error
          ? `the browser could not start the chat — ${error}`
          : "the browser could not start the chat";
        try {
          const aborted = await abortContinuationNow(command.spec.token, why);
          const afterAbort = continuationByToken(command.spec.token);
          if (!aborted && afterAbort?.state !== "aborted") {
            if (
              afterAbort?.state === "committing" ||
              afterAbort?.state === "committed"
            ) {
              return json(
                res,
                503,
                { error: "resume_commit_not_abortable", retryable: true },
                origin,
              );
            }
            return json(
              res,
              503,
              { error: "resume_abort_retryable", retryable: true },
              origin,
            );
          }
        } catch (err) {
          logWarn(
            `bridge: could not durably abort failed resume ${command.spec.sessionId} — ${err instanceof Error ? err.message : String(err)}`,
          );
          return json(
            res,
            503,
            { error: "resume_abort_not_durable", retryable: true },
            origin,
          );
        }
        receipt = {
          id,
          client: client || command.owner,
          conversationId: conversation,
          outcome: "terminal-failure",
          committed: false,
          error: why,
          completedAt: Date.now(),
        };
      }
    } else if (command.spec.type === "revive") {
      const why = error
        ? `the browser could not reopen the worker's chat — ${error}`
        : "the browser could not reopen the worker's chat";
      failWorkerRevival(command.spec.agent, why, command.spec.runId);
      receipt = {
        id,
        client: client || command.owner,
        conversationId: conversation,
        outcome: "terminal-failure",
        committed: false,
        error: why,
        completedAt: Date.now(),
      };
    } else {
      const why = error
        ? `the browser could not start the chat — ${error}`
        : "the browser could not start the chat";
      if (agent) failAgent(agent, why, undefined, { runId: agentRunId });
      receipt = {
        id,
        client: client || command.owner,
        conversationId: conversation,
        outcome: "terminal-failure",
        committed: false,
        error: why,
        completedAt: Date.now(),
      };
    }

    if (command.spec.type === "worker" || command.spec.type === "revive") {
      try {
        if (!(await persistCriticalSwarmNow())) {
          return json(
            res,
            503,
            { error: "worker_state_not_durable", retryable: true },
            origin,
          );
        }
      } catch (err) {
        logWarn(
          `bridge: worker state for ${specKey(command.spec)} is not durable yet — ${err instanceof Error ? err.message : String(err)}`,
        );
        return json(
          res,
          503,
          { error: "worker_state_not_durable", retryable: true },
          origin,
        );
      }
    }

    if (receipt.conversationId && opensFreshChat(command.spec))
      forgetEarlierBrowserRoutePromotion(
        receipt.conversationId,
        command.createdAt,
      );
    if (receipt.conversationId)
      receipt.conversationId = currentBrowserRoute(receipt.conversationId);
    if (receipt.committed && receipt.conversationId) {
      if (
        command.spec.type === "send" &&
        command.spec.conversationId === null
      ) {
        freshChatBackoff.strikes = 0;
        freshChatBackoff.until = 0;
      }
      await bindCommandConversationKey(command.id, receipt.conversationId);
      await bindWorkstreamFrontend(command.id, receipt.conversationId);
      noteAppOriginatedSend(
        receipt.conversationId,
        receipt.completedAt,
        sendVerifyHorizon(id),
      );
    }
    if (!(await finalizeCommand(command, receipt))) {
      return json(
        res,
        503,
        { error: "command_receipt_not_durable", retryable: true },
        origin,
      );
    }
    if (receipt.committed && receipt.conversationId)
      await completeWorkstreamReplacementReceipt(
        command.id,
        receipt.conversationId,
      );
    releaseQuiescentRun();
    logInfo(
      `bridge: ${specKey(command.spec)} completed with ${receipt.outcome}`,
    );
    void deliver();
    return json(res, 200, receiptReply(receipt), origin);
  }

  return json(res, 404, { error: "not_found" }, origin);
}

interface DurableQuiescence {
  quiescent: boolean;
  ended: boolean;
  lastOutcome: string | null;
}

async function wakeQueuedStoppedWorkers(
  ids: readonly string[],
  runId: string | null,
): Promise<void> {
  if (!runId) return;
  const staged = stageQueuedWorkerRevivals(ids, runId);
  if (staged.waking.length === 0) return;
  try {
    if (!(await persistCriticalSwarmNow())) {
      staged.rollback();
      logWarn(
        "multi-agent: queued work could not reserve a durable revival after its worker stopped",
      );
      return;
    }
    staged.commit();
    requestWorkerRevivals(staged.waking, runId);
  } catch (err) {
    staged.rollback();
    logWarn(
      `multi-agent: queued work could not reserve a durable revival after its worker stopped — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function durableQuiescence(
  conversationId: string,
  now: number,
): Promise<DurableQuiescence> {
  const live = liveConversations().find(
    (entry) => entry.conversationId === conversationId,
  );
  if (live?.generating)
    return { quiescent: false, ended: false, lastOutcome: null };
  const summary = await findSessionByConversation(conversationId, {
    requireUnique: true,
  });
  if (!summary) return { quiescent: false, ended: false, lastOutcome: null };
  const modifiedAt = await sessionDurableModifiedAt(summary.id);
  const lastDurableWrite = Math.max(
    summary.updatedAt,
    summary.endedAt ?? 0,
    modifiedAt ?? 0,
  );
  if (lastDurableWrite <= 0 || now - lastDurableWrite < STALE_SWARM_MS) {
    return {
      quiescent: false,
      ended: summary.endedAt !== null,
      lastOutcome: summary.lastTurnOutcome,
    };
  }

  let lastOutcome: string | null = summary.lastTurnOutcome;
  if (summary.activeTurnId && now - lastDurableWrite < ABANDONED_TURN_MS)
    return { quiescent: false, ended: summary.endedAt !== null, lastOutcome };
  if (summary.activeTurnId)
    return {
      quiescent: true,
      ended: summary.endedAt !== null,
      lastOutcome: "abandoned",
    };
  if (summary.activeTurnId === undefined) {
    const openTurns = new Set<string>();
    for (const event of await readRecentEvents(summary.id, 4096, {
      kinds: ["turn_start", "turn_end"],
    })) {
      if (event.kind === "turn_start" && event.turnId)
        openTurns.add(event.turnId);
      else if (event.kind === "turn_end") {
        if (event.turnId) openTurns.delete(event.turnId);
        lastOutcome = event.outcome;
      }
    }
    if (openTurns.size > 0)
      return { quiescent: false, ended: summary.endedAt !== null, lastOutcome };
  }
  if (summary.endedAt !== null)
    return { quiescent: true, ended: true, lastOutcome };
  return { quiescent: lastOutcome !== null, ended: false, lastOutcome };
}

export async function sweepStaleSwarm(now = Date.now()): Promise<boolean> {
  if (
    expireSleepingWorkers(
      now,
      (id) => inFlightCallsForWorkstream(id).length > 0,
    ) > 0
  ) {
    if (!(await persistCriticalSwarmNow()))
      throw new Error(
        "Could not persist the retirement of stale sleeping workers",
      );
    await restoreWorkstreams();
  }
  if (activeRunIds().length === 0 || observationWritesInFlight > 0)
    return false;

  const stoppedByRun = new Map<string, string[]>();
  if (!swarmTransferActive()) {
    for (const slept of sleepSilentDetachedWorkers(now)) {
      if (slept.report) await recordAgentMessage(slept.report, "sent");
      if (!slept.runId) continue;
      stoppedByRun.set(slept.runId, [
        ...(stoppedByRun.get(slept.runId) ?? []),
        slept.info.id,
      ]);
    }
  }

  let released = false;
  for (const runId of activeRunIds()) {
    if (await sweepStaleRun(runId, now, stoppedByRun.get(runId) ?? []))
      released = true;
  }
  return released;
}

async function sweepStaleRun(
  runId: string,
  now: number,
  stoppedWorkers: string[],
): Promise<boolean> {
  if (swarmTransferActive(runId) || observationWritesInFlight > 0) return false;
  let state = swarmStateForRun(runId);
  if (!state?.running) return false;

  for (const worker of state.agents.filter(
    (agent) =>
      agent.role === "worker" &&
      (agent.state === "active" || agent.state === "detached"),
  )) {
    if (!worker.conversationId) continue;
    if (runningToolCallsForWorkstream(worker.workstreamId) > 0) continue;
    const generatingNow = liveConversations().some(
      (entry) =>
        entry.conversationId === worker.conversationId && entry.generating,
    );
    if (
      !generatingNow &&
      typeof worker.lastSeenAt === "number" &&
      now - worker.lastSeenAt >= ABANDONED_TURN_MS
    ) {
      const slept = sleepWorker(
        worker.id,
        `Its chat stopped reporting ${Math.round((now - worker.lastSeenAt) / 60_000)} min ago with no running call; its slot is released so the prime can wake or replace it.`,
        runId,
      );
      if (slept?.report) {
        await recordAgentMessage(slept.report, "sent");
        stoppedWorkers.push(worker.id);
      }
      continue;
    }
    const proof = await durableQuiescence(worker.conversationId, now);
    if (
      !runIsActive(runId) ||
      swarmTransferActive(runId) ||
      observationWritesInFlight > 0
    )
      return false;
    if (runningToolCallsForWorkstream(worker.workstreamId) > 0) continue;
    if (!proof.quiescent) continue;

    if (proof.lastOutcome === "completed") {
      const finished = finishWorkerConversation(
        worker.conversationId,
        "Worker turn completed and remained durably inactive for the orphan grace period.",
      );
      if (finished?.report) {
        await recordAgentMessage(finished.report, "sent");
        stoppedWorkers.push(worker.id);
      }
    } else {
      const slept = sleepWorker(
        worker.id,
        proof.ended
          ? "Its ChatGPT chat was closed and its work has been durably quiet since."
          : `Its last ChatGPT turn ended ${proof.lastOutcome ?? "without a completed outcome"} and it has been durably quiet since.`,
        runId,
      );
      if (slept?.report) {
        await recordAgentMessage(slept.report, "sent");
        stoppedWorkers.push(worker.id);
      }
    }
  }

  await wakeQueuedStoppedWorkers(stoppedWorkers, runId);

  if (
    !runIsActive(runId) ||
    swarmTransferActive(runId) ||
    inFlightMcpRequests() > 0 ||
    observationWritesInFlight > 0
  )
    return false;
  state = swarmStateForRun(runId);
  if (!state) return false;
  const workers = state.agents.filter((agent) => agent.role === "worker");
  if (releaseQuiescentRun({ runId })) return true;
  if (
    workers.length === 0 ||
    workers.some(
      (agent) =>
        !agent.revivable &&
        agent.state !== "finished" &&
        agent.state !== "failed",
    )
  )
    return false;
  if (workers.some((agent) => agent.revivable)) return false;

  const prime = state.agents.find((agent) => agent.role === "prime") ?? null;
  if (!prime?.conversationId) return false;
  const primeProof = await durableQuiescence(prime.conversationId, now);
  if (!primeProof.quiescent) return false;
  for (const worker of workers) {
    if (!worker.conversationId) continue;
    const proof = await durableQuiescence(worker.conversationId, now);
    if (!proof.quiescent) return false;
  }
  if (
    !runIsActive(runId) ||
    swarmTransferActive(runId) ||
    inFlightMcpRequests() > 0 ||
    observationWritesInFlight > 0
  )
    return false;
  return releaseQuiescentRun({
    allowPendingReports: true,
    runId,
    reason:
      "all workers are terminal and the run remained durably quiescent past the orphan grace period",
  });
}

let dropSwarmEndListener: (() => void) | null = null;
let staleSwarmTimer: NodeJS.Timeout | null = null;
let staleSweepInFlight: Promise<boolean> | null = null;
let bridgeLifecycleEpoch = 0;
let bridgeDesiredRunning = false;
let bridgeLifecycleQueue: Promise<void> = Promise.resolve();
let bridgeStartRequest: Promise<number | null> | null = null;
let bridgeStopRequest: Promise<void> | null = null;
let bridgeShutdownRequested = false;
let bridgeRecovering = false;
let dropSpawnRequestListener: (() => void) | null = null;
let dropReviveRequestListener: (() => void) | null = null;

function runStaleSwarmSweep(): Promise<boolean> {
  if (staleSweepInFlight) return staleSweepInFlight;
  staleSweepInFlight = sweepStaleSwarm().finally(() => {
    staleSweepInFlight = null;
  });
  return staleSweepInFlight;
}

function enqueueBridgeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const run = bridgeLifecycleQueue.then(operation, operation);
  bridgeLifecycleQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function startBridge(): Promise<number | null> {
  if (bridgeShutdownRequested) return Promise.resolve(null);
  if (bridgeDesiredRunning) {
    if (bridgeStartRequest) return bridgeStartRequest;
    if (server) return Promise.resolve(port);
  }

  bridgeDesiredRunning = true;
  const epoch = ++bridgeLifecycleEpoch;
  const request = enqueueBridgeLifecycle(async () => {
    if (!bridgeDesiredRunning || epoch !== bridgeLifecycleEpoch) return null;
    if (server) return port;
    return startBridgeOnce(epoch);
  });
  bridgeStartRequest = request;
  const clearStartRequest = (): void => {
    if (bridgeStartRequest === request) bridgeStartRequest = null;
  };
  void request.then(clearStartRequest, clearStartRequest);
  return request;
}

async function closeCancelledBridgeStart(
  instance: http.Server,
  actual: number | null = null,
): Promise<null> {
  if (server === instance) server = null;
  if (actual !== null && port === actual) port = null;
  bridgeRecovering = false;
  if (instance.listening) {
    await new Promise<void>((resolve) => instance.close(() => resolve()));
  }
  return null;
}

async function startBridgeOnce(epoch: number): Promise<number | null> {
  await restoreConversationKeys();
  await restoreWorkstreams();
  await startScheduled().catch((err: Error) =>
    logWarn(`scheduled work did not start: ${err.stack ?? err.message}`),
  );
  if (scheduledStarted()) startDriver();
  setBridgeTabsInUse(
    () =>
      commands.filter((command) => commandTabTargets.has(command.id)).length,
  );

  await restoreBrowserRoutePromotions();
  for (const [from] of browserRoutePromotions) {
    const to = currentBrowserRoute(from);
    promoteWorkerConversation(from, to);
    await promoteWorkstreamConversation(from, to);
  }
  const retiredUnroutable = failUnroutableSleepingWorkers();
  const retiredStale = expireSleepingWorkers(
    Date.now(),
    (id) => inFlightCallsForWorkstream(id).length > 0,
  );
  if (retiredUnroutable + retiredStale > 0) {
    if (!(await persistCriticalSwarmNow()))
      throw new Error(
        "Could not persist the retirement of workers without durable conversations",
      );
    await restoreWorkstreams();
  }
  bridgeRecovering = true;
  const instance = http.createServer((req, res) => {
    if (bridgeRecovering) {
      json(
        res,
        503,
        { error: "bridge_recovering", retryable: true },
        originOf(req).origin,
      );
      return;
    }
    handle(req, res).catch((err: Error) => {
      logWarn(`bridge request failed: ${err.message}`);
      if (!res.headersSent)
        json(res, 500, { error: "internal" }, originOf(req).origin);
    });
  });
  instance.headersTimeout = 15_000;
  instance.requestTimeout = 30_000;

  for (const candidate of PORTS) {
    const bound = await new Promise<boolean>((resolve) => {
      const onError = (): void => resolve(false);
      instance.once("error", onError);
      instance.listen(candidate, "127.0.0.1", () => {
        instance.removeListener("error", onError);
        resolve(true);
      });
    });
    if (bound) {
      const address = instance.address();
      const actual =
        typeof address === "object" && address ? address.port : candidate;
      if (epoch !== bridgeLifecycleEpoch)
        return closeCancelledBridgeStart(instance, actual);
      server = instance;
      port = actual;
      instance.on("error", (err) =>
        logWarn(`bridge server error: ${err.message}`),
      );
      await ensureLocalToken();
      try {
        await restoreCommands();
      } catch (err) {
        if (server === instance) server = null;
        if (port === actual) port = null;
        bridgeRecovering = false;
        await new Promise<void>((resolve) => instance.close(() => resolve()));
        logWarn(
          `bridge startup recovery failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
      for (const row of workstreamStatus()) {
        if (
          row.autoAdvance &&
          row.conversationId &&
          !conversationsShownElsewhere.has(currentBrowserRoute(row.conversationId)) &&
          !["paused", "blocked", "archiving", "opening"].includes(row.phase)
        ) {
          await keepConversationAwake(
            row.conversationId,
            "managed workstream restored with auto-advance enabled",
          );
        }
      }
      if (epoch !== bridgeLifecycleEpoch)
        return closeCancelledBridgeStart(instance, actual);
      rearmRetainedCommandDeadlines();
      setAppSendInFlightProvider(appSendInFlight);
      dropSpawnRequestListener?.();
      dropSpawnRequestListener = onSpawnRequest((workers) => {
        for (const worker of workers)
          void queueWorkerBootstrap(
            worker.id,
            worker.task,
            worker.workstreamId,
            worker.runId,
          );
      });
      dropReviveRequestListener?.();
      dropReviveRequestListener = onReviveRequest(
        (revivals: WorkerRevival[]) => {
          for (const revival of revivals)
            queueWorkerRevival(
              revival.id,
              revival.conversationId,
              revival.runId,
            );
        },
      );
      dropSwarmEndListener?.();
      dropSwarmEndListener = onSwarmEnd((reason, _retired, runId) => {
        cancelWorkerCommands(reason, undefined, runId);
      });
      if (staleSwarmTimer) clearInterval(staleSwarmTimer);
      staleSwarmTimer = setInterval(() => {
        void sweepWorkstreams().catch((err: Error) =>
          logWarn(`workstream recovery failed: ${err.message}`),
        );
        void runStaleSwarmSweep().catch((err: Error) =>
          logWarn(`stale swarm sweep failed: ${err.message}`),
        );
        tabReap ??= reapBrowserTabs()
          .catch((err: Error) => logWarn(`tab reaper failed: ${err.message}`))
          .finally(() => {
            tabReap = null;
          });
        const observerSweepAt = Date.now();
        const managedOpenTurns = workstreamStatus().flatMap((row) => {
          if (
            !row.autoAdvance ||
            !row.conversationId ||
            ["paused", "blocked", "archiving", "opening"].includes(row.phase)
          )
            return [];
          const state = conversationTurnState(row.conversationId);
          return state.activeTurnId
            ? [
                {
                  conversationId: row.conversationId,
                  turnId: state.activeTurnId,
                },
              ]
            : [];
        });
        void closeStaleObserverTurns(observerSweepAt)
          .then(async (closed) => {
            if (closed === 0) return;
            let recoveryScheduled = false;
            for (const turn of managedOpenTurns) {
              const state = conversationTurnState(turn.conversationId);
              if (state.observerLostAt !== observerSweepAt) continue;
              recoveryScheduled =
                (await scheduleWorkstreamAfterTurn(
                  turn.conversationId,
                  turn.turnId,
                  "observer_lost",
                  observerSweepAt,
                  observerSweepAt,
                )) || recoveryScheduled;
              await keepConversationAwake(
                turn.conversationId,
                "managed workstream page observer went silent",
                true,
              );
            }
            if (recoveryScheduled) await sweepWorkstreams(observerSweepAt);
          })
          .catch((err: Error) =>
            logWarn(`stale observer turn sweep failed: ${err.message}`),
          );
      }, STALE_SWARM_SWEEP_MS);
      staleSwarmTimer.unref?.();
      bridgeRecovering = false;
      deliver();
      logInfo(`bridge listening on 127.0.0.1:${actual}`);
      changed();
      return actual;
    }
  }
  bridgeRecovering = false;
  logWarn(
    `bridge could not bind any of ports ${PORTS.join(", ")}; the browser extension will not connect`,
  );
  return null;
}

export async function stopBridge(): Promise<void> {
  if (!bridgeDesiredRunning && bridgeStopRequest) return bridgeStopRequest;
  if (!bridgeDesiredRunning && !server && !bridgeStartRequest) return;

  bridgeDesiredRunning = false;
  const epoch = ++bridgeLifecycleEpoch;
  const request = enqueueBridgeLifecycle(async () => {
    if (bridgeDesiredRunning || epoch !== bridgeLifecycleEpoch) return;
    const instance = server;
    if (!instance) return;
    if (browserPresenceTimer) clearTimeout(browserPresenceTimer);
    browserPresenceTimer = null;
    stopDriver();
    await stopScheduled();
    server = null;
    port = null;
    lastSeenAt = null;
    for (const command of commands) {
      if (command.timer) clearTimeout(command.timer);
      command.timer = null;
    }
    dropSwarmEndListener?.();
    dropSwarmEndListener = null;
    dropSpawnRequestListener?.();
    dropSpawnRequestListener = null;
    dropReviveRequestListener?.();
    dropReviveRequestListener = null;
    if (staleSwarmTimer) clearInterval(staleSwarmTimer);
    staleSwarmTimer = null;
    await workstreamSweep;
    await new Promise<void>((resolve) => {
      let settled = false;
      const force = setTimeout(() => {
        if (settled) return;
        instance.closeAllConnections();
        logWarn(
          "bridge drain timed out after 15s; forcing remaining connections closed",
        );
      }, 15_000);
      force.unref?.();
      const sweep = setInterval(() => instance.closeIdleConnections?.(), 100);
      sweep.unref?.();
      instance.closeIdleConnections?.();
      instance.close(() => {
        settled = true;
        clearInterval(sweep);
        clearTimeout(force);
        resolve();
      });
    });
    logInfo("bridge stopped");
    changed();
  });
  bridgeStopRequest = request;
  try {
    await request;
  } finally {
    if (bridgeStopRequest === request) bridgeStopRequest = null;
  }
}

export function shutdownBridge(): Promise<void> {
  bridgeShutdownRequested = true;
  return stopBridge();
}

function unredeemedSendFor(
  conversation: string,
): (Command & { spec: Extract<CommandSpec, { type: "send" }> }) | null {
  for (const command of commands) {
    if (
      command.spec.type !== "send" ||
      command.spec.conversationId !== conversation
    )
      continue;
    if (!workstreamCommandCurrent(command)) continue;
    if (command.owner !== null) continue;
    return command as Command & {
      spec: Extract<CommandSpec, { type: "send" }>;
    };
  }
  return null;
}

function stopTurnDirective(conversation: string): string | null {
  const command = unredeemedSendFor(conversation);
  return command && command.spec.stopFirst ? command.id : null;
}

const reloadAdvertised = new Set<string>();

function reloadDirective(conversation: string): string | null {
  const command = unredeemedSendFor(conversation);
  if (!command || !command.spec.reloadFirst || reloadAdvertised.has(command.id))
    return null;
  reloadAdvertised.add(command.id);
  if (reloadAdvertised.size > 256) {
    for (const id of reloadAdvertised) {
      if (reloadAdvertised.size <= 256) break;
      reloadAdvertised.delete(id);
    }
  }
  return command.id;
}

const sendVerifyHorizons = new Map<string, number>();

function sendVerifyHorizon(id: string): number {
  return sendVerifyHorizons.get(id) ?? SEND_VERIFY_HORIZON_MS;
}

function pruneSendVerifyHorizons(): void {
  if (sendVerifyHorizons.size <= 256) return;
  for (const id of sendVerifyHorizons.keys()) {
    if (
      !commands.some((command) => command.id === id) &&
      !commandReceipts.some((receipt) => receipt.id === id)
    ) {
      sendVerifyHorizons.delete(id);
    }
  }
}

function appSendInFlight(
  conversation: string,
  firstTurnForConversation: boolean,
): boolean {
  return commands.some((command) => {
    const spec = command.spec;
    const target =
      spec.type === "send" || spec.type === "revive"
        ? spec.conversationId
        : null;
    if (target !== null) return target === conversation;
    return firstTurnForConversation;
  });
}

async function turnStartAfter(
  conversation: string,
  since: number,
): Promise<number | null> {
  const live = liveConversations().find(
    (entry) => entry.conversationId === conversation,
  );
  const sessionId =
    live?.sessionId ??
    (await findSessionByConversation(conversation))?.id ??
    null;
  if (!sessionId) return null;
  try {
    const recent = await readRecentEvents(sessionId, 256, {
      kinds: ["turn_start"],
    });
    for (let at = recent.length - 1; at >= 0; at--) {
      const event = recent[at];
      if (!event || event.kind !== "turn_start") continue;
      const time = Number(event.time);
      if (Number.isFinite(time) && time >= since - 2_000) return time;
    }
  } catch (err) {
    logWarn(
      `bridge: could not read events to verify a send — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return null;
}

function classifySendFailure(reason: string): { state: string; hint: string } {
  if (reason.includes("chatgpt_verification_challenge")) {
    return {
      state: "external_verification_required",
      hint:
        "ChatGPT is showing a browser verification challenge rather than a working composer. " +
        "The app did not send this prompt or bypass the challenge. Complete the verification in the paired browser, then explicitly start a new run.",
    };
  }
  if (
    reason.includes("composer already holds") ||
    reason.includes("stale app-typed draft")
  ) {
    return {
      state: "draft_left_in_composer",
      hint: "An unsent draft is wedged in that chat's composer. A draft matching nothing this app typed is preserved as user work; one the app manufactured resisted clearing. Clear or send it in the browser, then retry.",
    };
  }
  if (reason.includes("never exposed a usable composer")) {
    return {
      state: "no_live_composer_tab",
      hint: "No tab produced a usable composer for this chat — a frozen duplicate tab is the usual cause. Retrying reopens the conversation in a fresh tab; stale duplicates are closed by the extension when a live tab claims.",
    };
  }
  if (reason.includes("tool call(s) in flight")) {
    return {
      state: "refused",
      hint: "The page refuses to type while local tool calls are running, and an unattributed call counts against every chat. Wait for the in-flight calls to settle (watch pendingTools on POST /send), then retry.",
    };
  }
  if (reason.includes("did not report back in time")) {
    return {
      state: "expired",
      hint: "No page redeemed and acknowledged the command within its deadline — a frozen tab or a closed browser is the usual cause. Retry once; the app opens the chat in a fresh tab.",
    };
  }
  return {
    state: "failed",
    hint: "Retry once; if this repeats, read the reason — it names the page-side cause.",
  };
}

function specKey(spec: CommandSpec): string {
  if (spec.type === "worker") return `worker:${spec.agent}`;
  if (spec.type === "revive") return `revive:${spec.agent}`;
  if (spec.type === "send")
    return `send:${spec.conversationId ?? "a fresh chat"}`;
  return `resume:${spec.sessionId}`;
}

function commandKey(spec: CommandSpec): string {
  if (spec.type === "resume") return specKey(spec);
  if (spec.type === "send") return `send:${spec.nonce}`;
  return `${specKey(spec)}:${spec.runId}`;
}

const commandPhase = (command: Command): CommandPhase =>
  command.claimedAt === null ? "queued" : "leased";

function durableCommand(command: Command): DurableCommandRecord {
  return {
    id: command.id,
    spec: command.spec,
    createdAt: command.createdAt,
    phase: commandPhase(command),
    claimedAt: command.claimedAt,
    owner: command.owner,
    lastError: command.lastError,
  };
}

function pruneReceipts(now = Date.now()): void {
  commandReceipts = commandReceipts
    .filter((receipt) => now - receipt.completedAt <= COMMAND_TTL_MS)
    .slice(-MAX_COMMAND_RECEIPTS);
}

function commandSnapshot(
  options: {
    commandOverride?: { command: Command; record: DurableCommandRecord };
    removeCommandId?: string;
    addReceipt?: CommandReceipt;
  } = {},
): DurableCommandSnapshot {
  const { commandOverride, removeCommandId, addReceipt } = options;
  const snapshotCommands = [
    ...commands,
    ...[...commandRetirementsAwaitingBroker.values()].filter(
      (held) => !commands.some((command) => command.id === held.id),
    ),
  ];
  const records = snapshotCommands
    .filter((command) => command.id !== removeCommandId)
    .map((command) =>
      commandOverride?.command === command
        ? commandOverride.record
        : durableCommand(command),
    );
  let receipts = commandReceipts.filter(
    (receipt) => Date.now() - receipt.completedAt <= COMMAND_TTL_MS,
  );
  if (addReceipt) {
    receipts = [
      ...receipts.filter((receipt) => receipt.id !== addReceipt.id),
      addReceipt,
    ];
  }
  receipts = receipts.slice(-MAX_COMMAND_RECEIPTS);
  return { version: 6, commands: records, receipts };
}

function persistCommands(): void {
  writeDurableSoon(COMMANDS_STATE, commandSnapshot());
}

async function persistCommandLease(
  command: Command,
  owner: string | null,
  claimedAt: number,
): Promise<boolean> {
  const earlier = commandLeaseWrites.get(command.id);
  if (earlier) {
    await earlier;
    if (!commands.includes(command)) return false;
    if (owner !== null && command.owner !== null && command.owner !== owner)
      return false;
    return persistCommandLease(command, owner, claimedAt);
  }
  if (!commands.includes(command)) return false;
  if (owner !== null && command.owner !== null && command.owner !== owner)
    return false;
  const work = (async (): Promise<boolean> => {
    const lastError =
      owner && command.lastError === BROWSER_VERIFICATION_PAGE
        ? null
        : command.lastError;
    const record: DurableCommandRecord = {
      ...durableCommand(command),
      phase: "leased",
      claimedAt,
      owner,
      lastError,
    };
    try {
      await writeDurableNow(
        COMMANDS_STATE,
        commandSnapshot({ commandOverride: { command, record } }),
      );
    } catch (err) {
      persistCommands();
      logWarn(
        `bridge: could not persist the lease for ${specKey(command.spec)} — ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
    if (!commands.includes(command)) return false;
    command.claimedAt = claimedAt;
    command.owner = owner;
    if (owner && command.lastError === BROWSER_VERIFICATION_PAGE)
      command.lastError = null;
    return true;
  })();
  commandLeaseWrites.set(command.id, work);
  try {
    return await work;
  } finally {
    if (commandLeaseWrites.get(command.id) === work)
      commandLeaseWrites.delete(command.id);
  }
}

type RevivalRedeemResult =
  "ok" | "stale" | "taken" | "broker-not-durable" | "lease-not-durable";

async function persistRevivalRedeem(
  command: Command,
  client: string,
  claimedAt: number,
): Promise<RevivalRedeemResult> {
  const earlier = commandRedeems.get(command.id);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  commandRedeems.set(command.id, gate);
  try {
    if (earlier) await earlier;
    if (!commands.includes(command)) return "stale";
    if (command.owner && command.owner !== client) return "taken";
    if (command.spec.type !== "revive") return "stale";

    const revival = revivalFor(command.spec.agent, command.spec.runId);
    if (!revival || revival.conversationId !== command.spec.conversationId)
      return "stale";
    if (!claimWorkerRevival(command.spec.agent, command.spec.conversationId))
      return "stale";

    let brokerDurable = false;
    try {
      brokerDurable = await persistCriticalSwarmNow();
    } catch (err) {
      logWarn(
        `bridge: could not persist the broker claim for ${specKey(command.spec)} — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!brokerDurable) {
      if (
        rollbackWorkerRevivalClaim(
          command.spec.agent,
          command.spec.conversationId,
        )
      ) {
        try {
          await persistCriticalSwarmNow();
        } catch (err) {
          logWarn(
            `bridge: could not persist rollback of ${specKey(command.spec)} claim — ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      return "broker-not-durable";
    }

    if (!(await persistCommandLease(command, client, claimedAt))) {
      if (command.owner && command.owner !== client) return "taken";
      return "lease-not-durable";
    }
    return "ok";
  } finally {
    release();
    if (commandRedeems.get(command.id) === gate)
      commandRedeems.delete(command.id);
  }
}

function receiptFor(id: string): CommandReceipt | null {
  pruneReceipts();
  return commandReceipts.find((receipt) => receipt.id === id) ?? null;
}

function receiptReply(receipt: CommandReceipt): Record<string, unknown> {
  return {
    ok: true,
    final: true,
    committed: receipt.committed,
    outcome: receipt.outcome,
    conversationId: receipt.conversationId,
    error: receipt.error,
  };
}

async function finalizeCommand(
  command: Command,
  receipt: CommandReceipt,
): Promise<boolean> {
  if (!commands.includes(command)) return receiptFor(receipt.id) !== null;
  try {
    await writeDurableNow(
      COMMANDS_STATE,
      commandSnapshot({ removeCommandId: command.id, addReceipt: receipt }),
    );
  } catch (err) {
    logWarn(
      `bridge: could not persist the final receipt for ${specKey(command.spec)} — ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
  if (command.timer) clearTimeout(command.timer);
  command.timer = null;
  commands = commands.filter((entry) => entry !== command);
  commandReceipts = [
    ...commandReceipts.filter((entry) => entry.id !== receipt.id),
    receipt,
  ].slice(-MAX_COMMAND_RECEIPTS);
  changed();
  return true;
}

function queue(spec: CommandSpec, preparedId: string | null = null): Command {
  const key = commandKey(spec);
  const existing = commands.find((command) => commandKey(command.spec) === key);
  if (existing) {
    const superseded = JSON.stringify(existing.spec) !== JSON.stringify(spec);
    if (superseded) {
      if (existing.claimedAt !== null) return existing;
      existing.createdAt = Date.now();
      existing.claimedAt = null;
      existing.owner = null;
      if (existing.timer) clearTimeout(existing.timer);
      existing.timer = null;
      existing.spec = spec;
      existing.lastError = null;
    }
    changed();
    persistCommands();
    return existing;
  }
  const command: Command = {
    id: preparedId ?? randomBytes(8).toString("hex"),
    spec,
    createdAt: Date.now(),
    claimedAt: null,
    timer: null,
    lastError: null,
    owner: null,
  };
  commands.push(command);
  if (commands.length > MAX_COMMANDS) {
    const oldest = commands[0];
    if (oldest)
      drop(
        oldest,
        "the command queue was full and this was the oldest entry in it",
      );
  }
  changed();
  persistCommands();
  return command;
}

export type ResumeStage =
  "handoff-pending" | "opening" | "waiting-for-browser" | "done" | "failed";

export interface ResumeJobView {
  sessionId: string;
  stage: ResumeStage;
  startedAt: number;
  busy: boolean;
  handoffId: string | null;
  error: string | null;
}

const RUNNING_STAGES = new Set<ResumeStage>([
  "handoff-pending",
  "opening",
  "waiting-for-browser",
]);

const sessionTokens = new Map<string, string>();

function rememberToken(sessionId: string, token: string): void {
  sessionTokens.set(sessionId, token);
  if (sessionTokens.size > 50) {
    const oldest = sessionTokens.keys().next();
    if (!oldest.done) sessionTokens.delete(oldest.value);
  }
}

export function resumeJobFor(sessionId: string): ResumeJobView | null {
  const token = sessionTokens.get(sessionId);
  const entry =
    (token ? continuationByToken(token) : null) ??
    continuationForSession(sessionId);
  if (!entry) return null;
  const command = commands.find(
    (cmd) => cmd.spec.type === "resume" && cmd.spec.sessionId === sessionId,
  );
  const stage: ResumeStage =
    entry.state === "committed"
      ? "done"
      : entry.state === "aborted"
        ? "failed"
        : entry.state === "awaiting-summary"
          ? "handoff-pending"
          : command && !isLeased(command) && !openInBrowser
            ? "waiting-for-browser"
            : "opening";
  return {
    sessionId,
    stage,
    startedAt: entry.openedAt,
    busy: RUNNING_STAGES.has(stage),
    handoffId: entry.handoffId,
    error: entry.error,
  };
}

function contextView(autoAllowed = true): {
  auto: boolean;
  threshold: number;
  warn: number;
  limit: number;
} {
  const config = getConfig();
  return {
    auto: autoAllowed && config.compaction.auto,
    threshold: config.compaction.autoTokens,
    warn: config.sessions.advisoryTokens,
    limit: config.sessions.limitTokens,
  };
}

export function cancelResume(sessionId: string): boolean {
  const token = sessionTokens.get(sessionId);
  const entry = token
    ? continuationByToken(token)
    : continuationForSession(sessionId);
  const aborted = entry ? abortContinuation(entry.token, "cancelled") : false;
  const queued = commands.find(
    (command) =>
      command.spec.type === "resume" && command.spec.sessionId === sessionId,
  );
  const afterAbort = entry ? continuationByToken(entry.token) : null;
  if (
    !aborted &&
    (afterAbort?.state === "committing" || afterAbort?.state === "committed")
  ) {
    return false;
  }
  if (queued) {
    commands = commands.filter((command) => command !== queued);
    if (queued.timer) clearTimeout(queued.timer);
    queued.timer = null;
    persistCommands();
    logInfo(`bridge: cancelled the queued fresh chat for ${sessionId}`);
  }
  if (!aborted && !queued) return false;
  changed();
  return true;
}

export async function cancelResumeNow(sessionId: string): Promise<boolean> {
  const token = sessionTokens.get(sessionId);
  const entry = token
    ? continuationByToken(token)
    : continuationForSession(sessionId);
  const queued =
    commands.find(
      (command) =>
        command.spec.type === "resume" && command.spec.sessionId === sessionId,
    ) ?? null;

  if (entry?.state === "committing" || entry?.state === "committed")
    return false;
  let aborted = false;
  if (entry && entry.state !== "aborted") {
    aborted = await abortContinuationNow(entry.token, "cancelled");
    const afterAbort = continuationByToken(entry.token);
    if (
      !aborted &&
      (afterAbort?.state === "committing" || afterAbort?.state === "committed")
    )
      return false;
  }
  if (!entry && !queued) return false;

  if (queued) {
    if (queued.timer) clearTimeout(queued.timer);
    queued.timer = null;
    try {
      await writeDurableNow(
        COMMANDS_STATE,
        commandSnapshot({ removeCommandId: queued.id }),
      );
    } catch (err) {
      logWarn(
        `bridge: resume ${sessionId} was aborted but its command retirement will retry — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    commands = commands.filter((command) => command !== queued);
    logInfo(`bridge: cancelled the queued fresh chat for ${sessionId}`);
  }
  if (!aborted && entry?.state !== "aborted" && !queued) return false;
  changed();
  return true;
}

export async function queueWorkerBootstrap(
  agent: string,
  task: string,
  workstreamId: string,
  runId: string,
): Promise<BridgeCommand | null> {
  if (!runIsActive(runId)) return null;
  const spec: Extract<CommandSpec, { type: "worker" }> = {
    type: "worker",
    agent,
    task,
    runId,
    workstreamId,
  };
  const existing = commands.find(
    (candidate) => commandKey(candidate.spec) === commandKey(spec),
  );
  if (existing) {
    deliver();
    return describe(existing, null);
  }
  const commandId = randomBytes(8).toString("hex");
  const reserved = await reserveWorkstream(
    workstreamId,
    task,
    commandId,
    false,
  );
  if (!reserved.ok) {
    failAgent(
      agent,
      `the worker workstream ${workstreamId} could not be reserved (${reserved.code})`,
      undefined,
      { runId },
    );
    return null;
  }
  const racedExisting = commands.find(
    (candidate) => commandKey(candidate.spec) === commandKey(spec),
  );
  if (racedExisting) {
    const rebound = await reserveWorkstream(
      workstreamId,
      task,
      racedExisting.id,
      false,
    );
    if (!rebound.ok) {
      failAgent(
        agent,
        `the worker workstream ${workstreamId} could not bind its existing bootstrap (${rebound.code})`,
        undefined,
        { runId },
      );
      return null;
    }
    deliver();
    return describe(racedExisting, null);
  }
  const command = queue(spec, commandId);
  deliver();
  return describe(command, null);
}

export function queueWorkerRevival(
  agent: string,
  conversationId: string,
  runId: string,
): BridgeCommand | null {
  if (!runIsActive(runId) || !conversationId) return null;
  const command = queue({ type: "revive", agent, conversationId, runId });
  deliver();
  return describe(command, null);
}

let workstreamSweep: Promise<void> | null = null;
const WORKSTREAM_RATE_LIMIT_BACKOFF_MS = 45_000;
const WORKSTREAM_RATE_LIMIT_JITTER_MS = 30_000;
const FRESH_CHAT_BACKOFF_MAX_MS = 60 * 60_000;
const freshChatBackoff = { until: 0, strikes: 0 };

function freshChatThrottled(error: string | null | undefined): boolean {
  const text = error ?? "";
  return (
    text.includes("chatgpt_rate_limited") ||
    text.includes("did not accept the bootstrap send") ||
    text.includes("never exposed a usable composer") ||
    (text.includes(SENT_WAITING_FOR_CONVERSATION) &&
      freshChatBackoff.strikes > 0)
  );
}

function strikeFreshChatBackoff(now: number): number {
  freshChatBackoff.strikes += 1;
  const delay = Math.min(
    FRESH_CHAT_BACKOFF_MAX_MS,
    WORKSTREAM_RATE_LIMIT_BACKOFF_MS * 2 ** (freshChatBackoff.strikes - 1),
  );
  freshChatBackoff.until = Math.max(
    freshChatBackoff.until,
    now + delay + Math.floor(Math.random() * WORKSTREAM_RATE_LIMIT_JITTER_MS),
  );
  return freshChatBackoff.until;
}
function workstreamCommandCurrent(command: Command): boolean {
  if (
    command.spec.type === "send" &&
    command.spec.nonce === `open-${command.id}`
  ) {
    return workstreamStatus().some(
      (row) =>
        !row.claimReleased &&
        row.commandId === command.id &&
        (row.phase === "opening" || row.phase === "active"),
    );
  }
  if (
    command.spec.type !== "send" ||
    !/^(advance|revive|replace)-wl_/.test(command.spec.nonce)
  )
    return true;
  const nonce = command.spec.nonce;
  return (
    workstreamStatus().some(
      (row) => !row.claimReleased && row.actionId === nonce,
    ) || autoAdvancingWorkstreamForCommand(command.id)
  );
}
async function releaseArchivesWithoutExtension(reason: string): Promise<void> {
  for (const row of workstreamStatus()) {
    if (row.phase !== "archiving" || !row.actionId) continue;
    if (runningToolCallsForWorkstream(row.id) > 0) continue;
    if (await finishWorkstreamArchive(row.id, row.actionId, reason)) {
      logWarn(
        `workstream ${row.id}: ${reason}; old conversation retired without confirmed archive; replacement pending browser availability`,
      );
    }
  }
}

export async function sweepWorkstreams(now = Date.now()): Promise<void> {
  if (workstreamSweep) return workstreamSweep;
  workstreamSweep = (async () => {
    if (await browserDisconnected()) {
      await releaseArchivesWithoutExtension("browser explicitly disconnected");
      return;
    }
    for (const row of workstreamStatus()) {
      if (
        !row.commandId ||
        !(
          row.phase === "opening" ||
          (row.phase === "active" && row.actionId === null)
        )
      )
        continue;
      const commandId = row.commandId;
      const receipt = receiptFor(commandId);
      const liveCommand = commands.some((command) => command.id === commandId);
      if (receipt?.committed && receipt.conversationId) {
        await bindWorkstreamFrontend(commandId, receipt.conversationId);
        await completeWorkstreamReplacementReceipt(
          commandId,
          receipt.conversationId,
        );
      } else if (
        row.phase === "active" &&
        receipt &&
        !receipt.committed &&
        row.conversationId === null
      ) {
        if (await reopenUnsentWorkstreamReplacement(row.id, commandId))
          logWarn(
            `workstream ${row.id}: unsent bootstrap ${commandId}; re-entered opening retry`,
          );
      } else if (
        row.phase === "active" &&
        ((receipt && !receipt.committed) || (!liveCommand && !receipt))
      ) {
        await releaseFailedWorkstreamReplacementBind(row.id, commandId);
      }
    }
    for (const row of workstreamStatus()) {
      if (
        row.phase !== "blocked" ||
        row.conversationId !== null ||
        row.actionId !== null ||
        !row.commandId
      )
        continue;
      const receipt = receiptFor(row.commandId);
      if (
        receipt &&
        !receipt.committed &&
        receipt.client === null &&
        !commands.some((command) => command.id === row.commandId) &&
        (await releaseUnredeemedBlockedBootstrap(row.id, row.commandId))
      ) {
        logWarn(
          `workstream ${row.id}: unredeemed bootstrap released; checking exact original claimant before replacement`,
        );
      }
    }
    for (const row of workstreamStatus()) {
      if (
        row.phase !== "active" ||
        row.conversationId !== null ||
        row.actionId !== null ||
        !row.lateCommandId
      )
        continue;
      const receipt = receiptFor(row.lateCommandId);
      if (
        receipt &&
        !receipt.committed &&
        (await reopenUnsentWorkstreamReplacement(row.id, row.lateCommandId))
      )
        logWarn(
          `workstream ${row.id}: recovered a stranded unbound claim from failed bootstrap ${receipt.id}`,
        );
    }
    for (const row of workstreamStatus()) {
      if (
        (row.phase !== "active" &&
          !(
            row.phase === "opening" && row.actionId === `open-${row.commandId}`
          )) ||
        row.conversationId ||
        !row.commandId ||
        !row.actionId
      )
        continue;
      const receipt = receiptFor(row.commandId);
      if (receipt && !receipt.committed)
        await blockWorkstreamAction(
          row.id,
          row.actionId,
          receipt.error ?? "initial_delivery_failed",
        );
    }
    const injecting = getConfig().autoContinue;
    const actions = await nextWorkstreamActions(
      now,
      injecting,
      now < sendBlockedUntil(now),
    );
    for (const command of [...commands]) {
      if (
        command.spec.type === "send" &&
        /^(advance|revive|replace)-wl_/.test(command.spec.nonce) &&
        (!injecting || !workstreamCommandCurrent(command))
      ) {
        drop(
          command,
          injecting
            ? "workstream activity or takeover superseded recovery"
            : "auto-continuation is off",
        );
      }
    }
    if (!injecting) return;
    if (await browserDisconnected()) return;
    for (const row of actions) {
      const actionId = row.actionId!;
      if (!currentWorkstreamAction(row.id, actionId)) continue;
      if (row.phase === "archiving") {
        if (!row.conversationId || !browserPresent()) {
          await releaseArchivesWithoutExtension(
            !row.conversationId
              ? "no browser conversation exists to archive"
              : "browser extension is not active to acknowledge the archive",
          );
          continue;
        }
        if (
          row.nextCheck <= now &&
          runningToolCallsForWorkstream(row.id) === 0
        ) {
          if (
            await finishWorkstreamArchive(
              row.id,
              actionId,
              "archive acknowledgment deadline expired",
            )
          )
            logWarn(
              `workstream ${row.id}: archive ACK deadline expired; old browser route retired unarchived`,
            );
          continue;
        }
        continue;
      }
      if (row.commandId) {
        const receipt = receiptFor(row.commandId);
        const liveCommand = commands.some(
          (command) => command.id === row.commandId,
        );
        if (
          row.phase === "opening" &&
          actionId.startsWith("replace-") &&
          !liveCommand &&
          !receipt
        ) {
          if (row.autoAdvance) {
            await retryFailedWorkstreamReplacementDelivery(
              row.id,
              actionId,
              row.commandId,
              now + RECOVERY_BACKOFF_MS[0],
            );
          } else {
            await blockWorkstreamAction(
              row.id,
              actionId,
              "replacement_delivery_state_lost",
            );
          }
          continue;
        }
        if (row.phase === "opening" && receipt && !receipt.committed) {
          if (receipt.conversationId)
            await queueFailedBootstrapArchive(
              row.id,
              row.commandId,
              receipt.conversationId,
            );
          if (!freshChatThrottled(receipt.error))
            noteUsageLimitSignal(receipt.error, receipt.completedAt);
          if (actionId.startsWith("replace-")) {
            if (row.autoAdvance) {
              const rateLimited = freshChatThrottled(receipt.error);
              const retryAt = rateLimited
                ? strikeFreshChatBackoff(now)
                : now + RECOVERY_BACKOFF_MS[0];
              await retryFailedWorkstreamReplacementDelivery(
                row.id,
                actionId,
                row.commandId,
                retryAt,
              );
              if (rateLimited)
                logWarn(
                  `workstream ${row.id}: ChatGPT throttled a fresh chat; holding all fresh chats ${Math.round((retryAt - now) / 1000)}s (strike ${freshChatBackoff.strikes})`,
                );
            } else {
              await blockWorkstreamAction(
                row.id,
                actionId,
                receipt.error ?? "replacement_failed",
              );
            }
          } else {
            await blockWorkstreamAction(
              row.id,
              actionId,
              receipt.error ?? "replacement_failed",
            );
          }
        } else if (
          ((receipt && !receipt.committed) || (!receipt && !liveCommand)) &&
          ["advancing", "recovering"].includes(row.phase)
        ) {
          await releaseFailedWorkstreamDelivery(
            row.id,
            actionId,
            row.commandId,
            now,
            Boolean(
              receipt &&
              !receipt.committed &&
              receipt.error &&
              receipt.client !== null &&
              browserPresent() &&
              (classifySendFailure(receipt.error).state ===
                "no_live_composer_tab" ||
                receipt.error.includes("native-insert-no-text")),
            ),
          );
        } else if (
          receipt?.committed &&
          ["recovering", "advancing"].includes(row.phase)
        ) {
          await noteWorkstreamRecoveryDelivered(
            row.id,
            actionId,
            row.commandId,
            receipt.completedAt,
          );
        }
        continue;
      }
      if (
        row.phase === "advancing" &&
        runningToolCallsForWorkstream(row.id) > 0
      ) {
        continue;
      }
      const existing = commands.find(
        (command) =>
          command.spec.type === "send" && command.spec.nonce === actionId,
      );
      if (!existing && row.phase === "opening" && !browserPresent()) continue;
      if (!existing && row.phase === "opening" && now < freshChatBackoff.until)
        continue;
      if (!existing && now < sendBlockedUntil(now)) continue;
      if (!existing && workstreamSendsHeldBySchema(now)) continue;
      const connector = getConfig().tunnel.connectorName;
      if (!existing && !connector) {
        await blockWorkstreamAction(
          row.id,
          actionId,
          "connector_name_unset: set this connector's ChatGPT name in Settings, so workstream messages can name it",
        );
        continue;
      }
      const inherited =
        !existing && row.phase === "opening"
          ? await inheritedExecutionRecord(row.id, row.sessionId)
          : "";
      const command =
        existing ??
        queue({
          type: "send",
          conversationId: row.phase === "opening" ? null : row.conversationId,
          text: workstreamPrompt(row, connector, inherited),
          nonce: actionId,
          stopFirst: row.phase === "recovering",
          reloadFirst:
            row.phase === "recovering" &&
            !pageReporting(row.conversationId!, now),
        });
      await persistConversationKeys();
      await writeDurableNow(COMMANDS_STATE, commandSnapshot());
      if (!(await recordWorkstreamCommand(row.id, actionId, command.id))) {
        drop(command, "workstream action superseded before delivery");
        continue;
      }
      logInfo(
        `workstream ${row.id}: ${row.phase} attempt=${row.attempts} conversation=${row.conversationId ?? "new"}`,
      );
      if (server) void deliver();
    }
  })();
  try {
    await workstreamSweep;
  } finally {
    workstreamSweep = null;
  }
}

export function queueSend(
  conversationId: string | null,
  text: string,
  options: { stopFirst?: boolean; reloadFirst?: boolean } = {},
): BridgeCommand | null {
  const body = text.trim();
  if (!body || body.length > MAX_SEND_CHARS) return null;
  const command = queue({
    type: "send",
    conversationId,
    text: body,
    nonce: randomBytes(8).toString("hex"),
    stopFirst: options.stopFirst === true,
    reloadFirst: options.reloadFirst === true,
  });
  void deliver();
  return describe(command, null);
}

export function queueResume(
  sessionId: string,
  token: string,
): BridgeCommand | null {
  const command = queueResumeCommand(sessionId, token);
  void deliver();
  return describe(command, null);
}

function queueResumeCommand(sessionId: string, token: string): Command {
  rememberToken(sessionId, token);
  const command = queue({ type: "resume", sessionId, token });
  changed();
  return command;
}

let openInBrowser: ((url: string) => Promise<string | void>) | null = null;

export function setBrowserOpener(
  open: ((url: string) => Promise<string | void>) | null,
): void {
  openInBrowser = open;
}

export interface BrowserTabs {
  list(): Promise<Array<{ id: string; url: string; title?: string }>>;
  close(id: string): Promise<void>;
}
let browserTabs: BrowserTabs | null = null;

export function setBrowserTabs(tabs: BrowserTabs | null): void {
  browserTabs = tabs;
}

const commandTabTargets = new Map<string, string>();

let closeInBrowser: ((url: string) => Promise<void>) | null = null;

export function setBrowserCloser(
  close: ((url: string) => Promise<void>) | null,
): void {
  closeInBrowser = close;
}

function openedUrlFor(command: Command): string {
  return commandUrl(
    command.id,
    command.spec.type === "revive" || command.spec.type === "send"
      ? command.spec.conversationId
      : null,
  );
}

export function commandUrl(id: string, conversationId?: string | null): string {
  const marker = `clf=${encodeURIComponent(id)}`;
  const base = conversationId
    ? `https://chatgpt.com/c/${encodeURIComponent(conversationId)}`
    : "https://chatgpt.com/";
  return `${base}?${marker}#${marker}`;
}

async function deliver(): Promise<void> {
  try {
    await deliverOne();
  } catch (err) {
    logWarn(
      `bridge command delivery failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function deliverOne(): Promise<void> {
  tidyCommands();
  const command = nextDeliverable();
  if (!command) return;
  if (tryInProgress()) {
    setTimeout(() => void deliver(), 5_000);
    return;
  }
  if (!openInBrowser) {
    drop(command, "this app has no way to open a browser window", true);
    return;
  }
  const claimedAt = Date.now();
  if (!(await persistCommandLease(command, null, claimedAt))) return;
  armDeadline(command);
  changed();
  const url = openedUrlFor(command);
  if (command.spec.type === "resume") noteResumeOpening(command.spec.token);
  const intoExistingChat =
    command.spec.type === "revive" ||
    (command.spec.type === "send" && command.spec.conversationId !== null);
  logInfo(
    intoExistingChat
      ? `bridge: reopening the ChatGPT chat of ${specKey(command.spec)}`
      : `bridge: opening a fresh ChatGPT chat for ${specKey(command.spec)}`,
  );
  try {
    const target = await openInBrowser(url);
    if (typeof target === "string" && target)
      commandTabTargets.set(command.id, target);
  } catch (err) {
    const why = `the browser could not be opened (${err instanceof Error ? err.message : String(err)})`;
    command.lastError = why;
    drop(command, why, command.owner === null);
    await deliver();
  }
}

function waitingForRevivalReadiness(command: Command): boolean {
  return (
    command.spec.type === "revive" &&
    command.claimedAt !== null &&
    command.owner === null
  );
}

const REVIVAL_READINESS_MS = 10 * 60_000;

function commandDeadlineDelay(
  command: Command,
  now = Date.now(),
): number | null {
  const claimedAt = command.claimedAt ?? now;
  if (waitingForRevivalReadiness(command))
    return claimedAt + REVIVAL_READINESS_MS - now;
  if (command.lastError === SENT_WAITING_FOR_CONVERSATION)
    return claimedAt + WORKSTREAM_SENT_IDENTITY_DEADLINE_MS - now;
  return claimedAt + commandAckDeadlineMs(command.spec) - now;
}

function armDeadline(
  command: Command,
  delay = commandDeadlineDelay(command),
): void {
  if (command.timer) clearTimeout(command.timer);
  if (delay === null) {
    command.timer = null;
    return;
  }
  command.timer = setTimeout(
    () => {
      command.timer = null;
      expire(command);
    },
    Math.max(1, delay),
  );
  command.timer.unref?.();
}

function rearmRetainedCommandDeadlines(): void {
  const now = Date.now();
  const expired: Command[] = [];
  for (const command of commands) {
    if (command.claimedAt === null || command.timer) continue;
    const remaining = commandDeadlineDelay(command, now);
    if (remaining === null) continue;
    if (remaining > 0) armDeadline(command, remaining);
    else expired.push(command);
  }
  for (const command of expired) expire(command);
}

function expire(command: Command): void {
  if (!commands.includes(command)) return;
  const spec = command.spec;
  if (spec.type === "resume") {
    const continuation = continuationByToken(spec.token);
    if (continuation?.state === "committed" && continuation.to) {
      const receipt: CommandReceipt = {
        id: command.id,
        client: command.owner,
        conversationId: continuation.to,
        outcome: "committed",
        committed: true,
        error: null,
        completedAt: Date.now(),
      };
      void finalizeCommand(command, receipt).then((stored) => {
        if (stored) deliver();
        else if (commands.includes(command)) armDeadline(command, 5_000);
      });
      return;
    }
    if (continuation?.state === "committing") {
      armDeadline(command, 1_000);
      return;
    }
  }
  if (
    spec.type === "worker" &&
    !pendingWorkerSpawns().some(
      (worker) => worker.id === spec.agent && worker.runId === spec.runId,
    )
  ) {
    retire(command, "its worker is bound and running");
    return;
  }
  if (spec.type === "revive" && !revivalFor(spec.agent, spec.runId)) {
    retire(command, "its worker is no longer waiting to be woken");
    return;
  }
  const timeoutError =
    command.lastError === BROWSER_VERIFICATION_PAGE
      ? `the chat this app opened did not report back in time. ${BROWSER_VERIFICATION_PAGE}`
      : command.lastError;
  if (
    spec.type === "send" &&
    spec.conversationId === null &&
    /^(advance|revive|replace)-wl_/.test(spec.nonce) &&
    browserTabs &&
    commandTabTargets.has(command.id)
  ) {
    void bindSentFreshCommand(command)
      .catch((err: Error) => {
        logWarn(
          `bridge: could not inspect the tab of ${specKey(spec)} — ${err.message}`,
        );
        return `Could not inspect the command tab at the delivery deadline: ${err.message}`;
      })
      .then((reason) => {
        if (!reason || !commands.includes(command)) return;
        const details =
          timeoutError && command.lastError !== reason
            ? `${timeoutError} ${reason}`
            : reason;
        drop(command, details);
        deliver();
      });
    return;
  }
  let reason = timeoutError;
  if (!reason && command.owner !== null)
    reason =
      "The page redeemed this command but its delivery receipt did not reach the app by the deadline.";
  drop(
    command,
    reason ??
      (browserPresent()
        ? "the chat this app opened did not report back in time"
        : "the browser extension is not active; no ChatGPT page can redeem this command"),
  );
  deliver();
}

function tabConversation(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "chatgpt.com") return null;
    const route = /^\/c\/([^/?#]+)/.exec(parsed.pathname)?.[1] ?? null;
    return conversationId(route === null ? null : decodeURIComponent(route));
  } catch {
    return null;
  }
}

async function bindSentFreshCommand(command: Command): Promise<string | null> {
  const target = commandTabTargets.get(command.id);
  if (!browserTabs || !target)
    return "The command tab could not be identified at the delivery deadline.";
  const tab = (await browserTabs.list()).find((entry) => entry.id === target);
  if (!commands.includes(command)) return null;
  if (!tab)
    return "The browser no longer listed the command tab at the delivery deadline.";
  if (!tab.url || tab.url === "about:blank")
    return "The command tab was blank at the delivery deadline.";
  if (tab.title === "Just a moment...") return BROWSER_VERIFICATION_PAGE;
  const shown = tabConversation(tab.url);
  if (!shown)
    return "The command tab had no ChatGPT conversation at the delivery deadline.";
  const conversation = currentBrowserRoute(shown);
  const receipt: CommandReceipt = {
    id: command.id,
    client: command.owner,
    conversationId: conversation,
    outcome: "committed",
    committed: true,
    error: null,
    completedAt: Date.now(),
  };
  await bindCommandConversationKey(command.id, conversation);
  await bindWorkstreamFrontend(command.id, conversation);
  noteAppOriginatedSend(
    conversation,
    receipt.completedAt,
    sendVerifyHorizon(command.id),
  );
  if (!(await finalizeCommand(command, receipt))) {
    armDeadline(command, 5_000);
    return null;
  }
  await completeWorkstreamReplacementReceipt(command.id, conversation);
  commandTabTargets.delete(command.id);
  logWarn(
    `bridge: ${specKey(command.spec)} never acknowledged, but its tab shows ${conversation}; bound that chat instead of opening another`,
  );
  deliver();
  return null;
}

const TAB_REAP_GRACE_MS = 60_000;
const TAB_REOPEN_WINDOW_MS = 5 * 60_000;
const reopenDeferred = new Set<string>();
const closedForBackgroundTurn = new Set<string>();
let lastWorkerTabFacts = "";
let lastWorkerView = "";
const TAB_BLANK_DEAD_MS = 3 * 60_000;
const tabBlankSince = new Map<string, number>();
const tabOpenedFor = new Map<string, number>();
const conversationPages = new Map<string, string>();
const conversationsShownElsewhere = new Set<string>();

export function noteConversationPage(targetId: string, conversationId: string): void {
  conversationPages.set(targetId, currentBrowserRoute(conversationId));
}
const tabFirstSeen = new Map<string, number>();
let tabReap: Promise<void> | null = null;
async function reapBrowserTabs(now = Date.now()): Promise<void> {
  const browser = browserTabs;
  if (!browser) return;
  const pages = await browser.list();
  if (browserTabs !== browser) return;
  const tabs = pages.filter((tab) => {
    try {
      return new URL(tab.url).hostname === "chatgpt.com";
    } catch {
      return false;
    }
  });
  for (const tab of tabs) {
    if (tab.title !== "Just a moment...") continue;
    const command = commands.find(
      (entry) =>
        entry.claimedAt !== null &&
        entry.lastError === null &&
        commandTabTargets.get(entry.id) === tab.id,
    );
    if (command) {
      command.lastError = BROWSER_VERIFICATION_PAGE;
      persistCommands();
      logWarn(`bridge: command ${command.id}: ${BROWSER_VERIFICATION_PAGE}`);
    }
  }
  const blanks = pages.filter(
    (tab) => tab.url === "" || tab.url === "about:blank",
  );
  for (const id of [...tabFirstSeen.keys()])
    if (!pages.some((tab) => tab.id === id)) tabFirstSeen.delete(id);
  for (const id of [...conversationPages.keys()])
    if (!pages.some((tab) => tab.id === id)) conversationPages.delete(id);
  for (const id of [...tabBlankSince.keys()])
    if (!blanks.some((tab) => tab.id === id)) tabBlankSince.delete(id);
  for (const tab of tabs)
    if (!tabFirstSeen.has(tab.id)) tabFirstSeen.set(tab.id, now);
  for (const tab of blanks)
    if (!tabBlankSince.has(tab.id)) tabBlankSince.set(tab.id, now);

  const managed = new Set<string>(
    liveAgentConversations().map(currentBrowserRoute),
  );
  for (const row of workstreamStatus())
    if (
      row.conversationId &&
      !["paused", "blocked"].includes(row.phase) &&
      !workerOwnsWorkstream(row.id)
    )
      managed.add(currentBrowserRoute(row.conversationId));
  const commandTargets = new Set(
    commands
      .map((command) => commandTabTargets.get(command.id))
      .filter(Boolean),
  );
  const scheduledTargets = new Set(scheduledTabTargets());
  const commandConversations = new Set<string>();
  for (const command of commands)
    if (
      (command.spec.type === "send" || command.spec.type === "revive") &&
      command.spec.conversationId
    )
      commandConversations.add(
        currentBrowserRoute(command.spec.conversationId),
      );
  const kept = new Set<string>();
  const keptByCommand = new Set<string>();
  const leaks: Array<{ id: string; url: string; why: string }> = [];
  const ordered = [
    ...tabs.filter((tab) => commandTargets.has(tab.id)),
    ...tabs
      .filter((tab) => !commandTargets.has(tab.id))
      .sort(
        (a, b) =>
          (tabFirstSeen.get(b.id) ?? now) - (tabFirstSeen.get(a.id) ?? now),
      ),
  ];
  for (const tab of tabs) {
    const shown = scheduledTargets.has(tab.id)
      ? tabConversation(tab.url)
      : null;
    if (shown) kept.add(currentBrowserRoute(shown));
  }
  for (const tab of ordered) {
    if (scheduledTargets.has(tab.id)) continue;
    const shown = tabConversation(tab.url);
    const conversation = shown ? currentBrowserRoute(shown) : null;
    const openedFor = conversationPages.get(tab.id);
    if (openedFor !== undefined && conversation === null) {
      conversationPages.delete(tab.id);
      if (!conversationsShownElsewhere.has(openedFor))
        logWarn(
          `tab reaper: the page opened for ${openedFor} shows ${tab.url}; that conversation does not open, so the bridge does not open it again`,
        );
      conversationsShownElsewhere.add(openedFor);
      leaks.push({ ...tab, why: `opened for ${openedFor}, shows no conversation` });
      continue;
    }
    if (commandTargets.has(tab.id)) {
      if (conversation) {
        kept.add(conversation);
        keptByCommand.add(conversation);
      }
      continue;
    }
    if (now - (tabFirstSeen.get(tab.id) ?? now) < TAB_REAP_GRACE_MS) continue;
    const coveredOnlyByCommand =
      conversation !== null &&
      keptByCommand.has(conversation) &&
      commandConversations.has(conversation);
    const openTurn =
      conversation !== null &&
      (conversationTurnState(conversation)?.generating === true ||
        (shown !== null && conversationTurnState(shown)?.generating === true));
    const why = !conversation
      ? "no conversation and no command"
      : !managed.has(conversation) &&
          !openTurn &&
          !commandConversations.has(conversation)
        ? "conversation is not managed"
        : kept.has(conversation) && !coveredOnlyByCommand
          ? "duplicate tab"
          : null;
    if (why) leaks.push({ ...tab, why });
    else {
      kept.add(conversation!);
      keptByCommand.delete(conversation!);
    }
  }
  const rowChats = new Set(
    workstreamStatus().flatMap((row) =>
      row.conversationId ? [currentBrowserRoute(row.conversationId)] : [],
    ),
  );
  const workerChats = new Set(
    liveAgentConversations()
      .map(currentBrowserRoute)
      .filter((chat) => !rowChats.has(chat)),
  );
  const workerTabs = tabs.flatMap((tab) => {
    if (
      commandTargets.has(tab.id) ||
      scheduledTargets.has(tab.id) ||
      leaks.some((leak) => leak.id === tab.id)
    )
      return [];
    if (now - (tabFirstSeen.get(tab.id) ?? now) < TAB_REAP_GRACE_MS) return [];
    const shown = tabConversation(tab.url);
    const chat = shown ? currentBrowserRoute(shown) : null;
    return chat !== null &&
      workerChats.has(chat) &&
      /^[0-9a-f-]{36}$/i.test(chat)
      ? [{ tab, chat }]
      : [];
  });
  const workerView = `worker chats ${[...workerChats].join(",") || "none"}; open tab chats ${tabs
    .map((tab) => tabConversation(tab.url) ?? "-")
    .join(
      ",",
    )}; considered ${workerTabs.map((entry) => entry.chat).join(",") || "none"}`;
  if (workerView !== lastWorkerView) logWarn(`tab reaper: ${workerView}`);
  lastWorkerView = workerView;
  if (workerTabs.length > 0) {
    const facts = await conversationFacts(
      [...new Set(workerTabs.map((entry) => entry.chat))],
      "background",
    );
    const shown = facts.ok
      ? workerTabs
          .map(
            (entry) =>
              `${entry.chat}: async_status ${facts.value.find((item) => item.id === entry.chat)?.asyncStatus ?? "none"}`,
          )
          .join(", ")
      : `the record read failed (${facts.kind})`;
    if (shown !== lastWorkerTabFacts)
      logWarn(`tab reaper: open pages of worker chats: ${shown}`);
    lastWorkerTabFacts = shown;
    if (facts.ok)
      for (const entry of workerTabs)
        if (
          facts.value.find((item) => item.id === entry.chat)?.asyncStatus === 3
        ) {
          leaks.push({
            ...entry.tab,
            why: "a worker's background turn runs in this chat, and the page loads the conversation about every 15 s against the account's history read limit",
          });
        }
  }
  for (const tab of blanks) {
    if (commandTargets.has(tab.id) || scheduledTargets.has(tab.id)) continue;
    if (now - (tabBlankSince.get(tab.id) ?? now) >= TAB_BLANK_DEAD_MS)
      leaks.push({ ...tab, why: "blank page for three minutes" });
  }
  if (
    openInBrowser &&
    blanks.every((tab) => leaks.some((leak) => leak.id === tab.id))
  )
    for (const row of workstreamStatus()) {
      const conversation = row.conversationId
        ? currentBrowserRoute(row.conversationId)
        : null;
      if (
        !conversation ||
        row.claimReleased ||
        sameChatWorkstreams().has(row.id) ||
        drivenWorkstreams().has(row.id) ||
        provisionalRoute(conversation) ||
        conversationsShownElsewhere.has(conversation) ||
        !["active", "advancing"].includes(row.phase) ||
        !managed.has(conversation) ||
        kept.has(conversation) ||
        tabs.some((tab) => {
          const shown = tabConversation(tab.url);
          return shown !== null && currentBrowserRoute(shown) === conversation;
        }) ||
        now - (tabOpenedFor.get(conversation) ?? 0) < TAB_REOPEN_WINDOW_MS
      )
        continue;
      const turn = await conversationFacts([conversation], "background");
      const background = turn.ok && turn.value[0]?.asyncStatus === 3;
      if (!turn.ok || background) {
        if (!reopenDeferred.has(conversation))
          logWarn(
            `tab reaper: ${row.id} has no tab for ${conversation}; ` +
              (background
                ? "ChatGPT runs a background turn in it, and a page opened during that turn loads the conversation about every 15 s " +
                  "against the account's history read limit, so the tab opens when the turn ends"
                : `its turn state could not be read (${turn.ok ? "" : turn.kind}), so no tab opens yet`),
          );
        reopenDeferred.add(conversation);
        continue;
      }
      if (browserTabs !== browser || !openInBrowser) return;
      const currentPages = await browser.list();
      if (browserTabs !== browser || !openInBrowser) return;
      const current = workstreamStatus().find(
        (candidate) => candidate.id === row.id,
      );
      if (
        !current ||
        current.claimReleased ||
        current.phase !== row.phase ||
        current.conversationId !== row.conversationId ||
        current.actionId !== row.actionId ||
        current.conversationId === null ||
        currentBrowserRoute(current.conversationId) !== conversation ||
        current.assignment.revision !== row.assignment.revision ||
        current.assignment.episode !== row.assignment.episode ||
        sameChatWorkstreams().has(row.id) ||
        drivenWorkstreams().has(row.id) ||
        currentPages.some((tab) => {
          const shown = tabConversation(tab.url);
          return shown !== null && currentBrowserRoute(shown) === conversation;
        })
      )
        continue;
      reopenDeferred.delete(conversation);
      tabOpenedFor.set(conversation, Date.now());
      logWarn(
        `tab reaper: ${row.id} has no tab for ${conversation}; opening one`,
      );
      const opened = await openInBrowser(`https://chatgpt.com/c/${conversation}`);
      if (typeof opened === "string") noteConversationPage(opened, conversation);
    }
  if (browserTabs !== browser) return;
  const currentPages = await browser.list();
  if (browserTabs !== browser) return;
  const currentScheduledTargets = new Set(scheduledTabTargets());
  const currentCommandTargets = new Set(
    commands.map((command) => commandTabTargets.get(command.id)),
  );
  const currentManaged = new Set(
    liveAgentConversations().map(currentBrowserRoute),
  );
  for (const row of workstreamStatus())
    if (
      row.conversationId &&
      !["paused", "blocked"].includes(row.phase) &&
      !workerOwnsWorkstream(row.id)
    )
      currentManaged.add(currentBrowserRoute(row.conversationId));
  for (let index = leaks.length - 1; index >= 0; index--) {
    const leak = leaks[index]!;
    const shown = tabConversation(leak.url);
    const conversation = shown ? currentBrowserRoute(shown) : null;
    if (
      !currentPages.some((tab) => tab.id === leak.id && tab.url === leak.url) ||
      currentScheduledTargets.has(leak.id) ||
      currentCommandTargets.has(leak.id) ||
      (leak.why === "conversation is not managed" &&
        conversation !== null &&
        (currentManaged.has(conversation) ||
          conversationTurnState(conversation)?.generating === true ||
          commands.some(
            (command) =>
              (command.spec.type === "send" ||
                command.spec.type === "revive") &&
              command.spec.conversationId &&
              currentBrowserRoute(command.spec.conversationId) === conversation,
          ))) ||
      (leak.why === "duplicate tab" &&
        !currentPages.some((tab) => {
          const other = tabConversation(tab.url);
          return (
            tab.id !== leak.id &&
            !leaks.some((candidate) => candidate.id === tab.id) &&
            other !== null &&
            currentBrowserRoute(other) === conversation
          );
        })) ||
      (workerTabs.some((entry) => entry.tab.id === leak.id) &&
        (workerTabs.some(
          (entry) => entry.tab.id === leak.id && entry.chat !== conversation,
        ) ||
          !liveAgentConversations().some(
            (chat) => currentBrowserRoute(chat) === conversation,
          ) ||
          workstreamStatus().some(
            (row) =>
              row.conversationId &&
              currentBrowserRoute(row.conversationId) === conversation,
          )))
    )
      leaks.splice(index, 1);
  }
  const survivors = currentPages.filter(
    (tab) => !leaks.some((leak) => leak.id === tab.id),
  );
  if (survivors.length === 0 && leaks.length > 0) leaks.pop();
  for (const leak of leaks) {
    if (browserTabs !== browser) return;
    await browser.close(leak.id);
    const background = workerTabs.find((entry) => entry.tab.id === leak.id);
    if (background) closedForBackgroundTurn.add(background.chat);
    tabFirstSeen.delete(leak.id);
    tabBlankSince.delete(leak.id);
    logWarn(`tab reaper: closed ${leak.url} (${leak.why})`);
  }
  if (leaks.length > 0)
    logWarn(
      `tab reaper: expected at most ${managed.size + commandTargets.size} ChatGPT tabs (${managed.size} managed chats, ${commandTargets.size} in-flight commands); found ${tabs.length}, closed ${leaks.length}`,
    );
}

function retire(command: Command, why: string): void {
  if (command.timer) clearTimeout(command.timer);
  command.timer = null;
  if (!commands.includes(command)) return;
  commands = commands.filter((entry) => entry !== command);
  logInfo(`bridge: ${specKey(command.spec)} is done — ${why}`);
  changed();
  persistCommands();
  void deliver();
}

function bootstrapText(spec: CommandSpec, summary: string): string {
  if (spec.type === "send") return spec.text;
  if (spec.type === "revive") {
    return revivalFor(spec.agent, spec.runId)?.text ?? "";
  }
  if (spec.type === "worker") {
    return (
      `${spec.task}\n\n` +
      `Before using ordinary connector tools, call workstream with action="continue" and workstream="${spec.workstreamId}"${workstreamClaimTokenSuffix(spec.workstreamId)}. Use the returned workstream_id on ordinary connector calls. Report to your coordinator using agents action=message to="prime", and action=finish when the subtask is complete.`
    );
  }
  return resumeBootstrapText(summary);
}

function revivalFor(agent: string, runId: string): WorkerRevival | null {
  return (
    pendingWorkerRevivals().find(
      (revival) => revival.id === agent && revival.runId === runId,
    ) ?? null
  );
}

function describe(
  command: Command,
  client: string | null,
  claimedSummary?: string,
): BridgeCommand {
  const spec = command.spec;
  const body =
    spec.type === "resume"
      ? client && claimedSummary !== undefined
        ? bootstrapText(spec, claimedSummary)
        : ""
      : bootstrapText(spec, "");
  const conversation =
    spec.type === "revive" || spec.type === "send" ? spec.conversationId : null;
  const text = body;
  return {
    id: command.id,
    ...(spec.type === "send" && /^(advance|revive|replace)-wl_/.test(spec.nonce)
      ? { workstreamActionId: spec.nonce }
      : {}),
    ...(spec.type === "resume" ||
    spec.type === "revive" ||
    (spec.type === "send" &&
      (spec.requiredThinkingEffort ||
        /^(advance|revive|replace)-wl_/.test(spec.nonce)))
      ? { requiredThinkingEffort: "Extra High" as const }
      : {}),
    kind: "open-chat",
    type: spec.type,
    text,
    agent: spec.type === "resume" || spec.type === "send" ? null : spec.agent,
    conversationId: conversation,
  };
}

function drop(
  command: Command,
  why: string,
  preSubmissionFailure = false,
): boolean {
  if (!commands.includes(command)) return false;
  const needsBrokerFence =
    command.spec.type === "worker" || command.spec.type === "revive";
  if (needsBrokerFence)
    commandRetirementsAwaitingBroker.set(command.id, command);
  if (command.spec.type === "resume") {
    const before = continuationByToken(command.spec.token);
    const aborted = before ? abortContinuation(command.spec.token, why) : false;
    const after = continuationByToken(command.spec.token);
    if (
      !aborted &&
      (after?.state === "committing" || after?.state === "committed")
    ) {
      logWarn(
        `bridge: ${specKey(command.spec)} could not be cancelled after its commit boundary — ${why}`,
      );
      return false;
    }
  }
  if (command.timer) clearTimeout(command.timer);
  command.timer = null;
  commands = commands.filter((entry) => entry !== command);
  const target = commandTabTargets.get(command.id);
  commandTabTargets.delete(command.id);
  if (browserTabs && target) {
    const tabs = browserTabs;
    void (async () => {
      const pages = await tabs.list();
      const tab = pages.find((entry) => entry.id === target);
      if (!tab) return;
      const shown = tabConversation(tab.url);
      if (shown) {
        const route = currentBrowserRoute(shown);
        if (
          command.spec.type === "send" &&
          command.spec.conversationId === shown &&
          command.owner === null &&
          new URL(tab.url).searchParams.get("clf") === command.id &&
          pages.some((other) => {
            if (other.id === target || tabConversation(other.url) !== shown)
              return false;
            const marker = new URL(other.url).searchParams.get("clf");
            return !marker || receiptFor(marker)?.committed === true;
          })
        ) {
          await tabs.close(target);
          return;
        }
        if (
          workstreamStatus().some(
            (row) =>
              row.conversationId &&
              currentBrowserRoute(row.conversationId) === route &&
              ["active", "advancing", "recovering", "opening"].includes(
                row.phase,
              ),
          ) ||
          liveAgentConversations().some(
            (conversation) => currentBrowserRoute(conversation) === route,
          )
        )
          return;
      }
      await tabs.close(target);
    })().catch((err: Error) =>
      logWarn(
        `bridge: could not close the tab opened for ${specKey(command.spec)} — ${err.message}`,
      ),
    );
  } else if (
    closeInBrowser &&
    command.claimedAt !== null &&
    command.owner === null
  ) {
    void closeInBrowser(openedUrlFor(command)).catch((err) => {
      logWarn(
        `bridge: could not close the tab opened for ${specKey(command.spec)} — ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }
  if (command.spec.type === "worker")
    failAgent(command.spec.agent, why, undefined, {
      runId: command.spec.runId,
    });
  if (command.spec.type === "revive")
    failWorkerRevival(command.spec.agent, why, command.spec.runId);
  if (command.spec.type === "send") {
    const inFlight = command.spec.conversationId
      ? pendingToolsFor(command.spec.conversationId)
      : 0;
    const cause =
      inFlight > 0 ? `${why}; ${inFlight} tool call(s) in flight` : why;
    const dropReceipt: CommandReceipt = {
      id: command.id,
      client: command.owner,
      conversationId: command.spec.conversationId,
      outcome: "terminal-failure",
      committed: false,
      ...(preSubmissionFailure ? { preSubmissionFailure: true as const } : {}),
      error: deliveryErrorText(cause),
      completedAt: Date.now(),
    };
    commandReceipts = [
      ...commandReceipts.filter((receipt) => receipt.id !== command.id),
      dropReceipt,
    ].slice(-MAX_COMMAND_RECEIPTS);
  }
  logWarn(`bridge: gave up on ${specKey(command.spec)} — ${why}`);
  changed();
  persistCommands();
  void deliver();
  releaseQuiescentRun();
  if (needsBrokerFence) {
    void persistCriticalSwarmNow()
      .then((durable) => {
        if (!durable) {
          logWarn(
            `bridge: kept retired ${specKey(command.spec)} durable because its broker transition had no immediate persistence sink`,
          );
          return;
        }
        if (commandRetirementsAwaitingBroker.delete(command.id))
          persistCommands();
      })
      .catch((err) => {
        logWarn(
          `bridge: kept retired ${specKey(command.spec)} durable because its broker transition could not be persisted — ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }
  return true;
}

function tidyCommands(): void {
  const now = Date.now();
  for (const id of [...commandTabTargets.keys()])
    if (!commands.some((command) => command.id === id))
      commandTabTargets.delete(id);
  const slotKey = (runId: string, agent: string): string => `${runId}:${agent}`;
  const pendingWorkers = new Set(
    pendingWorkerSpawns().map((worker) => slotKey(worker.runId, worker.id)),
  );
  const wakingWorkers = new Set(
    pendingWorkerRevivals().map((revival) =>
      slotKey(revival.runId, revival.id),
    ),
  );
  for (const command of [...commands]) {
    const workerAgent =
      command.spec.type === "worker"
        ? slotKey(command.spec.runId, command.spec.agent)
        : null;
    const awaitsReceipt =
      command.spec.type === "worker" &&
      command.claimedAt !== null &&
      workerAwaitsChat(command.spec.agent);
    if (
      (command.spec.type === "worker" || command.spec.type === "revive") &&
      !runIsActive(command.spec.runId) &&
      !awaitsReceipt
    ) {
      retire(
        command,
        `its worker run ${command.spec.runId} is no longer current`,
      );
      continue;
    }
    if (
      command.spec.type === "revive" &&
      !wakingWorkers.has(slotKey(command.spec.runId, command.spec.agent))
    ) {
      retire(command, "its worker is no longer waiting to be woken");
      continue;
    }
    if (workerAgent && !pendingWorkers.has(workerAgent) && !awaitsReceipt) {
      retire(command, "its worker is bound and running");
      continue;
    }
    const patient =
      waitingForRevivalReadiness(command) &&
      now - command.createdAt <= REVIVAL_WAIT_CEILING_MS;
    if (now - command.createdAt > COMMAND_TTL_MS && !patient) {
      drop(
        command,
        "it has been waiting too long to still be what the user expects",
      );
    }
  }
}

const isLeased = (command: Command): boolean => {
  if (command.claimedAt === null) return false;
  if (waitingForRevivalReadiness(command)) return true;
  if (Date.now() - command.claimedAt < commandAckDeadlineMs(command.spec))
    return true;
  if (command.spec.type !== "resume") return false;
  const state = continuationByToken(command.spec.token)?.state;
  return state === "committing" || state === "committed";
};

function nextDeliverable(): Command | null {
  for (const command of [...commands]) {
    if (!workstreamCommandCurrent(command))
      drop(command, "workstream action superseded");
  }
  if (commandLeaseWrites.size > 0) return null;
  if (
    commands.some(
      (command) => isLeased(command) && !waitingForRevivalReadiness(command),
    )
  )
    return null;
  return (
    commands.find((command) => !waitingForRevivalReadiness(command)) ?? null
  );
}

type AckStatus = "sent" | "failed";

function commandOrigin(id: string): SessionOrigin | null {
  const spec = commands.find((entry) => entry.id === id)?.spec;
  if (!spec) return null;
  if (spec.type === "worker")
    return {
      kind: "worker",
      fromSessionId: null,
      agentId: spec.agent,
      task: spec.task,
    };
  if (spec.type === "revive") return null;
  if (spec.type === "send") return null;
  return {
    kind: "resume",
    fromSessionId: spec.sessionId,
    agentId: null,
    task: "",
  };
}

export function cancelWorkerCommands(
  reason: string,
  agent?: string,
  runId?: string,
): number {
  const doomed = commands.filter(
    (command) =>
      (command.spec.type === "worker" || command.spec.type === "revive") &&
      (agent === undefined || command.spec.agent === agent) &&
      (runId === undefined || command.spec.runId === runId),
  );
  if (doomed.length === 0) return 0;
  const dead = new Set(doomed.map((command) => command.id));
  commands = commands.filter((command) => !dead.has(command.id));
  const what =
    agent === undefined ? "worker chat(s)" : `worker chat(s) for ${agent}`;
  logInfo(`bridge: cancelled ${doomed.length} queued ${what} — ${reason}`);
  changed();
  persistCommands();
  return doomed.length;
}

export function pendingCommands(): Array<{
  id: string;
  what: string;
  lastError: string | null;
}> {
  return commands.map((command) => ({
    id: command.id,
    what: specKey(command.spec),
    lastError: command.lastError,
  }));
}

interface CommandRestorePlan {
  commands: Command[];
  receipts: CommandReceipt[];
  expiredRevivals: Array<{
    id: string;
    spec: Extract<CommandSpec, { type: "revive" }>;
  }>;
  resumeTokens: Array<{ sessionId: string; token: string }>;
  restored: number;
}

function restoredReceipt(
  raw: Partial<CommandReceipt>,
  now: number,
): CommandReceipt | null {
  if (
    typeof raw.id !== "string" ||
    raw.id.length === 0 ||
    raw.id.length > 64 ||
    (raw.client !== null &&
      raw.client !== undefined &&
      (typeof raw.client !== "string" || raw.client.length > 64)) ||
    (raw.conversationId !== null &&
      raw.conversationId !== undefined &&
      typeof raw.conversationId !== "string") ||
    (raw.outcome !== "committed" && raw.outcome !== "terminal-failure") ||
    typeof raw.committed !== "boolean" ||
    !Number.isFinite(raw.completedAt) ||
    now - Number(raw.completedAt) > COMMAND_TTL_MS ||
    (raw.outcome === "committed") !== raw.committed
  ) {
    return null;
  }
  return {
    id: raw.id,
    client: typeof raw.client === "string" ? raw.client : null,
    conversationId:
      typeof raw.conversationId === "string" ? raw.conversationId : null,
    ...(typeof raw.messageId === "string" ? { messageId: raw.messageId } : {}),
    ...(raw.preSubmissionFailure === true
      ? { preSubmissionFailure: true as const }
      : {}),
    outcome: raw.outcome,
    committed: raw.committed,
    error: typeof raw.error === "string" ? deliveryErrorText(raw.error) : null,
    completedAt: Number(raw.completedAt),
  };
}

function restoredCommandSpec(
  version: number,
  raw: Partial<CommandSpec>,
): CommandSpec | null {
  if (
    version >= 6 &&
    raw.type === "worker" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "worker" }>>).agent ===
      "string" &&
    /^[a-z0-9-]{1,40}$/i.test(
      (raw as Extract<CommandSpec, { type: "worker" }>).agent,
    ) &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "worker" }>>).task ===
      "string" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "worker" }>>).runId ===
      "string" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "worker" }>>)
      .workstreamId === "string" &&
    workstreamIdSchema.safeParse(
      (raw as Extract<CommandSpec, { type: "worker" }>).workstreamId,
    ).success
  ) {
    const worker = raw as Extract<CommandSpec, { type: "worker" }>;
    if (!runIsActive(worker.runId)) return null;
    const workerState = swarmStateForRun(worker.runId)?.agents.find(
      (entry) => entry.id === worker.agent && entry.role === "worker",
    )?.state;
    if (workerState !== "invited" && workerState !== "active") return null;
    return {
      type: "worker",
      agent: worker.agent,
      task: worker.task.slice(0, 512 * 1024),
      runId: worker.runId,
      workstreamId: worker.workstreamId,
    };
  }
  if (
    version >= 4 &&
    raw.type === "revive" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "revive" }>>).agent ===
      "string" &&
    /^[a-z0-9-]{1,40}$/i.test(
      (raw as Extract<CommandSpec, { type: "revive" }>).agent,
    ) &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "revive" }>>)
      .conversationId === "string" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "revive" }>>).runId ===
      "string"
  ) {
    const revive = raw as Extract<CommandSpec, { type: "revive" }>;
    if (!runIsActive(revive.runId)) return null;
    const revivalState = swarmStateForRun(revive.runId)?.agents.find(
      (entry) => entry.id === revive.agent && entry.role === "worker",
    )?.state;
    if (revivalState !== "waking" && revivalState !== "active") return null;
    return {
      type: "revive",
      agent: revive.agent,
      conversationId: revive.conversationId,
      runId: revive.runId,
    };
  }
  if (
    version >= 5 &&
    raw.type === "send" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "send" }>>).text ===
      "string" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "send" }>>).nonce ===
      "string" &&
    ((raw as Partial<Extract<CommandSpec, { type: "send" }>>).conversationId ===
      null ||
      typeof (raw as Partial<Extract<CommandSpec, { type: "send" }>>)
        .conversationId === "string")
  ) {
    const local = raw as Extract<CommandSpec, { type: "send" }>;
    if (
      local.requiredThinkingEffort !== undefined &&
      local.requiredThinkingEffort !== "Extra High"
    )
      return null;
    const text = local.text.trim();
    if (!text) return null;
    const target =
      local.conversationId === null
        ? null
        : conversationId(local.conversationId);
    if (local.conversationId !== null && !target) return null;
    return {
      type: "send",
      conversationId: target,
      text: text.slice(0, MAX_SEND_CHARS),
      nonce: local.nonce.slice(0, 64),
      ...(local.requiredThinkingEffort
        ? { requiredThinkingEffort: local.requiredThinkingEffort }
        : {}),
      stopFirst:
        (local as Partial<Extract<CommandSpec, { type: "send" }>>).stopFirst ===
        true,
      reloadFirst:
        (local as Partial<Extract<CommandSpec, { type: "send" }>>)
          .reloadFirst === true,
    };
  }
  if (
    raw.type === "resume" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "resume" }>>)
      .sessionId === "string" &&
    typeof (raw as Partial<Extract<CommandSpec, { type: "resume" }>>).token ===
      "string"
  ) {
    const resume = raw as Extract<CommandSpec, { type: "resume" }>;
    const continuation = continuationByToken(resume.token);
    if (
      !continuation ||
      continuation.sessionId !== resume.sessionId ||
      continuation.state === "aborted"
    )
      return null;
    return { type: "resume", sessionId: resume.sessionId, token: resume.token };
  }
  return null;
}

function restoredCommandSnapshot(
  plannedCommands: readonly Command[],
  plannedReceipts: readonly CommandReceipt[],
  now: number,
): DurableCommandSnapshot {
  return {
    version: 6,
    commands: plannedCommands.map(durableCommand),
    receipts: plannedReceipts
      .filter((receipt) => now - receipt.completedAt <= COMMAND_TTL_MS)
      .slice(-MAX_COMMAND_RECEIPTS),
  };
}

function planCommandRestore(
  saved: { version?: number; commands?: unknown; receipts?: unknown },
  now: number,
): CommandRestorePlan | null {
  const version = saved.version;
  if (
    !(version !== undefined && version >= 1 && version <= 6) ||
    !Array.isArray(saved.commands)
  )
    return null;

  const plannedCommands = [...commands];
  const plannedReceipts = commandReceipts
    .filter((receipt) => now - receipt.completedAt <= COMMAND_TTL_MS)
    .slice(-MAX_COMMAND_RECEIPTS);
  const receiptIds = new Set(plannedReceipts.map((receipt) => receipt.id));
  if (version !== 1 && Array.isArray(saved.receipts)) {
    for (const raw of saved.receipts as Array<Partial<CommandReceipt>>) {
      const receipt = restoredReceipt(raw, now);
      if (!receipt || receiptIds.has(receipt.id)) continue;
      receiptIds.add(receipt.id);
      plannedReceipts.push(receipt);
    }
    if (plannedReceipts.length > MAX_COMMAND_RECEIPTS) {
      plannedReceipts.splice(0, plannedReceipts.length - MAX_COMMAND_RECEIPTS);
    }
  }

  const retainedKeys = new Set(
    plannedCommands.map((command) => commandKey(command.spec)),
  );
  const expiredRevivals: Array<{
    id: string;
    spec: Extract<CommandSpec, { type: "revive" }>;
  }> = [];
  const resumeTokens: Array<{ sessionId: string; token: string }> =
    plannedCommands
      .filter(
        (
          command,
        ): command is Command & {
          spec: Extract<CommandSpec, { type: "resume" }>;
        } => command.spec.type === "resume",
      )
      .map((command) => ({
        sessionId: command.spec.sessionId,
        token: command.spec.token,
      }));
  const durableCandidates = new Map<
    string,
    { raw: Partial<DurableCommandRecord>; spec: CommandSpec; createdAt: number }
  >();
  let restored = 0;

  for (const raw of saved.commands as Array<Partial<DurableCommandRecord>>) {
    const specRaw = raw.spec as Partial<CommandSpec> | undefined;
    if (
      !specRaw ||
      typeof raw.id !== "string" ||
      raw.id.length === 0 ||
      raw.id.length > 64
    )
      continue;
    const spec = restoredCommandSpec(version, specRaw);
    if (!spec) continue;
    const createdAt =
      typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : 0;
    const key = commandKey(spec);
    if (retainedKeys.has(key) || receiptIds.has(raw.id)) continue;
    const prior = durableCandidates.get(key);
    if (!prior || createdAt >= prior.createdAt)
      durableCandidates.set(key, { raw, spec, createdAt });
  }

  for (const { raw, spec, createdAt } of durableCandidates.values()) {
    if (spec.type === "resume")
      resumeTokens.push({ sessionId: spec.sessionId, token: spec.token });
    const persistedLeased = version !== 1 && raw.phase === "leased";
    const persistedWaitingRevival =
      spec.type === "revive" &&
      persistedLeased &&
      (raw.owner === null || raw.owner === undefined);
    const patientRevival =
      persistedWaitingRevival && now - createdAt <= REVIVAL_WAIT_CEILING_MS;
    if (now - createdAt > COMMAND_TTL_MS && !patientRevival) {
      if (spec.type === "revive") expiredRevivals.push({ id: raw.id!, spec });
      continue;
    }

    const continuation =
      spec.type === "resume" ? continuationByToken(spec.token) : null;
    const legacyAlreadyClaimed =
      version === 1 &&
      continuation !== null &&
      (continuation.state === "claimed" ||
        continuation.state === "committing" ||
        continuation.state === "committed");
    const leased = persistedLeased || legacyAlreadyClaimed;
    let claimedAt =
      leased &&
      typeof raw.claimedAt === "number" &&
      Number.isFinite(raw.claimedAt)
        ? raw.claimedAt
        : null;
    if (leased && claimedAt === null) claimedAt = now;
    if (claimedAt !== null && claimedAt > now + commandAckDeadlineMs(spec))
      claimedAt = now;
    plannedCommands.push({
      id: raw.id!,
      spec,
      createdAt,
      claimedAt,
      timer: null,
      lastError: typeof raw.lastError === "string" ? raw.lastError : null,
      owner:
        leased && typeof raw.owner === "string" ? raw.owner.slice(0, 64) : null,
    });
    restored += 1;
  }

  const expiredRetainedRevivalIds = new Set<string>();
  for (const command of plannedCommands) {
    if (
      command.spec.type !== "revive" ||
      waitingForRevivalReadiness(command) ||
      now - command.createdAt <= COMMAND_TTL_MS
    )
      continue;
    expiredRevivals.push({ id: command.id, spec: command.spec });
    expiredRetainedRevivalIds.add(command.id);
  }
  const commandsAfterExpiredRevival = plannedCommands.filter(
    (command) => !expiredRetainedRevivalIds.has(command.id),
  );

  return {
    commands: commandsAfterExpiredRevival,
    receipts: plannedReceipts.slice(-MAX_COMMAND_RECEIPTS),
    expiredRevivals,
    resumeTokens,
    restored,
  };
}

export async function restoreCommands(): Promise<void> {
  const saved = await readDurable<{
    version?: number;
    commands?: unknown;
    receipts?: unknown;
  }>(COMMANDS_STATE);
  if (saved === null) return;
  const now = Date.now();
  const plan = planCommandRestore(saved, now);
  if (!plan)
    throw new Error(
      "Cannot restore the bridge command queue: invalid snapshot",
    );

  if (plan.expiredRevivals.length > 0) {
    let brokerRelevant = false;
    for (const expired of plan.expiredRevivals) {
      const revive = expired.spec;
      if (agentForConversation(revive.conversationId) !== revive.agent)
        continue;
      brokerRelevant = true;
      const owed = pendingWorkerRevivals().find(
        (entry) =>
          entry.id === revive.agent &&
          entry.runId === revive.runId &&
          entry.conversationId === revive.conversationId,
      );
      if (!owed) continue;
      failWorkerRevival(
        revive.agent,
        "its durable revival expired while the app was not running",
        revive.runId,
      );
    }

    if (brokerRelevant) {
      let persisted = false;
      try {
        persisted = await persistCriticalSwarmNow();
      } catch (err) {
        throw new Error(
          `could not durably settle expired worker revival(s); bridge startup must retry before pruning them — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!persisted) {
        throw new Error(
          "could not durably settle expired worker revival(s); bridge startup must retry before pruning them",
        );
      }
    }
  }

  let rewriteDurable = true;
  try {
    await writeDurableNow(
      COMMANDS_STATE,
      restoredCommandSnapshot(plan.commands, plan.receipts, now),
    );
    rewriteDurable = false;
  } catch (err) {
    logWarn(
      `bridge: could not persist reconstructed command state — ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  commands = plan.commands;
  commandReceipts = plan.receipts;
  for (const token of plan.resumeTokens)
    rememberToken(token.sessionId, token.token);
  rearmRetainedCommandDeadlines();
  if (plan.restored > 0) {
    logInfo(
      `bridge: restored ${plan.restored} chat command(s) from the previous run`,
    );
    changed();
  }
  if (rewriteDurable) persistCommands();
  releaseQuiescentRun();
}

export function bridgePort(): number | null {
  return port;
}
