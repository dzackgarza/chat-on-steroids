import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { durableRoot, writeDurableNow } from "./durable.js";
import {
  applyClaimState, claimPhases, decideClaim, emptyAuthority, phaseTransition, releaseAuthority,
  type AdmissionRefusal, type ClaimIdentity, type ClaimState,
} from "./claim-machine.js";
import { transferExecOwnership } from "./codex/ownership.js";
import {
  noteWorkstreamCallAdmitted,
  runningToolCallsForWorkstream,
} from "./mcp/call-context.js";
import { detachSessionConversation, getSession } from "./session/store.js";
import { logWarn } from "./logger.js";
import { requestCorrelation } from "./session/correlation.js";
import type { ChatObservation } from "./session/recorder.js";
import {
  retirePrimeRuns,
  workerEndedForWorkstream,
  workerOwnsWorkstream,
  workerWorkstreamsOf,
} from "./agents.js";
import { listTasks, restoreTasks, sameChatWorkstreams } from "./scheduled/tasks.js";
import { boundaryDecision, terminalEvidence, type InvocationAuthority, type BoundaryDecision } from "./execution-lifecycle.js";
import { isolatedWorkspaceRecordSchema, transitionIsolation, appendWorkstreamIsolationEvidence, isolatedRoot, type IsolatedWorkspaceRecord, type IsolationState, type IsolationCause, type IsolationTransition } from "./isolation.js";

export function provisionalRoute(conversationId: string): boolean {
  return /^(?:WEB|local-chatgpt):/i.test(conversationId);
}
const SERVER_CONVERSATION_ID = /^[0-9a-f-]{8,64}$/i;

export const WORKSTREAM_LEASE_MS = 5 * 60_000;
export const WORKSTREAM_HANDOFF_IDLE_MS = 2 * 60_000;
export const ORCHESTRATOR_WORKSTREAM_ID = "orchestrator";
export const ARCHIVE_ACK_TIMEOUT_MS = 5 * 60_000;
export const RECOVERY_BACKOFF_MS = [30_000] as const;
const MAX_RECOVERY_ATTEMPTS = RECOVERY_BACKOFF_MS.length;
export const workstreamIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const workstreamMaxWorkersSchema = z.number().int().positive();
export const workstreamRoleSchema = z.enum([
  "worker",
  "orchestrator",
  "maintainer",
]);
export const workstreamDispositionSchema = z.enum([
  "ready",
  "completed",
  "yielded",
  "blocked",
]);
export type WorkstreamRole = z.infer<typeof workstreamRoleSchema>;
export type WorkstreamDisposition = z.infer<typeof workstreamDispositionSchema>;
const assignmentSchema = z.object({
  revision: z.string().default(() => randomBytes(16).toString("hex")),
  episode: z.string().default(() => randomBytes(16).toString("hex")),
  objective: z.string().max(40000).default(""),
  mode: z.enum(["unspecified", "bounded", "standing"]).default("unspecified"),
  activatedAt: z.number().default(0),
  authority: z.enum(["unobserved", "interactive", "one_shot", "driven"]).default("unobserved"),
  lifetime: z.enum(["unobserved", "open", "returned", "completed", "stopped"]).default("unobserved"),
  disposition: z
    .enum([
      "active",
      "ready",
      "completed",
      "yielded",
      "blocked",
      "stopped",
      "unresolved",
    ])
    .default("active"),
  statement: z.string().max(4000).nullable().default(null),
  reportedAt: z.number().default(0),
  reconciliationAttempted: z.boolean().default(false),
  reconciliationPending: z.boolean().default(false),
  turnStartedAt: z.number().default(0),
});
export type WorkstreamAssignment = z.infer<typeof assignmentSchema>;
export const WORKSTREAM_OUTCOME_INSTRUCTION =
  'Do the actual assigned work. When the entire current assignment is complete, use workstream action="done" with its name and current workstream_id as your final connector call, then deliver the substantive result. This releases your claim without deleting the workstream. Do not call done to report partial progress or a blocker. If the assignment is not complete, continue actionable work; distinguish ready work, an authorized temporary end of an episode, and a concrete blocker in your answer. The app owns continuation and recovery.';
export function workstreamAssignmentOpen(
  assignment: WorkstreamAssignment,
): boolean {
  return (
    assignment.disposition === "active" || assignment.disposition === "ready"
  );
}
const rowSchema = z
  .object({
    id: workstreamIdSchema,
    logicalWorkstream: workstreamIdSchema.nullable().default(null),
    maxWorkers: workstreamMaxWorkersSchema.default(1),
    context: z.string().max(40_000),
    workspace: z.string().nullable(),
    isolation: isolatedWorkspaceRecordSchema.nullable().default(null),
    claimToken: z.string().nullable().default(null),
    scope: z.enum(["project", "recurring_run"]).default("project"),
    ownerKey: z.string(),
    role: workstreamRoleSchema.default("worker"),
    assignment: assignmentSchema.default(() => assignmentSchema.parse({})),
    lastCompletion: z
      .object({
        claim: z.string(),
        revision: z.string(),
        episode: z.string(),
        at: z.number(),
        statement: z.string().nullable(),
      })
      .nullable()
      .default(null),
    claimIssuedAt: z.number().default(0),
    pendingRequests: z.array(z.string()).default([]),
    legacyProseBinding: z.boolean().default(true),
    observedTurn: z
      .object({
        id: z.string(),
        conversation: z.string(),
        claim: z.string(),
        revision: z.string(),
        episode: z.string(),
        at: z.number(),
      })
      .nullable()
      .default(null),
    boundary: z
      .object({
        id: z.string(),
        conversation: z.string(),
        claim: z.string(),
        revision: z.string(),
        episode: z.string(),
        at: z.number(),
        outcome: z.string(),
        decision: z.string(),
        source: z.string(),
        errorCode: z.string().nullable(),
        action: z.string().nullable(),
      })
      .nullable()
      .default(null),
    conversationId: z.string().nullable(),
    sessionId: z.string().nullable().default(null),
    provisioning: z
      .object({
        requestId: z.string(),
        commandId: z.string().nullable(),
        replacesConversationId: z.string().nullable().default(null),
      })
      .nullable()
      .default(null),
    lock: z.string(),
    lastActivity: z.number(),
    claimReleased: z.boolean().default(false),
    phase: z.enum(claimPhases),
    autoAdvance: z.boolean().default(false),
    lastAdvancedTurnId: z.string().nullable().default(null),
    lastAdvancedTurnTime: z.number().default(0),
    lastSuccessfulToolAt: z.number().default(0),
    attempts: z.number().int().min(0).max(3),
    nextCheck: z.number(),
    commandId: z.string().nullable(),
    lateCommandId: z.string().nullable().optional(),
    actionId: z.string().nullable(),
    error: z.string().nullable(),
    retiredKeys: z.array(z.string()),
    retiredConversations: z.array(z.string()),
    pendingArchives: z.array(z.string()).default([]),
    orphanedBootstraps: z.array(z.string()).default([]),
    claimedBy: z.array(z.string()).default([]),
    currentClaimant: z.string().nullable().default(null),
    contextReceivedBy: z.string().nullable().default(null),
  })
  .strict();
export type Workstream = Omit<z.infer<typeof rowSchema>, keyof ClaimState> & ClaimState;
const REMOVED_CRON_FIELDS = [
  "mode",
  "cronJobs",
  "cronTransfer",
  "cronTransferReference",
  "cronTerminalHandledAt",
  "cronSuccessorClaimedAt",
] as const;
const savedRows = z
  .object({ rows: z.array(z.object({}).passthrough()) })
  .passthrough();

const stateSchema = z
  .object({ version: z.literal(1), rows: z.array(rowSchema) })
  .strict();
const rows = new Map<string, Workstream>();
let loadedRoot: string | null = null;
let serial: Promise<unknown> = Promise.resolve();
function groupName(row: Workstream): string {
  return row.logicalWorkstream ?? row.id;
}
function groupRows(id: string): Workstream[] {
  return [...rows.values()].filter((row) => groupName(row) === id);
}
function groupLimit(row: Workstream): number {
  return rows.get(groupName(row))?.maxWorkers ?? 1;
}
export function logicalWorkstreamName(id: string): string {
  const row = rows.get(id);
  return row ? groupName(row) : id;
}
export function workstreamExecutionReference(id: string): string {
  return "ws-exec-" + createHash("sha256").update(id).digest("hex");
}
function executionByReference(reference: string): Workstream | undefined {
  return [...rows.values()].find(
    (row) => workstreamExecutionReference(row.id) === reference,
  );
}
function claimRow(id: string, claim: string): Workstream | undefined {
  return [...rows.values()].find(
    (row) =>
      row.lock === claim &&
      (row.id === id ||
        groupName(row) === id ||
        workstreamExecutionReference(row.id) === id),
  );
}
function activeClaims(id: string): Workstream[] {
  return groupRows(id).filter((row) => !row.claimReleased);
}
export async function setWorkstreamMaxWorkers(
  id: string,
  maxWorkers: number,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row ||
      row.logicalWorkstream !== null ||
      !workstreamMaxWorkersSchema.safeParse(maxWorkers).success ||
      maxWorkers < activeClaims(id).length ||
      (maxWorkers > 1 && workerOwnsWorkstream(id))
    )
      return false;
    row.maxWorkers = maxWorkers;
    await save();
    return true;
  });
}
function freshExecution(parent: Workstream, now: number): Workstream {
  let id: string;
  do {
    id = "ws-slot-" + randomBytes(16).toString("hex");
  } while (
    rows.has(id) ||
    rows.has(workstreamExecutionReference(id)) ||
    executionByReference(id)
  );
  return rowSchema.parse({
    id,
    logicalWorkstream: parent.id,
    context: parent.context,
    workspace: parent.workspace,
    isolation: parent.isolation,
    claimToken: getConfig().requirePreProvisionedWorkstreams ? freshClaimToken() : null,
    scope: parent.scope,
    ownerKey: id,
    role: parent.role,
    conversationId: null,
    lock: freshWorkstreamId(),
    lastActivity: now,
    ...decideClaim(emptyAuthority, { kind: "empty_slot" }).state,
    autoAdvance: parent.autoAdvance,
    attempts: 0,
    nextCheck: 0,
    commandId: null,
    actionId: null,
    error: null,
    retiredKeys: [],
    retiredConversations: [],
    assignment: assignmentSchema.parse({ activatedAt: now }),
  });
}
function hasSchedule(id: string): boolean {
  return sameChatWorkstreams().has(id);
}

function driverAuthorized(id: string): boolean {
  return listTasks().some(task => task.workstream === id && task.enabled &&
    task.driven !== null && task.driven.finished === null && task.driven.stopped === null);
}

function invocationAuthority(row: Workstream): InvocationAuthority {
  if (driverAuthorized(row.id)) return "driven";
  if (row.assignment.authority === "driven") return "one_shot";
  if (row.assignment.authority !== "unobserved") return row.assignment.authority;
  return row.scope === "recurring_run" || row.provisioning !== null ? "one_shot" : "interactive";
}

function invocationMayRecover(row: Workstream): boolean {
  return !["returned", "completed", "stopped"].includes(row.assignment.lifetime);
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
    const old =
      saved === null
        ? []
        : savedRows.parse(saved).rows.flatMap((row) => {
            const fields = REMOVED_CRON_FIELDS.filter((field) => field in row);
            return fields.length > 0
              ? [`${String(row["id"])} (${fields.join(", ")})`]
              : [];
          });
    if (old.length > 0)
      throw new Error(
        `workstreams.json has fields of the cron mode, which this version does not have: ${old.join("; ")}. ` +
          "Nothing was changed. Stop the app, then run: node scripts/convert-scheduled-tasks.mjs <state directory>. " +
          "That command makes a scheduled task for the same conversation from each cron job and removes the fields. Then start the app.",
      );
    await restoreTasks();
    const restored = saved === null ? [] : stateSchema.parse(saved).rows;
    rows.clear();
    for (const row of restored) {
      if (rows.has(row.id)) throw new Error("Duplicate durable workstream");
      if (
        row.phase === "blocked" &&
        row.error?.startsWith("auto_continue_without_successful_tool:")
      )
        phaseTransition(row, "restore_legacy_block");
      if (
        row.phase === "opening" &&
        row.actionId?.startsWith("replace-") &&
        row.conversationId
      ) {
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
      }
      if (row.conversationId)
        row.retiredConversations = row.retiredConversations.filter(
          (id) => id !== row.conversationId,
        );
      if (row.sessionId) {
        await detachSessionConversation(row.sessionId).catch((err: Error) =>
          logWarn(
            `workstream ${row.id}: could not detach legacy recorder session ${row.sessionId} from browser ownership during restore — ${err.message}`,
          ),
        );
      }
      rows.set(row.id, row);
    }
    for (const row of rows.values()) {
      if (rows.has(workstreamExecutionReference(row.id)))
        throw new Error(
          "Durable workstream name collides with an execution reference",
        );
      if (row.logicalWorkstream !== null) {
        const parent = rows.get(row.logicalWorkstream);
        if (
          !parent ||
          parent.logicalWorkstream !== null ||
          parent.workspace !== row.workspace
        )
          throw new Error("Invalid durable workstream execution group");
      } else if (activeClaims(row.id).length > row.maxWorkers) {
        throw new Error("Durable workstream exceeds its claim capacity");
      }
    }
    loadedRoot = durableRoot();
    retireEndedWorkerRows();
    await save();
  });
}
function ready() {
  if (loadedRoot !== durableRoot())
    throw new Error("Workstreams have not been restored");
}
export function workstreamRole(id: string): WorkstreamRole {
  return rows.get(id)?.role ?? "worker";
}

export async function setWorkstreamRole(
  id: string,
  role: WorkstreamRole,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      !workstreamRoleSchema.safeParse(role).success ||
      workerOwnsWorkstream(id)
    )
      return false;
    row.role = role;
    await save();
    return true;
  });
}

export async function reportWorkstreamOutcome(
  id: string,
  claim: string,
  disposition: WorkstreamDisposition,
  statement: string,
  at = Date.now(),
): Promise<boolean> {
  return exclusive(async () => {
    const row = claimRow(id, claim);
    if (
      !row ||
      row.claimReleased ||
      !["active", "advancing", "recovering"].includes(row.phase) ||
      !workstreamDispositionSchema.safeParse(disposition).success ||
      !statement.trim() ||
      statement.length > 4000 ||
      (disposition === "yielded" && row.assignment.mode === "bounded") ||
      at <= row.lastAdvancedTurnTime ||
      at < row.assignment.turnStartedAt ||
      at < row.assignment.reportedAt
    )
      return false;
    row.assignment = {
      ...row.assignment,
      disposition,
      statement: statement.trim(),
      reportedAt: at,
      reconciliationAttempted: false,
      reconciliationPending: false,
    };
    await save();
    return true;
  });
}

export async function completeWorkstreamClaim(
  id: string,
  claim: string,
  statement?: string,
  at = Date.now(),
): Promise<"done" | "not_current" | "busy" | "transition_pending"> {
  return exclusive(async () => {
    ready();
    const row = claimRow(id, claim);
    const decision = decideClaim(row ?? emptyAuthority, {
      kind: "done",
      identity: row ? "current" : "unrecognized",
      completion: row?.lastCompletion?.claim === claim,
      busy: row ? runningToolCallsForWorkstream(row.id) > 0 : false,
      pending: !!row && row.actionId !== null && row.commandId !== null,
    });
    if (decision.result === "already_done") return "done";
    if (decision.result !== "completed") return decision.result;
    if (!row) throw new Error("Completed a nonexistent claim");
    const result = statement?.trim() || row.assignment.statement || null;
    row.assignment = {
      ...row.assignment,
      disposition: "completed",
      lifetime: "completed",
      statement: result,
      reportedAt: at,
      reconciliationPending: false,
      reconciliationAttempted: false,
    };
    row.lastCompletion = {
      claim,
      revision: row.assignment.revision,
      episode: row.assignment.episode,
      at,
      statement: result,
    };
    applyClaimState(row, decision.state);
    row.lastActivity = at;
    row.observedTurn = null;
    row.pendingRequests = [];
    row.actionId = null;
    row.commandId = null;
    row.lateCommandId = null;
    row.attempts = 0;
    row.nextCheck = 0;
    row.error = null;
    if (row.isolation && row.isolation.state === "active") {
      if (row.isolation.spec.cleanup === "retain") {
        const retained = transitionIsolation(
          row.isolation,
          { workstream: row.id },
          "retained",
          "cleanup",
          { reason: "claim_done" },
          at,
        );
        row.isolation = retained.record;
        await recordIsolationTransitionEvidence(retained.transition, retained.record);
      } else {
        await fs.rm(row.isolation.rootPath, {
          recursive: true,
          force: true,
        });
        const cleaned = transitionIsolation(
          row.isolation,
          { workstream: row.id },
          "cleaned",
          "cleanup",
          { reason: "claim_done" },
          at,
        );
        row.isolation = cleaned.record;
        await recordIsolationTransitionEvidence(cleaned.transition, cleaned.record);
      }
    }
    await save();
    return "done";
  });
}

export async function observeWorkstreamTurnStart(
  conversationId: string,
  turnId: string,
  at: number,
  objective?: string,
): Promise<void> {
  await exclusive(async () => {
    const row = [...rows.values()].find(
      (candidate) => candidate.conversationId === conversationId,
    );
    if (
      !row ||
      !turnId ||
      row.phase === "paused" ||
      row.phase === "archiving" ||
      row.claimReleased ||
      row.retiredConversations.includes(conversationId) ||
      at <= row.lastAdvancedTurnTime ||
      at < row.assignment.turnStartedAt
    )
      return;
    if (row.observedTurn?.id === turnId) {
      if (objective && !row.assignment.objective) {
        row.assignment.objective = objective.slice(0, 40000);
        if (!row.context) {
          row.context = row.assignment.objective;
          row.contextReceivedBy = conversationId;
        }
        await save();
      }
      return;
    }
    const previous = row.assignment;
    const controllerContinuation =
      row.phase === "advancing" ||
      row.phase === "recovering" ||
      previous.reconciliationPending ||
      row.actionId !== null;
    const pending = previous.reportedAt >= at;
    if (
      !pending &&
      (!workstreamAssignmentOpen(previous) || previous.lifetime === "returned" || previous.lifetime === "stopped") &&
      !controllerContinuation
    ) {
      if (!objective) return;
      row.assignment = assignmentSchema.parse({
        objective:
          previous.mode === "standing"
            ? previous.objective
            : objective.slice(0, 40000),
        revision: previous.mode === "standing" ? previous.revision : undefined,
        mode: previous.mode,
        activatedAt: at,
        turnStartedAt: at,
        lifetime: "open",
        authority: invocationAuthority(row),
      });
      row.context = row.assignment.objective;
      row.contextReceivedBy = conversationId;
    } else if (!pending) {
      row.assignment = {
        ...previous,
        disposition: "active",
        lifetime: "open",
        authority: invocationAuthority(row),
        statement: null,
        reportedAt: 0,
        turnStartedAt: at,
        reconciliationPending: false,
      };
    } else {
      row.assignment.turnStartedAt = at;
    }
    if (objective && !row.assignment.objective) {
      row.assignment.objective = objective.slice(0, 40000);
      if (!row.context) {
        row.context = row.assignment.objective;
        row.contextReceivedBy = conversationId;
      }
      row.assignment.activatedAt ||= at;
    }
    row.observedTurn = {
      id: turnId,
      conversation: conversationId,
      claim: row.lock,
      revision: row.assignment.revision,
      episode: row.assignment.episode,
      at,
    };
    await save();
  });
}

export type WorkstreamBoundaryDecision = BoundaryDecision;

export function workstreamStatus(): Workstream[] {
  ready();
  return [...rows.values()].map((row) =>
    structuredClone({ ...row, maxWorkers: groupLimit(row) }),
  );
}

function retireEndedWorkerRows(): boolean {
  let changed = false;
  for (const row of rows.values()) {
    if (
      !workerEndedForWorkstream(row.id) ||
      runningToolCallsForWorkstream(row.id) > 0 ||
      groupRows(row.id).length > 1
    )
      continue;
    rows.delete(row.id);
    changed = true;
  }
  return changed;
}

export function workstreamWorkspace(logicalWorkstream: string): string | null {
  ready();
  const row = rows.get(logicalWorkstream);
  if (!row) return null;
  return row.isolation ? "/workspace" : (row.workspace ?? null);
}

export function workstreamIsolation(
  logicalWorkstream: string,
): IsolatedWorkspaceRecord | null {
  ready();
  const row = rows.get(logicalWorkstream);
  return row?.isolation ? structuredClone(row.isolation) : null;
}

export async function updateWorkstreamIsolation(
  id: string,
  record: IsolatedWorkspaceRecord | null,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return false;
    row.isolation = record;
    if (record) row.workspace = "/workspace";
    await save();
    return true;
  });
}

async function recordIsolationTransitionEvidence(
  transition: IsolationTransition,
  record: IsolatedWorkspaceRecord,
): Promise<void> {
  const { listRuns, noteIsolationTransition } = await import(
    "./scheduled/runs.js"
  );
  const run = listRuns().findLast(
    (candidate) => candidate.workstream === transition.workstream,
  );
  if (run) {
    await noteIsolationTransition(run.id, transition, { isolation: record });
    return;
  }
  await appendWorkstreamIsolationEvidence(transition);
}

export async function transitionWorkstreamIsolation(
  id: string,
  to: IsolationState,
  cause: IsolationCause,
  facts: Record<string, unknown> = {},
  now = Date.now(),
  recordEvidence = true,
): Promise<{ record: IsolatedWorkspaceRecord; transition: IsolationTransition } | null> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row?.isolation) return null;
    const result = transitionIsolation(
      row.isolation,
      { workstream: id },
      to,
      cause,
      facts,
      now,
    );
    row.isolation = result.record;
    await save();
    if (recordEvidence) {
      await recordIsolationTransitionEvidence(result.transition, result.record);
    }
    return {
      record: structuredClone(result.record),
      transition: result.transition,
    };
  });
}

async function disposeIsolationOnDelete(row: Workstream): Promise<void> {
  const record = row.isolation;
  if (!record || record.state === "cleaned" || record.state === "failed") return;
  await fs.rm(record.rootPath, { recursive: true, force: true });
  const result = transitionIsolation(
    record,
    { workstream: row.id },
    "cleaned",
    "cleanup",
    { reason: "workstream_deleted" },
  );
  await recordIsolationTransitionEvidence(result.transition, result.record);
}

export async function reapOrphanedIsolatedWorkspaces(
  now = Date.now(),
): Promise<string[]> {
  ready();
  const owned = new Set<string>();
  for (const row of rows.values()) {
    if (
      row.isolation &&
      (row.isolation.state === "active" || row.isolation.state === "retained")
    ) {
      owned.add(path.resolve(row.isolation.rootPath));
    }
  }
  const { listRuns } = await import("./scheduled/runs.js");
  for (const run of listRuns()) {
    if (
      run.isolation &&
      (run.isolation.state === "active" || run.isolation.state === "retained")
    ) {
      owned.add(path.resolve(run.isolation.rootPath));
    }
  }
  let entries;
  try {
    entries = await fs.readdir(isolatedRoot(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const reaped: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(isolatedRoot(), entry.name);
    if (owned.has(path.resolve(candidate))) continue;
    await fs.rm(candidate, { recursive: true, force: true });
    reaped.push(entry.name);
    const transition: IsolationTransition = {
      at: now,
      workstream: entry.name,
      run: null,
      from: null,
      to: "cleaned",
      source: "isolation",
      cause: "startup_reap",
      facts: { rootPath: candidate },
      stageMs: 0,
    };
    await appendWorkstreamIsolationEvidence(transition);
  }
  return reaped;
}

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

export const workstreamClaimLine = (lock: string): string =>
  `Workstream claim: ${lock}`;
export const WORKSTREAM_CLAIM_LINE =
  /Workstream claim: (wl_[A-Za-z0-9_-]{43})/g;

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

export function workstreamConversation(id: string): string | null {
  ready();
  return rows.get(id)?.conversationId ?? null;
}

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
      ["active", "advancing", "recovering", "archiving", "opening"].includes(
        row.phase,
      )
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
          other.id !== row.id && other.conversationId === conversationId,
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

export function autoAdvancingWorkstreamForCommand(commandId: string): boolean {
  ready();
  return [...rows.values()].some(
    (row) =>
      !row.claimReleased &&
      row.commandId === commandId &&
      row.autoAdvance &&
      !hasSchedule(row.id) &&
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
        | "WORKSTREAM_CONVERSATION_TAKEN"
        | "WORKSTREAM_HELD"
        | "WORKSTREAM_NOT_FOUND"
        | "WORKSTREAM_UNAVAILABLE";
      holder?: string;
      freesAt?: number | null;
    }
  | { ok: false; code: "INVALID_CLAIM_TOKEN" }
  | { ok: false; code: "ISOLATED_WORKSPACE_CLEANED" };

export type WorkstreamAdmitResult =
  | {
      ok: true;
      id: string;
      workstreamId: string;
      sessionId: string | null;
    }
  | { ok: false; code: AdmissionRefusal };

function freshWorkstreamId(): string {
  return `wl_${randomBytes(32).toString("base64url")}`;
}

function freshClaimToken(): string {
  return `ct_${randomBytes(32).toString("base64url")}`;
}

function claimTokenEquals(expected: string, supplied: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(supplied, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function workstreamClaimToken(id: string): string | null {
  ready();
  return rows.get(id)?.claimToken ?? null;
}

export function workstreamClaimTokenSuffix(id: string): string {
  const token = getConfig().requirePreProvisionedWorkstreams
    ? workstreamClaimToken(id)
    : null;
  return token ? ` and claim_token="${token}"` : "";
}

export async function startWorkstream(
  logicalWorkstream: string,
  workspace: string,
  now = Date.now(),
): Promise<WorkstreamSetupResult> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    if (
      rows.has(logicalWorkstream) ||
      executionByReference(logicalWorkstream) ||
      rows.has(workstreamExecutionReference(logicalWorkstream))
    )
      return { ok: false, code: "WORKSTREAM_ALREADY_EXISTS" };
    const workstreamId = freshWorkstreamId();
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      logicalWorkstream: null,
      maxWorkers: 1,
      context: "",
      workspace,
      isolation: null,
      claimToken: null,
      scope: "project",
      ownerKey: logicalWorkstream,
      conversationId: null,
      sessionId: null,
      provisioning: null,
      lock: workstreamId,
      lastActivity: now,
      ...decideClaim(emptyAuthority, { kind: "start" }).state,
      role: "worker",
      assignment: assignmentSchema.parse({ activatedAt: now }),
      lastCompletion: null,
      claimIssuedAt: now,
      pendingRequests: [],
      legacyProseBinding: false,
      observedTurn: null,
      boundary: null,
      autoAdvance: true,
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

export async function continueWorkstream(
  reference: string,
  now = Date.now(),
  suppliedClaimToken: string | null = null,
): Promise<WorkstreamSetupResult> {
  const result: WorkstreamSetupResult = await exclusive(
    async (): Promise<WorkstreamSetupResult> => {
      ready();
      workstreamIdSchema.parse(reference);
      const named = rows.get(reference);
      const exact = named ? undefined : executionByReference(reference);
      let prior = exact ?? named;
      if (!prior) return { ok: false, code: "WORKSTREAM_NOT_FOUND" };
      if (getConfig().requirePreProvisionedWorkstreams) {
        if (
          !prior.claimToken ||
          !suppliedClaimToken ||
          !claimTokenEquals(prior.claimToken, suppliedClaimToken)
        ) {
          return { ok: false, code: "INVALID_CLAIM_TOKEN" };
        }
      }
      const parent = rows.get(groupName(prior))!;
      if (
        prior.isolation?.state === "cleaned" ||
        parent.isolation?.state === "cleaned"
      ) {
        return { ok: false, code: "ISOLATED_WORKSPACE_CLEANED" };
      }
      const members = groupRows(parent.id);
      if (
        !exact &&
        named === parent &&
        (parent.maxWorkers > 1 || members.length > 1)
      ) {
        const free = members.find(
          (row) =>
            row.claimReleased && runningToolCallsForWorkstream(row.id) === 0,
        );
        const active = activeClaims(parent.id);
        if (active.length < parent.maxWorkers) {
          prior = free ?? freshExecution(parent, now);
        } else {
          const eligible = active
            .filter(
              (row) =>
                decideClaim(row, { kind: "handoff", busy: runningToolCallsForWorkstream(row.id) > 0,
                  idle: now >= row.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS }).result === "eligible",
            )
            .sort((a, b) => a.lastActivity - b.lastActivity);
          if (!eligible.length) {
            const frees = active
              .filter(
                (row) =>
                  decideClaim(row, { kind: "handoff", busy: runningToolCallsForWorkstream(row.id) > 0,
                    idle: now >= row.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS }).result === "grace",
              )
              .map((row) => row.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS);
            return {
              ok: false,
              code: "WORKSTREAM_HELD",
              freesAt: frees.length ? Math.min(...frees) : null,
            };
          }
          prior = eligible[0]!;
        }
      }
      const logicalWorkstream = prior.id;
      const decision = decideClaim(prior, {
        kind: "continue",
        busy: runningToolCallsForWorkstream(prior.id) > 0,
        capacity: activeClaims(parent.id).length < parent.maxWorkers,
        idle: now >= prior.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS,
      });
      switch (decision.result) {
        case "unavailable": return { ok: false, code: "WORKSTREAM_UNAVAILABLE" };
        case "capacity":
        case "running": return { ok: false, code: "WORKSTREAM_HELD", freesAt: null };
        case "grace": return { ok: false, code: "WORKSTREAM_HELD", freesAt: prior.lastActivity + WORKSTREAM_HANDOFF_IDLE_MS };
        case "claimed": break;
      }
      if (!decision.rotate) throw new Error("A new claim must rotate authority");
      const newLock = freshWorkstreamId();
      const retiredKeys = [
        ...new Set([...prior.retiredKeys, prior.lock]),
      ].slice(-16);
      rows.set(logicalWorkstream, {
        id: logicalWorkstream,
        logicalWorkstream: prior.logicalWorkstream,
        maxWorkers: prior.maxWorkers,
        context: prior.context,
        workspace: prior.workspace,
        isolation: prior.isolation,
        claimToken: prior.claimToken,
        scope: prior.scope,
        ownerKey: logicalWorkstream,
        conversationId: prior.phase === "opening" ? prior.conversationId : null,
        sessionId: prior.sessionId,
        provisioning: prior.provisioning,
        lock: newLock,
        lastActivity: now,
        ...decision.state,
        role: prior.role,
        assignment:
          prior.claimReleased && prior.assignment.disposition === "completed"
            ? assignmentSchema.parse({
                mode: prior.assignment.mode,
                activatedAt: now,
                objective:
                  prior.assignment.mode === "standing"
                    ? prior.assignment.objective
                    : "",
                revision:
                  prior.assignment.mode === "standing"
                    ? prior.assignment.revision
                    : undefined,
              })
            : {
                ...prior.assignment,
                disposition:
                  prior.assignment.disposition === "unresolved"
                    ? "active"
                    : prior.assignment.disposition,
                reconciliationAttempted: false,
                reconciliationPending: false,
                reportedAt: 0,
                turnStartedAt: 0,
              },
        lastCompletion: prior.lastCompletion,
        claimIssuedAt: now,
        pendingRequests: [],
        legacyProseBinding: false,
        observedTurn: null,
        boundary: prior.boundary,
        autoAdvance: prior.autoAdvance,
        lastAdvancedTurnId: prior.lastAdvancedTurnId,
        lastAdvancedTurnTime: prior.lastAdvancedTurnTime,
        lastSuccessfulToolAt: prior.lastSuccessfulToolAt,
        attempts: 0,
        nextCheck: 0,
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
    },
  );
  return result;
}

export type WorkstreamBinding = {
  workspace: string;
  requestId: string;
  conversationId: string | null;
  role?: WorkstreamRole;
  canonicalize: (workspace: string) => Promise<string>;
};

export async function reserveWorkstream(
  logicalWorkstream: string,
  context: string,
  commandId: string,
  autoAdvance = true,
  now = Date.now(),
  options?: {
    workspace?: string | null;
    scope?: "project" | "recurring_run";
    freshOnly?: boolean;
    maxWorkers?: number;
    binding?: WorkstreamBinding;
    isolation?: IsolatedWorkspaceRecord | null;
  },
): Promise<WorkstreamSetupResult> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    let prior = rows.get(logicalWorkstream);
    const binding = options?.binding;
    if (binding) {
      if (prior) return { ok: false, code: "WORKSTREAM_ALREADY_EXISTS" };
      const canonical = await binding.canonicalize(binding.workspace);
      for (const row of rows.values()) {
        if (
          row.workspace &&
          (await binding.canonicalize(row.workspace).catch(() => null)) ===
            canonical
        )
          return { ok: false, code: "WORKSTREAM_PATH_TAKEN", holder: row.id };
        if (
          binding.conversationId &&
          (row.conversationId === binding.conversationId ||
            row.currentClaimant === binding.conversationId)
        )
          return {
            ok: false,
            code: "WORKSTREAM_CONVERSATION_TAKEN",
            holder: row.id,
          };
      }
    }
    if (
      (options?.freshOnly && prior) ||
      (!prior &&
        (executionByReference(logicalWorkstream) ||
          rows.has(workstreamExecutionReference(logicalWorkstream))))
    )
      return { ok: false, code: "WORKSTREAM_ALREADY_EXISTS" };
    if (
      prior?.logicalWorkstream &&
      (!prior.claimReleased ||
        runningToolCallsForWorkstream(prior.id) > 0 ||
        activeClaims(prior.logicalWorkstream).length >= groupLimit(prior))
    )
      return { ok: false, code: "WORKSTREAM_HELD" };
    if (
      options?.maxWorkers !== undefined &&
      (!workstreamMaxWorkersSchema.safeParse(options.maxWorkers).success ||
        prior?.logicalWorkstream ||
        (options.maxWorkers > 1 && workerOwnsWorkstream(logicalWorkstream)))
    )
      return { ok: false, code: "WORKSTREAM_UNAVAILABLE" };
    let maxWorkers = options?.maxWorkers ?? prior?.maxWorkers ?? 1;
    if (prior && !prior.logicalWorkstream) {
      const parent = prior;
      const members = groupRows(parent.id);
      const active = activeClaims(parent.id);
      if (maxWorkers < active.length)
        return { ok: false, code: "WORKSTREAM_HELD" };
      if (
        maxWorkers > 1 ||
        members.length > 1 ||
        options?.maxWorkers !== undefined
      ) {
        const existing = members.find(
          (row) => row.commandId === commandId && !row.claimReleased,
        );
        if (existing)
          return { ok: true, id: existing.id, workstreamId: existing.lock };
        if (active.length >= maxWorkers)
          return { ok: false, code: "WORKSTREAM_HELD" };
        prior =
          members.find(
            (row) =>
              row.claimReleased && runningToolCallsForWorkstream(row.id) === 0,
          ) ?? freshExecution(parent, now);
        parent.maxWorkers = maxWorkers;
        logicalWorkstream = prior.id;
        if (prior.logicalWorkstream) maxWorkers = prior.maxWorkers;
      }
    }
    const conversationId =
      binding?.conversationId ??
      (prior && !prior.claimReleased ? prior.conversationId : null);
    const reservation = decideClaim(prior ?? emptyAuthority, { kind: "reserve" });
    const lock = prior && !reservation.rotate ? prior.lock : freshWorkstreamId();
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      logicalWorkstream: prior?.logicalWorkstream ?? null,
      maxWorkers,
      context,
      workspace:
        binding?.workspace ?? prior?.workspace ?? options?.workspace ?? null,
      isolation: options?.isolation ?? prior?.isolation ?? null,
      claimToken:
        prior?.claimToken ??
        (getConfig().requirePreProvisionedWorkstreams ? freshClaimToken() : null),
      scope: prior?.scope ?? options?.scope ?? "project",
      ownerKey: logicalWorkstream,
      conversationId,
      sessionId: prior?.sessionId ?? null,
      provisioning: binding
        ? {
            requestId: binding.requestId,
            commandId,
            replacesConversationId: null,
          }
        : (prior?.provisioning ?? null),
      lock,
      lastActivity: now,
      ...reservation.state,
      role: binding?.role ?? prior?.role ?? "worker",
      assignment:
        prior?.claimReleased && prior.assignment.disposition === "completed"
          ? assignmentSchema.parse({
              mode: prior.assignment.mode,
              activatedAt: now,
              objective:
                prior.assignment.mode === "standing"
                  ? prior.assignment.objective
                  : "",
              revision:
                prior.assignment.mode === "standing"
                  ? prior.assignment.revision
                  : undefined,
            })
          : prior &&
              context === prior.context &&
              workstreamAssignmentOpen(prior.assignment)
            ? prior.assignment
            : assignmentSchema.parse({ objective: context, activatedAt: now, lifetime: "open", authority: driverAuthorized(logicalWorkstream) ? "driven" : "one_shot" }),
      lastCompletion: prior?.lastCompletion ?? null,
      claimIssuedAt: now,
      pendingRequests: [],
      legacyProseBinding: false,
      observedTurn: null,
      boundary: prior?.boundary ?? null,
      autoAdvance,
      lastAdvancedTurnId: prior?.lastAdvancedTurnId ?? null,
      lastAdvancedTurnTime: prior?.lastAdvancedTurnTime ?? 0,
      lastSuccessfulToolAt: prior?.lastSuccessfulToolAt ?? 0,
      attempts: 0,
      nextCheck: 0,
      commandId,
      actionId: `open-${commandId}`,
      error: null,
      retiredKeys: [
        ...new Set([
          ...(prior?.retiredKeys ?? []),
          ...(prior?.claimReleased ? [prior.lock] : []),
        ]),
      ].slice(-16),
      retiredConversations: [...(prior?.retiredConversations ?? [])],
      pendingArchives: [...(prior?.pendingArchives ?? [])],
      orphanedBootstraps: [...(prior?.orphanedBootstraps ?? [])],
      claimedBy: [...(prior?.claimedBy ?? [])],
      currentClaimant: null,
      contextReceivedBy:
        context === prior?.context ? prior.contextReceivedBy : null,
    });
    await save();
    return { ok: true, id: logicalWorkstream, workstreamId: lock };
  });
}

export function claimedConversation(
  id: string,
  claim: string,
):
  | { ok: true; conversation: string }
  | {
      ok: false;
      code: "CLAIM_NOT_CURRENT" | "CONVERSATION_NOT_KNOWN";
      claimLine: string;
    } {
  ready();
  const row = claimRow(id, claim);
  if (!row || row.claimReleased)
    return {
      ok: false,
      code: "CLAIM_NOT_CURRENT",
      claimLine: workstreamClaimLine(claim),
    };
  if (
    !row.conversationId ||
    row.currentClaimant !== row.conversationId ||
    !SERVER_CONVERSATION_ID.test(row.conversationId)
  )
    return {
      ok: false,
      code: "CONVERSATION_NOT_KNOWN",
      claimLine: workstreamClaimLine(claim),
    };
  return { ok: true, conversation: row.conversationId };
}

export async function reserveRunWorkstream(
  logicalWorkstream: string,
  context: string,
  workspace: string | null,
  now = Date.now(),
  scope: "recurring_run" | "project" = "recurring_run",
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    workstreamIdSchema.parse(logicalWorkstream);
    if (
      rows.has(logicalWorkstream) ||
      executionByReference(logicalWorkstream) ||
      rows.has(workstreamExecutionReference(logicalWorkstream))
    )
      return false;
    rows.set(logicalWorkstream, {
      id: logicalWorkstream,
      logicalWorkstream: null,
      maxWorkers: 1,
      context: context.slice(0, 40_000),
      workspace,
      isolation: null,
      claimToken: getConfig().requirePreProvisionedWorkstreams ? freshClaimToken() : null,
      scope,
      ownerKey: logicalWorkstream,
      conversationId: null,
      sessionId: null,
      provisioning: null,
      lock: freshWorkstreamId(),
      lastActivity: now,
      ...decideClaim(emptyAuthority, { kind: "reserve" }).state,
      role: "worker",
      assignment: assignmentSchema.parse({
        objective: context.slice(0, 40000),
        activatedAt: now,
        lifetime: "open",
        authority: scope === "recurring_run" ? "one_shot" : driverAuthorized(logicalWorkstream) ? "driven" : "one_shot",
      }),
      lastCompletion: null,
      claimIssuedAt: now,
      pendingRequests: [],
      legacyProseBinding: false,
      observedTurn: null,
      boundary: null,
      autoAdvance: true,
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

export async function prepareTemporaryRunRecovery(
  id: string, conversation: string, expectedActivity: number,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row || row.scope !== "recurring_run" || row.claimReleased ||
        !row.autoAdvance || !invocationMayRecover(row) || hasSchedule(id) ||
        runningToolCallsForWorkstream(id) > 0) return false;
    if (row.phase === "opening" && row.conversationId === null &&
        row.retiredConversations.includes(conversation) && row.error === "temporary_observation_recovery")
      return true;
    if (row.conversationId !== conversation || row.lastActivity !== expectedActivity ||
        row.commandId !== null || row.actionId !== null ||
        !["active", "recovering", "opening"].includes(row.phase)) return false;
    if (row.phase !== "opening") {
      phaseTransition(row, "terminal_recover");
      phaseTransition(row, "scheduled_rollover");
    }
    row.retiredConversations = [...new Set([...row.retiredConversations, conversation])];
    row.retiredKeys = [...new Set([...row.retiredKeys, row.lock])].slice(-16);
    row.lock = freshWorkstreamId();
    row.conversationId = null;
    row.currentClaimant = null;
    row.pendingRequests = [];
    row.contextReceivedBy = null;
    row.observedTurn = null;
    row.actionId = null;
    row.commandId = null;
    row.error = "temporary_observation_recovery";
    await save();
    return true;
  });
}

export async function endRunWorkstream(
  id: string,
): Promise<
  | { ended: true; recording: string | null }
  | { ended: false; why: "calls_in_flight" | "not_a_run" }
> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (!row) return { ended: true, recording: null };
    if (row.scope !== "recurring_run")
      return { ended: false, why: "not_a_run" };
    if (runningToolCallsForWorkstream(id) > 0)
      return { ended: false, why: "calls_in_flight" };
    await disposeIsolationOnDelete(row);
    if (groupRows(id).length > 1) {
      releaseAuthority(row, runningToolCallsForWorkstream(row.id) > 0);
      row.actionId = null;
      row.commandId = null;
      row.pendingRequests = [];
    } else rows.delete(id);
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
    if (!row || row.claimReleased) return false;
    if (enabled && hasSchedule(row.id)) return false;
    row.autoAdvance = enabled;
    await save();
    return true;
  });
}

export async function admitWorkstreamCall(
  workstreamId: string,
  now = Date.now(),
): Promise<WorkstreamAdmitResult> {
  return exclusive(async () => {
    ready();
    const row = [...rows.values()].find((candidate) => candidate.lock === workstreamId);
    const identity: ClaimIdentity = !/^wl_[A-Za-z0-9_-]{43}$/.test(workstreamId)
      ? "malformed"
      : row ? "current"
      : [...rows.values()].some(candidate => candidate.retiredKeys.includes(workstreamId) ||
          candidate.lastCompletion?.claim === workstreamId) ? "superseded" : "unrecognized";
    const pending = !!row && row.actionId !== null && row.commandId !== null;
    const decision = decideClaim(row ?? emptyAuthority, {
      kind: "admit", identity, pending,
      busy: !!row && row.retiredKeys.some(claimId => runningToolCallsForWorkstream(row.id, claimId) > 0),
    });
    if (decision.result !== "admitted") {
      logWarn("workstream admission refused: " + decision.result +
        (row ? " phase=" + row.phase + " workstream=" + row.id : ""));
      return { ok: false, code: decision.result };
    }
    if (!row) throw new Error("Admitted an unknown claim");
    transferExecOwnership(row.id, row.retiredKeys, row.lock);
    const pendingReplacementBind =
      row.phase === "active" && row.commandId !== null && row.actionId === null;
    row.lastActivity = now;
    applyClaimState(row, decision.state);
    if (!pending) {
      if (row.actionId !== null && row.conversationId !== null)
        row.contextReceivedBy = row.conversationId;
      row.attempts = 0;
      row.nextCheck = 0;
      if (!pendingReplacementBind) row.commandId = null;
      row.actionId = null;
      row.error = null;
    }
    await save();
    noteWorkstreamCallAdmitted(row.id, row.lock);
    return {
      ok: true,
      id: row.id,
      workstreamId: row.lock,
      sessionId: row.sessionId,
    };
  });
}

export async function noteSuccessfulWorkstreamTool(
  id: string,
  claim: string,
  finishedAt = Date.now(),
): Promise<void> {
  await exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.lock !== claim) return;
    if (row.lastSuccessfulToolAt > row.lastAdvancedTurnTime) return;
    row.lastSuccessfulToolAt = Math.max(
      finishedAt,
      row.lastAdvancedTurnTime + 1,
    );
    await save();
  });
}

export function workstreamForSession(sessionId: string): string | null {
  for (const row of rows.values())
    if (row.sessionId === sessionId) return row.id;
  return null;
}

export function workstreamRecordingSession(id: string): string | null {
  ready();
  return rows.get(id)?.sessionId ?? null;
}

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

export async function repairMissingWorkstreamRecordingSession(
  id: string,
  missingSessionId: string,
  replacementSessionId: string,
): Promise<boolean> {
  if (
    !missingSessionId ||
    !replacementSessionId ||
    missingSessionId === replacementSessionId
  )
    return false;
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row ||
      row.sessionId !== missingSessionId ||
      [...rows.values()].some(
        (other) => other.id !== id && other.sessionId === replacementSessionId,
      )
    )
      return false;
    if (await getSession(missingSessionId)) return false;
    row.sessionId = replacementSessionId;
    await save();
    return true;
  });
}

export async function bindWorkstreamChat(
  workstream: string,
  conversationId: string,
): Promise<string | null> {
  ready();
  const row = rows.get(workstream);
  return row ? bindWorkstreamConversation(row.lock, conversationId) : null;
}

export async function associateWorkstreamRequest(
  lock: string,
  requestId: string | null,
): Promise<void> {
  if (!requestId) return;
  await exclusive(async () => {
    const row = [...rows.values()].find(
      (candidate) => candidate.lock === lock && !candidate.claimReleased,
    );
    if (
      !row ||
      row.currentClaimant !== null ||
      row.pendingRequests.includes(requestId)
    )
      return;
    row.pendingRequests = [...row.pendingRequests, requestId].slice(-64);
    await save();
  });
  await reconcileWorkstreamRequests();
}

export async function reconcileWorkstreamRequests(): Promise<void> {
  const pending = workstreamStatus().filter(
    (row) => !row.claimReleased && row.currentClaimant === null,
  );
  for (const row of pending) {
    const conversations = [
      ...new Set(
        row.pendingRequests.flatMap((id) => {
          const evidence = requestCorrelation(id);
          return evidence ? [evidence.conversationId] : [];
        }),
      ),
    ];
    if (conversations.length !== 1) continue;
    await bindWorkstreamConversation(row.lock, conversations[0]!, "request");
  }
}

export async function bindWorkstreamConversation(
  lock: string,
  conversationId: string,
  evidence?: "request" | "chat",
): Promise<string | null> {
  const bound = await exclusive(async () => {
    ready();
    const claimed = [...rows.values()].find(
      (candidate) => candidate.lock === lock,
    );
    if (!claimed || claimed.claimReleased) return null;
    if (
      evidence === "chat" &&
      !claimed.legacyProseBinding &&
      (claimed.conversationId !== conversationId || claimed.phase === "opening")
    )
      return null;
    if (
      evidence &&
      claimed.conversationId !== null &&
      claimed.conversationId !== conversationId
    )
      return null;
    if (
      groupRows(groupName(claimed)).some(
        (other) =>
          other !== claimed &&
          !other.claimReleased &&
          (other.conversationId === conversationId ||
            other.currentClaimant === conversationId),
      )
    )
      return null;
    if (
      evidence &&
      ((claimed.currentClaimant !== null &&
        claimed.currentClaimant !== conversationId) ||
        claimed.retiredConversations.includes(conversationId))
    )
      return null;
    if ([...rows.values()].some(other => other !== claimed && !other.claimReleased &&
        (other.conversationId === conversationId || other.currentClaimant === conversationId)))
      return null;
    claimed.pendingRequests = [];
    claimed.currentClaimant = conversationId;
    const previous = claimed.claimedBy.at(-1) ?? null;
    if (previous !== conversationId) {
      for (const other of rows.values()) {
        other.claimedBy = other.claimedBy.filter((id) => id !== conversationId);
        if (other !== claimed && other.currentClaimant === conversationId)
          other.currentClaimant = null;
      }
      claimed.claimedBy = [...claimed.claimedBy, conversationId].slice(-8);
      if (previous && !workerOwnsWorkstream(claimed.id))
        retireReplacedPrimeRuns(claimed.id, previous);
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
      if (
        candidate !== conversationId &&
        !row.retiredConversations.includes(candidate)
      )
        row.retiredConversations.push(candidate);
    }
    row.conversationId = conversationId;
    row.retiredConversations = row.retiredConversations.filter(
      (id) => id !== conversationId,
    );
    row.pendingArchives = row.pendingArchives.filter(
      (id) => id !== conversationId,
    );
    row.orphanedBootstraps = row.orphanedBootstraps.filter(
      (id) => id !== conversationId,
    );
    await save();
    return row.id;
  });
  return bound;
}

export interface WorkstreamBoundaryEvidence {
  source: "page" | "backend" | "direct";
  finalText?: string;
  errorCode?: string;
  stopCause?: "owner" | "controller" | "unknown";
  commandId?: string;
  adapter?: "scheduled";
  expectedRevision?: string;
  expectedEpisode?: string;
}

export interface WorkstreamBoundaryEvidence {
  source: "page" | "backend" | "direct";
  finalText?: string;
  errorCode?: string;
  stopCause?: "owner" | "controller" | "unknown";
  commandId?: string;
  adapter?: "scheduled";
  expectedRevision?: string;
  expectedEpisode?: string;
}

export async function scheduleWorkstreamAfterTurn(
  conversationId: string,
  turnId: string,
  outcome: NonNullable<ChatObservation["outcome"]>,
  time: number,
  now = Date.now(),
  conversationLengthExhausted = false,
  evidence: WorkstreamBoundaryEvidence = { source: "direct" },
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    if (!turnId || time > now + 5_000) return false;
    const row = [...rows.values()].find(
      (candidate) =>
        (candidate.conversationId === conversationId ||
          (candidate.conversationId === null &&
            candidate.currentClaimant === conversationId)) &&
        (!hasSchedule(candidate.id) || evidence.adapter === "scheduled") &&
        !candidate.claimReleased &&
        !candidate.retiredConversations.includes(conversationId) &&
        ["active", "advancing", "recovering"].includes(candidate.phase),
    );
    if (
      !row ||
      row.lastAdvancedTurnId === turnId ||
      time <= row.lastAdvancedTurnTime ||
      time < row.assignment.turnStartedAt ||
      time < row.claimIssuedAt ||
      (evidence.expectedRevision &&
        row.assignment.revision !== evidence.expectedRevision) ||
      (evidence.expectedEpisode &&
        row.assignment.episode !== evidence.expectedEpisode)
    )
      return false;
    if (
      row.observedTurn &&
      evidence.source !== "backend" &&
      (row.observedTurn.id !== turnId ||
        row.observedTurn.claim !== row.lock ||
        row.observedTurn.revision !== row.assignment.revision ||
        row.observedTurn.episode !== row.assignment.episode)
    )
      return false;
    if (
      outcome === "stopped" &&
      evidence.stopCause === "controller" &&
      evidence.commandId &&
      row.commandId === evidence.commandId
    )
      return false;
    if (["stalled", "observer_lost", "unknown"].includes(outcome)) return false;
    const awaitingReplacementReceipt =
      row.phase === "active" && row.commandId !== null && row.actionId === null;
    if (awaitingReplacementReceipt && row.conversationId === null) return false;
    if (
      outcome === "completed" &&
      evidence.source !== "direct" &&
      evidence.finalText === undefined &&
      row.assignment.reportedAt <= row.lastAdvancedTurnTime
    )
      return false;
    const observation = terminalEvidence(outcome, evidence, conversationLengthExhausted);
    if (observation === "unknown") return false;
    const authority = invocationAuthority(row);
    const decision = boundaryDecision(authority, row.autoAdvance, observation);
    const stopped = observation === "owner_stopped";
    if (row.actionId !== null && row.commandId !== null) return false;
    if (row.assignment.lifetime === "returned" || row.assignment.lifetime === "stopped") return false;
    if (row.conversationId === null) row.conversationId = conversationId;
    row.assignment.authority = authority;
    row.assignment.lifetime = stopped ? "stopped" :
      observation === "healthy" && decision === "park" ? "returned" : "open";
    row.assignment.reconciliationAttempted = false;
    row.assignment.reconciliationPending = false;
    const sourceClaim = row.lock;
    const sourceRevision = row.assignment.revision;
    const sourceEpisode = row.assignment.episode;
    row.lastAdvancedTurnId = turnId;
    row.lastAdvancedTurnTime = time;
    row.observedTurn = null;
    if (!awaitingReplacementReceipt) row.commandId = null;
    row.error = null;
    row.actionId = null;
    row.nextCheck = 0;
    row.attempts = 0;
    const suffix = createHash("sha256")
      .update(sourceEpisode + ":" + turnId)
      .digest("hex")
      .slice(0, 12);
    if (decision === "continue") {
      phaseTransition(row, "turn_advance");
      row.actionId = "advance-" + row.lock + "-" + suffix;
    } else if (decision === "recover" || decision === "rollover") {
      phaseTransition(row, "turn_recover");
      row.attempts = decision === "rollover" ? MAX_RECOVERY_ATTEMPTS : 0;
      row.nextCheck = now;
      row.error =
        decision === "rollover"
          ? "conversation_length_exhausted"
          : "observed_turn_failure";
      if (authority === "driven" && evidence.adapter === "scheduled") {
        if (decision === "rollover") {
          phaseTransition(row, "scheduled_rollover");
          row.retiredConversations = [
            ...new Set([...row.retiredConversations, conversationId]),
          ];
          row.conversationId = null;
          row.currentClaimant = null;
          row.pendingRequests = [];
          row.actionId = "replace-" + row.lock + "-" + suffix;
        } else {
          row.actionId = "revive-" + row.lock + "-" + suffix;
        }
      }
    } else {
      phaseTransition(row, "turn_park");
      if (stopped) {
        row.assignment.disposition = "stopped";
        row.assignment.statement = "Turn stopped by the owner.";
      } else if (decision === "unresolved") {
        row.error = "recovery_disabled_for_confirmed_failure";
      }
    }
    row.boundary = {
      id: turnId,
      conversation: conversationId,
      claim: sourceClaim,
      revision: sourceRevision,
      episode: sourceEpisode,
      at: time,
      outcome,
      decision,
      source: evidence.source,
      errorCode: evidence.errorCode ?? null,
      action: row.actionId,
    };
    await save();
    return true;
  });
}

export async function observeWorkstreamTerminalError(
  conversationId: string,
  errorCode: string,
  now = Date.now(),
): Promise<boolean> {
  if (
    errorCode !== "conversation_too_large" &&
    errorCode !== "conversation_length_exceeds_limit"
  )
    return false;
  return exclusive(async () => {
    ready();
    const row = [...rows.values()].find(
      (candidate) =>
        candidate.conversationId === conversationId &&
        !hasSchedule(candidate.id) &&
        !["paused", "opening", "archiving"].includes(candidate.phase) &&
        ![...rows.values()].some(
          (other) =>
            other.id !== candidate.id &&
            other.conversationId === conversationId,
        ),
    );
    if (
      !row ||
      row.claimReleased ||
      !invocationMayRecover(row)
    )
      return false;
    row.error = errorCode;
    if (!row.autoAdvance) {
      await save();
      return true;
    }
    phaseTransition(row, "terminal_recover");
    row.attempts = MAX_RECOVERY_ATTEMPTS;
    row.nextCheck = now;
    row.actionId = null;
    row.commandId = null;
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
    if (row.context !== context) {
      if (row.commandId !== null) return false;
      row.assignment = assignmentSchema.parse({
        objective: context,
        mode: row.assignment.mode,
        lifetime: "open",
        authority: driverAuthorized(row.id) ? "driven" : "one_shot",
        activatedAt: Date.now(),
      });
      row.observedTurn = null;
      if (row.phase !== "opening") {
        row.actionId = null;
        row.commandId = null;
        if (row.phase !== "paused") phaseTransition(row, "configure");
      }
    }
    row.context = z.string().max(40_000).parse(context);
    row.contextReceivedBy = null;
    await save();
    return true;
  });
}

export async function pauseWorkstream(id: string): Promise<boolean> {
  const paused = await exclusive(async () => {
    if (id === ORCHESTRATOR_WORKSTREAM_ID) return false;
    const row = rows.get(id);
    if (!row) return false;
    for (const target of [
      row,
      ...workerWorkstreamsOf(id).flatMap(
        (workerId) => rows.get(workerId) ?? [],
      ),
    ]) {
      phaseTransition(target, "pause");
      target.commandId = null;
      target.actionId = null;
    }
    await save();
    return true;
  });
  return paused;
}

export async function retireWorkstream(id: string): Promise<boolean> {
  const retired = await exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.claimReleased ||
      !["paused", "blocked"].includes(row.phase) ||
      runningToolCallsForWorkstream(id) > 0 ||
      workerOwnsWorkstream(id) ||
      workerWorkstreamsOf(id).length > 0 ||
      groupRows(id).length > 1
    )
      return false;
    await disposeIsolationOnDelete(row);
    rows.delete(id);
    await save();
    return true;
  });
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
    phaseTransition(row, "resume");
    if (row.error?.startsWith("five_minute_")) row.error = null;
    row.attempts = 0;
    await save();
    return true;
  });
  return resumed;
}

export async function replaceWorkstream(
  id: string,
  expected?: Pick<Workstream, "conversationId" | "lastActivity">,
  requestId?: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row) return false;
    if (requestId && row.provisioning?.requestId === requestId) return true;
    if (row.claimReleased || hasSchedule(row.id)) return false;
    if (
      expected &&
      (row.conversationId !== expected.conversationId ||
        row.lastActivity !== expected.lastActivity)
    )
      return false;
    if (
      !row.conversationId &&
      ["active", "recovering", "blocked"].includes(row.phase)
    ) {
      if (requestId) {
        if (
          row.autoAdvance ||
          !row.workspace ||
          runningToolCallsForWorkstream(id) > 0
        )
          return false;
        row.provisioning = {
          requestId,
          commandId: null,
          replacesConversationId: null,
        };
      }
      phaseTransition(row, "replace_unbound");
      row.actionId = `replace-${row.lock}`;
      row.commandId = null;
      row.attempts = 0;
      row.error = null;
      await save();
      return true;
    }
    if (
      !["active", "advancing", "recovering", "blocked"].includes(row.phase) ||
      !row.conversationId
    )
      return false;
    if (requestId) {
      if (
        row.autoAdvance ||
        !row.workspace ||
        runningToolCallsForWorkstream(id) > 0
      )
        return false;
      row.provisioning = {
        requestId,
        commandId: null,
        replacesConversationId: row.conversationId,
      };
    }
    phaseTransition(row, "replace_bound");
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
      !row ||
      row.claimReleased ||
      !invocationMayRecover(row) ||
      row.commandId !== null ||
      hasSchedule(row.id) ||
      (expected &&
        (row.conversationId !== expected.conversationId ||
          row.lastActivity !== expected.lastActivity)) ||
      !(
        ["active", "advancing"].includes(row.phase) ||
        (row.phase === "blocked" &&
          row.conversationId === null &&
          verifiedUnarchivedClaimant === row.claimedBy.at(-1))
      ) ||
      runningToolCallsForWorkstream(id) > 0
    )
      return false;
    const conversation = row.conversationId ?? row.claimedBy.at(-1) ?? null;
    if (
      !conversation ||
      provisionalRoute(conversation) ||
      (row.retiredConversations.includes(conversation) &&
        !(
          row.conversationId === null &&
          verifiedUnarchivedClaimant === conversation &&
          SERVER_CONVERSATION_ID.test(conversation)
        )) ||
      [...rows.values()].some(
        (other) => other.id !== id && other.conversationId === conversation,
      )
    )
      return false;
    if (verifiedUnarchivedClaimant === conversation) {
      row.retiredConversations = row.retiredConversations.filter(
        (c) => c !== conversation,
      );
      row.pendingArchives = row.pendingArchives.filter(
        (c) => c !== conversation,
      );
      row.orphanedBootstraps = row.orphanedBootstraps.filter(
        (c) => c !== conversation,
      );
    }
    row.conversationId = conversation;
    phaseTransition(row, "recover_now");
    row.attempts = 0;
    row.nextCheck = now;
    row.commandId = null;
    row.actionId = null;
    row.error = reason;
    await save();
    return true;
  });
}

export async function prepareArchivedWorkstreamRecovery(
  id: string,
  claimant: string,
  lastActivity: number,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const row = rows.get(id);
    if (
      !row ||
      row.claimReleased ||
      (!row.autoAdvance && row.id !== ORCHESTRATOR_WORKSTREAM_ID) ||
      !["active", "blocked"].includes(row.phase) ||
      (row.phase === "blocked" &&
        row.error !== "archived_claimant_restoration_pending" &&
        row.error !==
          "fresh_bootstrap_unredeemed: original claimant needs verified recovery" &&
        !row.error?.startsWith("conversation_unbound:")) ||
      row.conversationId !== null ||
      row.claimedBy.at(-1) !== claimant ||
      !SERVER_CONVERSATION_ID.test(claimant) ||
      row.lastActivity !== lastActivity ||
      (Date.now() < row.lastActivity + WORKSTREAM_LEASE_MS &&
        row.currentClaimant !== claimant) ||
      row.commandId !== null ||
      row.actionId !== null ||
      runningToolCallsForWorkstream(id) > 0 ||
      [...rows.values()].some(
        (other) => other.id !== id && other.conversationId === claimant,
      )
    )
      return false;
    phaseTransition(row, "prepare_archive_recovery");
    row.error = "archived_claimant_restoration_pending";
    await save();
    return true;
  });
}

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
      !row ||
      row.claimReleased ||
      !["active", "blocked"].includes(row.phase) ||
      row.conversationId !== null ||
      row.claimedBy.at(-1) !== claimant ||
      !SERVER_CONVERSATION_ID.test(claimant) ||
      row.lastActivity !== lastActivity ||
      (Date.now() < row.lastActivity + WORKSTREAM_LEASE_MS &&
        row.currentClaimant !== claimant) ||
      row.commandId !== null ||
      row.actionId !== null ||
      runningToolCallsForWorkstream(id) > 0 ||
      [...rows.values()].some(
        (other) => other.id !== id && other.conversationId === claimant,
      )
    )
      return false;
    if (row.id !== ORCHESTRATOR_WORKSTREAM_ID && !row.autoAdvance) return false;
    row.error = errorCode;
    if (row.id === ORCHESTRATOR_WORKSTREAM_ID) {
      releaseAuthority(row, runningToolCallsForWorkstream(row.id) > 0);
    } else if (row.autoAdvance) {
      phaseTransition(row, "unbound_terminal_replace");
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

export function workstreamPrompt(
  row: Workstream,
  connector: string,
  inherited = "",
): string {
  if (row.phase !== "opening") {
    return row.context && row.contextReceivedBy !== row.conversationId
      ? row.context
      : "Continue.";
  }
  const claim = `Before using ordinary tools on the "${connector}" connector, call workstream with action="continue" and workstream="${workstreamExecutionReference(row.id)}"${workstreamClaimTokenSuffix(row.id)}. Use the returned workstream_id on ordinary connector calls.`;
  return [
    row.context || row.assignment.objective,
    row.workspace ? `Workspace: ${row.workspace}` : "",
    claim,
    inherited,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function nextWorkstreamActions(
  now: number,
  injecting: boolean,
  sendsHeld = false,
): Promise<Workstream[]> {
  return exclusive(async () => {
    ready();
    retireEndedWorkerRows();
    for (const row of rows.values()) {
      if (row.claimReleased || !invocationMayRecover(row)) continue;
      if (hasSchedule(row.id)) continue;
      if (row.scope === "recurring_run" && row.phase === "opening") continue;
      if (workerOwnsWorkstream(row.id)) continue;
      if (
        !workstreamAssignmentOpen(row.assignment) &&
        !row.assignment.reconciliationPending &&
        row.phase !== "opening" &&
        row.actionId === null
      )
        continue;
      if (!injecting && row.phase === "archiving") {
        phaseTransition(row, "archive_disabled");
        row.actionId = null;
        row.commandId = null;
        row.nextCheck = now;
      }
      if (
        row.phase === "blocked" &&
        row.autoAdvance &&
        row.attempts >= MAX_RECOVERY_ATTEMPTS &&
        row.conversationId &&
        row.commandId
      ) {
        phaseTransition(row, "blocked_replace");
        row.actionId = `replace-${row.lock}`;
        row.commandId = null;
        row.error = null;
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
      }
      if (
        row.phase === "blocked" &&
        row.attempts >= MAX_RECOVERY_ATTEMPTS &&
        row.conversationId &&
        row.commandId === null
      ) {
        phaseTransition(row, "blocked_archive");
        row.actionId = `archive-${row.lock}`;
        row.nextCheck = now + ARCHIVE_ACK_TIMEOUT_MS;
        row.error = null;
      }
      if (row.phase === "archiving" && row.nextCheck <= 0)
        row.nextCheck = now + ARCHIVE_ACK_TIMEOUT_MS;
      if (row.phase === "recovering" && row.commandId !== null) continue;
      if (row.phase !== "recovering" || now < row.nextCheck) continue;
      if (!row.conversationId && row.claimedBy.length > 0)
        row.conversationId = row.claimedBy[row.claimedBy.length - 1]!;
      if (!row.conversationId) {
        phaseTransition(row, "missing_conversation");
        row.actionId = null;
        row.commandId = null;
        row.error =
          "conversation_unbound: the chat that holds this workstream was not found in the ChatGPT backend, so it cannot be revived";
        continue;
      }
      if (provisionalRoute(row.conversationId)) {
        if (!row.retiredConversations.includes(row.conversationId))
          row.retiredConversations.push(row.conversationId);
        row.conversationId = null;
        phaseTransition(row, "provisional_replace");
        row.actionId = `replace-${row.lock}`;
        row.commandId = null;
        row.nextCheck = now;
        continue;
      }
      if (!injecting) continue;
      if (sendsHeld) continue;
      if (row.attempts >= MAX_RECOVERY_ATTEMPTS) {
        if (runningToolCallsForWorkstream(row.id) > 0) continue;
        phaseTransition(row, "recovery_exhausted");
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
        !hasSchedule(row.id) &&
        !row.claimReleased &&
        row.actionId !== null &&
        !workerOwnsWorkstream(row.id) &&
        ["advancing", "recovering", "archiving", "opening"].includes(
          row.phase,
        ) &&
        (row.phase !== "opening" ||
          (now >= row.nextCheck && row.conversationId === null)),
    );
  });
}

export function claimedWorkstreamOf(conversationId: string): string | null {
  return (
    [...rows.values()].find((row) => row.claimedBy.includes(conversationId))
      ?.id ?? null
  );
}

export function currentWorkstreamAction(
  id: string,
  actionId: string,
): Workstream | null {
  const row = rows.get(id);
  return row && !row.claimReleased && row.actionId === actionId
    ? structuredClone(row)
    : null;
}

export async function recordWorkstreamCommand(
  id: string,
  actionId: string,
  commandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.claimReleased ||
      row.actionId !== actionId ||
      (row.commandId !== null && row.commandId !== commandId)
    )
      return false;
    row.commandId = commandId;
    if (
      row.provisioning &&
      row.provisioning.commandId === null &&
      actionId.startsWith("replace-")
    )
      row.provisioning.commandId = commandId;
    await save();
    return true;
  });
}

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
      !row || row.claimReleased ||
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
      phaseTransition(row, "delivery_failure");
      row.attempts = 0;
      row.nextCheck = now;
      row.error = null;
    } else if (confirmedPageDeliveryFailure && previouslyFailedOnPage) {
      row.attempts = MAX_RECOVERY_ATTEMPTS;
      row.nextCheck = now;
      row.error =
        "revive_browser_delivery_exhausted: two failed same-chat deliveries";
    } else {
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

export async function noteWorkstreamRecoveryDelivered(
  id: string,
  actionId: string,
  commandId: string,
  deliveredAt: number,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row || row.claimReleased ||
      !["recovering", "advancing"].includes(row.phase) ||
      row.actionId !== actionId ||
      row.commandId !== commandId
    )
      return false;
    phaseTransition(row, "recovery_delivered");
    row.commandId = null;
    row.actionId = null;
    row.error = null;
    row.nextCheck = 0;
    row.attempts = 0;
    row.lastActivity = Math.max(row.lastActivity, deliveredAt);
    row.contextReceivedBy = row.conversationId;
    await save();
    return true;
  });
}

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

export async function queueFailedBootstrapArchive(
  id: string,
  commandId: string,
  conversationId: string,
): Promise<boolean> {
  if (!SERVER_CONVERSATION_ID.test(conversationId)) return false;
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.phase !== "opening" ||
      row.commandId !== commandId ||
      row.conversationId !== null ||
      [...rows.values()].some(
        (other) => other.conversationId === conversationId,
      )
    )
      return false;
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
    if (!row || row.claimReleased || row.actionId !== actionId) return;
    phaseTransition(row, "action_blocked");
    row.error = error;
    row.actionId = null;
    await save();
  });
}

function retireReplacedPrimeRuns(
  workstreamId: string,
  previousConversationId: string,
): void {
  const slept = retirePrimeRuns(
    workstreamId,
    previousConversationId,
    `prime chat of workstream ${workstreamId} was replaced`,
  );
  if (slept > 0)
    logWarn(
      `workstream ${workstreamId}: slept ${slept} worker(s) of the replaced prime ${previousConversationId}`,
    );
}

export async function finishWorkstreamArchive(
  id: string,
  actionId: string,
  error: string | null,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (!row || row.claimReleased || row.actionId !== actionId || row.phase !== "archiving")
      return false;
    if (error)
      logWarn(
        `workstream ${row.id}: archiving ${row.conversationId} failed (${error}); retiring it unarchived and opening the replacement`,
      );
    phaseTransition(row, "archive_finished");
    if (error) row.error = `archive_unconfirmed: ${error}`;
    else if (!row.error?.startsWith("five_minute_")) row.error = null;
    if (row.conversationId) {
      if (
        error &&
        SERVER_CONVERSATION_ID.test(row.conversationId) &&
        !row.pendingArchives.includes(row.conversationId)
      ) {
        row.pendingArchives.push(row.conversationId);
      }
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

export function pendingWorkstreamArchives(): Array<{
  id: string;
  conversationId: string;
}> {
  ready();
  const current = new Set([...rows.values()].map((row) => row.conversationId));
  return [...rows.values()].flatMap((row) =>
    row.pendingArchives
      .filter(
        (conversationId) =>
          !current.has(conversationId) &&
          row.conversationId !== null &&
          !["archiving", "opening"].includes(row.phase) &&
          row.retiredConversations.includes(conversationId) &&
          SERVER_CONVERSATION_ID.test(conversationId),
      )
      .map((conversationId) => ({ id: row.id, conversationId })),
  );
}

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
      [...rows.values()].some(
        (other) => other.conversationId === conversationId,
      )
    )
      return false;
    row.pendingArchives = row.pendingArchives.filter(
      (item) => item !== conversationId,
    );
    row.orphanedBootstraps = row.orphanedBootstraps.filter(
      (item) => item !== conversationId,
    );
    await save();
    return true;
  });
}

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
        (candidate.lateCommandId === commandId &&
          candidate.phase === "active" &&
          candidate.actionId === null &&
          candidate.commandId === null &&
          candidate.conversationId === null),
    );
    if (
      !row ||
      groupRows(groupName(row)).some(
        (other) =>
          other !== row &&
          !other.claimReleased &&
          (other.conversationId === conversationId ||
            other.currentClaimant === conversationId),
      )
    )
      return null;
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
      if (
        candidate !== conversationId &&
        !row.retiredConversations.includes(candidate)
      )
        row.retiredConversations.push(candidate);
    }
    row.conversationId = conversationId;
    row.retiredConversations = row.retiredConversations.filter(
      (id) => id !== conversationId,
    );
    row.pendingArchives = row.pendingArchives.filter(
      (id) => id !== conversationId,
    );
    row.orphanedBootstraps = row.orphanedBootstraps.filter(
      (id) => id !== conversationId,
    );
    await save();
    return {
      id: row.id,
      sessionId: row.sessionId,
      previousConversationId,
      conversationId,
    };
  });
}

export async function completeWorkstreamReplacementReceipt(
  commandId: string,
  conversationId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = [...rows.values()].find(
      (candidate) =>
        (candidate.commandId === commandId ||
          candidate.lateCommandId === commandId) &&
        candidate.conversationId === conversationId &&
        (candidate.phase === "opening" ||
          (candidate.phase === "active" && candidate.actionId === null) ||
          candidate.phase === "advancing" ||
          candidate.phase === "recovering"),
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

export async function releaseUnredeemedBlockedBootstrap(
  id: string,
  commandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row ||
      row.phase !== "blocked" ||
      row.commandId !== commandId ||
      row.actionId !== null ||
      row.conversationId !== null ||
      !row.claimedBy.at(-1) ||
      runningToolCallsForWorkstream(id) > 0
    )
      return false;
    row.commandId = null;
    row.lateCommandId = null;
    row.error =
      "fresh_bootstrap_unredeemed: original claimant needs verified recovery";
    await save();
    return true;
  });
}

export async function reopenUnsentWorkstreamReplacement(
  id: string,
  failedCommandId: string,
): Promise<boolean> {
  return exclusive(async () => {
    const row = rows.get(id);
    if (
      !row || row.claimReleased ||
      row.phase !== "active" ||
      row.conversationId !== null ||
      row.actionId !== null ||
      (row.commandId !== failedCommandId &&
        row.lateCommandId !== failedCommandId) ||
      runningToolCallsForWorkstream(id) > 0
    )
      return false;
    phaseTransition(row, "reopen_unsent");
    row.actionId = `replace-${row.lock}`;
    row.commandId = failedCommandId;
    row.lateCommandId = null;
    row.nextCheck = 0;
    await save();
    return true;
  });
}
