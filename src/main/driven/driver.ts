import { logWarn } from "../logger.js";
import { cancelOverlongTerminalCalls, inFlightCallsForWorkstream } from "../mcp/call-context.js";
import type { JsonObject } from "../scheduled/cdp.js";
import { releaseKeptPage } from "../scheduled/deliver.js";
import { startDrive, type DriveOrder } from "../scheduled/engine.js";
import { conversationFacts, streamStatus } from "../scheduled/reader.js";
import { listRuns, noteRun, setRunListener, type Run } from "../scheduled/runs.js";
import { getTask, listTasks, NO_PROGRESS_LIMIT, updateDriven, type Task } from "../scheduled/tasks.js";
import { adoptionText, continuationText, openingText, resetText, stateCommandText } from "./messages.js";
import { stopTurn } from "./stop.js";

const EXAMINE_MS = 10_000;
const START_GRACE_MS = 15_000;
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

async function stream(conversation: string, pro: boolean, now: number): Promise<Stream> {
  const status = await streamStatus(conversation);
  if (!status.ok) return { kind: "unread", facts: { read: "stream status", ...status } };
  if (status.value !== "IS_STREAMING") return { kind: "not_generating" };
  const facts = await conversationFacts([conversation]);
  if (!facts.ok) return { kind: "unread", facts: { read: "conversation record", ...facts } };
  const found = facts.value[0];
  if (found === undefined) return { kind: "unread", facts: { read: "conversation record", missing: conversation } };
  return now - found.updatedAt <= (pro ? 20 : 10) * 60_000 ? { kind: "generating" } : { kind: "not_generating" };
}

async function afterTurn(task: Task, last: Run, now: number): Promise<Examination> {
  const driven = task.driven!;
  if (task.conversation !== null) {
    const seen = await stream(task.conversation, task.power === "Pro", now);
    if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
    if (seen.kind === "generating") return { state: "turn_running", facts: { why: "ChatGPT streams the turn" } };
  }
  const evidence: JsonObject = {
    after: last.id, turnResult: last.turnResult, turnResultCode: last.turnResultCode, callCount: last.callCount, finishedAt: last.finishedAt,
  };
  if (last.turnResultCode === "no_end_of_turn")
    return drive(task, {
      kind: "rescue", state: "lost_turn", evidence,
      text: continuationText(task, "ChatGPT lost the last turn: its record stopped changing before the turn ended."),
    });
  if (last.callCount > 0) {
    if (driven.noProgressTurns !== 0) await updateDriven(task.id, (current) => ({ ...current, noProgressTurns: 0 }));
    return drive(task, { kind: "continuation", state: null, evidence, text: continuationText(task, null) });
  }
  const turns = driven.noProgressTurns + 1;
  if (turns >= NO_PROGRESS_LIMIT) {
    await updateDriven(task.id, (current) => ({
      ...current, noProgressTurns: turns,
      stopped: { at: now, reason: "no_progress", facts: { ...evidence, turnsInARow: turns } },
    }));
    return { state: "stopped" };
  }
  await updateDriven(task.id, (current) => ({ ...current, noProgressTurns: turns }));
  return drive(task, {
    kind: "rescue", state: "no_progress_turn", evidence: { ...evidence, turnsInARow: turns },
    text: continuationText(task, `The last turn ended with no connector call (${turns} such turns in a row). Continue the work with the connector.`),
  });
}

async function whileRunning(task: Task, last: Run, now: number): Promise<Examination> {
  const driven = task.driven!;
  if (task.conversation !== null && now - (last.sentAt ?? now) > START_GRACE_MS) {
    const seen = await stream(task.conversation, task.power === "Pro", now);
    if (seen.kind === "unread") return { state: "stream_unread", facts: seen.facts };
    if (seen.kind === "not_generating") return await afterTurn(task, last, now);
  }
  const stallMs = driven.stallMinutes * 60_000;
  const calls = inFlightCallsForWorkstream(task.workstream!);
  const wedged = calls.filter((call) => call.ageMs > stallMs);
  if (wedged.length > 0) {
    const cancelled = cancelOverlongTerminalCalls(task.workstream!, stallMs, now);
    await noteRun(last.id, "connector_log", {
      step: "a connector call of the workstream ran past the stall limit; the driver cancelled it",
      calls: wedged.map((call) => ({ tool: call.tool, ageMs: call.ageMs })), ...cancelled,
    });
    return { state: "stalled", facts: { wedged: wedged.length, ...cancelled } };
  }
  if (calls.length > 0) return { state: "turn_running", facts: { why: "connector calls in flight", calls: calls.length } };
  let progressAt = Math.max(last.lastCallAt ?? 0, last.firstReplyAt ?? 0, last.sentAt ?? 0);
  const resetDue = driven.resetMinutes !== null && last.drive !== null && now - (last.sentAt ?? now) > driven.resetMinutes * 60_000;
  if (!resetDue && now - progressAt <= stallMs) return { state: "turn_running", facts: { why: "a connector call or a reply within the stall limit", progressAt } };
  if (!resetDue && task.conversation !== null) {
    const facts = await conversationFacts([task.conversation]);
    if (!facts.ok) return { state: "stream_unread", facts: { read: "conversation record", ...facts } };
    const found = facts.value[0];
    if (found === undefined) return { state: "stream_unread", facts: { read: "conversation record", missing: task.conversation } };
    progressAt = Math.max(progressAt, found.updatedAt);
    if (now - progressAt <= stallMs)
      return { state: "turn_running", facts: { why: "ChatGPT's record of the conversation changed within the stall limit", updatedAt: found.updatedAt } };
  }
  if (task.conversation === null) return { state: "turn_running", facts: { why: "the task has no conversation yet" } };
  const evidence: JsonObject = {
    run: last.id, lastCallAt: last.lastCallAt, progressAt, stallMinutes: driven.stallMinutes, resetMinutes: driven.resetMinutes,
  };
  await noteRun(last.id, "app_state", {
    step: resetDue ? "the reset interval of the driven task passed; the driver stops the turn"
      : "the turn made no progress for longer than the stall limit; the driver stops the turn", ...evidence,
  });
  const stopped = await stopTurn(task.conversation, task.id);
  await noteRun(last.id, "browser", { step: "the stop of the turn", outcome: stopped.kind, ...stopped.facts });
  if (stopped.kind === "not_confirmed" || stopped.kind === "browser_not_reachable") return { state: "stopping", facts: stopped.facts };
  return resetDue
    ? drive(task, { kind: "reset", state: null, evidence, text: resetText(task) })
    : drive(task, {
      kind: "rescue", state: "stalled_turn", evidence,
      text: continuationText(task, `The driver stopped the last turn: it made no progress for ${driven.stallMinutes} minutes.`),
    });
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
