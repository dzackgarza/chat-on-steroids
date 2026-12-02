import { listRuns, type Run } from "../scheduled/runs.js";
import { lastExamination } from "./driver.js";
import { listTasks, type Task } from "../scheduled/tasks.js";

const time = (at: number | null): string => at === null ? "-" : new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

export type DrivenState =
  | "disabled" | "finished" | "stopped" | "opening" | "driving" | "carrying_over" | "turn_running" | "turn_ended";

export function drivenState(task: Task, runs: Run[]): DrivenState {
  const driven = task.driven!;
  if (!task.enabled) return "disabled";
  if (driven.finished !== null) return "finished";
  if (driven.stopped !== null) return "stopped";
  const last = runs[0];
  if (last === undefined) return task.conversation === null ? "opening" : "turn_ended";
  if (["scheduled", "waiting", "sending", "unresolved"].includes(last.status))
    return last.drive?.kind === "carry_over" || last.handOver !== null ? "carrying_over" : last.drive?.kind === "opening" ? "opening" : "driving";
  if (last.status === "sent" || last.status === "working") return "turn_running";
  if (last.status === "rejected") return "carrying_over";
  return "turn_ended";
}

function why(run: Run): string {
  const kind = run.drive?.kind ?? "message";
  const facts = run.drive?.evidence ?? {};
  switch (run.drive?.state ?? null) {
    case "lost_turn": return "ChatGPT lost the last turn: its record stopped changing before the turn ended.";
    case "no_progress_turn": return `The last turn ended with no connector call (${String(facts["turnsInARow"] ?? "?")} in a row).`;
    case "stalled_turn": return `The last turn made no progress for ${String(facts["stallMinutes"] ?? "?")} minutes; the driver stopped it.`;
    case "wedged_call": return "A connector call ran past the stall limit; the driver cancelled it.";
    case "idle_after_end": return "The last drive did not reach the chat; the driver sent the continuation again.";
    case null:
      return facts["adopted"] !== undefined ? "The driver adopted this conversation and sent the brief."
        : kind === "opening" ? "The driver opened the conversation of the task."
        : kind === "carry_over" ? "ChatGPT refused the old conversation as too long; the work moved to a new one."
          : kind === "reset" ? "The reset interval of the task passed; the driver started the work again from the brief."
            : "The last turn ended; the driver sent the continuation.";
  }
}

function next(state: DrivenState, task: Task): string {
  switch (state) {
    case "disabled": return "none: the task is disabled";
    case "finished": return "none: the model declared the work finished";
    case "stopped": return `none: the driver stopped the task (${task.driven!.stopped!.reason}); enable it to drive again`;
    case "opening": return "the opening drive reaches the new conversation";
    case "driving": return "the drive reaches the chat";
    case "carrying_over": return "the carry-over drive opens the new conversation";
    case "turn_running": return `the driver waits for the turn to end; it stops a turn with no progress for ${task.driven!.stallMinutes} minutes`;
    case "turn_ended": return "the driver sends the next drive within one minute";
  }
}

export function drivenReport(drivesPerTask = 5): string {
  const blocks: string[] = [];
  for (const task of listTasks().filter((entry) => entry.driven !== null)) {
    const driven = task.driven!;
    const runs = listRuns({ task: task.id });
    const state = drivenState(task, runs);
    const lastProgress = runs.map((run) => run.lastCallAt ?? 0).reduce((a, b) => Math.max(a, b), 0);
    const lines = [
      `${task.title}   driven   ${task.power}   ${state}   ${task.id}`,
      `  conversation: ${task.conversation ?? "none yet"}   workstream: ${task.workstream}   earlier conversations: ${driven.conversations.length}`,
      `  last progress: ${lastProgress === 0 ? "none yet" : `${time(lastProgress)} (connector call)`}   stall limit: ${driven.stallMinutes} min` +
        `${driven.resetMinutes !== null ? `   reset: each ${driven.resetMinutes} min` : ""}`,
    ];
    const examined = lastExamination(task.id);
    if (examined !== null)
      lines.push(`  driver ${time(examined.at)}: ${examined.seen.state}${"facts" in examined.seen ? ` ${JSON.stringify(examined.seen.facts).slice(0, 300)}` : ""}`);
    if (driven.finished !== null) lines.push(`  finished ${time(driven.finished.at)}: ${driven.finished.statement.split("\n")[0]!.slice(0, 200)}`);
    if (driven.stopped !== null) lines.push(`  stopped ${time(driven.stopped.at)}: ${driven.stopped.reason}`);
    for (const run of runs.slice(0, drivesPerTask)) {
      const reply = (run.firstReply ?? "").split("\n").find((line) => line.trim() !== "" && !line.startsWith("Workstream claim:")) ?? "";
      lines.push(`  ${time(run.createdAt)}  ${run.drive?.kind ?? "message"}${run.drive?.state ? ` (${run.drive.state})` : ""}  ${run.status}` +
        `${run.reason ? ` (${run.reason})` : ""}  ${run.callCount} calls  ${reply.slice(0, 120)}`);
      lines.push(`      ${why(run)}`);
    }
    lines.push(`  next: ${next(state, task)}`);
    blocks.push(lines.join("\n"));
  }
  return blocks.length === 0 ? "No driven task exists." : blocks.join("\n\n");
}
