import { logWarn } from "../logger.js";
import type { JsonObject } from "../scheduled/cdp.js";
import { releaseKeptPage } from "../scheduled/deliver.js";
import { startDrive, type DriveOrder } from "../scheduled/engine.js";
import { streamStatus } from "../scheduled/reader.js";
import { listRuns, setRunListener, type Run } from "../scheduled/runs.js";
import { getTask, listTasks, updateDriven, type Task } from "../scheduled/tasks.js";
import { adoptionText, continuationText, openingText, stateCommandText } from "./messages.js";
import { decideWorkstreamBoundary, workstreamStatus, WORKSTREAM_OUTCOME_INSTRUCTION } from "../workstreams.js";

const EXAMINE_MS = 10_000;
const LIVE = new Set(["scheduled", "waiting", "sending", "unresolved"]);
const RUNNING = new Set(["sent", "working"]);
const examining = new Set<string>();
let timer: NodeJS.Timeout | null = null;

export type Examination =
  | { state: "disabled" | "finished" | "stopped" | "driving" | "carrying_over" | "opening" | "waiting_for_turn" }
  | { state: "drive_started"; kind: DriveOrder["kind"]; run: string }
  | { state: "turn_running" | "stalled" | "stopping" | "stream_unread"; facts: JsonObject };

const examinations = new Map<string, { at: number; seen: Examination }>();

export function lastExamination(taskId: string): { at: number; seen: Examination } | null {
  return examinations.get(taskId) ?? null;
}

const drivenTasks = (): Task[] => listTasks().filter((task) => task.driven !== null);

function newestRun(task: Task): Run | null {
  return listRuns({ task: task.id })[0] ?? null;
}

async function drive(task: Task, order: DriveOrder): Promise<Examination> {
  const state = order.kind === "opening" || order.kind === "reset" ? await stateCommandText(task) : null;
  const started = await startDrive(task, state === null ? order : { ...order, text: `${order.text}\n\n${state}` });
  if (!started.ok) {
    logWarn(`driven task ${task.id}: the ${order.kind} drive was not recorded: ${started.message}`);
    return { state: "driving" };
  }
  return { state: "drive_started", kind: order.kind, run: started.run.id };
}

type Stream = { kind: "generating" } | { kind: "not_generating" } | { kind: "unread"; facts: JsonObject };

async function stream(conversation: string, _pro: boolean, _now: number): Promise<Stream> {
  const status = await streamStatus(conversation);
  if (!status.ok) return { kind: "unread", facts: { read: "stream status", ...status } };
  return { kind: status.value === "IS_STREAMING" ? "generating" : "not_generating" };
}

async function afterTurn(task: Task, last: Run, now: number): Promise<Examination> {
  if (last.turnResult === null || last.finishedAt === null) return { state: "waiting_for_turn" };
  if (task.conversation !== null) {
    const seen = await stream(task.conversation, task.power === "Pro", now);
    if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
    if (seen.kind === "generating") return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
  }
  const row = workstreamStatus().find((candidate) => candidate.id === task.workstream);
  if (!row || row.phase === "paused" || row.conversationId !== last.conversation)
    return { state: "waiting_for_turn" };
  const assignment = row.assignment;
  const outcome = last.turnResult === "completed" ? "completed"
    : last.turnResult === "error" || last.turnResult === "too_long" ? "failed"
    : last.turnResult === "stopped_early" && last.turnResultCode === "interrupted" ? "stopped" : "unknown";
  const previousBoundary = last.sentAt ?? row.lastAdvancedTurnTime;
  const reconciled = last.drive?.evidence?.["decision"] === "reconcile";
  const decision = decideWorkstreamBoundary(
    { ...assignment, reconciliationAttempted: assignment.reconciliationAttempted || reconciled },
    outcome, last.finishedAt, previousBoundary, last.turnResult === "too_long", true,
  );
  const evidence: JsonObject = {
    after: last.id, turnResult: last.turnResult, turnResultCode: last.turnResultCode,
    finishedAt: last.finishedAt, disposition: assignment.disposition, decision,
  };
  if (decision === "park" && assignment.disposition === "completed" && assignment.reportedAt > previousBoundary) {
    await updateDriven(task.id, (current) => ({
      ...current, finished: { at: now, statement: assignment.statement ?? "Completed" },
    }));
    return { state: "finished" };
  }
  if (decision === "park" || decision === "unresolved") {
    await updateDriven(task.id, (current) => ({
      ...current, stopped: { at: now, reason: "assignment_parked", facts: evidence },
    }));
    return { state: "stopped" };
  }
  if (decision === "rollover") return { state: "carrying_over" };
  if (decision === "recover") return drive(task, {
    kind: "rescue", state: "lost_turn", evidence,
    text: continuationText(task, "A recorded execution error interrupted the assignment."),
  });
  return drive(task, {
    kind: "continuation", state: null, evidence,
    text: decision === "reconcile"
      ? WORKSTREAM_OUTCOME_INSTRUCTION
      : continuationText(task, null) + "\n\n" + WORKSTREAM_OUTCOME_INSTRUCTION,
  });
}

async function whileRunning(task: Task, _last: Run, now: number): Promise<Examination> {
  if (task.conversation === null) return { state: "waiting_for_turn" };
  const seen = await stream(task.conversation, task.power === "Pro", now);
  if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
  if (seen.kind === "not_generating") return { state: "waiting_for_turn" };
  return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
}

export async function examine(taskId: string, now = Date.now()): Promise<Examination> {
  const task = getTask(taskId);
  if (task === null || task.driven === null || !task.enabled || task.driven.finished !== null || task.driven.stopped !== null) {
    await releaseKeptPage(taskId);
    if (task === null || task.driven === null || !task.enabled) return { state: "disabled" };
    return { state: task.driven.finished !== null ? "finished" : "stopped" };
  }
  if (examining.has(task.id)) return { state: "driving" };
  examining.add(task.id);
  try {
    const last = newestRun(task);
    if (last === null) {
      if (task.conversation === null) return await drive(task, { kind: "opening", state: null, evidence: {}, text: openingText(task) });
      const seen = await stream(task.conversation, task.power === "Pro", now);
      if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
      if (seen.kind === "generating") return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
      return await drive(task, {
        kind: "continuation", state: null, evidence: { adopted: task.conversation }, text: adoptionText(task),
      });
    }
    if (LIVE.has(last.status)) return { state: last.drive?.kind === "carry_over" || last.handOver !== null ? "carrying_over" : "driving" };
    if (RUNNING.has(last.status)) return await whileRunning(task, last, now);
    switch (last.status) {
      case "finished":
        return await afterTurn(task, last, now);
      case "rejected":
        return { state: "carrying_over" };
      case "not_sent":
        if (task.conversation === null) return await drive(task, { kind: "opening", state: null, evidence: { after: last.id }, text: openingText(task) });
        return await drive(task, {
          kind: "rescue", state: "idle_after_end", evidence: { after: last.id, why: last.reason },
          text: continuationText(task, null),
        });
      case "missed":
      case "skipped":
        return await drive(task, { kind: "continuation", state: null, evidence: { after: last.id }, text: continuationText(task, null) });
      default:
        throw new Error(`driven task ${task.id}: the newest run ${last.id} has the status ${last.status}, which the driver does not handle`);
    }
  } finally {
    examining.delete(task.id);
  }
}

const unreadTasks = new Set<string>();

async function examineAll(): Promise<void> {
  for (const task of drivenTasks()) {
    const seen = await examine(task.id).catch((error: Error) => {
      logWarn(`driven task ${task.id}: ${error.stack ?? error.message}`);
      return null;
    });
    if (seen !== null) examinations.set(task.id, { at: Date.now(), seen });
    if (seen?.state === "stream_unread" && !unreadTasks.has(task.id))
      logWarn(`driven task ${task.id}: the driver makes no decision while it cannot read the chat: ${JSON.stringify(seen.facts)}`);
    if (seen?.state === "stream_unread") unreadTasks.add(task.id);
    else unreadTasks.delete(task.id);
  }
}

export function startDriver(): void {
  if (timer !== null) return;
  setRunListener((run) => {
    const task = getTask(run.task);
    if (task?.driven && (run.status === "finished" || run.status === "not_sent" || run.status === "rejected"))
      void examine(task.id).catch((error: Error) => logWarn(`driven task ${task.id}: ${error.stack ?? error.message}`));
  });
  timer = setInterval(() => void examineAll(), EXAMINE_MS);
  timer.unref?.();
  void examineAll();
}

export function stopDriver(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  setRunListener(null);
}
