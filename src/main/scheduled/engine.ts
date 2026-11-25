/**
 * The run engine of scheduled work. It makes a run for each due occurrence, tries the send,
 * decides an unknown send from ChatGPT's records, and follows a sent run to the end of its
 * turn. specs/001-scheduled-work/plan.md has the state machine.
 */
import { promises as fs } from "node:fs";
import { readDurable, writeDurableNow } from "../durable.js";
import { logWarn } from "../logger.js";
import { endRunWorkstream, reserveRunWorkstream } from "../workstreams.js";
import type { JsonObject } from "./cdp.js";
import { trySend, type TryOutcome } from "./deliver.js";
import {
  conversationsSince, firstUserMessage, messageExists, shutdownReader, streamStatus, turnFactsAfter,
  type Read, type TurnFacts,
} from "./reader.js";
import {
  ANSWER_EXCERPT_CHARS, answerFile, changeRun, countRunCall, createRun, getRun, listRuns, liveRunForWorkstream,
  liveRuns, noteRun, restoreRuns, runMessage, type Run,
} from "./runs.js";
import { TERMINAL_STATUSES, type TurnResult } from "./states.js";
import { getTask, listTasks, nextOccurrence, occurrencesBetween, restoreTasks, windowEnd, type Task } from "./tasks.js";
import { syncTimer, timerState, type TimerState } from "./timer.js";

const CLOCK = "scheduled-clock";
/** How often a sent run asks ChatGPT's server if it still generates: at first, and after two minutes. */
const TRACK_INTERVAL_MS = 10_000;
const TRACK_INTERVAL_LATER_MS = 30_000;
const TRACK_LATER_AFTER_MS = 120_000;
/** A run decides an unknown send only after ChatGPT had this long to list the conversation. */
const RESOLVE_SETTLE_MS = 30_000;
/** Occurrences of one task that one timer signal examines. More than this is a long outage. */
const MAX_OCCURRENCES_PER_SIGNAL = 100;

export type TickResult =
  | { task: string; run: string; status: Run["status"] }
  | { task: string; error: "records_not_writable"; message: string };

let started = false;
let stopping = false;
let lastSignalAt: number | null = null;
/** No tab is opened for a send before this time: ChatGPT published it as the end of a block. */
let sendBlockedUntil = 0;
const driving = new Set<string>();
const tracking = new Set<string>();
const resolving = new Set<string>();

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/**
 * The one boundary of background work. A failure here is a state that the code has no name
 * for: it is logged, and the next timer signal moves the run again.
 */
function background(label: string, work: Promise<unknown>): void {
  work.catch((error: Error) => logWarn(`scheduled work: ${label} failed: ${error.stack ?? error.message}`));
}

function readFacts(read: Read<never> | { ok: false; kind: string }): JsonObject {
  return JSON.parse(JSON.stringify(read)) as JsonObject;
}

/** Ends everything a run holds when it reaches a terminal status. */
async function release(run: Run): Promise<void> {
  const ended = await endRunWorkstream(run.workstream);
  if (ended.ended) {
    if (ended.recording !== null && run.recording === null)
      await noteRun(run.id, "app_state", { recording: ended.recording }, { recording: ended.recording });
  } else {
    logWarn(`scheduled run ${run.id}: its workstream is kept (${ended.why}); the next timer signal tries again`);
  }
}

async function finishWaitingRun(run: Run, why: string): Promise<void> {
  const ended = await changeRun(run.id, "not_sent", "app_state", { why, lastReason: run.reason });
  await release(ended);
}

/** One try for a run that is `scheduled` or `waiting`. */
async function drive(runId: string): Promise<void> {
  if (driving.has(runId) || stopping) return;
  driving.add(runId);
  try {
    let run = getRun(runId);
    if (!run || (run.status !== "scheduled" && run.status !== "waiting")) return;
    const task = getTask(run.task);
    if (!task || !task.enabled || task.revision !== run.revision) {
      await finishWaitingRun(run, !task ? "the task was deleted" : !task.enabled ? "the task was disabled" : "the task was changed");
      return;
    }
    const now = Date.now();
    if (now >= run.windowEndsAt) {
      await finishWaitingRun(run, "the window of the occurrence ended");
      return;
    }
    if (now < sendBlockedUntil) {
      if (run.reason !== "usage_limit")
        await changeRun(run.id, "waiting", "chatgpt_records", { resetsAt: sendBlockedUntil },
          { reason: "usage_limit", reasonFacts: { resetsAt: sendBlockedUntil } });
      return;
    }
    if (task.target === "new_chat" && run.tries === 0)
      await reserveRunWorkstream(run.workstream, `Scheduled task ${task.title} (${run.id}).`, task.workspace);
    const tryStartedAt = Date.now();
    run = await changeRun(run.id, "sending", "app_state", { try: run.tries + 1 },
      { tries: run.tries + 1, controlUsedAt: null, reason: null, reasonFacts: {} });
    const stageTimes: Record<string, number> = {};
    const text = runMessage(task, run);
    let controlUsedAt: number | null = null;
    const outcome: TryOutcome = await trySend({
      target: task.target, conversation: task.conversation, text, textDigest: run.textDigest,
      power: task.power, requiredModel: task.model,
      stage: async (name, facts) => {
        stageTimes[name] = Date.now() - tryStartedAt;
        if (name === "send_control_used") controlUsedAt = Date.now();
        await noteRun(runId, "page_stage", { stage: name, ...facts },
          { stageTimes: { ...stageTimes }, ...(controlUsedAt !== null ? { controlUsedAt } : {}) });
      },
    }).catch((error: Error): TryOutcome => {
      // A failure of a try that has no name. The run keeps the raw text of it (FR-017). After the
      // send control was used, only ChatGPT's records can say if a message was sent.
      logWarn(`scheduled run ${runId}: the try failed: ${error.stack ?? error.message}`);
      return controlUsedAt !== null
        ? { kind: "unresolved", messageId: null, conversation: task.conversation, controlUsedAt, facts: { error: error.message } }
        : { kind: "waiting", reason: "unknown_state", source: "app_state", facts: { error: error.message } };
    });
    switch (outcome.kind) {
      case "sent": {
        const sent = await changeRun(runId, "sent", "send_request", outcome.facts, {
          conversation: outcome.conversation, messageId: outcome.messageId,
          model: outcome.model, effort: outcome.effort, sentAt: outcome.acceptedAt,
        });
        await afterSent(sent);
        return;
      }
      case "waiting":
        if (outcome.reason === "usage_limit" && typeof outcome.facts["resetsAt"] === "number")
          sendBlockedUntil = outcome.facts["resetsAt"];
        await changeRun(runId, "waiting", outcome.source, outcome.facts,
          { reason: outcome.reason, reasonFacts: outcome.facts });
        return;
      case "rejected": {
        const rejected = await changeRun(runId, "rejected", "send_request", outcome.facts,
          { turnResult: "too_long", turnResultCode: outcome.code });
        await release(rejected);
        return;
      }
      case "unresolved":
        await changeRun(runId, "unresolved", "browser", outcome.facts, {
          messageId: outcome.messageId, controlUsedAt: outcome.controlUsedAt,
          ...(outcome.conversation !== null ? { conversation: outcome.conversation } : {}),
        });
        background(`resolve ${runId}`, resolve(runId));
        return;
    }
  } finally {
    driving.delete(runId);
  }
}

/** A run that is `sent` may already have connector calls; then it is `working`. */
async function afterSent(run: Run): Promise<void> {
  if (run.firstCallAt !== null)
    await changeRun(run.id, "working", "connector_log", { firstCallAt: run.firstCallAt });
  background(`track ${run.id}`, track(run.id));
}

/** Decides a run whose send is not known, from ChatGPT's records. */
async function resolve(runId: string): Promise<void> {
  if (resolving.has(runId) || stopping) return;
  resolving.add(runId);
  try {
    const run = getRun(runId);
    if (!run || run.status !== "unresolved" || run.controlUsedAt === null) return;
    const settle = run.controlUsedAt + RESOLVE_SETTLE_MS - Date.now();
    if (settle > 0) await sleep(settle);
    const candidates: string[] = [];
    if (run.conversation !== null && run.target === "same_chat") candidates.push(run.conversation);
    else {
      const made = await conversationsSince(run.controlUsedAt - 10_000);
      if (!made.ok) {
        await noteRun(runId, "chatgpt_records", { step: "list of new conversations not read", read: readFacts(made) });
        return;
      }
      const named = new Set(listRuns().filter((other) => other.id !== runId).map((other) => other.conversation));
      candidates.push(...made.value.map((item) => item.id).filter((id) => !named.has(id)));
    }
    let unread = false;
    for (const candidate of candidates) {
      if (run.messageId !== null) {
        const exists = await messageExists(candidate, run.messageId);
        if (!exists.ok) { unread = true; continue; }
        if (!exists.value) continue;
        const sent = await changeRun(runId, "sent", "chatgpt_records",
          { conversation: candidate, confirmedBy: "message existence" },
          { conversation: candidate, sentAt: run.controlUsedAt });
        await afterSent(sent);
        return;
      }
      const first = await firstUserMessage(candidate);
      if (!first.ok) { unread = true; continue; }
      if (first.value === null || first.value.digest !== run.textDigest) continue;
      const sent = await changeRun(runId, "sent", "chatgpt_records",
        { conversation: candidate, confirmedBy: "digest of the first message" },
        { conversation: candidate, messageId: first.value.id, sentAt: run.controlUsedAt });
      await afterSent(sent);
      return;
    }
    if (unread) {
      await noteRun(runId, "chatgpt_records", { step: "some records were not read; the run stays unresolved", candidates });
      return;
    }
    await changeRun(runId, "waiting", "chatgpt_records",
      { step: "ChatGPT has no record of the message", candidates: candidates.length },
      { reason: "no_send_request", reasonFacts: { candidates: candidates.length }, controlUsedAt: null, messageId: null });
  } finally {
    resolving.delete(runId);
  }
}

function turnResult(facts: TurnFacts): { result: TurnResult; code: string | null } | null {
  if (facts.errorCode !== null) return { result: "error", code: facts.errorCode };
  const last = facts.last;
  if (last === null || last.role !== "assistant") return null;
  if (last.finishType === "stop") return { result: "completed", code: null };
  if (last.finishType === "interrupted" || last.finishType === "max_tokens")
    return { result: "stopped_early", code: last.finishType };
  if (last.endTurn === true) return { result: "completed", code: null };
  if (last.finishType !== null) return { result: "unknown_result", code: last.finishType };
  return null;
}

/** Follows a sent run until ChatGPT's server shows the end of its turn. */
async function track(runId: string): Promise<void> {
  if (tracking.has(runId) || stopping) return;
  tracking.add(runId);
  try {
    let stalledAt: number | null = null;
    for (;;) {
      const sentAt = getRun(runId)?.sentAt ?? Date.now();
      await sleep(Date.now() - sentAt < TRACK_LATER_AFTER_MS ? TRACK_INTERVAL_MS : TRACK_INTERVAL_LATER_MS);
      if (stopping) return;
      const run = getRun(runId);
      if (!run || (run.status !== "sent" && run.status !== "working")) return;
      if (run.conversation === null || run.messageId === null) return;
      const status = await streamStatus(run.conversation);
      if (!status.ok || status.value === "IS_STREAMING") { stalledAt = null; continue; }
      const read = await turnFactsAfter(run.conversation, run.messageId);
      if (!read.ok) {
        if (read.kind === "rate_limited") await sleep(Math.max(0, read.retryAt - Date.now()));
        continue;
      }
      if (read.value === null) continue;
      const facts = read.value;
      let ended = turnResult(facts);
      if (ended === null) {
        // The server does not generate, and its record has no end of the turn. Two reads with
        // the same record, one interval apart, are the server's statement that the turn stopped.
        if (stalledAt === facts.updatedAt) ended = { result: "stopped_early", code: "no_end_of_turn" };
        else { stalledAt = facts.updatedAt; continue; }
      }
      // A full disk reports itself only by a rejection; then the run keeps its answer excerpt.
      await fs.writeFile(answerFile(runId), facts.finalAnswer, { mode: 0o600 });
      const finished = await changeRun(runId, "finished", "chatgpt_records", {
        last: facts.last, messages: facts.messages, model: facts.model, effort: facts.effort,
        errorCode: facts.errorCode, answerChars: facts.finalAnswer.length,
      }, {
        // The record's last change is the end of the turn. The last message's own time is its start.
        finishedAt: facts.updatedAt, turnResult: ended.result, turnResultCode: ended.code,
        finalAnswerExcerpt: facts.finalAnswer.slice(0, ANSWER_EXCERPT_CHARS),
        ...(facts.model !== null ? { model: facts.model } : {}),
        ...(facts.effort !== null ? { effort: facts.effort } : {}),
      });
      await release(finished);
      return;
    }
  } finally {
    tracking.delete(runId);
  }
}

async function makeRun(
  task: Task, scheduledAt: number, immediate: boolean, now: number,
): Promise<TickResult> {
  const ends = windowEnd(task.schedule, scheduledAt);
  const late = now >= ends;
  const created = await createRun(task, scheduledAt, immediate, ends, late
    ? { status: "missed", source: "timer", facts: { why: "the app did not run in the window of this occurrence", noticedAt: now } }
    : { status: "scheduled", source: "timer", facts: { noticedAt: now } });
  if (!created.ok) return { task: task.id, error: "records_not_writable", message: created.message };
  if (created.created && created.run.status === "scheduled") background(`drive ${created.run.id}`, drive(created.run.id));
  return { task: task.id, run: created.run.id, status: created.run.status };
}

/**
 * One signal of the system timer. It makes a run for each occurrence since the last signal,
 * and moves each live run one step.
 */
export async function scheduledTick(scheduledAt: number, now = Date.now()): Promise<TickResult[]> {
  if (!started) throw new Error("Scheduled work has not started.");
  const minute = Math.floor(scheduledAt / 60_000) * 60_000;
  const since = lastSignalAt ?? minute - 60_000;
  const results: TickResult[] = [];
  for (const task of listTasks()) {
    if (!task.enabled) continue;
    // A task that was made or changed after an occurrence does not run that occurrence.
    const from = Math.max(since, task.updatedAt - 1);
    for (const occurrence of occurrencesBetween(task.schedule, from, minute, MAX_OCCURRENCES_PER_SIGNAL))
      results.push(await makeRun(task, occurrence, false, now));
  }
  if (minute > (lastSignalAt ?? 0)) {
    lastSignalAt = minute;
    await writeDurableNow(CLOCK, { version: 1, lastSignalAt: minute });
  }
  await step();
  return results;
}

/** Moves each live run one step. */
async function step(): Promise<void> {
  for (const run of liveRuns()) {
    if (run.status === "waiting" || run.status === "scheduled") background(`drive ${run.id}`, drive(run.id));
    else if (run.status === "unresolved") background(`resolve ${run.id}`, resolve(run.id));
    else if (run.status === "sent" || run.status === "working") background(`track ${run.id}`, track(run.id));
  }
  // A workstream that could not end with its run (a call was still in flight) ends now.
  for (const run of listRuns())
    if (TERMINAL_STATUSES.has(run.status) && run.recording === null && run.sentAt !== null &&
        Date.now() - run.updatedAt < 60 * 60_000)
      await release(run);
}

export type RunNow =
  | { ok: true; run: Run }
  | { ok: false; code: "TASK_NOT_FOUND" | "records_not_writable"; message: string };

/** Starts one run of a task now. */
export async function runNow(taskId: string, now = Date.now()): Promise<RunNow> {
  const task = getTask(taskId);
  if (!task) return { ok: false, code: "TASK_NOT_FOUND", message: `No task has the id ${taskId}.` };
  const created = await createRun(task, now, true, nextOccurrence(task.schedule, now),
    { status: "scheduled", source: "app_state", facts: { why: "an immediate run was asked for" } });
  if (!created.ok) return { ok: false, code: "records_not_writable", message: created.message };
  background(`drive ${created.run.id}`, drive(created.run.id));
  return { ok: true, run: created.run };
}

/** The connector log: a call claimed the workstream of a run. */
export function noteWorkstreamClaim(workstream: string, at = Date.now()): void {
  const run = liveRunForWorkstream(workstream);
  if (!run) return;
  background(`claim of ${run.id}`, (async () => {
    if (run.status === "sent")
      await changeRun(run.id, "working", "connector_log", { firstCallAt: at }, { firstCallAt: at });
    else if (run.firstCallAt === null)
      await noteRun(run.id, "connector_log", { step: "the workstream of the run was claimed", at }, { firstCallAt: at });
  })());
}

/** The connector log: a call under the workstream of a run completed. */
export function noteWorkstreamCall(workstream: string, at = Date.now()): void {
  const run = liveRunForWorkstream(workstream);
  if (run) background(`call count of ${run.id}`, countRunCall(run.id, at));
}

/** Call after a task was made, changed, enabled, disabled or deleted. */
export async function tasksChanged(): Promise<TimerState> {
  const timer = await syncTimer(listTasks().some((task) => task.enabled));
  if (timer.error !== null) logWarn(`scheduled work: the system timer entry is not installed: ${timer.error}`);
  return timer;
}

/** The timer source as the report shows it. */
export function timerStatus(now = Date.now()): { installed: boolean; error: string | null; lastSignalAt: number | null; stopped: boolean } {
  const timer = timerState();
  return {
    installed: timer.installed, error: timer.error, lastSignalAt,
    // The system timer signals each minute. No signal for three minutes means that it stopped.
    stopped: timer.installed && lastSignalAt !== null && now - lastSignalAt > 180_000,
  };
}

export async function startScheduled(): Promise<void> {
  if (started) return;
  await restoreTasks();
  await restoreRuns();
  const clock = await readDurable<{ version: 1; lastSignalAt: number }>(CLOCK);
  lastSignalAt = clock?.lastSignalAt ?? null;
  stopping = false;
  started = true;
  await tasksChanged();
  // A run that was in `sending` when the app stopped: the try ended with the app.
  for (const run of liveRuns()) {
    if (run.status !== "sending") continue;
    if (run.controlUsedAt !== null)
      await changeRun(run.id, "unresolved", "app_state", { why: "the app stopped after the send control was used" });
    else
      await changeRun(run.id, "waiting", "app_state", { why: "the app stopped before the send control was used" },
        { reason: "app_restarted", reasonFacts: {} });
  }
  await step();
}

export async function stopScheduled(): Promise<void> {
  stopping = true;
  started = false;
  await shutdownReader();
}

export function scheduledStarted(): boolean {
  return started;
}
