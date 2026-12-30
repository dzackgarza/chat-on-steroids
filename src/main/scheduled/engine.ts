import { promises as fs } from "node:fs";
import path from "node:path";
import { getConfig } from "../config.js";
import { beginIsolationTransition, createIsolationRecord, IsolationError, isolatedRoot, materializeIsolation, probeBwrap, transitionIsolation, type IsolatedWorkspaceRecord } from "../isolation.js";
import { holdSendsUntil, sendBlockedUntil } from "../chatgpt-limits.js";
import { readDurable, writeDurableNow } from "../durable.js";
import { logInfo, logWarn } from "../logger.js";
import type { ChatGPTRequestPriority } from "../chatgpt-request-pacer.js";
import { carryOverText } from "../driven/messages.js";
import { inheritedExecutionRecord } from "../workstream-inheritance.js";
import { runningToolCallsForWorkstream } from "../mcp/call-context.js";
import { bindWorkstreamChat, bindWorkstreamReplacement, completeWorkstreamReplacementReceipt, currentWorkstreamAction, endRunWorkstream, noteWorkstreamRecoveryDelivered, prepareTemporaryRunRecovery, recordWorkstreamCommand, reserveRunWorkstream, reapOrphanedIsolatedWorkspaces, restoreWorkstreams, updateWorkstreamIsolation, workstreamIsolation, workstreamStatus } from "../workstreams.js";
import { CdpConnection, closeTarget, type JsonObject } from "./cdp.js";
import { messageDigest } from "./composer.js";
import { hasKeptPage, trySend, type TryOutcome } from "./deliver.js";
import {
  conversationFacts, conversationsSince, firstUserMessage, historyReadsBlockedUntil, holdHistoryReads, messageExists,
  removeLeftoverKeys, shutdownReader, streamStatus, turnFactsOf, type Read, type TurnFacts,
} from "./reader.js";
import {
  ANSWER_EXCERPT_CHARS, acceptanceUnknown, answerFile, changeRun, countRunCall, createRun, getRun, listRuns, liveRunsForWorkstream,
  liveRuns, noteIsolationTransition, noteRun, noteTurnMessages, pruneTerminalRuns, readEvidence, restoreRuns, runMessage, type Drive, type Run,
} from "./runs.js";
import { TERMINAL_STATUSES, type EvidenceSource, type TurnResult, type WaitReason } from "./states.js";
import {
  deleteTask, getTask, listTasks, moveTask, nextOccurrence, occurrencesBetween, restoreTasks, sameChatWorkstreams,
  setTask, windowEnd, type Task,
} from "./tasks.js";
import { syncTimer, timerState, type TimerState } from "./timer.js";

const CLOCK = "scheduled-clock";
const TRACK_INTERVAL_MS = 10_000;
const TRACK_INTERVAL_LATER_MS = 30_000;
const TRACK_LATER_AFTER_MS = 120_000;
const RESOLVE_SETTLE_MS = 30_000;
const MAX_OCCURRENCES_PER_SIGNAL = 100;
const IMMEDIATE_WINDOW_MS = 24 * 3_600_000;

export type TickResult =
  | { task: string; run: string; status: Run["status"] }
  | { task: string; error: "records_not_writable"; message: string };

let started = false;
let stopping = false;
let lastSignalAt: number | null = null;
const driving = new Set<string>();
const tracking = new Set<string>();
const trackerNotes = new Map<string, { at: number; note: string }>();

export function trackerNote(runId: string): { at: number; note: string } | null {
  return trackerNotes.get(runId) ?? null;
}
const resolving = new Set<string>();
const statusReads = new Set<string>();
const releasing = new Map<string, Promise<void>>();

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

function background(label: string, work: Promise<unknown>): void {
  work.catch((error: Error) => logWarn(`scheduled work: ${label} failed: ${error.stack ?? error.message}`));
}

function readFacts(read: Read<never> | { ok: false; kind: string }): JsonObject {
  return JSON.parse(JSON.stringify(read)) as JsonObject;
}

const ownsWorkstream = (run: Run): boolean => run.target === "new_chat" && run.handOver === null && run.drive === null;

async function prepareRunIsolation(run: Run, task: Task): Promise<{ ok: true; record: IsolatedWorkspaceRecord } | { ok: false; code: string }> {
  const spec = task.isolation!;
  const enforcement = getConfig().requirePreProvisionedWorkstreams ? "strict" : "cooperative";
  const rootPath = path.join(isolatedRoot(), run.id);
  const refuse = async (code: string, cause: "materialization" | "bwrap_probe", message?: string): Promise<{ ok: false; code: string }> => {
    try {
      const failedRecord = createIsolationRecord(spec, rootPath, enforcement);
      const facts: Record<string, unknown> = { code };
      if (message !== undefined) facts["message"] = message;
      const failed = transitionIsolation(failedRecord, { workstream: run.workstream, run: run.id }, "failed", cause, facts);
      await noteIsolationTransition(run.id, failed.transition, { isolation: failed.record });
    } catch (error) {
      logWarn(`scheduled run ${run.id}: could not record isolation failure ${code}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: false, code };
  };
  if (!getConfig().requirePreProvisionedWorkstreams && !spec.allowCooperativeMode)
    return refuse("strict_admission_required", "materialization", "requirePreProvisionedWorkstreams is disabled; set isolation.allowCooperativeMode: true to run cooperatively.");
  try {
    await probeBwrap();
  } catch (error) {
    return refuse(
      error instanceof IsolationError ? error.code : "isolation_unavailable",
      "bwrap_probe",
      error instanceof Error ? error.message : String(error),
    );
  }
  let materialized;
  try {
    materialized = await materializeIsolation(spec, run.id, getConfig().roots, enforcement);
  } catch (error) {
    return refuse(
      error instanceof IsolationError ? error.code : "isolation_unavailable",
      "materialization",
      error instanceof Error ? error.message : String(error),
    );
  }
  const begin = beginIsolationTransition(materialized.record, { workstream: run.workstream, run: run.id }, "materialization", { copy: spec.copy.length, roBinds: spec.roBinds.length });
  await updateWorkstreamIsolation(run.workstream, materialized.record);
  await noteIsolationTransition(run.id, begin, { isolation: materialized.record });
  const active = transitionIsolation(materialized.record, { workstream: run.workstream, run: run.id }, "active", "materialization", { copy: spec.copy.length, roBinds: spec.roBinds.length });
  await updateWorkstreamIsolation(run.workstream, active.record);
  await noteIsolationTransition(run.id, active.transition, { isolation: active.record });
  return { ok: true, record: active.record };
}

async function release(run: Run): Promise<void> {
  if (ownsWorkstream(run)) await releaseWorkstream(run);
  const task = getTask(run.task);
  if (task && task.onceAt !== null && run.handOver === null && !run.immediate) {
    await deleteTask(task.id);
    await tasksChanged();
  }
}

async function endUnsent(run: Run, why: string): Promise<void> {
  const ended = await changeRun(run.id, "not_sent", "app_state", { why, lastReason: run.reason },
    { reasonFacts: { ...run.reasonFacts, why } });
  await release(ended);
}

const temporaryLive = (run: Run): boolean => run.temporary && ["unresolved", "sent", "working"].includes(run.status);

async function noteObservationLost(run: Run, source: EvidenceSource, facts: JsonObject): Promise<void> {
  await noteRun(run.id, source, { ...facts, stage: "observation_lost" },
    { reasonFacts: { ...run.reasonFacts, observationLost: true }, workstreamHeld: true });
}

async function keepAcceptanceUnknown(run: Run, source: EvidenceSource, facts: JsonObject, patch: Partial<Run> = {}): Promise<void> {
  const unresolved = await changeRun(run.id, "unresolved", source, { ...facts, acceptance: "unknown" },
    { ...patch, reasonFacts: { ...facts, acceptance: "unknown" }, workstreamHeld: true });
  const claimedAt = unresolved.recovery === null ? unresolved.firstCallAt
    : unresolved.lastCallAt !== null && unresolved.controlUsedAt !== null && unresolved.lastCallAt >= unresolved.controlUsedAt
      ? unresolved.lastCallAt : null;
  if (claimedAt !== null) await acceptByClaim(unresolved, claimedAt);
}

async function acceptByClaim(run: Run, at: number): Promise<void> {
  const firstCallAt = run.firstCallAt ?? at;
  await changeRun(run.id, "working", "connector_log", { firstCallAt, acceptedBy: "connector claim" },
    { firstCallAt, sentAt: at, turnResult: null, turnResultCode: null, reasonFacts: { observationLost: true } });
}

async function stopRecovery(run: Run, why: string, failure: Partial<Run> = {}): Promise<void> {
  await changeRun(run.id, "unresolved", "app_state", { why, recoveryStopped: true },
    { ...failure, reason: null, reasonFacts: { why, recoveryStopped: true }, workstreamHeld: true });
}

function taskChange(run: Run): string | null {
  const task = getTask(run.task);
  return !task ? "the task was deleted" : !task.enabled ? "the task was disabled"
    : task.revision !== run.revision ? "the task was changed" : null;
}

interface TurnRecord {
  failure: { result: TurnResult; code: string; parent: string | undefined } | null;
  terminal: boolean;
}

async function recordedTurn(run: Run): Promise<TurnRecord> {
  if (run.sentAt === null || run.conversation === null || run.messageId === null) return { failure: null, terminal: false };
  const stages = (await readEvidence(run.id)).map((row) => row["facts"] as JsonObject)
    .filter((facts) => facts["conversation"] === run.conversation && facts["messageId"] === run.messageId);
  const failed = stages.findLast((facts) => facts["stage"] === "stream_early_end" || facts["stage"] === "conversation_exhausted");
  const failure = failed === undefined ? null : {
    result: failed["stage"] === "conversation_exhausted" ? "too_long" as const : "stopped_early" as const,
    code: String(failed["code"]),
    parent: typeof failed["parent"] === "string" ? failed["parent"] : undefined,
  };
  return { failure, terminal: stages.some((facts) => facts["stage"] === "stream_terminal_observed") };
}

async function finishWithoutAnswer(run: Run, turn: TurnRecord, source: EvidenceSource, facts: JsonObject,
  endedBy: "done" | "stop" | null): Promise<Run> {
  const result = turn.failure !== null ? { turnResult: turn.failure.result, turnResultCode: turn.failure.code }
    : run.turnResult !== null ? { turnResult: run.turnResult, turnResultCode: run.turnResultCode }
    : { turnResult: "unknown_result" as const,
        turnResultCode: endedBy === "stop" && !turn.terminal ? "authorized_stop" : "temporary_result_unavailable" };
  const ended = await changeRun(run.id, "finished", source, { ...facts, ...result },
    { ...result, finishedAt: Date.now(), reasonFacts: { ...run.reasonFacts, ...(endedBy === null ? {} : { endedBy }) }, workstreamHeld: true });
  await release(ended);
  return getRun(run.id) ?? ended;
}

async function startHandOver(task: Task, code: string, now = Date.now()): Promise<void> {
  if (task.conversation === null) return;
  const carry = task.driven === null ? null
    : { kind: "carry_over" as const, state: null, evidence: { code, from: task.conversation }, text: await carryOverText(task) };
  const created = await createRun(task, now, true, now + IMMEDIATE_WINDOW_MS,
    { status: "scheduled", source: "chatgpt_records", facts: { why: "the conversation takes no more messages", code, from: task.conversation } },
    { from: task.conversation, code }, carry);
  if (!created.ok) {
    logWarn(`scheduled task ${task.id}: the hand-over run could not be recorded: ${created.message}`);
    return;
  }
  await moveTask(task.id, { handOverRun: created.run.id });
  background(`drive ${created.run.id}`, drive(created.run.id));
}

interface Hold {
  reason: WaitReason;
  source: EvidenceSource;
  facts: JsonObject;
}

const freshnessMs = (pro: boolean): number => (pro ? 20 : 10) * 60_000;
const LOST_TURN_MARGIN_MS = 5 * 60_000;

type Stream =
  | { generating: true; facts: JsonObject }
  | { generating: false; facts: JsonObject };

type ReadFailure = Exclude<Read<never>, { ok: true }>;

async function streamState(conversation: string, priority: ChatGPTRequestPriority = "foreground"): Promise<Stream | { error: ReadFailure }> {
  const status = await streamStatus(conversation, priority);
  if (!status.ok) return { error: status };
  if (status.value !== "IS_STREAMING") return { generating: false, facts: { streamStatus: status.value } };
  const read = await conversationFacts([conversation], priority);
  const found = read.ok ? read.value[0] : undefined;
  const facts: JsonObject = { streamStatus: status.value, updatedAt: found?.updatedAt ?? null, asyncStatus: found?.asyncStatus ?? null };
  return { generating: true, facts };
}

const lostTurns = new Set<string>();
const sendsWaitingForReads = new Map<string, NodeJS.Timeout>();

function afterTry(runId: string): void {
  const run = getRun(runId);
  const retryAt = run?.reason === "usage_limit" ? run.reasonFacts["resetsAt"] : run?.reasonFacts["retryAt"];
  clearTimeout(sendsWaitingForReads.get(runId));
  if (!run || run.status !== "waiting" || !["history_rate_limited", "usage_limit"].includes(run.reason ?? "") || typeof retryAt !== "number") {
    sendsWaitingForReads.delete(runId);
    return;
  }
  const timer = setTimeout(() => background(`drive ${runId}`, drive(runId)), Math.min(2_147_483_647, Math.max(1_000, retryAt - Date.now() + 1_000)));
  timer.unref?.();
  sendsWaitingForReads.set(runId, timer);
}

async function sameChatHold(task: Task, run: Run): Promise<Hold | null> {
  lostTurns.delete(run.id);
  if (task.handOverRun !== null && task.handOverRun !== run.id) {
    const handOver = getRun(task.handOverRun);
    if (handOver && !TERMINAL_STATUSES.has(handOver.status))
      return { reason: "hand_over_in_progress", source: "app_state", facts: { run: handOver.id, status: handOver.status } };
    await startHandOver(task, handOver?.handOver?.code ?? "conversation_too_large");
    return { reason: "hand_over_in_progress", source: "app_state", facts: { previous: task.handOverRun } };
  }
  if (run.target !== "same_chat" || task.conversation === null) return null;
  if (Date.now() < historyReadsBlockedUntil() && !(task.driven !== null && hasKeptPage(task.id, task.conversation)))
    return { reason: "history_rate_limited", source: "chatgpt_records", facts: { retryAt: historyReadsBlockedUntil() } };
  const stream = await streamState(task.conversation);
  if ("error" in stream)
    return {
      reason: stream.error.kind === "browser_not_reachable" ? "browser_not_reachable" : "unknown_state",
      source: stream.error.kind === "browser_not_reachable" ? "browser" : "chatgpt_records",
      facts: { step: "the stream status of the conversation was not read", read: readFacts(stream.error) },
    };
  if (stream.generating) return { reason: "chat_generating", source: "chatgpt_records", facts: stream.facts };
  if (stream.facts["streamStatus"] === "IS_STREAMING") {
    lostTurns.add(run.id);
    await noteRun(run.id, "chatgpt_records", stream.facts);
  }
  return null;
}

async function drive(runId: string): Promise<void> {
  if (driving.has(runId) || stopping) return;
  driving.add(runId);
  try {
    let run = getRun(runId);
    if (!run || (run.status !== "scheduled" && run.status !== "waiting")) return;
    const task = getTask(run.task);
    const why = taskChange(run);
    if (!task || why !== null) {
      if (run.recovery !== null) await stopRecovery(run, why ?? "the task was deleted");
      else await endUnsent(run, why ?? "the task was deleted");
      return;
    }
    const action = run.drive?.evidence?.["actionId"];
    const workstream = run.workstream;
    const completion = workstreamStatus().find(row => row.id === workstream)?.lastCompletion;
    if (run.drive !== null && completion && completion.at >= task.updatedAt) {
      await endUnsent(run, "the worker completed the assignment and released its claim");
      return;
    }
    if (typeof action === "string") {
      const row = currentWorkstreamAction(run.workstream, action);
      if (!row || row.commandId !== run.id) {
        await endUnsent(run, "the workstream delivery authorization is no longer current");
        return;
      }
    }
    const now = Date.now();
    if (run.recovery === null && now >= run.windowEndsAt) {
      await endUnsent(run, "the window of the occurrence ended");
      return;
    }
    const resetsAt = sendBlockedUntil(now);
    if (now < resetsAt) {
      if (run.reason !== "usage_limit" || run.reasonFacts["resetsAt"] !== resetsAt)
        await changeRun(run.id, "waiting", "chatgpt_records", { resetsAt },
          { reason: "usage_limit", reasonFacts: { resetsAt } });
      return;
    }
    const hold = await sameChatHold(task, run);
    if (hold !== null) {
      await changeRun(run.id, "waiting", hold.source, hold.facts, { reason: hold.reason, reasonFacts: hold.facts });
      return;
    }
    if (ownsWorkstream(run) && run.tries === 0)
      await reserveRunWorkstream(run.workstream, `Scheduled task ${task.title} (${run.id}).`, task.workspace);
    if (task.isolation) {
      let existing = workstreamIsolation(run.workstream);
      if (!existing || existing.state === "failed") {
        const runWorkstream = run.workstream;
        const runId = run.id;
        if (!workstreamStatus().some((row) => row.id === runWorkstream)) {
          await reserveRunWorkstream(runWorkstream, `Scheduled task ${task.title} (${runId}).`, task.workspace);
        }
        const prepared = await prepareRunIsolation(run, task);
        if (!prepared.ok) {
          const current = getRun(runId) ?? run;
          const ended = await changeRun(run.id, "not_sent", "app_state",
            { why: `isolated launch refused: ${prepared.code}`, code: prepared.code },
            { reasonFacts: { ...current.reasonFacts, code: prepared.code } });
          await release(ended);
          return;
        }
        existing = prepared.record;
      }
    }
    let text = runMessage(task, run);
    if (run.recovery !== null) {
      const recoveryWorkstream = run.workstream;
      const row = workstreamStatus().find(candidate => candidate.id === recoveryWorkstream);
      const sameConversation = run.recovery.parent !== undefined;
      if (!row || row.claimReleased || !row.autoAdvance || runningToolCallsForWorkstream(row.id) > 0 ||
          (sameConversation ? row.conversationId !== run.recovery.conversation ||
            !["active", "recovering"].includes(row.phase) : row.phase !== "opening" ||
            row.error !== "temporary_observation_recovery" ||
            !row.retiredConversations.includes(run.recovery.conversation))) {
        const retained = "The recovery authorization is no longer current";
        await changeRun(run.id, "unresolved", "app_state", { why: retained }, { reasonFacts: { why: retained }, workstreamHeld: true });
        return;
      }
      const inherited = await inheritedExecutionRecord(row.id, row.sessionId);
      text += `\n\nRecovery of the original one-shot ${run.id}. The previous response ended before delivery was complete. This is the same assignment, not a new task. Reconcile the prior execution and continue only genuinely unfinished work. Do not repeat completed effects or assume they failed merely because the answer was lost. If the work was already done, return its actual full result.\n\n${inherited}`;
    }
    const tryStartedAt = Date.now();
    const conversation = run.recovery?.parent !== undefined ? run.recovery.conversation :
      run.target === "same_chat" ? task.conversation : null;
    run = await changeRun(run.id, "sending", "app_state", { try: run.tries + 1,
      ...(run.recovery !== null ? { recoveryMessageDigest: messageDigest(text), recoveryMessageLength: text.length } : {}) },
      { tries: run.tries + 1, controlUsedAt: null, reason: null, reasonFacts: {}, conversation,
        ...(run.recovery !== null ? { sentAt: null, messageId: null } : {}) });
    const stageTimes: Record<string, number> = {};
    let controlUsedAt: number | null = null;
    const outcome: TryOutcome = await trySend({
      target: run.target, conversation, text, temporary: run.temporary, temporaryParent: run.recovery?.parent,
      power: task.power, requiredModel: task.model, stopBeforeText: false,
      keepPage: task.driven !== null ? task.id : null,
      lostTurnMs: lostTurns.has(runId) ? freshnessMs(task.power === "Pro") + LOST_TURN_MARGIN_MS : null,
      accepted: async (sent) => {
        await afterSent(await changeRun(runId, "sent", "send_request", sent.facts, {
          conversation: sent.conversation, messageId: sent.messageId, model: sent.model, effort: sent.effort,
          sentAt: sent.acceptedAt, turnResult: null, turnResultCode: null, lastStreamStatus: null,
        }));
      },
      temporaryFinished: async (reply) => {
        const current = getRun(runId);
        if (!current || !current.temporary || !["sent", "working"].includes(current.status) ||
            current.conversation === null || current.messageId === null || reply.finalMessage === null)
          throw new Error("Temporary Chat completion lacks an accepted run and final message");
        const result = { conversation: current.conversation, messageId: current.messageId,
          finalMessage: reply.finalMessage, finalText: reply.finalText, events: reply.events };
        for (;;) {
          try {
            await fs.writeFile(answerFile(runId) + ".pending.tmp", JSON.stringify(result), { mode: 0o600 });
            await fs.rename(answerFile(runId) + ".pending.tmp", answerFile(runId) + ".pending");
            break;
          } catch (error) {
            await noteRun(runId, "app_state", { stage: "result_persistence_waiting", error: error instanceof Error ? error.message : String(error) }).catch(() => {});
            if (stopping) throw error;
            await sleep(5_000);
          }
        }
        for (;;) {
          try {
            await publishTemporaryAnswer(runId);
            return;
          } catch (error) {
            if (getRun(runId)?.status === "finished") return;
            await noteRun(runId, "app_state", { stage: "result_persistence_waiting", error: error instanceof Error ? error.message : String(error) }).catch(() => {});
            if (stopping) throw error;
            await sleep(5_000);
          }
        }
      },
      stage: async (name, facts) => {
        stageTimes[name] = Date.now() - tryStartedAt;
        if (name === "send_control_used" || name === "request_dispatch_started") controlUsedAt = Date.now();
        await noteRun(runId, "page_stage", { stage: name, ...facts },
          { stageTimes: { ...stageTimes }, ...(controlUsedAt !== null ? { controlUsedAt } : {}),
            ...(name === "temporary_request_verified" && typeof facts["messageId"] === "string" ? { messageId: facts["messageId"] } : {}) });
      },
    }).catch((error: Error): TryOutcome => {
      logWarn(`scheduled run ${runId}: the try failed: ${error.stack ?? error.message}`);
      return controlUsedAt !== null
        ? { kind: "unresolved", messageId: null, conversation, controlUsedAt, facts: { error: error.message } }
        : { kind: "waiting", reason: "unknown_state", source: "app_state", facts: { error: error.message } };
    });
    switch (outcome.kind) {
      case "temporary_finished":
        return;
      case "sent": {
        const reply = outcome.reply;
        if (reply.firstAt !== null)
          await noteRun(runId, "send_request",
            { step: "the first reply of the model, read from the answer to the send request", chars: reply.firstText.length,
              complete: reply.firstComplete },
            { firstReply: reply.firstText.slice(0, ANSWER_EXCERPT_CHARS), firstReplyAt: reply.firstAt });
        return;
      }
      case "waiting":
        if (outcome.reason === "usage_limit" && typeof outcome.facts["resetsAt"] === "number")
          holdSendsUntil(outcome.facts["resetsAt"]);
        if (outcome.reason === "history_rate_limited" && typeof outcome.facts["retryAt"] === "number")
          holdHistoryReads(outcome.facts["retryAt"]);
        await changeRun(runId, "waiting", outcome.source, outcome.facts,
          { reason: outcome.reason, reasonFacts: outcome.facts });
        return;
      case "rejected": {
        if (run.recovery !== null) {
          const facts = { ...outcome.facts, why: "Replacement was rejected before recovery completed" };
          await changeRun(runId, "unresolved", "send_request", facts, { reasonFacts: facts, workstreamHeld: true });
          return;
        }
        const rejected = await changeRun(runId, "rejected", "send_request", outcome.facts,
          { turnResult: "too_long", turnResultCode: outcome.code });
        await release(rejected);
        if (run.target === "same_chat" && task.driven === null) await startHandOver(task, outcome.code);
        return;
      }
      case "ready":
        throw new Error(`Run ${runId}: a try that sends ended before the text.`);
      case "unresolved":
        if (getRun(runId)?.status === "finished") return;
        const patch = {
          messageId: outcome.messageId ?? getRun(runId)?.messageId ?? null, controlUsedAt: outcome.controlUsedAt,
          ...(outcome.conversation !== null ? { conversation: outcome.conversation } : {}),
        };
        if (run.temporary) {
          const current = getRun(runId) ?? run;
          const source = outcome.facts["transport"] === "direct" ? "send_request" : "browser";
          if (current.status === "sending") await keepAcceptanceUnknown(current, source, outcome.facts, patch);
          else await noteObservationLost(current, source, outcome.facts);
          return;
        }
        await changeRun(runId, "unresolved", "browser", outcome.facts, patch);
        background(`resolve ${runId}`, resolve(runId));
        return;
    }
  } finally {
    driving.delete(runId);
    afterTry(runId);
    const left = getRun(runId);
    if (left !== null && temporaryLive(left)) background(`resolve ${runId}`, resolve(runId));
  }
}

export type DriveOrder = Omit<Drive, "evidence"> & { evidence: JsonObject };

export async function startDrive(task: Task, order: DriveOrder, now = Date.now()): Promise<RunNow> {
  if (task.driven === null) return { ok: false, code: "TASK_NOT_FOUND", message: "Not a driven task." };
  const row = workstreamStatus().find(candidate => candidate.id === task.workstream);
  if (row?.claimReleased || (row?.lastCompletion && row.lastCompletion.at >= task.updatedAt))
    return { ok: false, code: "records_not_writable", message: "The assignment was completed; a new explicit activation is required." };
  const actionId = order.evidence["actionId"];
  const boundaryAt = order.evidence["boundaryAt"];
  if (typeof actionId === "string" &&
      (!task.workstream || !currentWorkstreamAction(task.workstream, actionId)))
    return { ok: false, code: "records_not_writable", message: "The workstream action is no longer current." };
  const scheduledAt = typeof boundaryAt === "number" ? boundaryAt : now;
  const created = await createRun(task, scheduledAt, true, now + IMMEDIATE_WINDOW_MS,
    { status: "scheduled", source: "app_state", facts: { why: "application-owned workstream action", ...order.evidence } },
    null, order);
  if (!created.ok) return { ok: false, code: "records_not_writable", message: created.message };
  if (typeof actionId === "string" &&
      !await recordWorkstreamCommand(task.workstream!, actionId, created.run.id))
    return { ok: false, code: "records_not_writable", message: "The workstream action was superseded before delivery." };
  if (created.run.status === "scheduled" || created.run.status === "waiting")
    background("drive " + created.run.id, drive(created.run.id));
  return { ok: true, run: created.run };
}

async function afterSent(run: Run): Promise<void> {
  const owner = getTask(run.task);
  if (run.drive !== null && run.handOver === null && run.conversation !== null && owner !== null && owner.conversation !== run.conversation) {
    await moveTask(run.task, { conversation: run.conversation, handOverRun: null });
    await noteRun(run.id, "app_state", { step: "the driven task has its conversation", to: run.conversation });
  }
  if (run.drive !== null && run.conversation !== null && owner?.workstream) {
    const action = run.drive.evidence["actionId"];
    if (typeof action !== "string") await bindWorkstreamChat(owner.workstream, run.conversation);
    else if (run.drive.kind === "carry_over") {
      await bindWorkstreamReplacement(run.id, run.conversation);
      await completeWorkstreamReplacementReceipt(run.id, run.conversation);
    } else {
      await noteWorkstreamRecoveryDelivered(owner.workstream, action, run.id, run.sentAt ?? Date.now());
    }
  }
  if (run.handOver !== null && run.conversation !== null) {
    await moveTask(run.task, { conversation: run.conversation, handOverRun: null });
    await noteRun(run.id, "app_state", { step: "the task moved to the new conversation", to: run.conversation },
      { handOver: { ...run.handOver, to: run.conversation } });
  }
  if (run.firstCallAt !== null)
    await changeRun(run.id, "working", "connector_log", { firstCallAt: run.firstCallAt });
  if (run.temporary && run.conversation !== null) await bindWorkstreamChat(run.workstream, run.conversation);
  else background(`track ${run.id}`, track(run.id));
}

async function publishTemporaryAnswer(runId: string): Promise<boolean> {
  const run = getRun(runId);
  if (!run || !run.temporary || !["sent", "working", "unresolved"].includes(run.status)) return false;
  let result: { conversation: string; messageId: string; finalMessage: string; finalText: string; events: number };
  try {
    result = JSON.parse(await fs.readFile(answerFile(runId) + ".pending", "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (result.conversation !== run.conversation || result.messageId !== run.messageId ||
      typeof result.finalMessage !== "string" || typeof result.finalText !== "string" ||
      !Number.isSafeInteger(result.events)) throw new Error("Pending answer does not match the accepted invocation");
  await fs.writeFile(answerFile(runId) + ".tmp", result.finalText, { mode: 0o600 });
  await fs.rename(answerFile(runId) + ".tmp", answerFile(runId));
  await noteTurnMessages(runId, result.conversation, result.messageId, [result.messageId, result.finalMessage]);
  const finished = await changeRun(runId, "finished", "send_request", {
    confirmedBy: "message_stream_complete", conversation: result.conversation, answerChars: result.finalText.length,
    finalMessage: result.finalMessage, events: result.events,
  }, { finishedAt: Date.now(), turnResult: "completed", turnResultCode: null,
    finalAnswerExcerpt: result.finalText.slice(0, ANSWER_EXCERPT_CHARS), workstreamHeld: true });
  await release(finished);
  await fs.rm(answerFile(runId) + ".pending", { force: true }).catch(error =>
    logWarn(`scheduled work: could not remove delivered pending answer ${runId}: ${error.message}`));
  return true;
}

async function readLastStreamStatus(run: Run, conversation: string): Promise<void> {
  if (statusReads.has(run.id)) return;
  statusReads.add(run.id);
  try {
    const read = await streamStatus(conversation, "background");
    const current = getRun(run.id);
    if (!current || !temporaryLive(current) || driving.has(run.id) || current.conversation !== conversation) return;
    const at = Date.now();
    const facts: JsonObject = read.ok ? { streamStatus: read.value, observationError: null } :
      { streamStatus: null, observationError: read.kind, ...(read.kind === "rate_limited" ? { retryAt: read.retryAt } : {}),
        ...(read.kind === "http_error" || read.kind === "not_signed_in" ? { status: read.status } : {}) };
    await noteRun(run.id, "chatgpt_records", { ...facts, why: "Stream status alone does not establish the answer or authorize release" },
      { lastStreamStatus: { status: read.ok ? read.value : null, failure: read.ok ? null : read.kind, at },
        reasonFacts: { ...current.reasonFacts, statusObservedAtCallCount: run.callCount,
          observationRetryAt: read.ok ? at + TRACK_INTERVAL_LATER_MS : read.kind === "rate_limited" ? read.retryAt : at } });
  } finally {
    statusReads.delete(run.id);
  }
}

async function resolve(runId: string): Promise<void> {
  if (resolving.has(runId) || stopping) return;
  resolving.add(runId);
  try {
    const run = getRun(runId);
    if (!run || (run.status !== "unresolved" && !temporaryLive(run))) return;
    if (run.temporary) {
      if (driving.has(runId)) return;
      try {
        if (await publishTemporaryAnswer(runId)) return;
      } catch (error) {
        await noteRun(runId, "app_state", { stage: "result_persistence_waiting", error: error instanceof Error ? error.message : String(error) });
        return;
      }
      const owner = workstreamStatus().find(row => row.id === run.workstream);
      if (owner?.lastCompletion && owner.lastCompletion.at >= (run.sentAt ?? run.createdAt) &&
          owner.assignment.lifetime === "completed") {
        await finishWithoutAnswer(run, await recordedTurn(run), "connector_log",
          { why: "The worker explicitly completed its assignment; the final answer was not observed", completedAt: owner.lastCompletion.at }, "done");
        return;
      }
      if (acceptanceUnknown(run) || run.reasonFacts["recoveryStopped"] === true) return;
      const turn = await recordedTurn(run);
      const { failure } = turn;
      const prepared = owner?.phase === "opening" && owner.error === "temporary_observation_recovery" &&
        run.conversation !== null && owner.retiredConversations.includes(run.conversation);
      if (failure !== null) {
        const recorded = { turnResult: failure.result, turnResultCode: failure.code };
        const why = taskChange(run);
        if (why !== null) {
          await stopRecovery(run, why, recorded);
          return;
        }
        if (run.status !== "unresolved" || run.turnResult === null)
          await changeRun(runId, "unresolved", "send_request", { why: "the accepted turn failed", code: failure.code },
            { ...recorded, workstreamHeld: true });
      }
      const canRecover = !!owner && (failure !== null || prepared) && run.sentAt !== null && run.messageId !== null &&
        (run.callCount === 0 || owner.sessionId !== null) && !owner.claimReleased && owner.autoAdvance &&
        ["active", "recovering", "opening"].includes(owner.phase) &&
        !["returned", "completed", "stopped"].includes(owner.assignment.lifetime) &&
        runningToolCallsForWorkstream(run.workstream) === 0;
      const startRecovery = async () => {
        if (run.conversation === null || run.messageId === null || run.sentAt === null || !owner) return;
        const parent = prepared ? undefined : failure?.parent;
        if (parent === undefined) {
          if (!await prepareTemporaryRunRecovery(run.workstream, run.conversation, owner.lastActivity)) return;
        } else if (owner.conversationId !== run.conversation || !["active", "recovering"].includes(owner.phase)) return;
        await changeRun(run.id, "waiting", "app_state", {
          why: parent === undefined ? "The provider confirmed the original conversation is exhausted; recover the same invocation" :
            "The provider confirmed the turn ended early; continue the original conversation from its exact parent",
          previousConversation: run.conversation, previousMessage: run.messageId,
        }, {
          recovery: { conversation: run.conversation, messageId: run.messageId, acceptedAt: run.sentAt, observedAt: Date.now(), ...(parent !== undefined ? { parent } : {}) },
          reason: null, reasonFacts: {}, workstreamHeld: true,
        });
        background(`recover ${runId}`, drive(runId));
      };
      if (canRecover) { await startRecovery(); return; }
      if (failure !== null) return;
      if (turn.terminal) {
        await finishWithoutAnswer(run, turn, "send_request", { why: "The stream ended and no answer was saved" }, null);
        return;
      }
      const retryAt = run.reasonFacts["observationRetryAt"];
      if (run.conversation === null || run.sentAt === null || (typeof retryAt === "number" && retryAt > Date.now()) ||
          (run.lastStreamStatus?.status === "COMPLETE" && run.reasonFacts["statusObservedAtCallCount"] === run.callCount)) return;
      background(`stream status of ${runId}`, readLastStreamStatus(run, run.conversation));
      return;
    }
    if (run.controlUsedAt === null) return;
    const settle = run.controlUsedAt + RESOLVE_SETTLE_MS - Date.now();
    if (settle > 0) await sleep(settle);
    const candidates: string[] = [];
    if (run.conversation !== null) candidates.push(run.conversation);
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
      if (run.target === "same_chat") { unread = true; continue; }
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

const conversationReads = new Map<string, Promise<Read<Record<string, TurnFacts | null>>>>();
const endedTurns = new Map<string, TurnFacts | null>();

function laterSend(run: Run, before: number): Run | null {
  return listRuns({ since: run.scheduledAt - IMMEDIATE_WINDOW_MS }).find((entry) => entry.id !== run.id &&
    entry.conversation === run.conversation && entry.sentAt !== null && run.sentAt !== null &&
    entry.sentAt > run.sentAt && entry.sentAt < before) ?? null;
}

function readConversation(conversation: string, messageId: string): Promise<Read<Record<string, TurnFacts | null>>> {
  const pending = conversationReads.get(conversation);
  if (pending !== undefined) return pending;
  const startedAt = Date.now();
  const tracked = liveRuns().filter((entry) => entry.conversation === conversation && entry.messageId !== null &&
    (entry.status === "sent" || entry.status === "working"));
  const ids = [...new Set([messageId, ...tracked.map((entry) => entry.messageId!)])];
  const read = turnFactsOf(conversation, ids).then(async (result) => {
    if (result.ok) {
      for (const entry of tracked) {
        const facts = result.value[entry.messageId!] ?? null;
        if (facts !== null) await noteTurnMessages(entry.id, conversation, entry.messageId!, facts.messageIds);
        if (laterSend(entry, startedAt) !== null) endedTurns.set(entry.messageId!, facts);
      }
    }
    return result;
  }).finally(() => conversationReads.delete(conversation));
  conversationReads.set(conversation, read);
  return read;
}

async function turnFactsFor(conversation: string, messageId: string, ended: boolean): Promise<Read<TurnFacts | null>> {
  const known = endedTurns.get(messageId);
  if (ended && known !== undefined) return { ok: true, value: known };
  const read = await readConversation(conversation, messageId);
  return read.ok ? { ok: true, value: read.value[messageId] ?? null } : read;
}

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
      const note = async (text: string, facts: JsonObject): Promise<void> => {
        if (trackerNotes.get(runId)?.note !== text)
          await noteRun(runId, "chatgpt_records", { step: text, ...facts });
        trackerNotes.set(runId, { at: Date.now(), note: text });
      };
      const later = laterSend(run, Date.now());
      if (later === null) {
        const stream = await streamState(run.conversation,
          Date.now() - sentAt < TRACK_LATER_AFTER_MS ? "foreground" : "background");
        if ("error" in stream) { await note("the stream status was not read", { read: readFacts(stream.error) }); continue; }
        if (stream.generating) { stalledAt = null; trackerNotes.delete(runId); continue; }
        if (stream.facts["streamStatus"] === "IS_STREAMING")
          await note("ChatGPT says that the turn streams, but its record has not changed for longer than ChatGPT's own page waits", stream.facts);
      } else {
        await note("a later message was sent to this conversation, so the turn of this run ended; the stream status is the later turn's", { later: later.id });
      }
      const sends = liveRuns().filter((entry) => entry.id !== runId &&
        (entry.status === "scheduled" || entry.status === "sending" || sendsWaitingForReads.has(entry.id)));
      if (sends.length > 0) {
        await note("the turn ended; a send needs ChatGPT's read limit first, so this result is read after it", { sends: sends.map((entry) => entry.id) });
        continue;
      }
      const read = await turnFactsFor(run.conversation, run.messageId, later !== null);
      if (!read.ok) {
        await note(read.kind === "rate_limited"
          ? "the turn ended; ChatGPT limits full reads, so its result is read later"
          : "the turn ended; its result was not read", { read: readFacts(read) });
        continue;
      }
      if (read.value === null) {
        await note("the turn ended; the record does not show the message of the run on its current branch", {});
        continue;
      }
      const facts = read.value;
      await noteTurnMessages(runId, run.conversation, run.messageId, facts.messageIds);
      let ended = turnResult(facts);
      if (ended === null) {
        if (later !== null || stalledAt === facts.updatedAt) ended = { result: "stopped_early", code: "no_end_of_turn" };
        else { stalledAt = facts.updatedAt; continue; }
      }
      await fs.writeFile(answerFile(runId), facts.finalAnswer, { mode: 0o600 });
      const finished = await changeRun(runId, "finished", "chatgpt_records", {
        last: facts.last, messages: facts.messages, messageIds: facts.messageIds, model: facts.model, effort: facts.effort,
        errorCode: facts.errorCode, answerChars: facts.finalAnswer.length,
      }, {
        finishedAt: facts.endedAt ?? facts.updatedAt, turnResult: ended.result, turnResultCode: ended.code,
        finalAnswerExcerpt: facts.finalAnswer.slice(0, ANSWER_EXCERPT_CHARS),
        ...(facts.model !== null ? { model: facts.model } : {}),
        ...(facts.effort !== null ? { effort: facts.effort } : {}),
      });
      await release(finished);
      return;
    }
  } finally {
    const run = getRun(runId);
    if (run?.messageId) endedTurns.delete(run.messageId);
    tracking.delete(runId);
    trackerNotes.delete(runId);
  }
}

function turnInProgress(task: Task): Run | null {
  if (task.target !== "same_chat")
    return liveRuns().find(run => run.task === task.id && run.recovery !== null) ?? null;
  return liveRuns().find((run) => run.task === task.id && run.handOver === null &&
    ["sending", "unresolved", "sent", "working"].includes(run.status)) ?? null;
}

async function makeRun(task: Task, scheduledAt: number, now: number): Promise<TickResult> {
  const ends = windowEnd(task, scheduledAt);
  const busy = turnInProgress(task);
  const created = await createRun(task, scheduledAt, false, ends,
    now >= ends
      ? { status: "missed", source: "timer", facts: { why: "the app did not run in the window of this occurrence", noticedAt: now } }
      : busy !== null
        ? { status: "skipped", source: "app_state", facts: { why: "the turn of the last occurrence has not ended", run: busy.id, status: busy.status } }
        : { status: "scheduled", source: "timer", facts: { noticedAt: now } });
  if (!created.ok) return { task: task.id, error: "records_not_writable", message: created.message };
  if (created.created && created.run.status === "scheduled") background(`drive ${created.run.id}`, drive(created.run.id));
  if (created.created && TERMINAL_STATUSES.has(created.run.status)) await release(created.run);
  return { task: task.id, run: created.run.id, status: created.run.status };
}

export async function scheduledTick(scheduledAt: number, now = Date.now()): Promise<TickResult[]> {
  if (!started) throw new Error("Scheduled work has not started.");
  const minute = Math.floor(scheduledAt / 60_000) * 60_000;
  const since = lastSignalAt ?? minute - 60_000;
  const results: TickResult[] = [];
  for (const task of listTasks()) {
    if (!task.enabled || task.driven !== null) continue;
    const from = Math.max(since, task.updatedAt - 1);
    for (const occurrence of occurrencesBetween(task, from, minute, MAX_OCCURRENCES_PER_SIGNAL))
      results.push(await makeRun(task, occurrence, now));
  }
  if (minute > (lastSignalAt ?? 0) && !results.some((result) => "error" in result)) {
    lastSignalAt = minute;
    await writeDurableNow(CLOCK, { version: 1, lastSignalAt: minute });
  }
  await step();
  background("leftover storage keys", sweepLeftoverKeys());
  return results;
}

async function sweepLeftoverKeys(): Promise<void> {
  const removed = await removeLeftoverKeys();
  if (!removed.ok) logWarn(`the leftover chatgpt.com storage keys were not removed: ${removed.kind}`);
  else if (removed.value > 0) logInfo(`removed ${removed.value} leftover chatgpt.com dictation keys from local storage`);
}

async function step(): Promise<void> {
  for (const run of liveRuns()) {
    if (run.status === "waiting" || run.status === "scheduled") background(`drive ${run.id}`, drive(run.id));
    else if (run.status === "unresolved" || temporaryLive(run)) background(`resolve ${run.id}`, resolve(run.id));
    else if (run.status === "sent" || run.status === "working") background(`track ${run.id}`, track(run.id));
  }
  for (const run of listRuns())
    if (run.workstreamHeld && TERMINAL_STATUSES.has(run.status)) await releaseWorkstream(run);
  await pruneTerminalRuns((id) => driving.has(id) || tracking.has(id) || resolving.has(id) || releasing.has(id));
}

export type RunNow =
  | { ok: true; run: Run }
  | { ok: false; code: "TASK_NOT_FOUND" | "records_not_writable"; message: string };

export async function startTemporaryAgent(requestedBy: string, workspace: string | null, title: string, prompt: string): Promise<string> {
  const now = Date.now();
  const occurrence = Math.ceil(now / 60_000) * 60_000;
  const saved = await setTask({ title, prompt, workspace, onceAt: occurrence, target: "new_chat" }, now, requestedBy);
  if (!saved.ok) throw new Error(saved.message);
  const started = await makeRun(saved.task, occurrence, now);
  if ("error" in started) {
    await deleteTask(saved.task.id);
    throw new Error(started.message);
  }
  await tasksChanged();
  return started.run;
}

export async function runNow(taskId: string, now = Date.now()): Promise<RunNow> {
  const task = getTask(taskId);
  if (!task) return { ok: false, code: "TASK_NOT_FOUND", message: `No task has the id ${taskId}.` };
  const created = await createRun(task, now, true, nextOccurrence(task, now) ?? now + IMMEDIATE_WINDOW_MS,
    { status: "scheduled", source: "app_state", facts: { why: "an immediate run was asked for" } });
  if (!created.ok) return { ok: false, code: "records_not_writable", message: created.message };
  background(`drive ${created.run.id}`, drive(created.run.id));
  return { ok: true, run: created.run };
}

function runOfCall(workstream: string, at: number): Run | null {
  return liveRunsForWorkstream(workstream).find((run) => ownsWorkstream(run) || (run.controlUsedAt !== null && at >= run.controlUsedAt)) ?? null;
}

export type RunStop =
  | { ok: true; run: Run }
  | { ok: false; code: "RUN_NOT_FOUND" | "NOT_COVERED"; message: string };

export async function stopRun(runId: string): Promise<RunStop> {
  while (resolving.has(runId)) await sleep(50);
  const run = getRun(runId);
  if (!run) return { ok: false, code: "RUN_NOT_FOUND", message: `No run has the id ${runId}.` };
  if (!temporaryLive(run) || driving.has(runId))
    return { ok: false, code: "NOT_COVERED", message: `The stop does not cover the run ${runId}: ` +
      (!run.temporary ? "it is not a temporary run." : driving.has(runId) ? "the app observes its stream." : `it is ${run.status}.`) };
  resolving.add(runId);
  try {
    if (!await publishTemporaryAnswer(runId))
      await finishWithoutAnswer(run, await recordedTurn(run), "app_state", { why: "an authorized stop was requested" }, "stop");
    return { ok: true, run: getRun(runId) ?? run };
  } finally {
    resolving.delete(runId);
  }
}

export function noteWorkstreamClaim(workstream: string, at = Date.now()): void {
  const run = runOfCall(workstream, at);
  if (!run) return;
  background(`claim of ${run.id}`, (async () => {
    const counted = await countRunCall(run.id, at);
    if (!counted) return;
    if (counted.status === "sent")
      await changeRun(run.id, "working", "connector_log", { firstCallAt: counted.firstCallAt });
    else if (acceptanceUnknown(counted)) await acceptByClaim(counted, at);
    else if (run.firstCallAt === null)
      await noteRun(run.id, "connector_log", { step: "the workstream of the run was claimed", at });
  })());
}

export function noteWorkstreamCall(workstream: string, at = Date.now()): void {
  const run = runOfCall(workstream, at);
  if (!run) return;
  background(`call count of ${run.id}`, (async () => {
    const counted = await countRunCall(run.id, at);
    if (counted && counted.status === "sent")
      await changeRun(run.id, "working", "connector_log", { firstCallAt: counted.firstCallAt });
    else if (counted && acceptanceUnknown(counted)) await acceptByClaim(counted, at);
  })());
}

function releaseWorkstream(run: Run): Promise<void> {
  const pending = releasing.get(run.id);
  if (pending) return pending;
  const result = recordWorkstreamRelease(run).finally(() => releasing.delete(run.id));
  releasing.set(run.id, result);
  return result;
}

async function recordWorkstreamRelease(run: Run): Promise<void> {
  const isolation = workstreamIsolation(run.workstream);
  if (isolation) {
    if (runningToolCallsForWorkstream(run.workstream) > 0) {
      if (!run.workstreamHeld)
        await noteRun(run.id, "app_state", { step: "the isolated workspace of the run stays until its connector calls settle" }, { workstreamHeld: true });
      return;
    }
    if (isolation.state === "active") {
      if (isolation.spec.cleanup === "retain") {
        const retained = transitionIsolation(isolation, { workstream: run.workstream, run: run.id }, "retained", "cleanup", { reason: "retain" });
        await updateWorkstreamIsolation(run.workstream, retained.record);
        await noteIsolationTransition(run.id, retained.transition, { isolation: retained.record });
        return;
      }
      await fs.rm(isolation.rootPath, { recursive: true, force: true }).catch(() => {});
      const cleaned = transitionIsolation(isolation, { workstream: run.workstream, run: run.id }, "cleaned", "cleanup", { reason: "on_finish" });
      await updateWorkstreamIsolation(run.workstream, cleaned.record);
      await noteIsolationTransition(run.id, cleaned.transition, { isolation: cleaned.record });
    } else if (isolation.state === "retained") {
      return;
    }
  }
  if (sameChatWorkstreams().has(run.workstream)) {
    if (!run.workstreamHeld)
      await noteRun(run.id, "app_state",
        { step: "the workstream of the run stays, because a schedule sends messages to this chat" }, { workstreamHeld: true });
    return;
  }
  const ended = await endRunWorkstream(run.workstream);
  if (!ended.ended) {
    if (!run.workstreamHeld)
      await noteRun(run.id, "app_state",
        { step: "the workstream of the run stays until its connector calls end", why: ended.why }, { workstreamHeld: true });
    return;
  }
  if (run.workstreamHeld || (ended.recording !== null && run.recording === null))
    await noteRun(run.id, "app_state", { step: "the workstream of the run ended", recording: ended.recording },
      { workstreamHeld: false, ...(ended.recording !== null ? { recording: ended.recording } : {}) });
}

export type Probe =
  | { ok: true; outcome: TryOutcome; stages: { name: string; ms: number; facts: JsonObject }[] }
  | { ok: false; code: "TASK_NOT_FOUND"; message: string };

export async function probeTask(taskId: string): Promise<Probe> {
  const task = getTask(taskId);
  if (!task) return { ok: false, code: "TASK_NOT_FOUND", message: `No task has the id ${taskId}.` };
  const startedAt = Date.now();
  const stages: { name: string; ms: number; facts: JsonObject }[] = [];
  const outcome = await trySend({
    target: task.target, conversation: task.conversation, text: "", power: task.power, temporary: task.target === "new_chat" && task.driven === null,
    requiredModel: task.model, stopBeforeText: true, lostTurnMs: null, keepPage: null,
    accepted: async () => { throw new Error(`The probe of ${taskId} sent a message.`); },
    stage: async (name, facts) => { stages.push({ name, ms: Date.now() - startedAt, facts }); },
  });
  return { ok: true, outcome, stages };
}

export function conversationOfRunWorkstream(workstream: string): string | null {
  const run = listRuns().find((entry) => entry.workstream === workstream && ownsWorkstream(entry) && entry.sentAt !== null);
  return run?.conversation ?? null;
}

export async function tasksChanged(): Promise<TimerState> {
  const timer = await syncTimer(listTasks().some((task) => task.enabled));
  if (timer.error !== null) logWarn(`scheduled work: the system timer entry is not installed: ${timer.error}`);
  return timer;
}

export function timerStatus(now = Date.now()): { installed: boolean; error: string | null; lastSignalAt: number | null; stopped: boolean } {
  const timer = timerState();
  return {
    installed: timer.installed, error: timer.error, lastSignalAt,
    stopped: timer.installed && lastSignalAt !== null && now - lastSignalAt > 180_000,
  };
}

async function closeCutOffPage(runId: string): Promise<void> {
  const opened = (await readEvidence(runId)).map((record) => record["facts"])
    .findLast((facts) => facts !== null && typeof facts === "object" && !Array.isArray(facts) && facts["stage"] === "tab_opened");
  if (opened === undefined) return;
  const targetId = (opened as JsonObject)["targetId"];
  if (typeof targetId !== "string") throw new Error(`The tab_opened record of run ${runId} names no target.`);
  const connected = await CdpConnection.open();
  const closed = connected.ok ? await closeTarget(connected.connection, targetId) : connected;
  if (connected.ok) connected.connection.close();
  if (!closed.ok) await noteRun(runId, "app_state", { stage: "tab_not_closed", targetId, message: closed.message });
}

export async function startScheduled(): Promise<void> {
  if (started) return;
  await restoreTasks();
  await restoreRuns();
  await restoreWorkstreams();
  await reapOrphanedIsolatedWorkspaces();
  const clock = await readDurable<{ version: 1; lastSignalAt: number }>(CLOCK);
  lastSignalAt = clock?.lastSignalAt ?? null;
  stopping = false;
  started = true;
  await tasksChanged();
  for (const run of liveRuns()) {
    if (run.status === "waiting" && run.reason === "usage_limit" && typeof run.reasonFacts["resetsAt"] === "number")
      holdSendsUntil(run.reasonFacts["resetsAt"]);
    if (run.temporary && (run.status === "sent" || run.status === "working")) {
      await noteObservationLost(run, "app_state", { why: "the app restarted" });
      continue;
    }
    if (run.temporary && run.status === "sending" && run.controlUsedAt !== null) {
      await keepAcceptanceUnknown(run, "app_state", { why: "the app restarted before the answer of ChatGPT's server was read" });
      continue;
    }
    if (run.status !== "sending") continue;
    await closeCutOffPage(run.id);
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
