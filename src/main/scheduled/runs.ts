import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { durableRoot, readDurable, writeDurableNow, writeDurableSoon } from "../durable.js";
import type { JsonObject } from "./cdp.js";
import {
  TERMINAL_STATUSES, TRANSITIONS, powerSchema, runStatusSchema, targetSchema, turnResultSchema,
  waitReasonSchema, type EvidenceSource, type RunStatus,
} from "./states.js";
import type { Task } from "./tasks.js";
import { getConfig } from "../config.js";
import { reserveRunWorkstream, workstreamClaimTokenSuffix, workstreamExecutionReference } from "../workstreams.js";
import { isolatedWorkspaceRecordSchema, type IsolationTransition } from "../isolation.js";
import { messageDigest } from "./composer.js";

const STATE = "scheduled-runs";
const EVIDENCE_DIR = "scheduled-runs";
const KEPT_TERMINAL_RUNS = 100;
export const ANSWER_EXCERPT_CHARS = 500;

const jsonSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json()) as z.ZodType<JsonObject>;

export const driveKindSchema = z.enum(["opening", "continuation", "rescue", "carry_over", "reset"]);
export type DriveKind = z.infer<typeof driveKindSchema>;
export const rescueStateSchema = z.enum(["lost_turn", "no_progress_turn", "stalled_turn", "wedged_call", "idle_after_end"]);
export type RescueState = z.infer<typeof rescueStateSchema>;
export const driveSchema = z.object({
  kind: driveKindSchema,
  state: rescueStateSchema.nullable(),
  evidence: jsonSchema,
  text: z.string().min(1).max(60_000),
}).strict();
export type Drive = z.infer<typeof driveSchema>;

export const runSchema = z.object({
  id: z.string().regex(/^sr_[A-Za-z0-9_-]{12}_[A-Za-z0-9]+$/),
  task: z.string(),
  requestedBy: z.string().nullable().default(null),
  revision: z.string(),
  title: z.string(),
  target: targetSchema,
  temporary: z.boolean().default(false),
  recovery: z.object({
    conversation: z.string(), messageId: z.string(), acceptedAt: z.number(), observedAt: z.number(),
    parent: z.string().optional(),
  }).nullable().default(null),
  scheduledAt: z.number().int().nonnegative(),
  immediate: z.boolean(),
  windowEndsAt: z.number().int().nonnegative(),
  status: runStatusSchema,
  reason: waitReasonSchema.nullable(),
  reasonFacts: jsonSchema,
  workstream: z.string(),
  isolation: isolatedWorkspaceRecordSchema.nullable().default(null),
  conversation: z.string().nullable(),
  messageId: z.string().nullable(),
  turnMessageIds: z.array(z.string().min(1)).min(1).nullable().default(null),
  textDigest: z.string().regex(/^[a-f0-9]{64}$/),
  textLength: z.number().int().nonnegative(),
  power: powerSchema,
  requiredModel: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  tries: z.number().int().nonnegative(),
  controlUsedAt: z.number().nullable(),
  sentAt: z.number().nullable(),
  firstCallAt: z.number().nullable(),
  lastCallAt: z.number().nullable(),
  callCount: z.number().int().nonnegative(),
  finishedAt: z.number().nullable(),
  turnResult: turnResultSchema.nullable(),
  turnResultCode: z.string().nullable(),
  finalAnswerExcerpt: z.string().max(ANSWER_EXCERPT_CHARS).nullable(),
  firstReply: z.string().max(ANSWER_EXCERPT_CHARS).nullable().default(null),
  firstReplyAt: z.number().int().nonnegative().nullable().default(null),
  lastStreamStatus: z.object({ status: z.string().nullable(), failure: z.string().nullable(), at: z.number() }).strict()
    .nullable().default(null),
  recording: z.string().nullable(),
  workstreamHeld: z.boolean().default(false),
  stageTimes: z.record(z.string(), z.number()),
  handOver: z.object({ from: z.string(), to: z.string().nullable(), code: z.string() }).nullable(),
  drive: driveSchema.nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number(),
}).strict();
export type Run = z.infer<typeof runSchema>;

export const acceptanceUnknown = (run: Run): boolean => run.temporary && run.status === "unresolved" &&
  (run.reasonFacts["acceptance"] === "unknown" || (run.sentAt === null && run.turnResult === null));

const stateSchema = z.object({ version: z.literal(1), runs: z.array(runSchema) }).strict();

export type RunCreate =
  | { ok: true; run: Run; created: boolean }
  | { ok: false; kind: "records_not_writable"; message: string };

let runs: Map<string, Run> | null = null;
let listener: ((run: Run) => void) | null = null;

export function setRunListener(next: ((run: Run) => void) | null): void {
  listener = next;
}
let serial: Promise<void> = Promise.resolve();

function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = serial.then(work);
  serial = result.then(() => undefined, () => undefined);
  return result;
}
function loaded(): Map<string, Run> {
  if (runs === null) throw new Error("Scheduled runs have not been restored.");
  return runs;
}
function snapshot(): z.infer<typeof stateSchema> {
  return { version: 1, runs: [...loaded().values()] };
}

export async function restoreRuns(): Promise<void> {
  await exclusive(async () => {
    const saved = await readDurable<z.infer<typeof stateSchema>>(STATE);
    runs = new Map((saved === null ? [] : stateSchema.parse(saved).runs).map((run) => [run.id, run]));
    await fs.mkdir(path.join(durableRoot(), EVIDENCE_DIR), { recursive: true, mode: 0o700 });
  });
}

export function evidenceFile(runId: string): string {
  return path.join(durableRoot(), EVIDENCE_DIR, `${runId}.jsonl`);
}
export function answerFile(runId: string): string {
  return path.join(durableRoot(), EVIDENCE_DIR, `${runId}.answer.md`);
}

async function appendEvidence(
  runId: string, from: RunStatus | null, to: RunStatus | null, source: EvidenceSource, facts: JsonObject,
): Promise<void> {
  const line = JSON.stringify({ at: Date.now(), from, to, source, facts });
  await fs.appendFile(evidenceFile(runId), `${line}\n`, { mode: 0o600 });
}

export function runIdFor(taskId: string, scheduledAt: number, immediate: boolean): string {
  const minute = Math.floor(scheduledAt / 60_000) * 60_000;
  return `sr_${taskId.slice(3)}_${immediate ? `m${scheduledAt.toString(36)}` : minute.toString(36)}`;
}

export function runMessage(task: Task, run: Pick<Run, "id" | "workstream" | "handOver" | "drive"> & Partial<Pick<Run, "textDigest">>): string {
  if (run.drive !== null) return run.drive.text;
  if (task.target === "same_chat" && run.handOver === null) return task.prompt;

  const reference = run.handOver === null ? run.workstream :
    task.workstream === null ? null : workstreamExecutionReference(task.workstream);
  const tokenWorkstream = run.handOver === null ? run.workstream : task.workstream;
  const tokenSuffix = reference === null || tokenWorkstream === null ? "" : workstreamClaimTokenSuffix(tokenWorkstream);
  const prompt = run.handOver === null ? task.prompt : (task.continuationPrompt ?? task.prompt);
  const workspace = task.workspace === null ? "" : `Workspace: ${task.workspace}\n\n`;
  const claim = reference === null ? "" :
    `Before using any other Core/Desktop connector tool, call the Core workstream tool ` +
    `with action="continue" and workstream="${reference}"${tokenSuffix}. Then use that returned workstream_id ` +
    `for all ordinary connector calls.\n\n`;
  const text = workspace + claim + prompt;
  if (!run.textDigest || messageDigest(text) === run.textDigest) return text;

  const priorClaim = reference === null ? "" :
    `Before using any other Core/Desktop connector tool, call the Core workstream tool ` +
    `with action="continue" and workstream="${reference}"${tokenSuffix}. Print its exact workstream claim line, ` +
    `then use that returned workstream_id for all ordinary connector calls.`;
  if (run.handOver !== null) {
    const prior = `This conversation continues the scheduled work "${task.title}". ` +
      `The conversation before it reached ChatGPT's maximum length and takes no more messages.\n\n` +
      (priorClaim ? priorClaim + "\n\n" : "") + prompt;
    if (messageDigest(prior) === run.textDigest) return prior;
    if (reference !== null && task.workstream !== null) {
      const legacy = prior.replace(`workstream="${reference}"`, `workstream="${task.workstream}"`);
      if (messageDigest(legacy) === run.textDigest) return legacy;
    }
  } else {
    const prior = `Scheduled task: ${task.title}\n` +
      `Run: ${run.id} (new chat; no history from previous scheduled runs)\n` +
      `Workspace: ${task.workspace ?? "none specified"}\n\n` +
      priorClaim + " This identity is unique to this run and does not displace another project's active workstream.\n\n" +
      prompt;
    if (messageDigest(prior) === run.textDigest) return prior;
  }
  return text;
}

export function createRun(
  task: Task, scheduledAt: number, immediate: boolean, windowEndsAt: number,
  first: { status: "scheduled" | "missed" | "skipped"; source: EvidenceSource; facts: JsonObject },
  handOver: { from: string; code: string } | null = null,
  drive: Drive | null = null,
): Promise<RunCreate> {
  return exclusive(async (): Promise<RunCreate> => {
    const all = loaded();
    const id = runIdFor(task.id, scheduledAt, immediate);
    const prior = all.get(id);
    if (prior) return { ok: true, run: structuredClone(prior), created: false };
    const ownWorkstream = task.driven === null && (task.target === "new_chat" || task.workstream === null);
    const workstream = ownWorkstream ? `run-${id.slice(3)}` : task.workstream!;
    if (getConfig().requirePreProvisionedWorkstreams && first.status === "scheduled") {
      await reserveRunWorkstream(workstream, `Scheduled task ${task.title} (${id}).`, task.workspace);
    }
    const moved = handOver === null ? null : { from: handOver.from, to: null, code: handOver.code };
    const text = runMessage(task, { id, workstream, handOver: moved, drive });
    const opens = handOver !== null || drive?.kind === "opening" || drive?.kind === "carry_over" || task.conversation === null;
    const now = Date.now();
    const run: Run = {
      id, task: task.id, revision: task.revision, title: task.title, requestedBy: task.requestedBy,
      target: opens ? "new_chat" : task.target,
      temporary: task.target === "new_chat" && handOver === null && drive === null,
      recovery: null,
      scheduledAt: immediate ? scheduledAt : Math.floor(scheduledAt / 60_000) * 60_000,
      immediate, windowEndsAt,
      status: first.status, reason: null, reasonFacts: {},
      workstream, isolation: null, conversation: opens ? null : task.conversation, messageId: null, turnMessageIds: null,
      textDigest: messageDigest(text), textLength: text.length,
      power: task.power, requiredModel: task.model, model: null, effort: null,
      tries: 0, controlUsedAt: null, sentAt: null,
      firstCallAt: null, lastCallAt: null, callCount: 0,
      finishedAt: null, turnResult: null, turnResultCode: null, finalAnswerExcerpt: null, firstReply: null,
      firstReplyAt: null, lastStreamStatus: null, recording: null,
      workstreamHeld: false, stageTimes: {}, handOver: moved, drive, createdAt: now, updatedAt: now,
    };
    try {
      await appendEvidence(id, null, first.status, first.source, first.facts);
      all.set(id, run);
      await writeDurableNow(STATE, snapshot());
    } catch (error) {
      all.delete(id);
      return { ok: false, kind: "records_not_writable", message: error instanceof Error ? error.message : String(error) };
    }
    return { ok: true, run: structuredClone(run), created: true };
  });
}

export function pruneTerminalRuns(inUse: (id: string) => boolean): Promise<void> {
  return exclusive(async () => {
    const all = loaded();
    const terminal = [...all.values()].filter((run) => TERMINAL_STATUSES.has(run.status))
      .sort((a, b) => b.scheduledAt - a.scheduledAt);
    const counts = new Map<string, number>();
    const expired = new Set<string>();
    for (const run of terminal) {
      const count = (counts.get(run.task) ?? 0) + 1;
      counts.set(run.task, count);
      if (count > KEPT_TERMINAL_RUNS && !run.workstreamHeld && !inUse(run.id)) expired.add(run.id);
    }
    if (expired.size === 0) return;
    await writeDurableNow(STATE, { version: 1, runs: [...all.values()].filter((run) => !expired.has(run.id)) });
    for (const id of expired) all.delete(id);
  });
}

function patchedRun(run: Run, patch: Partial<Omit<Run, "id">>): Run {
  const next = { ...run, ...patch, updatedAt: Date.now() };
  if (next.conversation !== run.conversation || next.messageId !== run.messageId)
    next.turnMessageIds = null;
  return runSchema.parse(next);
}

export function changeRun(
  id: string, to: RunStatus, source: EvidenceSource, facts: JsonObject,
  patch: Partial<Omit<Run, "id" | "status">> = {},
): Promise<Run> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    assert.ok(run, `changeRun: no run ${id}`);
    assert.ok(TRANSITIONS[run.status].includes(to), `changeRun: ${run.status} -> ${to} is not a permitted change (${id})`);
    const from = run.status;
    const next = patchedRun(run, { ...patch, status: to });
    all.set(id, next);
    await writeDurableNow(STATE, snapshot());
    await appendEvidence(id, from, to, source, facts);
    listener?.(structuredClone(next));
    return structuredClone(next);
  });
}

export function noteIsolationTransition(
  id: string,
  transition: IsolationTransition,
  patch: Partial<Omit<Run, "id" | "status">> = {},
): Promise<Run> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    assert.ok(run, `noteIsolationTransition: no run ${id}`);
    const next = patchedRun(run, patch);
    all.set(id, next);
    await writeDurableNow(STATE, snapshot());
    const line = JSON.stringify(transition);
    await fs.appendFile(evidenceFile(id), `${line}\n`, { mode: 0o600 });
    listener?.(structuredClone(next));
    return structuredClone(next);
  });
}

export function noteRun(
  id: string, source: EvidenceSource, facts: JsonObject,
  patch: Partial<Omit<Run, "id" | "status">> = {}, durableNow = true,
): Promise<Run> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    assert.ok(run, `noteRun: no run ${id}`);
    const next = patchedRun(run, patch);
    all.set(id, next);
    if (durableNow) await writeDurableNow(STATE, snapshot());
    else writeDurableSoon(STATE, snapshot());
    await appendEvidence(id, run.status, null, source, facts);
    return structuredClone(next);
  });
}

export function noteTurnMessages(
  id: string, conversation: string, messageId: string, messageIds: string[],
): Promise<void> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    if (!run || run.conversation !== conversation || run.messageId !== messageId) return;
    assert.equal(messageIds[0], messageId, "turn message identities must begin with the accepted user message");
    if (run.turnMessageIds !== null && run.turnMessageIds.length === messageIds.length &&
        run.turnMessageIds.every((value, index) => value === messageIds[index])) return;
    const next = patchedRun(run, { turnMessageIds: messageIds });
    await appendEvidence(id, run.status, null, "chatgpt_records", { conversation, messageId, turnMessageIds: messageIds });
    all.set(id, next);
    await writeDurableNow(STATE, snapshot());
  });
}

export function countRunCall(id: string, at: number): Promise<Run | null> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    if (!run) return null;
    const next: Run = { ...run, callCount: run.callCount + 1, firstCallAt: run.firstCallAt ?? at, lastCallAt: at, updatedAt: at };
    all.set(id, next);
    writeDurableSoon(STATE, snapshot());
    return structuredClone(next);
  });
}

export function getRun(id: string): Run | null {
  const run = loaded().get(id);
  return run ? structuredClone(run) : null;
}

export function listRuns(filter: { task?: string; since?: number } = {}): Run[] {
  return [...loaded().values()]
    .filter((run) => (filter.task === undefined || run.task === filter.task) &&
      (filter.since === undefined || run.scheduledAt >= filter.since))
    .sort((a, b) => b.scheduledAt - a.scheduledAt)
    .map((run) => structuredClone(run));
}

export function liveRuns(): Run[] {
  return listRuns().filter((run) => !TERMINAL_STATUSES.has(run.status));
}

export function liveRunsForWorkstream(workstream: string): Run[] {
  return [...loaded().values()]
    .filter((run) => run.workstream === workstream && !TERMINAL_STATUSES.has(run.status))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((run) => structuredClone(run));
}


export async function readEvidence(runId: string): Promise<JsonObject[]> {
  const raw = await fs.readFile(evidenceFile(runId), "utf8");
  return raw.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as JsonObject);
}
