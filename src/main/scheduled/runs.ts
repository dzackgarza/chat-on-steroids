/**
 * Run records. One record for each occurrence of a task, and one append-only evidence file
 * for each run. Each change of status names its evidence and is durable before the next step.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

const STATE = "scheduled-runs";
const EVIDENCE_DIR = "scheduled-runs";
/** Terminal runs kept for each task. Older ones leave the store; their evidence files stay. */
const KEPT_TERMINAL_RUNS = 100;
export const ANSWER_EXCERPT_CHARS = 500;

const jsonSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json()) as z.ZodType<JsonObject>;

export const runSchema = z.object({
  id: z.string().regex(/^sr_[A-Za-z0-9_-]{12}_[A-Za-z0-9]+$/),
  task: z.string(),
  revision: z.string(),
  title: z.string(),
  target: targetSchema,
  scheduledAt: z.number().int().nonnegative(),
  immediate: z.boolean(),
  /** The run can start until this instant: the next occurrence of the task. */
  windowEndsAt: z.number().int().nonnegative(),
  status: runStatusSchema,
  reason: waitReasonSchema.nullable(),
  reasonFacts: jsonSchema,
  /** Unique to the run. A connector call that claims it proves that a model read the message. */
  workstream: z.string(),
  /** `same_chat`: the conversation of the task. `new_chat`: set by the send evidence. */
  conversation: z.string().nullable(),
  messageId: z.string().nullable(),
  textDigest: z.string().regex(/^[a-f0-9]{64}$/),
  /** Digest of the message with no whitespace: the form that a prompt box holds as a draft. */
  draftDigest: z.string().regex(/^(?:[a-f0-9]{64})?$/).default(""),
  textLength: z.number().int().nonnegative(),
  power: powerSchema,
  /** An exact slug that the task requires, or null. */
  requiredModel: z.string().nullable(),
  /** What the send request named. */
  model: z.string().nullable(),
  effort: z.string().nullable(),
  tries: z.number().int().nonnegative(),
  /** When the send control was used in the last try, or null. */
  controlUsedAt: z.number().nullable(),
  sentAt: z.number().nullable(),
  firstCallAt: z.number().nullable(),
  lastCallAt: z.number().nullable(),
  callCount: z.number().int().nonnegative(),
  finishedAt: z.number().nullable(),
  turnResult: turnResultSchema.nullable(),
  turnResultCode: z.string().nullable(),
  finalAnswerExcerpt: z.string().max(ANSWER_EXCERPT_CHARS).nullable(),
  /** The recorder session of the run's workstream: the connector calls of the run. */
  recording: z.string().nullable(),
  stageTimes: z.record(z.string(), z.number()),
  handOver: z.object({ from: z.string(), to: z.string().nullable(), code: z.string() }).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
}).strict();
export type Run = z.infer<typeof runSchema>;

const stateSchema = z.object({ version: z.literal(1), runs: z.array(runSchema) }).strict();

export type RunCreate =
  | { ok: true; run: Run; created: boolean }
  | { ok: false; kind: "records_not_writable"; message: string };

let runs: Map<string, Run> | null = null;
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

export function textDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The digest of a text as a prompt box holds it: with no whitespace. */
export function draftDigest(text: string): string {
  return textDigest(text.replace(/\s+/g, ""));
}

/** The message that a run sends. */
export function runMessage(task: Task, run: Pick<Run, "id" | "workstream" | "handOver">): string {
  if (run.handOver !== null) {
    const claim = task.workstream === null ? "" :
      `Before using any other Core/Desktop connector tool, call the Core workstream tool ` +
      `with action="continue" and workstream="${task.workstream}". Print its exact workstream claim line, ` +
      `then use that returned workstream_id for all ordinary connector calls.\n\n`;
    return `This conversation continues the scheduled work "${task.title}". ` +
      `The conversation before it reached ChatGPT's maximum length and takes no more messages.\n\n` +
      claim + (task.continuationPrompt ?? task.prompt);
  }
  if (task.target === "same_chat") return task.prompt;
  return `Scheduled task: ${task.title}\n` +
    `Run: ${run.id} (new chat; no history from previous scheduled runs)\n` +
    `Workspace: ${task.workspace ?? "none specified"}\n\n` +
    `Before using any other Core/Desktop connector tool, call the Core workstream tool ` +
    `with action="continue" and workstream="${run.workstream}". Print its exact workstream claim line, ` +
    `then use that returned workstream_id for all ordinary connector calls. ` +
    `This identity is unique to this run and does not displace another project's active workstream.\n\n` +
    task.prompt;
}

/**
 * Makes the record of one occurrence, or returns the record that exists. The record is
 * durable before the browser is used. A store that cannot be written is a named state.
 */
export function createRun(
  task: Task, scheduledAt: number, immediate: boolean, windowEndsAt: number,
  first: { status: "scheduled" | "missed" | "skipped"; source: EvidenceSource; facts: JsonObject },
  /** A hand-over run: it starts a new conversation that continues a same-chat task. */
  handOver: { from: string; code: string } | null = null,
): Promise<RunCreate> {
  return exclusive(async (): Promise<RunCreate> => {
    const all = loaded();
    const id = runIdFor(task.id, scheduledAt, immediate);
    const prior = all.get(id);
    if (prior) return { ok: true, run: structuredClone(prior), created: false };
    // A new-chat run has a workstream of its own. A same-chat run and a hand-over work under
    // the workstream that the conversation of the task holds.
    const ownWorkstream = task.target === "new_chat" || task.workstream === null;
    const workstream = ownWorkstream ? `run-${id.slice(3)}` : task.workstream!;
    const moved = handOver === null ? null : { from: handOver.from, to: null, code: handOver.code };
    const text = runMessage(task, { id, workstream, handOver: moved });
    const now = Date.now();
    const run: Run = {
      id, task: task.id, revision: task.revision, title: task.title,
      target: handOver === null ? task.target : "new_chat",
      scheduledAt: immediate ? scheduledAt : Math.floor(scheduledAt / 60_000) * 60_000,
      immediate, windowEndsAt,
      status: first.status, reason: null, reasonFacts: {},
      workstream, conversation: handOver === null ? task.conversation : null, messageId: null,
      textDigest: textDigest(text), draftDigest: draftDigest(text), textLength: text.length,
      power: task.power, requiredModel: task.model, model: null, effort: null,
      tries: 0, controlUsedAt: null, sentAt: null,
      firstCallAt: null, lastCallAt: null, callCount: 0,
      finishedAt: null, turnResult: null, turnResultCode: null, finalAnswerExcerpt: null, recording: null,
      stageTimes: {}, handOver: moved, createdAt: now, updatedAt: now,
    };
    all.set(id, run);
    try {
      // The platform reports a full disk or a read-only directory only by a rejection.
      await writeDurableNow(STATE, snapshot());
      await appendEvidence(id, null, first.status, first.source, first.facts);
    } catch (error) {
      all.delete(id);
      return { ok: false, kind: "records_not_writable", message: error instanceof Error ? error.message : String(error) };
    }
    return { ok: true, run: structuredClone(run), created: true };
  });
}

function prune(all: Map<string, Run>, taskId: string): void {
  const terminal = [...all.values()]
    .filter((run) => run.task === taskId && TERMINAL_STATUSES.has(run.status))
    .sort((a, b) => a.scheduledAt - b.scheduledAt);
  for (const run of terminal.slice(0, Math.max(0, terminal.length - KEPT_TERMINAL_RUNS))) all.delete(run.id);
}

/** Changes the status of a run. The change must be in TRANSITIONS. */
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
    const next: Run = runSchema.parse({ ...run, ...patch, status: to, updatedAt: Date.now() });
    all.set(id, next);
    if (TERMINAL_STATUSES.has(to)) prune(all, next.task);
    await writeDurableNow(STATE, snapshot());
    await appendEvidence(id, from, to, source, facts);
    return structuredClone(next);
  });
}

/** Records facts of a run with no change of status. */
export function noteRun(
  id: string, source: EvidenceSource, facts: JsonObject,
  patch: Partial<Omit<Run, "id" | "status">> = {}, durableNow = true,
): Promise<Run> {
  return exclusive(async () => {
    const all = loaded();
    const run = all.get(id);
    assert.ok(run, `noteRun: no run ${id}`);
    const next: Run = runSchema.parse({ ...run, ...patch, updatedAt: Date.now() });
    all.set(id, next);
    if (durableNow) await writeDurableNow(STATE, snapshot());
    else writeDurableSoon(STATE, snapshot());
    await appendEvidence(id, run.status, null, source, facts);
    return structuredClone(next);
  });
}

/** Counts one connector call of a live run. The connector log itself keeps the call. */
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

/** The live run whose workstream this is, for the connector log: the newest one. */
export function liveRunForWorkstream(workstream: string): Run | null {
  let found: Run | null = null;
  for (const run of loaded().values())
    if (run.workstream === workstream && !TERMINAL_STATUSES.has(run.status) &&
        (found === null || run.createdAt > found.createdAt)) found = run;
  return found ? structuredClone(found) : null;
}

/** Draft digests of the messages that the app typed for its runs. */
export function ownDraftDigests(): string[] {
  return [...loaded().values()].filter((run) => run.tries > 0 && run.draftDigest !== "").map((run) => run.draftDigest);
}

export async function readEvidence(runId: string): Promise<JsonObject[]> {
  const raw = await fs.readFile(evidenceFile(runId), "utf8");
  return raw.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as JsonObject);
}
