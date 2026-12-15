import { randomBytes } from "node:crypto";
import { Cron } from "croner";
import { z } from "zod";
import { durableRoot, readDurable, writeDurableNow } from "../durable.js";
import { powerSchema, targetSchema, type Power } from "./states.js";
import { isolationSpecSchema } from "../isolation.js";

const STATE = "scheduled-tasks";
export const MAX_TASKS = 64;
export const taskIdSchema = z.string().regex(/^rt_[A-Za-z0-9_-]{12}$/);

export const STALL_MINUTES: Record<Power, number> = { Instant: 3, Medium: 10, High: 10, "Extra High": 10, Pro: 30 };
export const NO_PROGRESS_LIMIT = 3;

export const drivenSchema = z.object({
  continuation: z.string().min(1).max(40_000).nullable(),
  stallMinutes: z.number().int().min(1).max(240),
  stateFiles: z.array(z.string().min(1).max(512)).max(4),
  stateCommand: z.string().min(1).max(2_000).nullable().default(null),
  resetMinutes: z.number().int().min(5).max(1440).nullable(),
  noProgressTurns: z.number().int().nonnegative(),
  finished: z.object({ at: z.number().int(), statement: z.string().max(4_000) }).strict().nullable(),
  stopped: z.object({
    at: z.number().int(), reason: z.enum(["no_progress", "assignment_parked"]), facts: z.record(z.string(), z.json()),
  }).strict().nullable(),
  conversations: z.array(z.string()).max(64),
}).strict();
export type Driven = z.infer<typeof drivenSchema>;

export const taskSchema = z.object({
  id: taskIdSchema,
  revision: z.string().regex(/^rv_[A-Za-z0-9_-]{11}$/),
  title: z.string().min(1).max(160),
  prompt: z.string().min(1).max(40_000),
  schedule: z.string().min(1).max(120).nullable(),
  onceAt: z.number().int().nonnegative().nullable().default(null),
  target: targetSchema,
  conversation: z.string().nullable(),
  continuationPrompt: z.string().max(40_000).nullable(),
  workstream: z.string().nullable().default(null),
  requestedBy: z.string().nullable().default(null),
  handOverRun: z.string().nullable().default(null),
  power: powerSchema,
  model: z.string().min(1).max(120).nullable(),
  workspace: z.string().min(1).max(4096).nullable(),
  isolation: isolationSpecSchema.nullable().default(null),
  enabled: z.boolean(),
  driven: drivenSchema.nullable().default(null),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict().refine(
  (task) => task.driven !== null || (task.target === "same_chat") === (task.conversation !== null),
  { message: "a same_chat task names its conversation, and a new_chat task names none" },
).refine(
  (task) => !(task.workspace !== null && task.isolation !== null),
  { message: "workspace and isolation cannot both be configured" },
).refine(
  (task) => task.driven !== null ? task.schedule === null && task.onceAt === null : (task.schedule === null) !== (task.onceAt === null),
  { message: "a rack task has a schedule or one instant, not the two and not none; a driven task has neither" },
).refine(
  (task) => task.driven === null || (task.target === "same_chat" && task.workstream !== null),
  { message: "a driven task sends into the conversation of its workstream: target same_chat and a workstream" },
);
export type Task = z.infer<typeof taskSchema>;

const scheduledTaskCount = (tasks: Task[]): number => tasks.filter(task => task.requestedBy === null).length;
const stateSchema = z.object({ version: z.literal(1), tasks: z.array(taskSchema) }).strict().refine(
  state => scheduledTaskCount(state.tasks) <= MAX_TASKS,
  { message: "Too many configured scheduled tasks" },
);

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
  isolation: isolationSpecSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  driven: z.object({
    continuation: z.string().nullable().optional(),
    stallMinutes: z.number().int().optional(),
    stateFiles: z.array(z.string()).optional(),
    stateCommand: z.string().nullable().optional(),
    resetMinutes: z.number().int().nullable().optional(),
  }).strict().optional(),
}).strict();
export type TaskInput = z.infer<typeof taskInputSchema>;

export type TaskChange =
  | { ok: true; task: Task }
  | { ok: false; code: "TASK_NOT_FOUND" | "TASK_LIMIT" | "TASK_INVALID" | "SCHEDULE_INVALID" | "CONVERSATION_HELD"; message: string };

let tasks: Task[] | null = null;
let restoredFrom: string | null = null;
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
    if (tasks !== null && restoredFrom === durableRoot()) return;
    const saved = await readDurable<z.infer<typeof stateSchema>>(STATE);
    tasks = saved === null ? [] : stateSchema.parse(saved).tasks;
    restoredFrom = durableRoot();
  });
}

export function listTasks(): Task[] {
  return structuredClone(loaded());
}

export function sameChatWorkstreams(): Set<string> {
  return new Set(loaded().flatMap((task) =>
    task.enabled && task.target === "same_chat" && task.workstream !== null ? [task.workstream] : []));
}

export function drivenWorkstreams(): Set<string> {
  return new Set(loaded().flatMap((task) => task.driven !== null && task.workstream !== null ? [task.workstream] : []));
}

export function drivenConversationForWorkstream(workstream: string): string | null {
  return loaded().find((task) => task.driven !== null && task.enabled && task.workstream === workstream)?.conversation ?? null;
}

export function sameChatConversation(conversation: string): boolean {
  return loaded().some((task) => task.enabled && task.target === "same_chat" && task.conversation === conversation);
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
    return { ok: true, cron: new Cron(schedule, { mode: "5-part", domAndDow: false, paused: true }) };
  } catch (error) {
    return { ok: false, message: `The cron expression is not valid: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function nextCron(schedule: string, after: number): number {
  const parsed = parseSchedule(schedule);
  if (!parsed.ok) throw new Error(parsed.message);
  const next = parsed.cron.nextRun(new Date(after));
  parsed.cron.stop();
  if (!next) throw new Error(`The schedule ${schedule} has no later occurrence.`);
  return next.getTime();
}

type Timing = Pick<Task, "schedule" | "onceAt">;
const ONCE_WINDOW_MS = 24 * 3_600_000;
const minuteOf = (at: number): number => Math.ceil(at / 60_000) * 60_000;

export function nextOccurrence(task: Timing, after: number): number | null {
  if (task.schedule !== null) return nextCron(task.schedule, after);
  if (task.onceAt === null) return null;
  const once = minuteOf(task.onceAt);
  return once > after ? once : null;
}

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

export function windowEnd(task: Timing, scheduledAt: number): number {
  return task.schedule !== null ? nextCron(task.schedule, scheduledAt) : scheduledAt + ONCE_WINDOW_MS;
}

async function save(next: Task[]): Promise<void> {
  await writeDurableNow(STATE, { version: 1, tasks: next });
  tasks = next;
}

export function setTask(input: TaskInput, now = Date.now(), requestedBy: string | null = null): Promise<TaskChange> {
  return exclusive(async (): Promise<TaskChange> => {
    const current = loaded();
    const old = input.id ? current.find((task) => task.id === input.id) : undefined;
    if (input.id && !old) return { ok: false, code: "TASK_NOT_FOUND", message: `No task has the id ${input.id}.` };
    if (!old && requestedBy === null && scheduledTaskCount(current) >= MAX_TASKS)
      return { ok: false, code: "TASK_LIMIT", message: `No more than ${MAX_TASKS} configured scheduled tasks can exist. Delete one first.` };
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
      requestedBy: old?.requestedBy ?? requestedBy,
      handOverRun: old?.handOverRun ?? null,
      power: input.power ?? old?.power ?? "Extra High",
      model: input.model === undefined ? old?.model ?? null : input.model,
      workspace: input.workspace === undefined ? old?.workspace ?? null : input.workspace,
      isolation: input.isolation === undefined ? old?.isolation ?? null : input.isolation,
      enabled: input.enabled ?? old?.enabled ?? true,
      driven: drivenOf(input, old),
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
    const held = holder(current, candidate.data);
    if (held !== null) return { ok: false, code: "CONVERSATION_HELD", message: held };
    await save([...current.filter((task) => task.id !== candidate.data.id), candidate.data]);
    return { ok: true, task: structuredClone(candidate.data) };
  });
}

export function setTaskEnabled(id: string, enabled: boolean, now = Date.now()): Promise<boolean> {
  return exclusive(async () => {
    const current = loaded();
    if (!current.some((task) => task.id === id)) return false;
    await save(current.map((task) => task.id === id
      ? {
        ...task, enabled, updatedAt: now, revision: revision(),
        ...(task.driven !== null && enabled ? { driven: { ...task.driven, stopped: null, noProgressTurns: 0 } } : {}),
      } : task));
    return true;
  });
}

function drivenOf(input: TaskInput, old: Task | undefined): Driven | null {
  if (input.driven === undefined) return old?.driven ?? null;
  const power = input.power ?? old?.power ?? "Extra High";
  const before = old?.driven ?? null;
  return {
    continuation: input.driven.continuation === undefined ? before?.continuation ?? null : input.driven.continuation,
    stallMinutes: input.driven.stallMinutes ?? before?.stallMinutes ?? STALL_MINUTES[power],
    stateFiles: input.driven.stateFiles ?? before?.stateFiles ?? [],
    stateCommand: input.driven.stateCommand === undefined ? before?.stateCommand ?? null : input.driven.stateCommand,
    resetMinutes: input.driven.resetMinutes === undefined ? before?.resetMinutes ?? null : input.driven.resetMinutes,
    noProgressTurns: before?.noProgressTurns ?? 0,
    finished: before?.finished ?? null,
    stopped: before?.stopped ?? null,
    conversations: before?.conversations ?? [],
  };
}

function holder(current: Task[], task: Task): string | null {
  if (task.target !== "same_chat") return null;
  for (const other of current) {
    if (other.id === task.id || other.target !== "same_chat") continue;
    const sameConversation = task.conversation !== null && other.conversation === task.conversation;
    const sameWorkstream = task.driven !== null && other.driven !== null && other.workstream === task.workstream;
    if (!sameConversation && !sameWorkstream) continue;
    if (task.driven === null && other.driven === null) continue;
    return other.driven !== null
      ? `The driven task ${other.id} ("${other.title}") holds this ${sameConversation ? "conversation" : "workstream"}. One conversation has one driver. Nothing was saved. Disable or delete ${other.id} first.`
      : `The rack task ${other.id} ("${other.title}") sends to this conversation. One conversation has one driver. Nothing was saved. Delete ${other.id} first.`;
  }
  return null;
}

export function updateDriven(id: string, change: (driven: Driven) => Driven): Promise<Task | null> {
  return exclusive(async () => {
    const current = loaded();
    const task = current.find((entry) => entry.id === id);
    if (!task || task.driven === null) return null;
    const changed: Task = { ...task, driven: drivenSchema.parse(change(structuredClone(task.driven))) };
    await save(current.map((entry) => entry.id === id ? changed : entry));
    return structuredClone(changed);
  });
}

export function moveTask(id: string, change: { conversation?: string; handOverRun: string | null }): Promise<Task | null> {
  return exclusive(async () => {
    const current = loaded();
    const task = current.find((entry) => entry.id === id);
    if (!task) return null;
    const moved: Task = {
      ...task, ...change, updatedAt: task.updatedAt,
      ...(task.driven !== null && change.conversation !== undefined && task.conversation !== null && change.conversation !== task.conversation
        ? { driven: { ...task.driven, conversations: [...task.driven.conversations, task.conversation].slice(-64) } } : {}),
    };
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
