/** Exclusive workstream leases and their bounded recovery policy. The bridge owns delivery. */
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { durableRoot, writeDurableNow } from "./durable.js";
import { transferExecOwnership } from "./codex/ownership.js";
import { inFlightCallsForWorkstream, runningToolCallsForWorkstream } from "./mcp/call-context.js";
import { detachSessionConversation, getSession } from "./session/store.js";
import { logWarn } from "./logger.js";
import type { ChatObservation } from "./session/recorder.js";
import { retirePrimeRuns, workerEndedForWorkstream, workerOwnsWorkstream, workerWorkstreamsOf } from "./agents.js";
import { CRON_MAX_JOBS, CRON_MAX_MESSAGE_CHARS, cronJobSchema, deliveryErrorText, nextCronRun, oneShotAt, type CronJob } from "./workstream-cron.js";

/** ChatGPT's client-only routes (`WEB:<uuid>`, `local-chatgpt:<uuid>`), later rewritten to a server id. */
export function provisionalRoute(conversationId: string): boolean {
  return /^(?:WEB|local-chatgpt):/i.test(conversationId);
}
/** Same backend route grammar the paired browser extension accepts. */
const SERVER_CONVERSATION_ID = /^[0-9a-f-]{8,64}$/i;

/**
 * The controller's recovery lease: five minutes after the last admitted tool call.
 * Expiry never initiates recovery by itself; the steward owns that decision.
 */
export const WORKSTREAM_LEASE_MS = 5 * 60_000;
/**
 * Explicit, model-requested handoff is not controller recovery. A fresh ChatGPT chat
 * directed to continue a workstream may take it over after two minutes without a tool
 * call, even if the previous controller had paused auto-advancement. A tool call still
 * running prevents takeover regardless of age. This is a claim handoff, not a stall
 * diagnosis, and it never initiates a browser send on its own.
 */
export const WORKSTREAM_HANDOFF_IDLE_MS = 2 * 60_000;
export const ORCHESTRATOR_WORKSTREAM_ID = "orchestrator";
/** How long a delivered revive gives the worker to resume before the chat is replaced. */
const REVIVE_RESPONSE_MS = 2 * 60_000;
/** Bound the extension archive ACK even when it remains connected but stops draining. */
export const ARCHIVE_ACK_TIMEOUT_MS = 5 * 60_000;
export const RECOVERY_BACKOFF_MS = [30_000] as const;
const MAX_RECOVERY_ATTEMPTS = RECOVERY_BACKOFF_MS.length;
export const workstreamIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const rowSchema = z
  .object({
    id: workstreamIdSchema,
    context: z.string().max(40_000),
    workspace: z.string().nullable(),
    /** Independent recurring-task occurrences may share a repository path. */
    scope: z.enum(["project", "recurring_run"]).default("project"),
    ownerKey: z.string(),
    conversationId: z.string().nullable(),
    sessionId: z.string().nullable().default(null),
    lock: z.string(),
    lastActivity: z.number(),
    /** A recorded terminal orchestrator turn fences its claim before the idle lease ends. */
    claimReleased: z.boolean().default(false),
    phase: z.enum([
      "active",
      "advancing",
      "recovering",
      "archiving",
      "opening",
      "blocked",
      "paused",
    ]),
    autoAdvance: z.boolean().default(false),
    /** Cron pins a single proven ChatGPT conversation and bypasses all continuation. */
    mode: z.enum(["continuation", "cron"]).default("continuation"),
    cronJobs: z.array(cronJobSchema).max(CRON_MAX_JOBS).default([]),
    /** Exactly one new-chat bootstrap while preserving this row's cron schedule. */
    cronTransfer: z.boolean().default(false),
    /** Lets the recipient recover its setup result until its assistant claim line is observed. */
    cronTransferReference: z.string().optional(),
    /** Terminal error already consumed; old-session events cannot migrate the successor. */
    cronTerminalHandledAt: z.number().default(0),
    /** When the terminal chat's one successor claimed the cron. Past-due pre-claim
     * occurrences are not replayed on top of its opening work cycle. */
    cronSuccessorClaimedAt: z.number().default(0),
    lastAdvancedTurnId: z.string().nullable().default(null),
    lastAdvancedTurnTime: z.number().default(0),
    /** Last successful ordinary MCP call, not a claim, tool rejection, or browser turn. */
    lastSuccessfulToolAt: z.number().default(0),
    attempts: z.number().int().min(0).max(3),
    nextCheck: z.number(),
    commandId: z.string().nullable(),
    /**
     * The opening command whose delivery deadline passed with the row still unbound. ChatGPT
     * can start that chat anyway; its page then reports this id with its observations, which
     * is the same exact rendezvous the ACK would have been. Only the latest failed command is
     * kept, and only an unbound row with no newer command pending accepts it.
     */
    lateCommandId: z.string().nullable().optional(),
    actionId: z.string().nullable(),
    error: z.string().nullable(),
    retiredKeys: z.array(z.string()),
    retiredConversations: z.array(z.string()),
    /** Exact former owner conversations whose backend archive was not acknowledged. */
    pendingArchives: z.array(z.string()).default([]),
    /** Fresh-chat receipts that failed without a committed ACK; delivery may be ambiguous. */
    orphanedBootstraps: z.array(z.string()).default([]),
    /** Chats whose recorded claim line named this row, under its current lock or a retired
     * one. Exact evidence of which workstream a chat holds, kept across reclaims. */
    claimedBy: z.array(z.string()).default([]),
    /**
     * Only a conversation that displayed the CURRENT opaque lock. The history
     * in claimedBy survives lock rotation, but it is never enough to preempt a
     * fresh claim before that claimant has had its ordinary lease.
     */
    currentClaimant: z.string().nullable().default(null),
    /**
     * The conversation that demonstrably received the current `context`: the bind ACK of the
     * opening message that carried it, or the first call a carrying send started. `context` is
     * the steward's steering channel, so it reaches each conversation once per revision.
     * Re-sending it after every turn re-injected obsolete PIDs and source revisions as current
     * instructions (2026-10-20); never sending it to a bound chat drops the steward's redirect.
     */
    contextReceivedBy: z.string().nullable().default(null),
  })
  .strict();
export type Workstream = z.infer<typeof rowSchema>;
const stateSchema = z
  .object({ version: z.literal(1), rows: z.array(rowSchema) })
  .strict();
const rows = new Map<string, Workstream>();
let loadedRoot: string | null = null;
let serial: Promise<unknown> = Promise.resolve();
let cronChanged: (() => void) | null = null;

/** The bridge owns the clock; these durable transitions only signal that it must re-arm. */
export function setCronScheduleListener(listener: (() => void) | null): void {
  cronChanged = listener;
}
function signalCronChange(): void {
  cronChanged?.();
}

function snapshot() {
  return {
    version: 1 as const,
    rows: [...rows.values()].map((row) => structuredClone(row)),
  };
}
function save() {
  return writeDurableNow("workstreams", snapshot());
}
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = serial.then(fn);
  serial = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
export async function restoreWorkstreams(): Promise<void> {
  return exclusive(async () => {
    // Headless starts MCP before restoring the broker, then starts the bridge. The second
    // restore is when terminal worker ownership is finally known.
    if (loadedRoot === durableRoot()) {
      if (retireEndedWorkerRows()) await save();
      return;
    }
    const saved: unknown = durableRoot()
      ? await fs
          .readFile(path.join(durableRoot(), "workstreams.json"), "utf8")
          .then(
            (raw) => JSON.parse(raw),
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw error;
            },
          )
      : null;
    const restored = saved === null ? [] : stateSchema.parse(saved).rows;
    rows.clear();
    let backfilledCronClaim = false;
    for (const row of restored) {
      if (rows.has(row.id)) throw new Error("Duplicate durable workstream");
      // A no-work turn suppresses automatic sends, not ordinary tool access.
      // Repair rows persisted by the earlier overrestrictive transition.
      if (row.phase === "blocked" && row.error?.startsWith("auto_continue_without_successful_tool:"))
        row.phase = "active";
      // Builds before the archive-route fix left a successfully archived frontend in
      // conversationId while the row was already opening its replacement. This shape is
      // unambiguous: opening + replace-* is reachable only after archive success, so the old
      // route is definitively retired and must not survive restart as the current reinjection
      // target.
      if (
        row.phase === "opening" &&
        row.actionId?.startsWith("replace-") &&
        row.conversationId
      ) {
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
      }
      // A row's currently bound conversation is, by definition, its live owner-facing
      // browser conversation. Older builds could add that same id to retiredConversations
      // during an ordinary same-chat `continue`, which made parallel calls self-fence.
      if (row.conversationId)
        row.retiredConversations = row.retiredConversations.filter(
          (id) => id !== row.conversationId,
        );
      // One-time upgrade for a successor which attached before the migration
      // claim timestamp was persisted by older builds. Only a previously
      // terminal, explicitly retired owner and a different current claimant
      // qualify. Later ordinary cron calls cannot rewrite the cutoff.
      if (row.mode === "cron" && !row.cronTransfer &&
          row.cronTerminalHandledAt > 0 && row.cronSuccessorClaimedAt === 0 &&
          row.conversationId && row.currentClaimant === row.conversationId &&
          row.claimedBy.at(-1) === row.conversationId &&
          row.retiredConversations.some((id) => id !== row.conversationId)) {
        row.cronSuccessorClaimedAt = Math.min(row.lastActivity, Date.now());
        backfilledCronClaim = true;
      }
      if (row.sessionId) {
        await detachSessionConversation(row.sessionId).catch((err: Error) =>
          logWarn(
            `workstream ${row.id}: could not detach legacy recorder session ${row.sessionId} from browser ownership during restore — ${err.message}`,
          ),
        );
      }
      rows.set(row.id, row);
    }
    loadedRoot = durableRoot();
    // Terminal agents retain their transcript in the swarm history, but their connector
    // claims are dead. Do not restore those claims as resumable workstreams.
    if (retireEndedWorkerRows() || backfilledCronClaim) await save();
  });
}
function ready() {
  if (loadedRoot !== durableRoot())
    throw new Error("Workstreams have not been restored");
}
export function workstreamStatus(): Workstream[] {
  ready();
  return [...rows.values()].map((row) => structuredClone(row));
}

function retireEndedWorkerRows(): boolean {
  let changed = false;
  for (const row of rows.values()) {
    if (!workerEndedForWorkstream(row.id) || inFlightCallsForWorkstream(row.id).length > 0)
      continue;
    rows.delete(row.id);
    changed = true;
  }
  return changed;
}

export function workstreamWorkspace(logicalWorkstream: string): string | null {
  ready();
  return rows.get(logicalWorkstream)?.workspace ?? null;
}

/** Whether this exact conversation holds a workstream, which the controller manages. */
export function managedWorkstreamForConversation(
  conversationId: string,
): boolean {
  ready();
  return [...rows.values()].some(
    (row) =>
      row.conversationId === conversationId &&
      !["paused", "blocked", "archiving", "opening"].includes(row.phase),
  );
}

/** A cron-pinned conversation must never be compacted into another frontend. */
export function cronWorkstreamForConversation(conversationId: string): boolean {
  ready();
  return [...rows.values()].some((row) =>
    row.mode === "cron" && row.conversationId === conversationId);
}

/** The line a claiming chat prints so the app can bind the row to that exact chat. */
export const workstreamClaimLine = (lock: string): string => `Workstream claim: ${lock}`;
export const WORKSTREAM_CLAIM_LINE = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/g;

/** Current browser route for one logical workstream, for observer/reinjection only. */
export function workstreamForConversation(
  conversationId: string,
): { id: string; sessionId: string | null } | null {
  ready();
  const matches = [...rows.values()].filter(
    (row) =>
      row.conversationId === conversationId &&
      !["paused", "blocked"].includes(row.phase),
  );
  if (matches.length !== 1) return null;
  const row = matches[0]!;
  return { id: row.id, sessionId: row.sessionId };
}

/** Current browser route for one logical workstream, when the controller knows one. */
export function workstreamConversation(id: string): string | null {
  ready();
  return rows.get(id)?.conversationId ?? null;
}

/**
 * Clears an inactive stale browser reinjection route. Backend lookup alone is
 * NOT allowed to retire an active workstream's browser identity: a real Sage
 * conversation remained unarchived in ChatGPT while an erroneous browser
 * invalidation cleared its active route and closed its tab. A live claimant
 * can only be replaced through the explicit fenced workstream lifecycle.
 */
export async function invalidateWorkstreamConversation(
  id: string,
  conversationId: string,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row ||
      row.conversationId !== conversationId ||
      ["active", "advancing", "recovering", "archiving", "opening"].includes(row.phase)
    )
      return false;
    if (!row.retiredConversations.includes(conversationId))
      row.retiredConversations.push(conversationId);
    row.conversationId = null;
    if (row.phase === "recovering") row.nextCheck = Date.now();
    await save();
    return true;
  });
}

/**
 * Promotes the current browser route when ChatGPT rewrites the same frontend tab from a
 * provisional WEB:<uuid> route to its stable conversation id.
 *
 * This is routing state only. Logical workstream identity, opaque claim, recorder session,
 * workspace and activity are untouched. Exact old-route matching is the authority: a page
 * cannot move an unrelated workstream merely by naming a new conversation id.
 */
export async function promoteWorkstreamConversation(
  previousConversationId: string,
  conversationId: string,
): Promise<boolean> {
  if (
    !previousConversationId ||
    !conversationId ||
    previousConversationId === conversationId
  )
    return false;
  return exclusive(async () => {
    ready();
    const matches = [...rows.values()].filter(
      (row) =>
        row.conversationId === previousConversationId &&
        row.phase !== "archiving",
    );
    if (matches.length !== 1) return false;
    const row = matches[0]!;
    if (
      [...rows.values()].some(
        (other) =>
          other.id !== row.id &&
          other.conversationId === conversationId,
      )
    )
      return false;
    if (!row.retiredConversations.includes(previousConversationId))
      row.retiredConversations.push(previousConversationId);
    row.conversationId = conversationId;
    if (row.currentClaimant === previousConversationId)
      row.currentClaimant = conversationId;
    row.retiredConversations = row.retiredConversations.filter(
      (id) => id !== conversationId,
    );
    await save();
    return true;
  });
}

/**
 * Whether this bridge command is the controller's own send for an auto-advancing
 * workstream. Needed for the initial fresh-chat bootstrap, before its conversation id is
 * known and bound back to the workstream row.
 */
export function autoAdvancingWorkstreamForCommand(commandId: string): boolean {
  ready();
  return [...rows.values()].some(
    (row) =>
      row.commandId === commandId &&
      row.autoAdvance &&
      row.mode !== "cron" &&
      !["paused", "blocked", "archiving"].includes(row.phase),
  );
}
export type WorkstreamSetupResult =
  | { ok: true; id: string; workstreamId: string }
  | {
      ok: false;
      code:
        | "WORKSTREAM_ALREADY_EXISTS"
        | "WORKSTREAM_PATH_TAKEN"
        | "WORKSTREAM_HELD"
        | "WORKSTREAM_NOT_FOUND"
        | "WORKSTREAM_UNAVAILABLE"
        | "WORKSTREAM_CRON_PINNED";
      /** The workstream that already owns the requested path. */
      holder?: string;
      /** WORKSTREAM_HELD: when the holder's lease runs out, or null while a call of its is running. */
      freesAt?: number | null;
    };

export type WorkstreamAdmitResult =
  | {
      ok: true;
      id: string;
      workstreamId: string;
      sessionId: string | null;
    }
  | { ok: false; code: "WORKSTREAM_ID_NOT_CURRENT" | "WORKSTREAM_BUSY" };

function freshWorkstreamId(): string {
  return `wl_${randomBytes(32).toString("base64url")}`;
}

/**
 * Model-facing setup, `action=start`: register and claim a brand-new named logical
 * workstream on the path it declares, and issue its opaque attachment id. The path is fixed
 * for the life of the workstream, and one path has at most one workstream.
 */
export async function startWorkstream(
  logicalWorkstream: string,
  workspace: string,
  now = Date.now(),
): Promise<WorkstreamSetupResult> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    if (rows.has(logicalWorkstream))
      return { ok: false, code: "WORKSTREAM_ALREADY_EXISTS" };
    const holder = [...rows.values()].find((row) =>
      row.scope === "project" && row.workspace === workspace);
    if (holder)
      return { ok: false, code: "WORKSTREAM_PATH_TAKEN", holder: holder.id };
    const workstreamId = freshWorkstreamId();
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      context: "",
      workspace,
      scope: "project",
      ownerKey: logicalWorkstream,
      conversationId: null,
      sessionId: null,
      lock: workstreamId,
      lastActivity: now,
      claimReleased: false,
      phase: "active",
      autoAdvance: false,
      mode: "continuation",
      cronJobs: [],
      cronTransfer: false,
      cronTerminalHandledAt: 0,
      cronSuccessorClaimedAt: 0,
      lastAdvancedTurnId: null,
      lastAdvancedTurnTime: 0,
      lastSuccessfulToolAt: 0,
      attempts: 0,
      nextCheck: 0,
      commandId: null,
      actionId: null,
      error: null,
      retiredKeys: [],
      retiredConversations: [],
      pendingArchives: [],
      orphanedBootstraps: [],
      claimedBy: [],
      currentClaimant: null,
      contextReceivedBy: null,
    });
    await save();
    return { ok: true, id: logicalWorkstream, workstreamId };
  });
}

/**
 * Model-facing setup, `action=continue`: explicitly reclaim an idle logical workstream,
 * including one paused for automatic scheduling, and issue a FRESH opaque attachment id.
 * The previous id becomes invalid immediately. A running tool call or a tool call received
 * within WORKSTREAM_HANDOFF_IDLE_MS refuses the claim (except a controller bootstrap in
 * `opening`, which must be claimable immediately, or a definitively blocked delivery).
 *
 * The claim is itself a received tool call, so it starts the new holder's lease. The holder's
 * conversation is unknown until a generating page reports the new id from its own record
 * (bindWorkstreamConversation); a row reserved in `opening` keeps the replacement chat its command ACK bound.
 */
export async function continueWorkstream(
  reference: string,
  now = Date.now(),
): Promise<WorkstreamSetupResult> {
  const result: WorkstreamSetupResult = await exclusive(async (): Promise<WorkstreamSetupResult> => {
    ready();
    workstreamIdSchema.parse(reference);
    const isTransferReference = /^cron-transfer-[A-Za-z0-9_-]{43}$/.test(reference);
    const transfer = isTransferReference ? [...rows.values()].find(row =>
      row.mode === "cron" && !row.claimReleased && row.currentClaimant === null &&
      ((row.cronTransfer && (row.phase === "opening" || unconfirmedCronTransfer(row)) &&
        pendingCronReference(row) === reference) ||
       (row.phase === "active" && row.cronTransferReference === reference))) : undefined;
    if (transfer?.phase === "active")
      return { ok: true, id: transfer.id, workstreamId: transfer.lock };
    const prior = transfer ?? rows.get(reference);
    if (!prior)
      return { ok: false, code: isTransferReference ? "WORKSTREAM_CRON_PINNED" : "WORKSTREAM_NOT_FOUND" };
    const logicalWorkstream = prior.id;
    if (prior.mode === "cron" && !transfer)
      return { ok: false, code: "WORKSTREAM_CRON_PINNED" };
    // Setup has no browser-provenance dependency. A `blocked` row is a controller-side
    // delivery failure (e.g. the app-opened chat's conversation never bound); the model's own
    // explicit `continue` is the attach that reclaims it. Only an in-flight replacement
    // (`archiving`) genuinely refuses, because a distinct thread already owns the handoff.
    if (prior.phase === "archiving")
      return { ok: false, code: "WORKSTREAM_UNAVAILABLE" };
    // Controller pause stops automatic scheduling, not user-directed replacement. Do not
    // give the former chat back its paused claim: rotate it, so that an old chat's late
    // tool calls cannot run alongside the explicitly instructed successor.
    if (runningToolCallsForWorkstream(prior.id) > 0)
      return { ok: false, code: "WORKSTREAM_HELD", freesAt: null };
    if (
      !prior.claimReleased &&
      !["opening", "blocked"].includes(prior.phase) &&
      now < prior.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS
    )
      return { ok: false, code: "WORKSTREAM_HELD", freesAt: prior.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS };
    const newLock = freshWorkstreamId();
    const retiredKeys = [...new Set([...prior.retiredKeys, prior.lock])].slice(-16);
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      context: prior.context,
      workspace: prior.workspace,
      scope: prior.scope,
      ownerKey: logicalWorkstream,
      conversationId: prior.phase === "opening" ? prior.conversationId : null,
      sessionId: prior.sessionId,
      lock: newLock,
      lastActivity: now,
      claimReleased: false,
      phase: "active",
      autoAdvance: prior.autoAdvance,
      mode: prior.mode,
      cronJobs: prior.cronTransfer
        ? prior.cronJobs.map((job) => {
            // The successor's first bootstrap already contains the standing
            // prompt. An occurrence that became due while ChatGPT was
            // starting the new chat must not be re-sent as a second prompt.
            const missed = job.pendingAt ?? job.nextAt;
            if (missed <= 0 || missed > now) return job;
            const resumed = {
              ...job,
              history: cronHistory(job, { dueAt: missed, at: now, conversationId: prior.conversationId,
                outcome: "unconfirmed", error: "Occurrence fell during terminal-chat transfer" }),
              pendingAt: null,
              issuedAt: undefined,
              retryAt: undefined,
              lastRunAt: missed,
              lastOutcome: "unconfirmed" as const,
              lastError: "Occurrence fell during terminal-chat transfer; successor received the standing prompt",
            };
            advanceCronCalendar(resumed, missed, now, prior.conversationId, "The cron owner was transferring");
            return resumed;
          })
        : prior.cronJobs,
      cronTransfer: false,
      ...(transfer ? { cronTransferReference: reference } : {}),
      cronTerminalHandledAt: prior.cronTerminalHandledAt,
      cronSuccessorClaimedAt: prior.cronTransfer ? now : prior.cronSuccessorClaimedAt,
      lastAdvancedTurnId: prior.lastAdvancedTurnId,
      lastAdvancedTurnTime: prior.lastAdvancedTurnTime,
      lastSuccessfulToolAt: prior.lastSuccessfulToolAt,
      attempts: 0,
      nextCheck: 0,
      // Keep the controller's commandId only while the row is still `opening`, so a late
      // browser ACK can fill the conversation without rotating the issued attachment id.
      commandId: prior.phase === "opening" ? prior.commandId : null,
      actionId: null,
      error: null,
      retiredKeys,
      retiredConversations: [...prior.retiredConversations],
      pendingArchives: [...prior.pendingArchives],
      orphanedBootstraps: [...prior.orphanedBootstraps],
      claimedBy: [...prior.claimedBy],
      currentClaimant: null,
      contextReceivedBy: prior.contextReceivedBy,
    });
    await save();
    return {
      ok: true,
      id: logicalWorkstream,
      workstreamId: newLock,
    };
  });
  if (result.ok) signalCronChange();
  return result;
}

/**
 * Controller-opened reservation. Creates (or reuses) a logical workstream in `opening`
 * phase before the worker's own `workstream action=continue` attaches it. No model-facing
 * attachment id is issued here — the bridge never pre-claims for a future model.
 */
export async function reserveWorkstream(
  logicalWorkstream: string,
  context: string,
  commandId: string,
  autoAdvance = true,
  now = Date.now(),
  options?: {
    /** A recurring task creates a fresh, independently owned workstream for every run. */
    workspace?: string | null;
    scope?: "project" | "recurring_run";
    freshOnly?: boolean;
  },
): Promise<WorkstreamSetupResult> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    const prior = rows.get(logicalWorkstream);
    if (options?.freshOnly && prior)
      return { ok: false, code: "WORKSTREAM_ALREADY_EXISTS" };
    if (prior?.mode === "cron")
      return { ok: false, code: "WORKSTREAM_CRON_PINNED" };
    const conversationId = prior?.conversationId ?? null;
    const lock = prior?.lock ?? freshWorkstreamId();
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      context,
      workspace: prior?.workspace ?? options?.workspace ?? null,
      scope: prior?.scope ?? options?.scope ?? "project",
      ownerKey: logicalWorkstream,
      conversationId,
      sessionId: prior?.sessionId ?? null,
      lock,
      lastActivity: now,
      claimReleased: false,
      phase: "opening",
      autoAdvance,
      mode: prior?.mode ?? "continuation",
      cronJobs: prior?.cronJobs ?? [],
      cronTransfer: prior?.cronTransfer ?? false,
      cronTerminalHandledAt: prior?.cronTerminalHandledAt ?? 0,
      cronSuccessorClaimedAt: prior?.cronSuccessorClaimedAt ?? 0,
      lastAdvancedTurnId: prior?.lastAdvancedTurnId ?? null,
      lastAdvancedTurnTime: prior?.lastAdvancedTurnTime ?? 0,
      lastSuccessfulToolAt: prior?.lastSuccessfulToolAt ?? 0,
      attempts: 0,
      nextCheck: 0,
      commandId,
      actionId: `open-${commandId}`,
      error: null,
      retiredKeys: [...(prior?.retiredKeys ?? [])],
      retiredConversations: [...(prior?.retiredConversations ?? [])],
      pendingArchives: [...(prior?.pendingArchives ?? [])],
      orphanedBootstraps: [...(prior?.orphanedBootstraps ?? [])],
      claimedBy: [...(prior?.claimedBy ?? [])],
      currentClaimant: null,
      contextReceivedBy: context === prior?.context ? prior.contextReceivedBy : null,
    });
    await save();
    return { ok: true, id: logicalWorkstream, workstreamId: lock };
  });
}

/**
 * The conversation that showed the current claim of a workstream. The claim is a secret that
 * only the claim's own tool result carries, so a page record that shows it names the chat that
 * holds the workstream. A same-chat schedule sends its messages to that conversation.
 */
export function claimedConversation(
  id: string, claim: string,
): { ok: true; conversation: string } | { ok: false; code: "CLAIM_NOT_CURRENT" | "CONVERSATION_NOT_KNOWN"; claimLine: string } {
  ready();
  const row = rows.get(id);
  if (!row || row.lock !== claim || row.claimReleased)
    return { ok: false, code: "CLAIM_NOT_CURRENT", claimLine: workstreamClaimLine(claim) };
  if (!row.conversationId || row.currentClaimant !== row.conversationId ||
      !SERVER_CONVERSATION_ID.test(row.conversationId))
    return { ok: false, code: "CONVERSATION_NOT_KNOWN", claimLine: workstreamClaimLine(claim) };
  return { ok: true, conversation: row.conversationId };
}

/**
 * The identity of one scheduled run. The model in the run's chat claims it with
 * `workstream action=continue` at once. Nothing drives this row: it has no command and no
 * action, so no sweep sends, revives or replaces a chat for it (src/main/scheduled).
 */
export async function reserveRunWorkstream(
  logicalWorkstream: string,
  context: string,
  workspace: string | null,
  now = Date.now(),
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    if (rows.has(logicalWorkstream)) return false;
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      context: context.slice(0, 40_000),
      workspace,
      scope: "recurring_run",
      ownerKey: logicalWorkstream,
      conversationId: null,
      sessionId: null,
      lock: freshWorkstreamId(),
      lastActivity: now,
      claimReleased: false,
      phase: "opening",
      autoAdvance: false,
      mode: "continuation",
      cronJobs: [],
      cronTransfer: false,
      cronTerminalHandledAt: 0,
      cronSuccessorClaimedAt: 0,
      lastAdvancedTurnId: null,
      lastAdvancedTurnTime: 0,
      lastSuccessfulToolAt: 0,
      attempts: 0,
      nextCheck: 0,
      commandId: null,
      actionId: null,
      error: null,
      retiredKeys: [],
      retiredConversations: [],
      pendingArchives: [],
      orphanedBootstraps: [],
      claimedBy: [],
      currentClaimant: null,
      contextReceivedBy: null,
    });
    await save();
    return true;
  });
}

/**
 * Removes the identity of a scheduled run that ended. Its recording stays in the session
 * store. A call that is still in flight under the identity must settle first.
 */
export async function endRunWorkstream(
  id: string,
): Promise<{ ended: true; recording: string | null } | { ended: false; why: "calls_in_flight" | "not_a_run" }> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return { ended: true, recording: null };
    if (row.scope !== "recurring_run") return { ended: false, why: "not_a_run" };
    if (inFlightCallsForWorkstream(id).length > 0) return { ended: false, why: "calls_in_flight" };
    rows.delete(id);
    await save();
    return { ended: true, recording: row.sessionId };
  });
}

export async function setWorkstreamAutoAdvance(
  id: string,
  enabled: boolean,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return false;
    if (enabled && row.mode === "cron") return false;
    row.autoAdvance = enabled;
    await save();
    return true;
  });
}

/** Cron mode requires proof of the *current* claim's actual browser conversation. */
function cronOwner(id: string, claim: string): Workstream {
  ready();
  const row = rows.get(id);
  if (!row || row.lock !== claim || row.claimReleased)
    throw new Error("CRON_CLAIM_CHANGED: the current workstream claim is required.");
  if (!row.conversationId || row.currentClaimant !== row.conversationId ||
      !SERVER_CONVERSATION_ID.test(row.conversationId))
    throw new Error(`CRON_CONVERSATION_UNBOUND: print the following line in a visible assistant message in this chat, then retry the cron call with the same workstream_id after the browser records it.\n${workstreamClaimLine(claim)}`);
  if (row.phase !== "active" && row.phase !== "advancing" && row.phase !== "recovering")
    throw new Error("CRON_WORKSTREAM_UNAVAILABLE: the workstream is not executing in a bound chat.");
  return row;
}

export function cronStatus(id: string, claim: string): {
  mode: Workstream["mode"]; conversationId: string; jobs: CronJob[];
} {
  const row = cronOwner(id, claim);
  return { mode: row.mode, conversationId: row.conversationId!, jobs: structuredClone(row.cronJobs) };
}

/** The same chat owns every future cron wake. No automatic turn loop or replacement. */
export async function setCronMode(id: string, claim: string, enabled: boolean): Promise<void> {
  await exclusive(async () => {
    const row = cronOwner(id, claim);
    row.mode = enabled ? "cron" : "continuation";
    // Disabling cron leaves a manual workstream. The owner can separately enable
    // ordinary auto-advancement; a mode toggle must never start a turn loop.
    row.autoAdvance = false;
    row.cronJobs = enabled ? row.cronJobs : [];
    row.cronTransfer = false;
    row.phase = "active";
    row.commandId = null;
    row.actionId = null;
    row.error = null;
    row.attempts = 0;
    row.nextCheck = 0;
    await save();
  });
  signalCronChange();
}

/** Explicit local owner escape hatch when a cron-pinned chat can no longer respond. */
export async function releaseCronWorkstream(id: string): Promise<boolean> {
  const released = await exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.mode !== "cron") return false;
    row.mode = "continuation";
    row.cronJobs = [];
    row.cronTransfer = false;
    row.autoAdvance = false;
    row.phase = "active";
    row.actionId = null;
    row.commandId = null;
    row.nextCheck = 0;
    await save();
    return true;
  });
  if (released) signalCronChange();
  return released;
}

/** Steward-authorized recovery of a non-executing cron owner without deleting its
 * schedule or prompt. A stale observation or an active tool call refuses transfer.
 */
export async function recoverStalledCronWorkstream(
  id: string, expectedConversationId: string, expectedLastActivity: number,
  minimumIdleMs: number, now = Date.now(),
): Promise<boolean> {
  const transferred = await exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.mode !== "cron" || row.cronTransfer ||
        row.phase !== "active" || row.conversationId !== expectedConversationId ||
        !SERVER_CONVERSATION_ID.test(expectedConversationId) ||
        row.lastActivity !== expectedLastActivity ||
        !Number.isSafeInteger(minimumIdleMs) || minimumIdleMs < WORKSTREAM_LEASE_MS ||
        row.lastSuccessfulToolAt > now - minimumIdleMs ||
        runningToolCallsForWorkstream(id) !== 0 || row.cronJobs.length === 0)
      return false;
    const abandonedSuccessor = row.currentClaimant === null && row.cronSuccessorClaimedAt > 0 &&
      row.lastSuccessfulToolAt < row.cronSuccessorClaimedAt && row.commandId === null &&
      row.lastActivity <= now - minimumIdleMs && !row.retiredConversations.includes(expectedConversationId);
    if (row.currentClaimant !== expectedConversationId && !abandonedSuccessor) return false;
    beginCronOwnerTransfer(row, now, now, "cron_owner_steward_verified_nonexecution");
    await save();
    return true;
  });
  if (transferred) signalCronChange();
  return transferred;
}

/** Owner-authenticated one-time restoration after an older release deleted
 * the cron schedule before the successor could establish its claim line.
 * Never used for normal cron scheduling or ordinary workstream takeover.
 */
export async function restoreReleasedCronWorkstream(
  id: string, expectedConversationId: string, expectedLastActivity: number,
  input: { expression: string; timezone: string; message: string; observedClaimLine?: string },
  now = Date.now(),
): Promise<boolean> {
  const restored = await exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return false;
    // The authenticated owner can recover an observation missed by a frozen
    // renderer. The evidence is the current assistant-authored claim line on
    // this exact conversation's active branch, never an older chat's token.
    const observed = input.observedClaimLine !== undefined;
    if (observed && (input.observedClaimLine !== workstreamClaimLine(row.lock) ||
        row.claimedBy.at(-1) !== expectedConversationId)) return false;
    if (row.mode !== "continuation" || row.phase !== "active" ||
        row.cronJobs.length !== 0 || row.cronTransfer ||
        (!observed && (row.cronTerminalHandledAt === 0 || row.cronSuccessorClaimedAt === 0)) ||
        (row.conversationId !== expectedConversationId && !(observed && row.conversationId === null)) ||
        [...rows.values()].some(other => other.id !== id &&
          (other.conversationId === expectedConversationId || other.currentClaimant === expectedConversationId)) ||
        !SERVER_CONVERSATION_ID.test(expectedConversationId) ||
        row.lastActivity !== expectedLastActivity ||
        (row.currentClaimant !== null &&
          row.currentClaimant !== expectedConversationId) ||
        row.commandId !== null ||
        row.actionId !== null || row.claimReleased ||
        row.retiredConversations.includes(expectedConversationId) ||
        runningToolCallsForWorkstream(id) !== 0)
      return false;
    const message = input.message.trim();
    if (!message || message.length > CRON_MAX_MESSAGE_CHARS ||
        !input.expression || !input.timezone) return false;
    const nextAt = nextCronRun(input.expression, input.timezone, now);
    row.cronJobs = [{
      id: `cj_${randomBytes(9).toString("base64url")}`,
      revision: `jr_${randomBytes(8).toString("base64url")}`,
      expression: input.expression, timezone: input.timezone,
      message, nextAt, pendingAt: null, lastRunAt: null,
      lastOutcome: null, lastError: null,
    }];
    row.mode = "cron";
    row.autoAdvance = false;
    row.conversationId = expectedConversationId;
    row.currentClaimant = expectedConversationId;
    if (!row.claimedBy.includes(expectedConversationId))
      row.claimedBy.push(expectedConversationId);
    row.contextReceivedBy = expectedConversationId;
    row.error = null;
    await save();
    return true;
  });
  if (restored) signalCronChange();
  return restored;
}

function beginCronOwnerTransfer(
  row: Workstream, terminalAt: number, now: number, reason: string,
): void {
  const previousConversation = row.conversationId!;
  for (const job of row.cronJobs) {
    const pending = job.pendingAt;
    if (job.pendingAt !== null) {
      job.lastRunAt = job.pendingAt;
      job.lastOutcome = "unconfirmed";
      job.lastError = "The previous owner was retired during delivery";
      job.history = cronHistory(job, { dueAt: job.pendingAt, at: now, conversationId: previousConversation,
        outcome: "unconfirmed", error: job.lastError });
      job.pendingAt = null;
      delete job.issuedAt;
      delete job.retryAt;
    }
    if (job.expression && job.nextAt > 0 && job.nextAt <= now)
      advanceCronCalendar(job, pending ?? job.nextAt - 1, now, previousConversation, "The cron owner was retiring");
  }
  row.retiredKeys = [...new Set([...row.retiredKeys, row.lock])].slice(-16);
  row.retiredConversations = [...new Set([...row.retiredConversations, previousConversation])];
  row.lock = freshWorkstreamId();
  row.conversationId = null;
  row.currentClaimant = null;
  row.contextReceivedBy = null;
  row.claimReleased = false;
  row.cronTransfer = true;
  delete row.cronTransferReference;
  row.cronTerminalHandledAt = terminalAt;
  row.cronSuccessorClaimedAt = 0;
  row.phase = "opening";
  row.autoAdvance = false;
  row.actionId = `replace-${row.lock}`;
  row.commandId = null;
  row.nextCheck = now;
  row.error = reason;
}

/** Retire a proven terminal cron owner without changing its schedule or any prompt bytes.
 *
 * A fresh chat must claim the SAME logical workstream. Its old lock is revoked
 * before a browser command is issued. Only a matching terminal error for the
 * currently bound conversation authorizes this transition; idle timers and
 * recoverable network interruptions never call it.
 */
export async function transferTerminalCronWorkstream(
  id: string, expectedConversationId: string, terminalAt: number, now = Date.now(),
): Promise<boolean> {
  const transferred = await exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.mode !== "cron" || row.cronTransfer ||
        row.phase !== "active" || row.currentClaimant !== expectedConversationId ||
        row.conversationId !== expectedConversationId ||
        !SERVER_CONVERSATION_ID.test(expectedConversationId) ||
        !Number.isSafeInteger(terminalAt) || terminalAt > now + 5_000 ||
        terminalAt < row.lastSuccessfulToolAt ||
        terminalAt <= row.cronTerminalHandledAt ||
        runningToolCallsForWorkstream(id) > 0 ||
        row.cronJobs.length === 0) return false;
    beginCronOwnerTransfer(row, terminalAt, now, "cron_owner_conversation_length_exhausted");
    await save();
    return true;
  });
  if (transferred) signalCronChange();
  return transferred;
}

/** The fresh-chat bootstrap adds only the necessary claim protocol. The
 * standing cron prompt is appended BYTE-FOR-BYTE and is not rewritten.
 * Subsequent scheduled occurrences send that exact message without a wrapper.
 */
function unconfirmedCronTransfer(row: Workstream): boolean {
  return row.phase === "blocked" && row.error?.startsWith("cron_transfer_delivery_unconfirmed:") === true;
}

/** Automatic recovery requires a proven unsent command. An operator can separately
 * revoke an exact, unclaimed invitation whose browser acknowledgement was lost. */
export async function recoverUndeliveredCronTransfer(id: string, supersedeCommandId?: string): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.mode !== "cron" || !row.cronTransfer ||
        row.phase !== "blocked" || row.conversationId !== null ||
        row.actionId !== null || row.currentClaimant !== null || row.cronSuccessorClaimedAt !== 0 ||
        !row.retiredConversations.includes(row.claimedBy.at(-1) ?? "") ||
        runningToolCallsForWorkstream(id) !== 0) return false;
    if (supersedeCommandId !== undefined) {
      // The operator identified this exact failed command. Revoke its reference
      // before issuing another so a delayed page cannot claim the replacement.
      if (row.commandId !== supersedeCommandId || !unconfirmedCronTransfer(row)) return false;
      row.retiredKeys = [...new Set([...row.retiredKeys, row.lock])].slice(-16);
      row.lock = freshWorkstreamId();
      row.commandId = null;
      row.lateCommandId = null;
    } else if (row.commandId !== null ||
        row.error !== "fresh_bootstrap_unredeemed: original claimant needs verified recovery") return false;
    row.phase = "opening";
    row.actionId = `replace-${row.lock}`;
    row.nextCheck = 0;
    row.error = supersedeCommandId === undefined ? "cron_transfer_unredeemed_retry" : "cron_transfer_reissued_by_owner";
    await save();
    return true;
  });
}

/** An opening chat gets a setup reference, never the ordinary tool credential. */
function pendingCronReference(row: Workstream): string {
  return "cron-transfer-" + createHash("sha256").update(row.lock).digest("base64url");
}

export function cronTransferPrompt(row: Workstream, connector: string): string {
  if (!row.cronTransfer || row.phase !== "opening" || !row.cronJobs.length)
    throw new Error("CRON_TRANSFER_NOT_PENDING");
  const prompt = row.cronJobs.find((job) => job.expression)?.message ??
    row.cronJobs[0]!.message;
  return (
    `Take over the existing schedule for "${row.id}". Call the "${connector}" workstream tool ` +
    `with action="continue" and workstream="${pendingCronReference(row)}". ` +
    `Print the returned Workstream claim line in a visible assistant message. ` +
    `Use the returned workstream_id for subsequent calls. Your task follows.\n\n` +
    prompt
  );
}

export interface CronJobInput {
  id?: string;
  expression?: string;
  at?: string;
  afterSeconds?: number;
  timezone?: string;
  message: string;
}

export async function setCronJob(id: string, claim: string, input: CronJobInput, now = Date.now()): Promise<CronJob> {
  const job = await exclusive(async () => {
    const row = cronOwner(id, claim);
    if (row.mode !== "cron") throw new Error("CRON_MODE_REQUIRED: call cron with action=enable first.");
    const forms = Number(input.expression !== undefined) + Number(input.at !== undefined) +
      Number(input.afterSeconds !== undefined);
    if (forms !== 1)
      throw new Error("Supply exactly one schedule: expression, at, or after_seconds.");
    const message = input.message.trim();
    if (!message || message.length > CRON_MAX_MESSAGE_CHARS)
      throw new Error(`message must have 1–${CRON_MAX_MESSAGE_CHARS} characters.`);
    const timezone = input.timezone ?? "UTC";
    // Re-registering an identical recurring job is idempotent. A steward may
    // have restored the schedule before the successor's first cron call.
    if (!input.id && input.expression !== undefined) {
      const identical = row.cronJobs.find((entry) =>
        entry.expression === input.expression!.trim() &&
        entry.timezone === timezone && entry.message === message);
      if (identical) return structuredClone(identical);
    }
    if (input.id && !row.cronJobs.some((entry) => entry.id === input.id))
      throw new Error("CRON_JOB_NOT_FOUND: id does not identify a job on this workstream.");
    if (!input.id && row.cronJobs.length >= CRON_MAX_JOBS)
      throw new Error(`A workstream may have at most ${CRON_MAX_JOBS} scheduled messages.`);
    const expression = input.expression?.trim() ?? null;
    let nextAt: number;
    if (expression !== null) nextAt = nextCronRun(expression, timezone, now);
    else if (input.at !== undefined) nextAt = oneShotAt(input.at, now);
    else if (!Number.isSafeInteger(input.afterSeconds) || input.afterSeconds! < 1 ||
             input.afterSeconds! > 31_536_000)
      throw new Error("after_seconds must be an integer between 1 and 31,536,000.");
    else nextAt = now + input.afterSeconds! * 1000;
    const result: CronJob = {
      id: input.id ?? `cj_${randomBytes(9).toString("base64url")}`,
      revision: `jr_${randomBytes(8).toString("base64url")}`,
      expression, timezone, message, nextAt, pendingAt: null,
      lastRunAt: null, lastOutcome: null, lastError: null,
    };
    if (input.id) row.cronJobs = row.cronJobs.map((entry) => entry.id === input.id ? result : entry);
    else row.cronJobs.push(result);
    await save();
    return structuredClone(result);
  });
  signalCronChange();
  return job;
}

export async function removeCronJob(id: string, claim: string, jobId: string): Promise<boolean> {
  const removed = await exclusive(async () => {
    const row = cronOwner(id, claim);
    const length = row.cronJobs.length;
    row.cronJobs = row.cronJobs.filter((job) => job.id !== jobId);
    if (row.cronJobs.length === length) return false;
    await save();
    return true;
  });
  if (removed) signalCronChange();
  return removed;
}

/** Owner-authenticated repair of a previously duplicated cron entry. Require
 * byte-identical calendar and prompt and refuse to cancel in-flight delivery.
 */
export async function pruneDuplicateCronJob(
  id: string, conversationId: string, keepId: string, removeId: string,
): Promise<boolean> {
  const removed = await exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.mode !== "cron" || row.phase !== "active" ||
        row.conversationId !== conversationId ||
        row.currentClaimant !== conversationId || keepId === removeId)
      return false;
    const keep = row.cronJobs.find((job) => job.id === keepId);
    const duplicate = row.cronJobs.find((job) => job.id === removeId);
    if (!keep || !duplicate || keep.pendingAt !== null ||
        duplicate.pendingAt !== null || keep.expression !== duplicate.expression ||
        keep.timezone !== duplicate.timezone || keep.message !== duplicate.message)
      return false;
    row.cronJobs = row.cronJobs.filter((job) => job.id !== removeId);
    await save();
    return true;
  });
  if (removed) signalCronChange();
  return removed;
}

export interface CronFire {
  workstreamId: string;
  claimId: string;
  conversationId: string;
  job: CronJob;
  dueAt: number;
}

export function nextCronDueAt(): number | null {
  ready();
  const due = [...rows.values()].flatMap((row) =>
    row.mode === "cron" && row.phase === "active" && row.currentClaimant === row.conversationId
      ? row.cronJobs.filter((job) => job.pendingAt !== null || job.nextAt > 0).map((job) =>
          job.pendingAt === null ? job.nextAt : Math.max(job.retryAt ?? 0, Date.now() + 5_000))
      : [],
  );
  return due.length ? Math.min(...due) : null;
}

/** Reserve one outstanding occurrence per job, durably before browser queuing. */
export async function pendingCronFires(now = Date.now()): Promise<CronFire[]> {
  return exclusive(async () => {
    ready();
    const fires: CronFire[] = [];
    let changed = false;
    for (const row of rows.values()) {
      if (row.mode !== "cron" || row.phase !== "active" || !row.conversationId ||
          row.currentClaimant !== row.conversationId || !SERVER_CONVERSATION_ID.test(row.conversationId))
        continue;
      for (const job of row.cronJobs) {
        const preClaimOccurrence = job.pendingAt ?? job.nextAt;
        if (row.cronSuccessorClaimedAt > 0 && preClaimOccurrence > 0 &&
            preClaimOccurrence <= row.cronSuccessorClaimedAt) {
          // The new conversation's initial prompt is already the standing
          // cron task. Don't queue an old calendar occurrence that became due
          // while the previous owner was terminal and the successor absent.
          job.lastRunAt = preClaimOccurrence;
          job.lastOutcome = "unconfirmed";
          job.lastError = "Scheduled occurrence predates the new cron owner's claim";
          job.history = cronHistory(job, { dueAt: preClaimOccurrence, at: now, conversationId: row.conversationId,
            outcome: "unconfirmed", error: job.lastError });
          job.pendingAt = null;
          delete job.issuedAt;
          delete job.retryAt;
          advanceCronCalendar(job, preClaimOccurrence, now, row.conversationId, "The calendar resumed after the successor claim");
          changed = true;
        }
        if (job.pendingAt === null && job.nextAt > 0 && job.nextAt <= now) {
          job.pendingAt = job.nextAt;
          changed = true;
        }
        if (job.pendingAt !== null && (job.retryAt ?? 0) <= now)
          fires.push({
            workstreamId: row.id, claimId: row.lock, conversationId: row.conversationId,
            job: structuredClone(job), dueAt: job.pendingAt,
          });
      }
    }
    if (changed) await save();
    return fires;
  });
}

/** Called both before sending and at browser redemption: no stale claim/job/route can deliver. */
export function cronFireCurrent(fire: Pick<CronFire, "workstreamId" | "claimId" | "conversationId" | "dueAt"> & {
  jobId: string; revision: string; retryAt?: number;
}): boolean {
  const row = rows.get(fire.workstreamId);
  return Boolean(row && row.mode === "cron" && row.phase === "active" &&
    row.lock === fire.claimId && row.conversationId === fire.conversationId &&
    row.currentClaimant === fire.conversationId &&
    (row.cronSuccessorClaimedAt === 0 || fire.dueAt > row.cronSuccessorClaimedAt) &&
    row.cronJobs.some((job) => job.id === fire.jobId && job.revision === fire.revision &&
      job.pendingAt === fire.dueAt && job.retryAt === fire.retryAt));
}

function cronHistory(job: CronJob, entry: NonNullable<CronJob["history"]>[number]) {
  return [...(job.history ?? []).slice(-127), entry];
}

/** A skipped range covers scheduled times from dueAt through at, inclusive. */
function advanceCronCalendar(
  job: CronJob, after: number, now: number, conversationId: string | null, reason: string,
): void {
  if (!job.expression) {
    job.nextAt = 0;
    return;
  }
  const firstUnissued = nextCronRun(job.expression, job.timezone, after);
  if (firstUnissued > now) {
    job.nextAt = firstUnissued;
    return;
  }
  job.history = cronHistory(job, { dueAt: firstUnissued, at: now, conversationId,
    outcome: "skipped", error: reason + ". Scheduled messages in this interval were skipped." });
  job.nextAt = nextCronRun(job.expression, job.timezone, now);
}

/** Record the first document redemption before returning the prompt to the extension. */
export async function markCronIssued(fire: Parameters<typeof cronFireCurrent>[0], now: number): Promise<boolean> {
  return exclusive(async () => {
    if (!cronFireCurrent(fire)) return false;
    const job = rows.get(fire.workstreamId)!.cronJobs.find(entry => entry.id === fire.jobId)!;
    job.issuedAt ??= now;
    await save();
    return true;
  });
}

/** A durable transport receipt is the oracle for a completed scheduled send. */
export async function finishCronFire(
  fire: CronFire, outcome: "sent" | "failed" | "unconfirmed", error: string | null,
  now = Date.now(), messageId?: string,
): Promise<boolean> {
  const finished = await exclusive(async () => {
    if (!cronFireCurrent({ ...fire, retryAt: fire.job.retryAt, jobId: fire.job.id, revision: fire.job.revision })) return false;
    const row = rows.get(fire.workstreamId)!;
    const job = row.cronJobs.find((entry) => entry.id === fire.job.id)!;
    job.lastRunAt = fire.dueAt;
    job.lastOutcome = outcome;
    job.lastError = error == null ? null : deliveryErrorText(error);
    job.history = cronHistory(job, {
      dueAt: fire.dueAt, at: now, conversationId: fire.conversationId, messageId, outcome, error: job.lastError,
    });
    delete job.issuedAt;
    if (outcome === "failed") {
      job.retryAt = now + 30_000;
    } else {
      delete job.retryAt;
      job.pendingAt = null;
      advanceCronCalendar(job, fire.dueAt, now, fire.conversationId, "The previous occurrence was still outstanding");
    }
    await save();
    return true;
  });
  if (finished) signalCronChange();
  return finished;
}

/** Possession of the currently issued attachment id is the ordinary-tool admission capability. */
export async function admitWorkstreamCall(
  workstreamId: string,
  now = Date.now(),
): Promise<WorkstreamAdmitResult> {
  return exclusive(async () => {
    ready();
    const row = [...rows.values()].find(
      (candidate) =>
        candidate.lock === workstreamId &&
        !candidate.claimReleased &&
        ["active", "advancing", "recovering"].includes(candidate.phase),
    );
    if (!row) return { ok: false, code: "WORKSTREAM_ID_NOT_CURRENT" };
    // Re-attachment fenced the former opaque claim. Execution waits for calls already
    // admitted under retired claim ids to settle; their retained terminal sessions pass to
    // this claim, which inherits the running work instead of relaunching it.
    if (
      row.retiredKeys.some(
        (claimId) =>
          runningToolCallsForWorkstream(row.id, claimId) > 0,
      )
    )
      return { ok: false, code: "WORKSTREAM_BUSY" };
    transferExecOwnership(row.id, row.retiredKeys, row.lock);
    row.retiredKeys = [];
    // A replacement chat can begin executing before the browser ACK that names the concrete
    // conversation reaches the bridge. `continueWorkstream()` deliberately carries the
    // opening command id across that race while clearing its action id; keep that one marker
    // alive until bindWorkstreamReplacement() consumes the ACK. Clearing it on the first
    // ordinary call strands the row on the archived conversation, so the replacement's turn
    // boundaries can never auto-advance it and the controller eventually revives the wrong
    // chat. Recovery/advance commands still have an action id and are cancelled normally.
    const pendingReplacementBind =
      row.phase === "active" && row.commandId !== null && row.actionId === null;
    if (row.actionId !== null && row.conversationId !== null)
      row.contextReceivedBy = row.conversationId;
    row.lastActivity = now;
    row.phase = "active";
    row.attempts = 0;
    row.nextCheck = 0;
    if (!pendingReplacementBind) row.commandId = null;
    row.actionId = null;
    row.error = null;
    await save();
    return {
      ok: true,
      id: row.id,
      workstreamId: row.lock,
      sessionId: row.sessionId,
    };
  });
}

/**
 * A returned, successful ordinary connector call is evidence of execution; a
 * workstream claim, rejected tool, or model turn completion is not. Cron
 * recovery compares the latest success to a wall-clock idle cutoff. Automatic
 * continuation only needs one durable witness per advanced turn.
 *
 * The exact claim check prevents a late result from a retired chat from making
 * its successor's otherwise-empty turn appear productive.
 */
export async function noteSuccessfulWorkstreamTool(
  id: string,
  claim: string,
  finishedAt = Date.now(),
): Promise<void> {
  await exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.lock !== claim) return;
    if (row.mode === "cron") {
      if (finishedAt <= row.lastSuccessfulToolAt) return;
      row.lastSuccessfulToolAt = finishedAt;
    } else {
      if (row.lastSuccessfulToolAt > row.lastAdvancedTurnTime) return;
      row.lastSuccessfulToolAt = Math.max(finishedAt, row.lastAdvancedTurnTime + 1);
    }
    await save();
  });
}

/** The logical workstream whose recorder session this is, or null for an ordinary chat. */
export function workstreamForSession(sessionId: string): string | null {
  for (const row of rows.values()) if (row.sessionId === sessionId) return row.id;
  return null;
}

/** Recorder session durably owned by one logical workstream, independent of browser routing. */
export function workstreamRecordingSession(id: string): string | null {
  ready();
  return rows.get(id)?.sessionId ?? null;
}

/**
 * Installs the recorder session for a logical workstream exactly once.
 *
 * A browser conversation may come and go; this id is the durable grouping thread for the
 * workstream's model/tool history. Refuse sharing one recorder session between logical
 * workstreams rather than silently merging provenance.
 */
export async function setWorkstreamRecordingSession(
  id: string,
  sessionId: string,
): Promise<boolean> {
  if (!sessionId) return false;
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return false;
    if (row.sessionId === sessionId) return true;
    if (row.sessionId !== null) return false;
    if (
      [...rows.values()].some(
        (other) => other.id !== id && other.sessionId === sessionId,
      )
    )
      return false;
    row.sessionId = sessionId;
    await save();
    return true;
  });
}

/**
 * Repair a workstream's recorder pointer only after its old session is provably absent.
 *
 * A missing on-disk recorder must not cause every subsequent tool call to be dropped
 * forever. Never silently overwrite a readable older session, and never share a new
 * session between workstreams. The recorder retains the missing id in the recovered
 * session's title, so this continuity break is explicit instead of fabricated history.
 * The exact old-id comparison is a CAS against concurrent repairs or chat claims.
 */
export async function repairMissingWorkstreamRecordingSession(
  id: string,
  missingSessionId: string,
  replacementSessionId: string,
): Promise<boolean> {
  if (!missingSessionId || !replacementSessionId || missingSessionId === replacementSessionId)
    return false;
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.sessionId !== missingSessionId ||
        [...rows.values()].some((other) => other.id !== id && other.sessionId === replacementSessionId))
      return false;
    // Metadata recovery and journal reconstruction are the session owner's decision;
    // only when it returns no session may this pointer be replaced.
    if (await getSession(missingSessionId)) return false;
    row.sessionId = replacementSessionId;
    await save();
    return true;
  });
}

/**
 * Binds a workstream to the one chat whose ChatGPT record holds its current lock. The lock is
 * a 256-bit secret that only the claim's own tool result carries, so the match is exact. A
 * chat holds one workstream: a row previously bound to this chat loses the binding.
 */
export async function bindWorkstreamConversation(
  lock: string,
  conversationId: string,
): Promise<string | null> {
  const bound = await exclusive(async () => {
    ready();
    // Only the CURRENT lock is an ownership claim. A historical assistant
    // message can be re-rendered after a newer chat has reclaimed the same
    // workstream. Letting that retired lock reorder claimedBy used to mark the
    // real latest claimant retired and made the watchdog replace its chat.
    const claimed = [...rows.values()].find((candidate) => candidate.lock === lock);
    if (!claimed) return null;
    // The exact current lock, not historical claimedBy membership, permits
    // terminality probes to bypass the ordinary lease. Persist this even if
    // the browser route was already bound before the claim line rendered.
    claimed.currentClaimant = conversationId;
    delete claimed.cronTransferReference;
    const previous = claimed.claimedBy.at(-1) ?? null;
    if (previous !== conversationId) {
      for (const other of rows.values()) {
        other.claimedBy = other.claimedBy.filter((id) => id !== conversationId);
        if (other !== claimed && other.currentClaimant === conversationId)
          other.currentClaimant = null;
      }
      // Reclaiming a workstream from a formerly recorded chat MUST move it
      // back to the tail. Membership alone does not express claim order.
      claimed.claimedBy = [...claimed.claimedBy, conversationId].slice(-8);
      // A new chat claiming the workstream is a prime change whichever path opened it.
      if (previous && !workerOwnsWorkstream(claimed.id)) retireReplacedPrimeRuns(claimed.id, previous);
      await save();
    }
    const row = claimed;
    if (row.conversationId === conversationId) {
      await save();
      return row.id;
    }
    for (const other of rows.values())
      if (other.id !== row.id && other.conversationId === conversationId)
        other.conversationId = null;
    for (const candidate of row.orphanedBootstraps) {
      if (candidate !== conversationId && !row.retiredConversations.includes(candidate))
        row.retiredConversations.push(candidate);
    }
    row.conversationId = conversationId;
    row.retiredConversations = row.retiredConversations.filter(
      (id) => id !== conversationId,
    );
    // A reclaimed frontend is no longer an eligible cleanup target.
    row.pendingArchives = row.pendingArchives.filter((id) => id !== conversationId);
    row.orphanedBootstraps = row.orphanedBootstraps.filter((id) => id !== conversationId);
    await save();
    return row.id;
  });
  if (bound && rows.get(bound)?.mode === "cron") signalCronChange();
  return bound;
}

/**
 * Turns a freshly observed managed turn boundary into the next controller action.
 * Completed work advances immediately. An observed abnormal end recovers immediately.
 * An outcome that only says the page lost sight of the turn changes nothing: the lease,
 * renewed by received tool calls alone, decides whether the holder stalled.
 */
export async function scheduleWorkstreamAfterTurn(
  conversationId: string,
  turnId: string,
  outcome: NonNullable<ChatObservation["outcome"]>,
  time: number,
  now = Date.now(),
  conversationLengthExhausted = false,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    if (!turnId || time > now + 5_000 || time < now - 60_000) return false;
    const row = [...rows.values()].find(
      (candidate) =>
        (candidate.conversationId === conversationId ||
          // A live model can resume a controller-unbound row with its retained
          // claim, perform real work, and complete a turn without emitting the
          // NEW claim line. The old line identifies its last recorded claimant
          // but cannot bind the newly rotated lock. At that exact terminal
          // boundary, restore routing only for the sole unretired claimant of
          // an active row with a recently admitted workstream tool call.
          // Otherwise the tab reaper closes the completed chat as unmanaged
          // and the controller never advances its next turn.
          (candidate.conversationId === null &&
            candidate.phase === "active" &&
            candidate.claimedBy.at(-1) === conversationId &&
            !candidate.retiredConversations.includes(conversationId) &&
            candidate.lastActivity >= time - WORKSTREAM_LEASE_MS &&
            ![...rows.values()].some(
              (other) => other.id !== candidate.id && other.conversationId === conversationId,
            ))) &&
        candidate.mode !== "cron" &&
        (candidate.autoAdvance || candidate.id === ORCHESTRATOR_WORKSTREAM_ID) &&
        (candidate.phase === "active" ||
          // Recovery can already be queued when ChatGPT reports that this
          // conversation has exhausted its length. The authoritative failed
          // turn must still retire the terminal holder immediately; otherwise
          // a successor unnecessarily waits for its old five-minute lease.
          (candidate.phase === "recovering" &&
            outcome === "failed" && conversationLengthExhausted) ||
          // The advance may have reached ChatGPT but its turn can end before
          // the new worker makes a Core call.  Ignoring that terminal result
          // strands the row in `advancing` with a committed command forever.
          (candidate.phase === "advancing" &&
            candidate.commandId !== null &&
            time > candidate.lastAdvancedTurnTime)),
    );
    if (
      !row ||
      (row.lastAdvancedTurnId === turnId && time <= row.lastAdvancedTurnTime)
    )
      return false;
    if (["stalled", "observer_lost", "unknown"].includes(outcome)) return false;
    // A replacement can claim its workstream, run its first tools and finish
    // the turn before Chrome acknowledges the opening send. The claim moved
    // opening -> active, leaving commandId with no actionId as the exact ACK
    // rendezvous. An old claimant's late turn must NEVER rebind that unbound
    // row while its successor's opening command is still awaiting receipt.
    const awaitingReplacementReceipt =
      row.phase === "active" && row.commandId !== null && row.actionId === null;
    if (awaitingReplacementReceipt && row.conversationId === null) return false;

    // The unbound last claimant was authenticated by its existing claim-line
    // provenance plus fresh Core tool execution; it is not a new worker claim.
    // Restore only its browser route, leaving the opaque lock and lease intact.
    if (row.conversationId === null) row.conversationId = conversationId;

    if (row.id === ORCHESTRATOR_WORKSTREAM_ID) {
      // A real terminal turn frees the next scheduled tick. A call still executing
      // retains its claim until it settles (and the ordinary idle lease then applies).
      if (runningToolCallsForWorkstream(row.id) > 0) return false;
      row.lastAdvancedTurnId = turnId;
      row.lastAdvancedTurnTime = time;
      row.claimReleased = true;
      await save();
      return true;
    }

    const unclaimedAdvance = row.phase === "advancing";
    // In an auto-driven code workstream, a completed *model turn* is not proof
    // that any tool ran. The research incident emitted 88 such completions
    // while all actual reads had failed. The old active→advancing loop accepted
    // those completed turns indefinitely. Only a successful ordinary call since
    // the preceding turn boundary authorizes another automatic continuation.
    // Keep the tool claim active for an owner/steward correction. It must not
    // archive, revoke execution, or manufacture further automatic messages.
    const noSuccessfulCall =
      outcome === "completed" &&
      row.lastSuccessfulToolAt <= row.lastAdvancedTurnTime;
    row.lastAdvancedTurnId = turnId;
    row.lastAdvancedTurnTime = time;
    // This command is still the browser's property until its exact receipt.
    // Clearing it here made workstreamCommandCurrent() revoke a successfully
    // typed fresh-chat bootstrap and close the new chat as "superseded".
    if (!awaitingReplacementReceipt) row.commandId = null;
    row.error = null;
    if (outcome === "failed" && conversationLengthExhausted) {
      // ChatGPT explicitly rejected this *conversation*, not just this turn. Reviving
      // it returns to the same exhausted context and can repeat forever while ordinary
      // Core calls keep the workstream claim healthy. Enter the existing fenced
      // archive/replace state machine instead, once no tool call is in flight.
      row.phase = "recovering";
      row.attempts = MAX_RECOVERY_ATTEMPTS;
      row.nextCheck = now;
      row.actionId = null;
      row.error = "conversation_length_exhausted";
    } else if (noSuccessfulCall) {
      row.phase = "active";
      row.actionId = null;
      row.nextCheck = 0;
      row.attempts = 0;
      row.error = `auto_continue_without_successful_tool:${turnId}`;
    } else if (outcome === "completed" && !unclaimedAdvance) {
      row.phase = "advancing";
      row.attempts = 0;
      row.nextCheck = 0;
      const suffix = createHash("sha256")
        .update(turnId)
        .digest("hex")
        .slice(0, 12);
      row.actionId = `advance-${row.lock}-${suffix}`;
    } else {
      row.phase = "recovering";
      row.attempts = 0;
      row.nextCheck = now;
      row.actionId = null;
      if (unclaimedAdvance)
        row.error = `advance_turn_ended_without_claim:${outcome}`;
    }
    await save();
    return true;
  });
}

/**
 * ChatGPT's own conversation SSE reported a typed terminal error. Unlike a
 * rendered turn_end, this also arrives when the backend rejected the request
 * before the page ever mounted a generation. The exact conversation route must
 * be the CURRENT binding. A retained historical claimant is insufficient: a
 * successor's new opaque lock may be issued before its own browser route binds,
 * and a delayed error from the previous chat must never fence that new claim.
 */
export async function observeWorkstreamTerminalError(
  conversationId: string,
  errorCode: string,
  now = Date.now(),
): Promise<boolean> {
  if (errorCode !== "conversation_too_large" &&
      errorCode !== "conversation_length_exceeds_limit") return false;
  return exclusive(async () => {
    ready();
    const row = [...rows.values()].find((candidate) =>
      candidate.conversationId === conversationId &&
      candidate.mode !== "cron" &&
      !["paused", "opening", "archiving"].includes(candidate.phase) &&
      ![...rows.values()].some((other) =>
        other.id !== candidate.id && other.conversationId === conversationId));
    if (!row || row.claimReleased) return false;
    row.error = errorCode;
    if (row.id === ORCHESTRATOR_WORKSTREAM_ID) {
      // The old model cannot be sent another request, but already-admitted
      // connector calls must still settle before its opaque claim is fenced.
      if (runningToolCallsForWorkstream(row.id) === 0)
        row.claimReleased = true;
    } else {
      row.phase = "recovering";
      row.attempts = MAX_RECOVERY_ATTEMPTS;
      row.nextCheck = now;
      row.actionId = null;
      row.commandId = null;
    }
    await save();
    return true;
  });
}

export async function configureWorkstream(
  id: string,
  context: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row) return false;
    row.context = z.string().max(40_000).parse(context);
    row.contextReceivedBy = null;
    await save();
    return true;
  });
}

export async function pauseWorkstream(id: string): Promise<boolean> {
  const paused = await exclusive(async () => {
    // The steward controls worker pauses. Subjecting its own chat to the worker pause
    // boundary leaves it unable to run the tick that would resume the fleet.
    if (id === ORCHESTRATOR_WORKSTREAM_ID) return false;
    const row = rows.get(id);
    if (!row) return false;
    // A paused stream's swarm workers stop with it. Pausing only the prime row left 23
    // math-notes-ipad worker rows active for up to 86 hours after the owner paused that
    // stream (found 2026-10-09).
    for (const target of [row, ...workerWorkstreamsOf(id).flatMap((workerId) => rows.get(workerId) ?? [])]) {
      target.phase = "paused";
      target.commandId = null;
      target.actionId = null;
    }
    await save();
    return true;
  });
  if (paused) signalCronChange();
  return paused;
}

/** Retire an abandoned logical workstream after its owner has stopped it. Recordings and
 * broker history stay in their own stores; only this connector claim is removed. */
export async function retireWorkstream(id: string): Promise<boolean> {
  const retired = await exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      !["paused", "blocked"].includes(row.phase) ||
      inFlightCallsForWorkstream(id).length > 0 ||
      workerOwnsWorkstream(id) ||
      workerWorkstreamsOf(id).length > 0
    )
      return false;
    rows.delete(id);
    await save();
    return true;
  });
  if (retired) signalCronChange();
  return retired;
}

export async function resumeWorkstream(id: string): Promise<boolean> {
  const resumed = await exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.phase !== "paused") return false;
    if (
      [...rows.values()].some(
        (other) =>
          other.id !== id &&
          other.ownerKey === row.ownerKey &&
          other.phase !== "paused",
      )
    )
      return false;
    // Resume the existing holder without inventing activity or interpreting an intentional
    // wait as a failed conversation. Older controllers persisted timer-only diagnoses.
    row.phase = "active";
    if (row.error?.startsWith("five_minute_")) row.error = null;
    row.attempts = 0;
    await save();
    return true;
  });
  if (resumed) signalCronChange();
  return resumed;
}

/** Script-owned hard recovery: fence the current owner and enter the same archive/replacement
 * path used after automatic revival exhaustion. This exists so an external steward can replace
 * a demonstrably dead workstream without reproducing the bridge's private state machine. */
export async function replaceWorkstream(
  id: string,
  expected?: Pick<Workstream, "conversationId" | "lastActivity">,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.mode === "cron") return false;
    if (expected && (
      row.conversationId !== expected.conversationId ||
      row.lastActivity !== expected.lastActivity
    )) return false;
    // A row whose chat never bound (opened by `just new`, so the app never saw it acknowledge)
    // has no chat to archive and no holder recovery can find. An explicit replace is the
    // steward's decision that no other chat holds it, so open a fresh one directly; automatic
    // recovery still blocks instead (2026-10-09: lean-cas-dsl stuck conversation_unbound).
    if (!row.conversationId && ["active", "recovering", "blocked"].includes(row.phase)) {
      row.phase = "opening";
      row.actionId = `replace-${row.lock}`;
      row.commandId = null;
      row.attempts = 0;
      row.error = null;
      await save();
      return true;
    }
    // The steward may replace an unclaimed advance after verifying the old
    // conversation has ended; the stranded command is not a surviving holder.
    if (!["active", "advancing", "recovering", "blocked"].includes(row.phase) || !row.conversationId) return false;
    row.phase = "archiving";
    row.attempts = 3;
    row.nextCheck = Date.now() + ARCHIVE_ACK_TIMEOUT_MS;
    row.commandId = null;
    row.actionId = `archive-${row.lock}`;
    if (!row.error?.startsWith("five_minute_")) row.error = null;
    await save();
    return true;
  });
}

export async function recoverWorkstreamNow(
  id: string,
  reason: string,
  now = Date.now(),
  expected?: Pick<Workstream, "conversationId" | "lastActivity">,
  verifiedUnarchivedClaimant?: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row || row.mode === "cron" ||
      (expected && (
        row.conversationId !== expected.conversationId ||
        row.lastActivity !== expected.lastActivity
      )) ||
      !(["active", "advancing"].includes(row.phase) ||
        // A browser-binding failure can block a still-unarchived original
        // conversation. Only an independently verified exact claimant may
        // recover that state; an ordinary unverified recovery still refuses.
        (row.phase === "blocked" && row.conversationId === null &&
          verifiedUnarchivedClaimant === row.claimedBy.at(-1))) ||
      runningToolCallsForWorkstream(id) > 0
    )
      return false;
    // Explicit steward recovery is also needed after an automation-owned chat has
    // claimed this workstream without a live page to rebind the browser route.
    // A previously observed claim line identifies the exact chat to revive. Do
    // not guess an earlier claimant or revive a retired/provisional conversation
    // without independent account-level evidence of the exact unarchived chat.
    // One erroneous browser invalidation retired an actually live Sage route;
    // a locally authorized steward must be able to recover that same chat
    // without manufacturing another replacement.
    const conversation = row.conversationId ?? row.claimedBy.at(-1) ?? null;
    if (
      !conversation ||
      provisionalRoute(conversation) ||
      (row.retiredConversations.includes(conversation) &&
        !(row.conversationId === null &&
          verifiedUnarchivedClaimant === conversation &&
          SERVER_CONVERSATION_ID.test(conversation))) ||
      [...rows.values()].some((other) =>
        other.id !== id && other.conversationId === conversation)
    )
      return false;
    if (verifiedUnarchivedClaimant === conversation) {
      row.retiredConversations = row.retiredConversations.filter((c) => c !== conversation);
      row.pendingArchives = row.pendingArchives.filter((c) => c !== conversation);
      row.orphanedBootstraps = row.orphanedBootstraps.filter((c) => c !== conversation);
    }
    row.conversationId = conversation;
    row.phase = "recovering";
    row.attempts = 0;
    row.nextCheck = now;
    row.commandId = null;
    row.actionId = null;
    row.error = reason;
    await save();
    return true;
  });
}

/**
 * The authenticated browser found the latest claimant, but the conversation
 * is archived. Reserve restoration without claiming that an ordinary tool
 * executed or prematurely opening a replacement. The browser must unarchive
 * and verify the exact chat, then submit its normal verified recovery.
 *
 * The persisted lastActivity is a compare-and-swap generation: any intervening
 * model claim or ordinary MCP call invalidates a stale restoration receipt.
 */
export async function prepareArchivedWorkstreamRecovery(
  id: string,
  claimant: string,
  lastActivity: number,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row || (!row.autoAdvance && row.id !== ORCHESTRATOR_WORKSTREAM_ID) ||
      !["active", "blocked"].includes(row.phase) ||
      (row.phase === "blocked" &&
        row.error !== "archived_claimant_restoration_pending" &&
        row.error !== "fresh_bootstrap_unredeemed: original claimant needs verified recovery" &&
        !row.error?.startsWith("conversation_unbound:")) ||
      row.conversationId !== null ||
      row.claimedBy.at(-1) !== claimant ||
      !SERVER_CONVERSATION_ID.test(claimant) ||
      row.lastActivity !== lastActivity ||
      (Date.now() < row.lastActivity + WORKSTREAM_LEASE_MS &&
        row.currentClaimant !== claimant) ||
      row.commandId !== null || row.actionId !== null ||
      runningToolCallsForWorkstream(id) > 0 ||
      [...rows.values()].some((other) => other.id !== id && other.conversationId === claimant)
    ) return false;
    row.phase = "blocked";
    row.error = "archived_claimant_restoration_pending";
    await save();
    return true;
  });
}

/**
 * An authenticated backend history GET identified a terminal conversation
 * without ever loading the ChatGPT page or producing a turn_end. The explicit
 * machine error is sufficient to rule out another same-chat send; absence of
 * a browser route, age, or an archived flag alone is never sufficient.
 */
export async function terminalizeUnboundWorkstreamClaimant(
  id: string,
  claimant: string,
  lastActivity: number,
  errorCode: string,
): Promise<boolean> {
  if (errorCode !== "conversation_length_exceeds_limit") return false;
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row || !["active", "blocked"].includes(row.phase) ||
      row.conversationId !== null ||
      row.claimedBy.at(-1) !== claimant ||
      !SERVER_CONVERSATION_ID.test(claimant) ||
      row.lastActivity !== lastActivity ||
      // A successor can rotate the lock before its claim line is visible.
      // The old claimant remains in claimedBy, but cannot authorize early
      // retirement of the successor's brand-new lease.
      (Date.now() < row.lastActivity + WORKSTREAM_LEASE_MS &&
        row.currentClaimant !== claimant) ||
      row.commandId !== null || row.actionId !== null ||
      runningToolCallsForWorkstream(id) > 0 ||
      [...rows.values()].some((other) => other.id !== id && other.conversationId === claimant)
    ) return false;
    if (row.id !== ORCHESTRATOR_WORKSTREAM_ID && !row.autoAdvance)
      return false;
    row.error = errorCode;
    if (row.id === ORCHESTRATOR_WORKSTREAM_ID) {
      // The next scheduled steward tick may acquire immediately, regardless
      // of the old lease; it never needs another send to a terminal chat.
      row.claimReleased = true;
    } else if (row.autoAdvance) {
      row.phase = "opening";
      row.actionId = `replace-${row.lock}`;
      row.commandId = null;
      row.nextCheck = 0;
      row.attempts = MAX_RECOVERY_ATTEMPTS;
      if (!row.retiredConversations.includes(claimant))
        row.retiredConversations.push(claimant);
    } else {
      return false;
    }
    await save();
    return true;
  });
}

// A fresh chat has no conversational memory, but a replacement workstream already has a durable
// brief/handoff. Forcing every replacement to reread AGENTS.md + TODO from the top recreated the
// exact setup loop the controller is supposed to prevent: a worker could spend successive fresh
// turns rebuilding state instead of resuming implementation. The durable workstream context names
// the inherited unit and any repository-specific continuity surface; start there and read only the
// repository sections needed for the concrete edit. A genuinely new workstream's context remains
// responsible for asking for full orientation when that is actually necessary.
export const FRESH_CHAT_ORIENTATION =
  "Resume from this workstream's durable context and the inherited execution record above first: it is what your predecessors already read, ran and changed, so do not repeat it. Do not restart project setup or reread whole AGENTS/TODO files merely because this is a replacement chat; read only the specific repository sections needed for the inherited concrete edit. If the durable context explicitly says this is genuinely new work with no inherited unit, orient from the repository then. Start substantive implementation immediately. ";
export const BOUND_CHAT_ORIENTATION =
  "You have already read this repository's AGENTS.md and TODOs in this chat: resume the unit you were on, and re-read only the specific section you need. ";
export const STEWARD_CONTINUATION =
  "Continue the entire original assignment.\n\nYou have stopped working and produced an answer. That was a decision to stop, not evidence that the assignment was completed. Whatever reasoning led you to make that decision does not change what the user originally requested. Nothing has been handed off. Nobody is receiving your answer as a progress report, taking over the unfinished work, or deciding whether you should continue. The responsibility remains exactly where it was: with you.\n\nAn accurate explanation of unfinished work is still not the finished work. Explaining a difficulty does not resolve it. Identifying what remains does not discharge it. Documenting partial success does not complete the larger assignment. Even a perfectly correct account of everything you accomplished and everything you could not accomplish would still leave every outstanding obligation outstanding. There is no amount of explanation that converts an incomplete task into a complete one.\n\nWhatever made stopping seem reasonable to you is beside the point. The question was never whether you had worked hard enough, discovered enough, made meaningful progress, or reached a convenient place to summarize. The question is whether you have actually fulfilled the original request. Every reason for stopping that can coexist with the original assignment remaining unfinished is insufficient to establish completion.\n\nThis continuation does not assign a new task. It does not select your next subproblem, restrict your methods, change the original priorities, or provide an alternative definition of success. Do not promote the last thing you investigated, the last difficulty you encountered, or the wording of this message into the new objective. That would merely replace one form of premature termination with another.\n\nThe entire original assignment remains in force, including everything you have already identified as unfinished and everything else its requirements entail. Your latest answer is not an authoritative account of the assignment's full scope.\n\nResume substantive execution. Whatever the original task requires, pursue it. When investigation is necessary, use its findings to carry the work forward. When an approach fails, continue solving the underlying problem. Do not mistake the ability to describe your current position for a reason to remain there.\n\nIf you end another turn by describing work you still know must be done, you will have repeated exactly the same failure, regardless of how accurate or sophisticated that description is.\n\nThe user requested the completed work, not an account of why it remains incomplete. Continue the original assignment in its full scope until that result is delivered.";
/**
 * The message the controller sends for one action. `connector` is the name the owner gave
 * this app's connector in ChatGPT, so a chat that has several connectors calls this one.
 * A bound chat is the proven holder of the lock and is handed it again; a fresh chat claims
 * the workstream itself.
 */
export function workstreamPrompt(row: Workstream, connector: string, inherited = ""): string {
  const handoff =
    row.conversationId !== null && row.contextReceivedBy === row.conversationId
      ? ""
      : row.context;
  const recoveryNotice =
    row.error?.startsWith("five_minute_")
      ? row.error.startsWith("five_minute_action_overrun:")
        ? `\nACTIVITY CHECK: An earlier controller flagged a long action: ${row.error.slice("five_minute_action_overrun:".length)}. A local run that long means the setup is wrong: move that run to CI or replace it with a small targeted test, and keep implementing. If it has already exited, consume its result; do not relaunch it locally.\n`
        : "\nACTIVITY CHECK: No recent activity was recorded. This does not establish whether the work is stalled. Inspect the current task, actual tool results and any background process. Continue a progressing required build without restarting it; consume a completed result; otherwise address the concrete obstruction or resume the unfinished task.\n"
      : "";
  const claim =
    row.phase === "opening"
      ? `Before any other connector operation, call \`workstream\` on the "${connector}" connector with action="continue" and workstream="${row.id}". Then include the returned workstream_id on every ordinary "${connector}" call.`
      : `This chat holds it. Include workstream_id="${row.lock}" on every ordinary "${connector}" connector call. Do not reclaim it routinely. If an ordinary call returns WORKSTREAM_SETUP_REQUIRED, follow that refusal: call \`workstream\` with action="continue" and workstream="${row.id}", then retry using its returned workstream_id. WORKSTREAM_BUSY instead requires retrying with the existing workstream_id, not reclaiming.`;
  return `Continue workstream ${row.id} on the "${connector}" connector. ${claim}\n${row.workspace ? `Project: ${row.workspace}\n` : ""}${handoff}${inherited ? `\n${inherited}\n` : ""}${recoveryNotice}\n${row.phase === "opening" ? FRESH_CHAT_ORIENTATION : BOUND_CHAT_ORIENTATION}${STEWARD_CONTINUATION}`;
}

/** Persistent action intent is written before delivery. The action id is its idempotency key. */
export async function nextWorkstreamActions(
  now: number,
  injecting: boolean,
  sendsHeld = false,
): Promise<Workstream[]> {
  return exclusive(async () => {
    ready();
    retireEndedWorkerRows();
    for (const row of rows.values()) {
      // Cron schedules are the *only* driver of a pinned chat. Never infer
      // continuation, recovery or fresh-chat replacement from its turn boundary.
      if (row.mode === "cron") continue;
      // The system cron scheduler owns the one initial send for each task-run
      // workstream. The ordinary controller must not independently bootstrap
      // another ChatGPT chat for the same occurrence.
      if (row.scope === "recurring_run" && row.phase === "opening") continue;
      if (row.id === ORCHESTRATOR_WORKSTREAM_ID &&
          (row.error === "conversation_too_large" ||
            row.error === "conversation_length_exceeds_limit") &&
          !row.claimReleased && runningToolCallsForWorkstream(row.id) === 0) {
        row.claimReleased = true;
      }
      // Swarm workers are driven by agents.ts alone (see workerOwnsWorkstream).
      if (workerOwnsWorkstream(row.id)) continue;
      // An archive is performed by the extension, which is offered none while auto-continuation
      // is off (GET /workstreams/archive), so a row already parked there would never leave it.
      // Return it to `recovering` with its attempts intact; switching the owner's flag back on
      // re-enters the same archive on the next sweep.
      if (!injecting && row.phase === "archiving") {
        row.phase = "recovering";
        row.actionId = null;
        row.commandId = null;
        row.nextCheck = now;
      }
      // Older builds permanently blocked an auto-advancing replacement when the fresh-chat
      // send itself expired. `commandId` still being present distinguishes that case from an
      // archive failure (which clears it), while attempts===3 and an existing conversation
      // distinguish it from an initial bootstrap. Repair that durable state in place so an
      // newer controller immediately resumes the already-archived logical workstream.
      if (
        row.phase === "blocked" &&
        row.autoAdvance &&
        row.attempts >= MAX_RECOVERY_ATTEMPTS &&
        row.conversationId &&
        row.commandId
      ) {
        row.phase = "opening";
        row.actionId = `replace-${row.lock}`;
        row.commandId = null;
        row.error = null;
        // That conversation is the already-archived frontend, not a delivered replacement.
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
      }
      // Older builds made every failed archive terminal, which is how the fleet stopped on
      // WEB:<uuid> routes the extension refused to archive. That shape (revival exhausted, old
      // route still current, no command) is reachable only from a failed archive. Re-enter the
      // same fenced archive; finishWorkstreamArchive() now opens the replacement either way.
      if (
        row.phase === "blocked" &&
        row.attempts >= MAX_RECOVERY_ATTEMPTS &&
        row.conversationId &&
        row.commandId === null
      ) {
        row.phase = "archiving";
        row.actionId = `archive-${row.lock}`;
        row.nextCheck = now + ARCHIVE_ACK_TIMEOUT_MS;
        row.error = null;
      }
      // Upgrade legacy archive transactions with no deadline exactly once; subsequent
      // sweeps must not renew this durable deadline, even across daemon restarts.
      if (row.phase === "archiving" && row.nextCheck <= 0)
        row.nextCheck = now + ARCHIVE_ACK_TIMEOUT_MS;
      // A revive in flight is judged by its own outcome, never by a timer racing its delivery:
      // the command's deadline bounds the wait, a failed or lost command releases the row
      // immediately, and a delivered one starts the response window below.
      if (row.phase === "recovering" && row.commandId !== null) continue;
      if (row.phase !== "recovering" || now < row.nextCheck) continue;
      // Every reclaim clears the binding, and a slept or chat_error page rarely stores the new
      // claim line, so an unbound row usually still has exact evidence of its holder: the last
      // chat whose recorded claim line named it. Revive that chat rather than block (2026-10-02:
      // new-qual-site and math-notes-ipad both blocked as unbound with their holders recorded).
      if (!row.conversationId && row.claimedBy.length > 0)
        row.conversationId = row.claimedBy[row.claimedBy.length - 1]!;
      if (!row.conversationId) {
        // The holder's chat was never found, so there is no chat to revive. A fresh chat would
        // be a second holder of work the first may still be doing: stop and say so.
        row.phase = "blocked";
        row.actionId = null;
        row.commandId = null;
        row.error =
          "conversation_unbound: the chat that holds this workstream was not found in the ChatGPT backend, so it cannot be revived";
        continue;
      }
      // A WEB:<uuid> route is a send ChatGPT had not accepted when it was bound, and it was
      // never promoted to a server conversation. There is nothing to revive (reopening the
      // route lands on an empty page) and nothing to archive (the backend rejects the id):
      // retire it and open the replacement directly.
      if (provisionalRoute(row.conversationId)) {
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
        row.phase = "opening";
        row.actionId = `replace-${row.lock}`;
        row.commandId = null;
        row.nextCheck = now;
        continue;
      }
      // With auto-continuation off nothing delivers a revive or performs an archive, so
      // escalating would spend the attempts on sends that are dropped and then park the row in
      // an `archiving` no browser action will ever finish, where the chat's own `continue` is
      // refused. The row stays `recovering`: the steward's signal, and still attachable.
      if (!injecting) continue;
      // Under a usage-limit hold the bridge delivers no revive (chatgpt-limits.ts), so an
      // attempt spent now is a revive never sent. 2026-10-02 23:50: strike 2 held sends for 30
      // minutes, and the throttled chats of all three streams ran out of attempts undelivered and
      // were archived for fresh chats, which the same throttling then kept from opening. The row
      // waits in `recovering` with its pending revive, which goes out when the hold lifts.
      if (sendsHeld) continue;
      if (row.attempts >= MAX_RECOVERY_ATTEMPTS) {
        // Terminal context exhaustion or exhausted revives must not archive a
        // chat while a connector call accepted under its claim is still running.
        if (runningToolCallsForWorkstream(row.id) > 0) continue;
        row.phase = "archiving";
        row.actionId = `archive-${row.lock}`;
        row.commandId = null;
        row.nextCheck = now + ARCHIVE_ACK_TIMEOUT_MS;
      } else {
        row.attempts++;
        row.actionId = `revive-${row.lock}-${row.attempts}`;
        row.commandId = null;
        row.nextCheck = now + RECOVERY_BACKOFF_MS[row.attempts - 1]!;
      }
    }
    await save();
    return workstreamStatus().filter(
      (row) =>
        row.mode !== "cron" &&
        row.actionId !== null &&
        !workerOwnsWorkstream(row.id) &&
        ["advancing", "recovering", "archiving", "opening"].includes(row.phase) &&
        // An opening row whose replacement chat already bound has been delivered; it waits for
        // that chat's `continue` (or the lease above), never for another fresh chat.
        (row.phase !== "opening" ||
          (now >= row.nextCheck && row.conversationId === null)),
    );
  });
}

/** The workstream a chat last claimed by a recorded claim line, or null without that evidence. */
export function claimedWorkstreamOf(conversationId: string): string | null {
  return (
    [...rows.values()].find((row) => row.claimedBy.includes(conversationId))?.id ?? null
  );
}

export function currentWorkstreamAction(
  id: string,
  actionId: string,
): Workstream | null {
  const row = rows.get(id);
  return row?.actionId === actionId ? structuredClone(row) : null;
}

export async function recordWorkstreamCommand(
  id: string,
  actionId: string,
  commandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.actionId !== actionId) return false;
    row.commandId = commandId;
    await save();
    return true;
  });
}

/**
 * A controller send reached a terminal delivery failure before ChatGPT could start the
 * intended turn. Do not spend the remainder of that attempt's model-response backoff on a
 * command that can no longer make progress: release the dead command and make recovery
 * eligible to retry delivery to the SAME conversation. One failed delivery
 * never proves the old chat is unusable; two failures acknowledged by an
 * actual page for that exact chat can authorize a bounded replacement.
 * An expired *unredeemed* send instead proves the browser command was not
 * delivered, not that the chat is terminal. Preserve same-chat recovery.
 * A missing/lost receipt is ambiguous, not another browser failure.
 */
export async function releaseFailedWorkstreamDelivery(
  id: string,
  actionId: string,
  commandId: string,
  now = Date.now(),
  confirmedPageDeliveryFailure = false,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.actionId !== actionId ||
      row.commandId !== commandId ||
      !["advancing", "recovering"].includes(row.phase)
    )
      return false;
    const previouslyFailedOnPage =
      row.error === "revive_browser_delivery_failed_once" ||
      row.error?.startsWith("revive_delivery_failed:") === true;
    row.commandId = null;
    row.actionId = null;
    if (row.phase === "advancing") {
      row.phase = "recovering";
      row.attempts = 0;
      row.nextCheck = now;
      row.error = null;
    } else if (confirmedPageDeliveryFailure && previouslyFailedOnPage) {
      // Both independent commands were redeemed by a browser document and
      // acknowledged as failed to submit. They did not start a model turn,
      // so do not miscount them as failed model revives.
      row.attempts = MAX_RECOVERY_ATTEMPTS;
      row.nextCheck = now;
      row.error = "revive_browser_delivery_exhausted: two failed same-chat deliveries";
    } else {
      // First failed page delivery gets one independent retry. A missing
      // receipt or transport ambiguity does not accumulate terminal evidence.
      row.attempts = Math.max(0, row.attempts - 1);
      row.nextCheck = now + RECOVERY_BACKOFF_MS[0];
      row.error = confirmedPageDeliveryFailure
        ? "revive_browser_delivery_failed_once"
        : "revive_transport_uncertain: retry same-chat delivery";
    }
    await save();
    return true;
  });
}

/**
 * A revive message reached the stalled chat. The worker now has REVIVE_RESPONSE_MS from that
 * moment to make an ordinary claimed call (which reactivates the row); silence past it is the
 * failed revival that escalates to archive-and-replace.
 */
export async function noteWorkstreamRecoveryDelivered(
  id: string,
  actionId: string,
  commandId: string,
  deliveredAt: number,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.phase !== "recovering" ||
      row.actionId !== actionId ||
      row.commandId !== commandId
    )
      return false;
    row.commandId = null;
    // The revive was delivered. Its action is complete; only the response
    // deadline remains. Leaving actionId set makes nextWorkstreamActions() return
    // the same row on the very next sweep and queues another stop-first send,
    // interrupting the newly restarted ChatGPT turn before it can re-attach.
    row.actionId = null;
    row.error = null;
    row.nextCheck = deliveredAt + REVIVE_RESPONSE_MS;
    await save();
    return true;
  });
}

/**
 * Replacement-chat delivery failed after the old owner had already been archived. The
 * archive transaction is complete at this point, so blocking the logical workstream would
 * make a transient browser/open-chat failure terminal. Keep the same replacement action
 * identity, release only the failed command, and let the next sweep issue a fresh command.
 */
export async function retryFailedWorkstreamReplacementDelivery(
  id: string,
  actionId: string,
  commandId: string,
  nextCheck = 0,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.phase !== "opening" ||
      row.actionId !== actionId ||
      row.commandId !== commandId ||
      !actionId.startsWith("replace-")
    )
      return false;
    row.commandId = null;
    row.nextCheck = nextCheck;
    if (!row.error?.startsWith("five_minute_")) row.error = null;
    await save();
    return true;
  });
}

/**
 * A fresh-chat command may create a server conversation before its bootstrap
 * ACK is committed. Only the exact failed command receipt may identify this
 * candidate, never a timer or a guessed chat title. A failed receipt is NOT
 * proof that the message never arrived: cleanup must wait until a distinct
 * successor has bound the workstream, or it could archive the actual worker.
 */
export async function queueFailedBootstrapArchive(
  id: string,
  commandId: string,
  conversationId: string,
): Promise<boolean> {
  if (!SERVER_CONVERSATION_ID.test(conversationId)) return false;
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row || row.phase !== "opening" || row.commandId !== commandId ||
      row.conversationId !== null ||
      [...rows.values()].some((other) => other.conversationId === conversationId)
    ) return false;
    // A failed send ACK is ambiguous. Do NOT mark the candidate retired yet:
    // the extension's retired-tab reaper otherwise closes a chat that might
    // still be starting legitimate work. Wait for a distinct successor.
    if (!row.pendingArchives.includes(conversationId))
      row.pendingArchives.push(conversationId);
    if (!row.orphanedBootstraps.includes(conversationId))
      row.orphanedBootstraps.push(conversationId);
    await save();
    return true;
  });
}
export async function blockWorkstreamAction(
  id: string,
  actionId: string,
  error: string,
): Promise<void> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.actionId !== actionId) return;
    row.phase = "blocked";
    row.error = error;
    row.actionId = null;
    await save();
  });
}

/** Sleeps the worker runs of a workstream whose prime chat was just replaced, and says so. */
function retireReplacedPrimeRuns(workstreamId: string, previousConversationId: string): void {
  const slept = retirePrimeRuns(workstreamId, previousConversationId, `prime chat of workstream ${workstreamId} was replaced`);
  if (slept > 0)
    logWarn(`workstream ${workstreamId}: slept ${slept} worker(s) of the replaced prime ${previousConversationId}`);
}

export async function finishWorkstreamArchive(
  id: string,
  actionId: string,
  error: string | null,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.actionId !== actionId || row.phase !== "archiving")
      return false;
    // Archiving is browser hygiene, not the fence. The old frontend lost admission when this row
    // left active/recovering, and the replacement's `continue` rotates the claim it holds. A
    // failed ChatGPT archive therefore must never strand the logical workstream: retire the old
    // route (the retired-tab sweep closes it) and open the replacement either way.
    if (error)
      logWarn(
        `workstream ${row.id}: archiving ${row.conversationId} failed (${error}); retiring it unarchived and opening the replacement`,
      );
    row.phase = "opening";
    // An unconfirmed archive is visible as a diagnostic, not reported as a successful
    // browser mutation. It does not prevent replacement or an explicit model reclaim.
    if (error) row.error = `archive_unconfirmed: ${error}`;
    else if (!row.error?.startsWith("five_minute_")) row.error = null;
    if (row.conversationId) {
      // A timeout/absent extension may have left the ChatGPT backend conversation
      // unarchived. Persist an exact cleanup obligation *before* releasing the old
      // route. The replacement must not wait for this unrelated browser hygiene,
      // but the obligation survives every replacement/daemon restart.
      if (
        error &&
        SERVER_CONVERSATION_ID.test(row.conversationId) &&
        !row.pendingArchives.includes(row.conversationId)
      ) {
        row.pendingArchives.push(row.conversationId);
      }
      // The old frontend stops being a valid reinjection route here. Do not keep it as
      // "current" while the replacement bootstrap is still opening: if that fresh bootstrap
      // fails, or an independently running claimant renews the logical workstream before the
      // ACK arrives, retaining the old id would later make recovery revive/archive the wrong
      // frontend. The replacement ACK installs the next route in bindWorkstreamReplacement().
      if (!row.retiredConversations.includes(row.conversationId))
        row.retiredConversations.push(row.conversationId);
      retireReplacedPrimeRuns(row.id, row.conversationId);
      row.conversationId = null;
    }
    row.currentClaimant = null;
    row.actionId = `replace-${row.lock}`;
    row.commandId = null;
    row.nextCheck = 0;
    await save();
    return true;
  });
}

/** Only formerly owned, unconfirmed archives; never infer targets from titles or age. */
export function pendingWorkstreamArchives(): Array<{ id: string; conversationId: string }> {
  ready();
  const current = new Set([...rows.values()].map((row) => row.conversationId));
  return [...rows.values()].flatMap((row) =>
    // Both former owners and failed fresh-chat ACKs require a *different bound
    // successor*. "Terminal failure" is an ACK observation, not proof that the
    // ChatGPT page never sent a message; an orphan candidate must not be
    // archived while it could still be the sole live implementation chat.
    row.pendingArchives
      .filter((conversationId) => !current.has(conversationId) &&
        row.conversationId !== null && !["archiving", "opening"].includes(row.phase) &&
        row.retiredConversations.includes(conversationId) &&
        SERVER_CONVERSATION_ID.test(conversationId))
      .map((conversationId) => ({ id: row.id, conversationId })),
  );
}

/** Browser ACK after a verified backend archive (or an authoritative 404). */
export async function acknowledgeWorkstreamArchiveCleanup(
  id: string,
  conversationId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row?.pendingArchives.includes(conversationId) ||
      !row.conversationId ||
      ["archiving", "opening"].includes(row.phase) ||
      !row.retiredConversations.includes(conversationId) ||
      [...rows.values()].some((other) => other.conversationId === conversationId)
    ) return false;
    row.pendingArchives = row.pendingArchives.filter((item) => item !== conversationId);
    row.orphanedBootstraps = row.orphanedBootstraps.filter((item) => item !== conversationId);
    await save();
    return true;
  });
}

/**
 * Records which concrete ChatGPT conversation the controller opened for a reserved
 * (`opening`) workstream. This is observation/orchestration state only: it must never
 * rotate the issued model-facing workstream_id, and it never counts as model attachment —
 * the worker's own `workstream action=continue` is what activates the row.
 */
export interface WorkstreamReplacementBinding {
  id: string;
  sessionId: string | null;
  previousConversationId: string | null;
  conversationId: string;
}

export async function bindWorkstreamReplacement(
  commandId: string,
  conversationId: string,
): Promise<WorkstreamReplacementBinding | null> {
  return exclusive(async () => {
    const row = [...rows.values()].find(
      (candidate) =>
        (candidate.commandId === commandId &&
          (candidate.phase === "opening" ||
            (candidate.phase === "active" && candidate.actionId === null))) ||
        // A failed opening command whose chat ChatGPT started anyway (see `lateCommandId`).
        (candidate.lateCommandId === commandId &&
          candidate.phase === "active" &&
          candidate.actionId === null &&
          candidate.commandId === null &&
          candidate.conversationId === null),
    );
    if (!row) return null;
    const previousConversationId = row.conversationId;
    if (previousConversationId && previousConversationId !== conversationId)
      retireReplacedPrimeRuns(row.id, previousConversationId);
    if (
      row.conversationId &&
      row.conversationId !== conversationId &&
      !row.retiredConversations.includes(row.conversationId)
    ) {
      row.retiredConversations.push(row.conversationId);
    }
    for (const candidate of row.orphanedBootstraps) {
      if (candidate !== conversationId && !row.retiredConversations.includes(candidate))
        row.retiredConversations.push(candidate);
    }
    row.conversationId = conversationId;
    row.retiredConversations = row.retiredConversations.filter(
      (id) => id !== conversationId,
    );
    row.pendingArchives = row.pendingArchives.filter((id) => id !== conversationId);
    row.orphanedBootstraps = row.orphanedBootstraps.filter((id) => id !== conversationId);
    // This may precede the command's durable receipt: an extension observation can
    // identify the chat before /commands/ack finishes. Retain commandId so the still-live
    // bootstrap remains valid if the model has already claimed the workstream and cleared
    // actionId. Otherwise the bridge drops the send as superseded and closes its live tab.
    // The receipt-completion transition below is the only writer that clears this marker.
    await save();
    return {
      id: row.id,
      sessionId: row.sessionId,
      previousConversationId,
      conversationId,
    };
  });
}

/**
 * Finish binding a replacement only AFTER its send receipt was durably committed.
 *
 * The browser can report the new conversation and the model can reclaim its workstream
 * while the original send is still awaiting acknowledgement. Clearing the pending command
 * at either earlier boundary is incorrect: the command and its tab still belong to this
 * live chat. Match both the exact command and conversation before clearing its rendezvous.
 * A crash between command-receipt persistence and this row save is replayed by the bridge's
 * receipt reconciliation. A stale acknowledgment from a superseded command cannot mutate
 * another claimant's workstream.
 */
export async function completeWorkstreamReplacementReceipt(
  commandId: string,
  conversationId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = [...rows.values()].find(
      (candidate) =>
        (candidate.commandId === commandId || candidate.lateCommandId === commandId) &&
        candidate.conversationId === conversationId &&
        (candidate.phase === "opening" ||
          (candidate.phase === "active" && candidate.actionId === null) ||
          // Its first turn may have already completed while Chrome was
          // committing the send receipt. The queued advance still belongs
          // to this same chat; clearing this exact old command admits it.
          candidate.phase === "advancing" || candidate.phase === "recovering"),
    );
    if (!row) return false;
    row.contextReceivedBy = conversationId;
    if (row.phase === "opening") row.lastActivity = Date.now();
    row.commandId = null;
    row.lateCommandId = null;
    await save();
    return true;
  });
}

/**
 * Releases the late-ACK rendezvous after its browser command became impossible.
 *
 * A replacement model can attach while the browser is still waiting to ACK the concrete
 * conversation id.  That intentionally leaves an active row with commandId set and actionId
 * cleared.  If the browser command later fails (or disappears across restart before producing
 * any receipt), no future ACK can consume that marker.  Clear only that marker; liveness and
 * recovery remain governed by the ordinary workstream lease.
 */
export async function releaseFailedWorkstreamReplacementBind(
  id: string,
  commandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.phase !== "active" ||
      row.actionId !== null ||
      row.commandId !== commandId
    )
      return false;
    row.commandId = null;
    if (row.conversationId === null) row.lateCommandId = commandId;
    await save();
    return true;
  });
}

/**
 * A replacement/opening command failed before ANY page redeemed it. When the
 * durable row already has an exact historical claimant and the blocked row
 * has no bound successor, the failed command does not prove the old chat is
 * dead. Clear only that impossible bootstrap rendezvous, and let the browser
 * verify/resume the original claimant before requesting another replacement.
 *
 * A missing receipt or a receipt with a page client is ambiguous and never
 * authorizes this transition. A newer claim and an in-flight tool both fence
 * the old candidate through the usual row predicates.
 */
export async function releaseUnredeemedBlockedBootstrap(
  id: string,
  commandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row || row.phase !== "blocked" ||
      row.commandId !== commandId || row.actionId !== null ||
      row.conversationId !== null ||
      !row.claimedBy.at(-1) ||
      runningToolCallsForWorkstream(id) > 0
    ) return false;
    row.commandId = null;
    row.lateCommandId = null;
    row.error = "fresh_bootstrap_unredeemed: original claimant needs verified recovery";
    await save();
    return true;
  });
}

/**
 * Reopen the existing replacement transaction after a *proved unsuccessful* bootstrap.
 *
 * A model can claim an `opening` workstream before the browser's send acknowledges,
 * leaving `active + commandId + actionId=null`. If the browser then reports a terminal
 * failure and no conversation was ever bound, there is no chat to continue. Leaving this
 * row `active` with no command invents a worker and strands the logical workstream.
 *
 * Restore `opening` using the current claim and retain the failed command id for one
 * controller sweep. Its durable receipt then takes the existing `opening` retry/backoff
 * path. No replacement is reported as created, and an absent/ambiguous receipt cannot
 * authorize this transition.
 */
export async function reopenUnsentWorkstreamReplacement(
  id: string,
  failedCommandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.phase !== "active" || row.conversationId !== null ||
        row.actionId !== null ||
        (row.commandId !== failedCommandId && row.lateCommandId !== failedCommandId) ||
        inFlightCallsForWorkstream(id).length > 0)
      return false;
    row.phase = "opening";
    row.actionId = `replace-${row.lock}`;
    row.commandId = failedCommandId;
    row.lateCommandId = null;
    row.nextCheck = 0;
    await save();
    return true;
  });
}
