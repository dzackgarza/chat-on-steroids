import { promises as fs } from "node:fs";
import { logWarn } from "../logger.js";
import type { ChatGPTRequestPriority } from "../chatgpt-request-pacer.js";
import type { JsonObject } from "../scheduled/cdp.js";
import { releaseKeptPage } from "../scheduled/deliver.js";
import { startDrive, type DriveOrder } from "../scheduled/engine.js";
import { streamStatus } from "../scheduled/reader.js";
import { answerFile, listRuns, setRunListener, type Run } from "../scheduled/runs.js";
import { getTask, listTasks, updateDriven, type Task } from "../scheduled/tasks.js";
import { carryOverText, continuationText, openingText, stateCommandText } from "./messages.js";
import { scheduleWorkstreamAfterTurn, workstreamStatus } from "../workstreams.js";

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

async function stream(conversation: string, priority: ChatGPTRequestPriority): Promise<Stream> {
  const status = await streamStatus(conversation, priority);
  if (!status.ok) return { kind: "unread", facts: { read: "stream status", ...status } };
  return { kind: status.value === "IS_STREAMING" ? "generating" : "not_generating" };
}

async function afterTurn(task: Task, last: Run, now: number, priority: ChatGPTRequestPriority): Promise<Examination> {
  if (last.turnResult === null || last.conversation === null) return { state: "waiting_for_turn" };
  let row = workstreamStatus().find(candidate => candidate.id === task.workstream);
  const boundaryId = "scheduled:" + last.id;
  if (!row || row.phase === "paused" || row.claimReleased ||
      (row.boundary?.id !== boundaryId && row.conversationId !== last.conversation)) return { state: "waiting_for_turn" };
  if (task.conversation !== null && last.status !== "rejected") {
    const seen = await stream(task.conversation, priority);
    row = workstreamStatus().find(candidate => candidate.id === task.workstream);
    const current = getTask(task.id);
    if (!current || current.updatedAt !== task.updatedAt || !current.enabled || !current.driven ||
        current.driven.finished !== null || current.driven.stopped !== null ||
        !row || row.phase === "paused" || row.claimReleased ||
        (row.boundary?.id !== boundaryId && row.conversationId !== last.conversation)) return { state: "waiting_for_turn" };
    if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
    if (seen.kind === "generating") return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
  }
  const time = last.finishedAt ?? last.updatedAt;
  if (row.boundary?.id !== boundaryId) {
    if (row.conversationId !== last.conversation) return { state: "waiting_for_turn" };
    const outcome = last.turnResult === "completed" ? "completed"
      : last.turnResult === "error" || last.turnResult === "too_long" ? "failed"
      : last.turnResult === "stopped_early" && last.turnResultCode === "interrupted" ? "stopped" : "interrupted";
    let finalText: string | undefined;
    if (outcome === "completed") {
      try { finalText = await fs.readFile(answerFile(last.id), "utf8"); }
      catch (error) { return { state: "stream_unread", facts: { read: "durable final answer", error: String(error) } }; }
    }
    const revision = last.drive?.evidence?.["assignmentRevision"];
    const episode = last.drive?.evidence?.["assignmentEpisode"];
    const accepted = await scheduleWorkstreamAfterTurn(last.conversation, boundaryId, outcome,
      time, now, last.turnResult === "too_long",
      { source: "backend", adapter: "scheduled", finalText, errorCode: last.turnResultCode ?? undefined,
        stopCause: "unknown", expectedRevision: typeof revision === "string" ? revision : undefined,
        expectedEpisode: typeof episode === "string" ? episode : undefined });
    if (!accepted) return { state: "waiting_for_turn" };
    row = workstreamStatus().find(candidate => candidate.id === task.workstream);
  }
  if (!row || row.boundary?.id !== boundaryId) return { state: "waiting_for_turn" };
  const decision = row.boundary.decision;
  const evidence: JsonObject = { after: last.id, decision, actionId: row.actionId,
    assignmentRevision: row.assignment.revision, assignmentEpisode: row.assignment.episode,
    boundaryAt: row.boundary.at, disposition: row.assignment.disposition };
  if (decision === "park" && row.assignment.lifetime === "completed") {
    const statement = row.assignment.statement ?? "Completed";
    await updateDriven(task.id, current => ({ ...current, finished: { at: now, statement } }));
    return { state: "finished" };
  }
  if (decision === "unresolved") return { state: "waiting_for_turn" };
  if (decision === "park") {
    await updateDriven(task.id, current => ({
      ...current, stopped: { at: now, reason: "assignment_parked", facts: evidence },
    }));
    return { state: "stopped" };
  }
  if (!row.actionId) return { state: "waiting_for_turn" };
  if (decision === "rollover")
    return drive(task, { kind: "carry_over", state: null, evidence, text: await carryOverText(task) });
  if (decision === "recover")
    return drive(task, { kind: "rescue", state: "lost_turn", evidence,
      text: "Resume the interrupted work." });
  if (decision !== "continue")
    return { state: "waiting_for_turn" };
  return drive(task, {
    kind: "continuation", state: null, evidence,
    text: continuationText(task),
  });
}

async function whileRunning(task: Task, priority: ChatGPTRequestPriority): Promise<Examination> {
  if (task.conversation === null) return { state: "waiting_for_turn" };
  const seen = await stream(task.conversation, priority);
  if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
  if (seen.kind === "not_generating") return { state: "waiting_for_turn" };
  return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
}

export async function examine(taskId: string, now = Date.now(), priority: ChatGPTRequestPriority = "foreground"): Promise<Examination> {
  const task = getTask(taskId);
  if (task === null || task.driven === null || !task.enabled || task.driven.finished !== null || task.driven.stopped !== null) {
    await releaseKeptPage(taskId);
    if (task === null || task.driven === null || !task.enabled) return { state: "disabled" };
    return { state: task.driven.finished !== null ? "finished" : "stopped" };
  }
  if (examining.has(task.id)) return { state: "driving" };
  examining.add(task.id);
  try {
    const row = workstreamStatus().find(candidate => candidate.id === task.workstream);
    const completion = row?.lastCompletion;
    if (completion && completion.at >= task.updatedAt) {
      await updateDriven(task.id, current => ({
        ...current, finished: { at: completion.at, statement: completion.statement ?? "Assignment complete" },
      }));
      await releaseKeptPage(task.id);
      return { state: "finished" };
    }
    if (row?.claimReleased) return { state: "waiting_for_turn" };
    const last = newestRun(task);
    if (last === null) {
      if (task.conversation === null) return await drive(task, { kind: "opening", state: null, evidence: {}, text: openingText(task) });
      const seen = await stream(task.conversation, priority);
      if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
      if (seen.kind === "generating") return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
      return await drive(task, {
        kind: "continuation", state: null, evidence: { adopted: task.conversation }, text: task.prompt,
      });
    }
    if (LIVE.has(last.status)) return { state: last.drive?.kind === "carry_over" || last.handOver !== null ? "carrying_over" : "driving" };
    if (RUNNING.has(last.status)) return await whileRunning(task, priority);
    switch (last.status) {
      case "finished":
        return await afterTurn(task, last, now, priority);
      case "rejected":
        return await afterTurn(task, last, now, priority);
      case "not_sent":
      case "missed":
      case "skipped":
        return { state: "waiting_for_turn" };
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
    const seen = await examine(task.id, Date.now(), "background").catch((error: Error) => {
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
