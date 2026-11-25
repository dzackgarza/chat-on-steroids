/**
 * Scheduled task definitions. A task says what to send, when, where, and with which power.
 * Schedules use the clock of the host. Croner does the calendar arithmetic.
 */
import { randomBytes } from "node:crypto";
import { Cron } from "croner";
import { z } from "zod";
import { readDurable, writeDurableNow } from "../durable.js";
import { powerSchema, targetSchema } from "./states.js";

const STATE = "scheduled-tasks";
export const MAX_TASKS = 64;
export const taskIdSchema = z.string().regex(/^rt_[A-Za-z0-9_-]{12}$/);

export const taskSchema = z.object({
  id: taskIdSchema,
  /** Changes on each edit. A run keeps the revision that it started from. */
  revision: z.string().regex(/^rv_[A-Za-z0-9_-]{11}$/),
  title: z.string().min(1).max(160),
  /** The full text that is typed. */
  prompt: z.string().min(1).max(40_000),
  /** Five-field cron expression, read on the host clock. Null for a task that runs one time. */
  schedule: z.string().min(1).max(120).nullable(),
  /** The one instant of a task that runs one time. The task is deleted when its run ends. */
  onceAt: z.number().int().nonnegative().nullable().default(null),
  target: targetSchema,
  /** `same_chat` only: the conversation that gets the messages. */
  conversation: z.string().nullable(),
  /** `same_chat` only: the first message of a hand-over to a new conversation. Null: the prompt. */
  continuationPrompt: z.string().max(40_000).nullable(),
  /** `same_chat` only: the workstream that the conversation holds. A hand-over names it. */
  workstream: z.string().nullable().default(null),
  /** `same_chat` only: the run that moves the task to a new conversation now, or null. */
  handOverRun: z.string().nullable().default(null),
  /** The position of ChatGPT's power control. */
  power: powerSchema,
  /** An exact model slug that the send request must name, or null for the position's model. */
  model: z.string().min(1).max(120).nullable(),
  workspace: z.string().min(1).max(4096).nullable(),
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict().refine(
  (task) => (task.target === "same_chat") === (task.conversation !== null),
  { message: "a same_chat task names its conversation, and a new_chat task names none" },
).refine(
  (task) => (task.schedule === null) !== (task.onceAt === null),
  { message: "a task has a schedule or one instant, not the two and not none" },
);
export type Task = z.infer<typeof taskSchema>;

const stateSchema = z.object({ version: z.literal(1), tasks: z.array(taskSchema).max(MAX_TASKS) }).strict();

export const taskInputSchema = z.object({
  id: taskIdSchema.optional(),
  title: z.string().optional(),
  prompt: z.string().optional(),
  schedule: z.string().nullable().optional(),
  onceAt: z.number().int().nonnegative().nullable().optional(),
  target: targetSchema.optional(),
  conversation: z.string().nullable().optional(),
  continuationPrompt: z.string().nullable().optional(),
  workstream: z.string().nullable().optional(),
  power: powerSchema.optional(),
  model: z.string().nullable().optional(),
  workspace: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
}).strict();
export type TaskInput = z.infer<typeof taskInputSchema>;

export type TaskChange =
  | { ok: true; task: Task }
  | { ok: false; code: "TASK_NOT_FOUND" | "TASK_LIMIT" | "TASK_INVALID" | "SCHEDULE_INVALID"; message: string };

let tasks: Task[] | null = null;
let serial: Promise<void> = Promise.resolve();

function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = serial.then(work);
  serial = result.then(() => undefined, () => undefined);
  return result;
}
function loaded(): Task[] {
  if (tasks === null) throw new Error("Scheduled tasks have not been restored.");
  return tasks;
}
const revision = (): string => `rv_${randomBytes(8).toString("base64url")}`;

export async function restoreTasks(): Promise<void> {
  await exclusive(async () => {
    const saved = await readDurable<z.infer<typeof stateSchema>>(STATE);
    tasks = saved === null ? [] : stateSchema.parse(saved).tasks;
  });
}

export function listTasks(): Task[] {
  return structuredClone(loaded());
}

export function getTask(id: string): Task | null {
  const found = loaded().find((task) => task.id === id);
  return found ? structuredClone(found) : null;
}

type ScheduleCheck = { ok: true; cron: Cron } | { ok: false; message: string };

function parseSchedule(schedule: string): ScheduleCheck {
  if (schedule.trim().split(/\s+/).length !== 5)
    return { ok: false, message: "Use five cron fields: minute hour day-of-month month day-of-week." };
  try {
    // Croner reports an expression that it cannot read only by a throw.
    return { ok: true, cron: new Cron(schedule, { mode: "5-part", domAndDow: false, paused: true }) };
  } catch (error) {
    return { ok: false, message: `The cron expression is not valid: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The first occurrence of a cron expression after `after`, on the host clock. */
function nextCron(schedule: string, after: number): number {
  const parsed = parseSchedule(schedule);
  if (!parsed.ok) throw new Error(parsed.message);
  const next = parsed.cron.nextRun(new Date(after));
  parsed.cron.stop();
  if (!next) throw new Error(`The schedule ${schedule} has no later occurrence.`);
  return next.getTime();
}

type Timing = Pick<Task, "schedule" | "onceAt">;
/** How long a run of a one-time task can start. A schedule has its next occurrence for this. */
const ONCE_WINDOW_MS = 24 * 3_600_000;
const minuteOf = (at: number): number => Math.ceil(at / 60_000) * 60_000;

/** The first occurrence of a task after `after`, or null when a one-time task has none left. */
export function nextOccurrence(task: Timing, after: number): number | null {
  if (task.schedule !== null) return nextCron(task.schedule, after);
  const once = minuteOf(task.onceAt!);
  return once > after ? once : null;
}

/** Occurrences in (after, until], oldest first, no more than `limit`. */
export function occurrencesBetween(task: Timing, after: number, until: number, limit: number): number[] {
  const found: number[] = [];
  let cursor = after;
  while (found.length < limit) {
    const next = nextOccurrence(task, cursor);
    if (next === null || next > until) break;
    found.push(next);
    cursor = next;
  }
  return found;
}

/** The end of the window of an occurrence: the next occurrence, or a day for a one-time task. */
export function windowEnd(task: Timing, scheduledAt: number): number {
  return task.schedule !== null ? nextCron(task.schedule, scheduledAt) : scheduledAt + ONCE_WINDOW_MS;
}

async function save(next: Task[]): Promise<void> {
  await writeDurableNow(STATE, { version: 1, tasks: next });
  tasks = next;
}

export function setTask(input: TaskInput, now = Date.now()): Promise<TaskChange> {
  return exclusive(async (): Promise<TaskChange> => {
    const current = loaded();
    const old = input.id ? current.find((task) => task.id === input.id) : undefined;
    if (input.id && !old) return { ok: false, code: "TASK_NOT_FOUND", message: `No task has the id ${input.id}.` };
    if (!old && current.length >= MAX_TASKS)
      return { ok: false, code: "TASK_LIMIT", message: `No more than ${MAX_TASKS} tasks can exist. Delete one first.` };
    const target = input.target ?? old?.target ?? "new_chat";
    const candidate = taskSchema.safeParse({
      id: old?.id ?? `rt_${randomBytes(9).toString("base64url")}`,
      revision: revision(),
      title: (input.title ?? old?.title ?? "").trim(),
      prompt: (input.prompt ?? old?.prompt ?? "").trim(),
      schedule: input.schedule === undefined
        ? (input.onceAt != null ? null : old?.schedule ?? null)
        : input.schedule === null ? null : input.schedule.trim(),
      onceAt: input.onceAt === undefined ? (input.schedule != null ? null : old?.onceAt ?? null) : input.onceAt,
      target,
      conversation: input.conversation === undefined ? old?.conversation ?? null : input.conversation,
      continuationPrompt: input.continuationPrompt === undefined ? old?.continuationPrompt ?? null : input.continuationPrompt,
      workstream: input.workstream === undefined ? old?.workstream ?? null : input.workstream,
      handOverRun: old?.handOverRun ?? null,
      power: input.power ?? old?.power ?? "Extra High",
      model: input.model === undefined ? old?.model ?? null : input.model,
      workspace: input.workspace === undefined ? old?.workspace ?? null : input.workspace,
      enabled: input.enabled ?? old?.enabled ?? true,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    });
    if (!candidate.success)
      return { ok: false, code: "TASK_INVALID", message: candidate.error.issues.map((issue) => `${issue.path.join(".") || "task"}: ${issue.message}`).join("; ") };
    if (candidate.data.schedule !== null) {
      const schedule = parseSchedule(candidate.data.schedule);
      if (!schedule.ok) return { ok: false, code: "SCHEDULE_INVALID", message: schedule.message };
      schedule.cron.stop();
    }
    await save([...current.filter((task) => task.id !== candidate.data.id), candidate.data]);
    return { ok: true, task: structuredClone(candidate.data) };
  });
}

export function setTaskEnabled(id: string, enabled: boolean, now = Date.now()): Promise<boolean> {
  return exclusive(async () => {
    const current = loaded();
    if (!current.some((task) => task.id === id)) return false;
    await save(current.map((task) => task.id === id
      ? { ...task, enabled, updatedAt: now, revision: revision() } : task));
    return true;
  });
}

/**
 * Moves a same-chat task to a new conversation, or records the run that does it. The revision
 * stays, so the runs of the task continue.
 */
export function moveTask(id: string, change: { conversation?: string; handOverRun: string | null }): Promise<Task | null> {
  return exclusive(async () => {
    const current = loaded();
    const task = current.find((entry) => entry.id === id);
    if (!task) return null;
    const moved: Task = { ...task, ...change, updatedAt: task.updatedAt };
    await save(current.map((entry) => entry.id === id ? moved : entry));
    return structuredClone(moved);
  });
}

export function deleteTask(id: string): Promise<boolean> {
  return exclusive(async () => {
    const current = loaded();
    if (!current.some((task) => task.id === id)) return false;
    await save(current.filter((task) => task.id !== id));
    return true;
  });
}
