/** System-cron-driven, fresh-chat recurring tasks; no continuation or JS timers. */
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { durableRoot, writeDurableNow } from "./durable.js";
import { logWarn } from "./logger.js";
import { MAX_DELIVERY_ERROR_CHARS, deliveryErrorText, nextCronRun } from "./workstream-cron.js";

const STATE_FILE = "recurring-tasks";
const BEGIN = "# BEGIN Chat On Steroids recurring tasks";
const END = "# END Chat On Steroids recurring tasks";
const MAX_TASKS = 64;
const taskIdSchema = z.string().regex(/^rt_[A-Za-z0-9_-]{12}$/);
const revisionSchema = z.string().regex(/^rv_[A-Za-z0-9_-]{11}$/);
const runSchema = z.object({
  id: z.string().regex(/^rr_[A-Za-z0-9_-]{12}_[A-Za-z0-9_-]+$/),
  occurrenceAt: z.number().int().nonnegative(),
  revision: revisionSchema,
  workstream: z.string().min(1).max(128),
  bootstrapDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  status: z.enum(["reserved", "queued", "acknowledged", "verified", "failed", "unconfirmed"]),
  commandId: z.string().nullable(),
  conversationId: z.string().nullable(),
  error: z.string().max(MAX_DELIVERY_ERROR_CHARS).nullable(),
}).strict();
const taskSchema = z.object({
  id: taskIdSchema,
  revision: revisionSchema,
  title: z.string().min(1).max(160),
  prompt: z.string().min(1).max(40_000),
  expression: z.string().min(1).max(120),
  timezone: z.string().min(1).max(120),
  workspace: z.string().min(1).max(4096).nullable(),
  workstreamPrefix: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,45}$/),
  autoAdvance: z.boolean(),
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  runs: z.array(runSchema),
}).strict();
const stateSchema = z.object({ version: z.literal(1), tasks: z.array(taskSchema).max(MAX_TASKS) }).strict();
export type RecurringTask = z.infer<typeof taskSchema>;
export type RecurringRun = z.infer<typeof runSchema>;
export type RecurringTaskInput = {
  id?: string; title?: string; prompt?: string; expression?: string;
  timezone?: string; workspace?: string | null; workstreamPrefix?: string;
  autoAdvance?: boolean; enabled?: boolean;
};
export type RecurringReservation = { task: RecurringTask; run: RecurringRun; fresh: boolean };

export function recurringBootstrapText(task: RecurringTask, run: RecurringRun): string {
  return `Scheduled task: ${task.title}\n` +
    `Run: ${run.id} (new chat; no history from previous scheduled runs)\n` +
    `Workspace: ${task.workspace ?? "none specified"}\n\n` +
    `Before using any other Core/Desktop connector tool, call the Core workstream tool ` +
    `with action="continue" and workstream="${run.workstream}". Print its exact workstream claim line, ` +
    `then use that returned workstream_id for all ordinary connector calls. ` +
    `This identity is unique to this run and does not displace another project's active workstream.\n\n` +
    task.prompt;
}

export function recurringBootstrapDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

let loadedRoot: string | null = null;
let tasks: RecurringTask[] = [];
let serial: Promise<unknown> = Promise.resolve();
let schedulerError: string | null = null;
let immediateDriver: ((id: string) => Promise<unknown>) | null = null;
export function setRecurringTaskDriver(driver: ((id: string) => Promise<unknown>) | null): void {
  immediateDriver = driver;
}
export function runRecurringTaskImmediately(id: string): Promise<unknown> {
  if (!immediateDriver) throw new Error("The Core2 browser bridge is not running.");
  return immediateDriver(id);
}
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = serial.then(fn);
  serial = result.then(() => undefined, () => undefined);
  return result;
}
function ready(): void {
  if (loadedRoot !== durableRoot()) throw new Error("Recurring tasks have not been restored.");
}
function snapshot(current: RecurringTask[] = tasks) {
  return { version: 1 as const, tasks: current };
}

/** Preserve every line outside our exact marked block, including unrelated cron jobs. */
export function mergeRecurringCrontab(existing: string, command: string | null): string {
  const lines = existing.split("\n");
  const begins = lines.flatMap((line, i) => line === BEGIN ? [i] : []);
  const ends = lines.flatMap((line, i) => line === END ? [i] : []);
  if (begins.length > 1 || ends.length > 1 || begins.length !== ends.length ||
      (begins.length === 1 && begins[0]! >= ends[0]!))
    throw new Error("Malformed or duplicated Core2 recurring-tasks crontab block.");
  if (begins.length) lines.splice(begins[0]!, ends[0]! - begins[0]! + 1);
  let result = lines.join("\n");
  if (command) {
    if (result && !result.endsWith("\n")) result += "\n";
    result += `${BEGIN}\n* * * * * ${command}\n${END}\n`;
  }
  return result;
}
function quoteShell(value: string): string {
  if (/[\r\n%]/.test(value)) throw new Error("A cron path contains unsupported control characters.");
  return `'${value.replaceAll("'", "'\\''")}'`;
}
async function crontab(args: string[], input?: string): Promise<{ code: number; output: string; error: string }> {
  if (process.platform === "win32") throw new Error("System crontab requires Linux or macOS.");
  return new Promise((resolve, reject) => {
    const child = spawn("crontab", args, {
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), 12_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.stdout?.on("data", (data: Buffer) => out.push(data));
    child.stderr?.on("data", (data: Buffer) => err.push(data));
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, output: Buffer.concat(out).toString("utf8"),
        error: Buffer.concat(err).toString("utf8") });
    });
    if (input !== undefined && child.stdin) {
      // A rejected crontab may close stdin before consuming it. Its exit code
      // and stderr, not a broken-pipe exception, are the error authority.
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") reject(err);
      });
      child.stdin.end(input);
    }
  });
}

/** The cron-installed shell script only POSTs to the existing authenticated loopback bridge. */
async function syncSystemCron(enabled: boolean): Promise<void> {
  const root = durableRoot();
  if (!root) throw new Error("Core2 durable state directory is not initialized.");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const script = path.join(root, "recurring-tasks-tick.sh");
  const logDir = path.join(os.homedir(), ".local", "state", "chat-on-steroids");
  await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
  const token = path.join(root, "local-token");
  const scriptText = `#!/bin/sh
set -eu
token=$(cat ${quoteShell(token)})
# Capture the HOST CRON invocation's minute before any network or bridge
# delay. A loaded daemon may answer well into the next minute; checking the
# arrival time would skip a genuine scheduled occurrence.
scheduled_at=$(( $(date +%s) / 60 * 60000 ))
payload=$(printf '{"scheduledAt":%s}' "$scheduled_at")
for port in 8765 8766 8767 8768 8769; do
  if /usr/bin/curl --fail-with-body --silent --show-error --connect-timeout 2 --max-time 20 \\
    --header "authorization: Bearer $token" --header "content-type: application/json" \\
    --write-out '\\n' --data "$payload" "http://127.0.0.1:$port/recurring-tasks/tick"; then
    exit 0
  fi
done
echo "Core2 recurring tasks: no authenticated bridge accepted this cron tick" >&2
exit 1
`;
  const temp = `${script}.incoming`;
  await fs.writeFile(temp, scriptText, { mode: 0o700 });
  await fs.chmod(temp, 0o700);
  await fs.rename(temp, script);
  const existing = await crontab(["-l"]);
  if (existing.code !== 0 && !/no crontab for/i.test(existing.error))
    throw new Error(`Cannot inspect system crontab: ${existing.error.trim() || existing.code}`);
  const prior = existing.code === 0 ? existing.output : "";
  const command = enabled
    ? `/bin/sh ${quoteShell(script)} >> ${quoteShell(path.join(logDir, "recurring-tasks.log"))} 2>&1`
    : null;
  const next = mergeRecurringCrontab(prior, command);
  if (next === prior || (!next.trim() && existing.code !== 0)) return;
  const written = await crontab(["-"], next);
  if (written.code !== 0)
    throw new Error(`Could not update system crontab: ${written.error.trim() || written.code}`);
  const verified = await crontab(["-l"]);
  if (verified.code !== 0 || verified.output !== next)
    throw new Error("System crontab does not contain the committed recurring-tasks schedule.");
}

export async function restoreRecurringTasks(): Promise<void> {
  return exclusive(async () => {
    if (loadedRoot === durableRoot()) return;
    const root = durableRoot();
    if (!root) throw new Error("Durable state is not initialized.");
    let saved: unknown = null;
    try {
      saved = JSON.parse(await fs.readFile(path.join(root, `${STATE_FILE}.json`), "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    tasks = saved === null ? [] : stateSchema.parse(saved).tasks;
    loadedRoot = root;
    try {
      await syncSystemCron(tasks.some((task) => task.enabled));
      schedulerError = null;
    } catch (err) {
      schedulerError = err instanceof Error ? err.message : String(err);
      logWarn(`recurring tasks: OS cron synchronization failed: ${schedulerError}`);
    }
  });
}

export function recurringTaskStatus(now = Date.now()) {
  ready();
  return {
    scheduler: "system-cron",
    installed: tasks.some((task) => task.enabled) && schedulerError === null,
    schedulerError,
    tasks: structuredClone(tasks).map((task) => ({
      ...task,
      nextAt: task.enabled ? nextCronRun(task.expression, task.timezone, now) : null,
    })),
  };
}

/** Changes are durable, and the real crontab is updated without touching other entries. */
export async function upsertRecurringTask(input: RecurringTaskInput, now = Date.now()): Promise<RecurringTask> {
  return exclusive(async () => {
    ready();
    const old = input.id ? tasks.find((task) => task.id === input.id) : null;
    if (input.id && !old) throw new Error("RECURRING_TASK_NOT_FOUND: no task has that id.");
    if (!old && tasks.length >= MAX_TASKS)
      throw new Error(`At most ${MAX_TASKS} recurring tasks can be registered.`);
    const candidate = taskSchema.parse({
      id: old?.id ?? `rt_${randomBytes(9).toString("base64url")}`,
      revision: `rv_${randomBytes(8).toString("base64url")}`,
      title: (input.title ?? old?.title ?? "").trim(),
      prompt: (input.prompt ?? old?.prompt ?? "").trim(),
      expression: (input.expression ?? old?.expression ?? "").trim(),
      timezone: input.timezone ?? old?.timezone ?? "UTC",
      workspace: input.workspace === undefined ? old?.workspace ?? null : input.workspace,
      workstreamPrefix: input.workstreamPrefix ?? old?.workstreamPrefix ?? "scheduled",
      autoAdvance: input.autoAdvance ?? old?.autoAdvance ?? false,
      enabled: input.enabled ?? old?.enabled ?? true,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      runs: old?.runs ?? [],
    });
    nextCronRun(candidate.expression, candidate.timezone, now);
    const updated = [...tasks.filter((task) => task.id !== candidate.id), candidate];
    const before = tasks.some((task) => task.enabled);
    const after = updated.some((task) => task.enabled);
    try {
      await syncSystemCron(after);
      await writeDurableNow(STATE_FILE, snapshot(updated));
    } catch (err) {
      if (before !== after)
        await syncSystemCron(before).catch((rollbackError) =>
          logWarn(`recurring tasks: crontab rollback failed: ${String(rollbackError)}`));
      throw err;
    }
    tasks = updated;
    schedulerError = null;
    return structuredClone(candidate);
  });
}

export async function setRecurringTaskEnabled(id: string, enabled: boolean): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const task = tasks.find((entry) => entry.id === id);
    if (!task) return false;
    const updated = tasks.map((entry) => entry.id === id ? {
      ...entry, enabled, updatedAt: Date.now(), revision: `rv_${randomBytes(8).toString("base64url")}`,
    } : entry);
    const before = tasks.some((entry) => entry.enabled);
    const after = updated.some((entry) => entry.enabled);
    try {
      await syncSystemCron(after);
      await writeDurableNow(STATE_FILE, snapshot(updated));
    } catch (err) {
      if (before !== after) await syncSystemCron(before).catch(() => undefined);
      throw err;
    }
    tasks = updated;
    schedulerError = null;
    return true;
  });
}

export async function deleteRecurringTask(id: string): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const updated = tasks.filter((entry) => entry.id !== id);
    if (tasks.length === updated.length) return false;
    const before = tasks.some((entry) => entry.enabled);
    const after = updated.some((entry) => entry.enabled);
    try {
      await syncSystemCron(after);
      await writeDurableNow(STATE_FILE, snapshot(updated));
    } catch (err) {
      if (before !== after) await syncSystemCron(before).catch(() => undefined);
      throw err;
    }
    tasks = updated;
    schedulerError = null;
    return true;
  });
}

/** A cron tick is only authoritative for its current UTC minute, never historical catch-up. */
export function recurringTaskDue(
  task: Pick<RecurringTask, "expression" | "timezone" | "enabled">,
  at: number,
): boolean {
  const minute = Math.floor(at / 60_000) * 60_000;
  return task.enabled && nextCronRun(task.expression, task.timezone, minute - 60_000) === minute;
}

export function dueRecurringTaskIds(now = Date.now()): string[] {
  ready();
  const endOfMinute = Math.floor(now / 60_000) * 60_000 + 60_000;
  // Do not retroactively execute a schedule that was created/changed only
  // after the candidate minute ended.
  return tasks.filter((task) =>
    task.updatedAt < endOfMinute && recurringTaskDue(task, now)).map((task) => task.id);
}

/** One durable reservation per job/minute before any browser command may exist. */
export async function reserveRecurringRun(
  id: string, occurrenceAt: number, manual = false,
): Promise<RecurringReservation | null> {
  return exclusive(async () => {
    ready();
    const task = tasks.find((entry) => entry.id === id);
    if (!task || !task.enabled || (!manual && (
      task.updatedAt >= Math.floor(occurrenceAt / 60_000) * 60_000 + 60_000 ||
      !recurringTaskDue(task, occurrenceAt)
    ))) return null;
    const minute = Math.floor(occurrenceAt / 60_000) * 60_000;
    const suffix = manual
      ? `m${occurrenceAt.toString(36)}${randomBytes(3).toString("hex")}`
      : minute.toString(36);
    const runId = `rr_${task.id.slice(3)}_${suffix}`;
    const prior = task.runs.find((run) => run.id === runId);
    if (prior) return { task: structuredClone(task), run: structuredClone(prior), fresh: false };
    const run: RecurringRun = {
      id: runId,
      occurrenceAt: manual ? occurrenceAt : minute,
      revision: task.revision,
      workstream: `${task.workstreamPrefix}-${task.id.slice(3)}-${suffix}`,
      status: "reserved", commandId: null, conversationId: null, error: null,
    };
    run.bootstrapDigest = recurringBootstrapDigest(recurringBootstrapText(task, run));
    const unresolved = task.runs.filter((entry) => entry.status === "reserved" || entry.status === "queued");
    const completed = task.runs.filter((entry) => entry.status !== "reserved" && entry.status !== "queued");
    const updatedTask = { ...task, runs: [...unresolved, ...completed.slice(-63), run] };
    const updated = tasks.map((entry) => entry.id === id ? updatedTask : entry);
    // A failed fsync must not invent an in-memory reservation. A later cron
    // invocation may retry the same exact occurrence when nothing was saved.
    await writeDurableNow(STATE_FILE, snapshot(updated));
    tasks = updated;
    return { task: structuredClone(updatedTask), run: structuredClone(run), fresh: true };
  });
}

/** Cancelled, edited and disabled tasks cannot send old queued occurrences. */
export function recurringRunCurrent(taskId: string, runId: string, revision: string): boolean {
  if (loadedRoot !== durableRoot()) return false;
  const task = tasks.find((entry) => entry.id === taskId);
  return Boolean(task && task.enabled && task.revision === revision &&
    task.runs.some((run) => run.id === runId && run.revision === revision &&
      (run.status === "reserved" || run.status === "queued")));
}

export async function recordRecurringRun(
  taskId: string, runId: string, status: RecurringRun["status"],
  commandId: string | null = null, conversationId: string | null = null,
  error: string | null = null,
): Promise<boolean> {
  return exclusive(async () => {
    ready();
    const task = tasks.find((entry) => entry.id === taskId);
    const run = task?.runs.find((entry) => entry.id === runId);
    if (!run || (run.status === "verified" && status !== "verified")) return false;
    const updatedRun: RecurringRun = {
      ...run,
      status,
      commandId: commandId ?? run.commandId,
      conversationId: conversationId ?? run.conversationId,
      error: error === null ? run.error : deliveryErrorText(error),
    };
    const updated = tasks.map((entry) => entry.id === taskId
      ? { ...entry, runs: entry.runs.map((prior) => prior.id === runId ? updatedRun : prior) }
      : entry);
    await writeDurableNow(STATE_FILE, snapshot(updated));
    tasks = updated;
    return true;
  });
}
