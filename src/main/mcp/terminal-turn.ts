import { EXEC_OUTPUT_CEILING_POLICY, unifiedExecManager } from "../codex/manager.js";
import { execCommandResponseText, execCommandStructuredOutput } from "../codex/unified-exec.js";
import { clampYieldTime, DEFAULT_EXEC_YIELD_TIME_MS, DEFAULT_WRITE_STDIN_YIELD_TIME_MS, DEFAULT_MAX_BACKGROUND_TERMINAL_TIMEOUT_MS, MIN_EMPTY_YIELD_TIME_MS } from "../codex/unified-exec-constants.js";
import { execOwnershipDenied, forgetExecOwner, noteExecOwner } from "../codex/ownership.js";
import { currentCall, emptyEvidence, noteExec, runInCallContext, trackInFlight, type CallContext } from "./call-context.js";
import type { ToolResult } from "./kernel.js";

interface Receipt {
  call: CallContext;
  result: Promise<ToolResult>;
}

interface TerminalArguments {
  session_id?: number;
  chars?: string;
  declare_persistent?: boolean;
  yield_time_ms?: number;
}

interface TerminalTurn {
  id: number;
  receipts: Receipt[];
  active: number;
  lastUsed: number;
}

const turns = new Map<number, TerminalTurn>();

function release(turn: TerminalTurn): void {
  turns.delete(turn.id);
  unifiedExecManager.releaseTerminalTurn(turn.id);
  if (!unifiedExecManager.hasProcess(turn.id)) forgetExecOwner(turn.id);
}

function pending(turn: TerminalTurn, start: number): ToolResult {
  const wallTimeMs = Date.now() - start;
  noteExec({ id: String(turn.id), running: true, exitCode: null, durationMs: wallTimeMs });
  const output = { processId: turn.id, chunkId: "", rawOutput: Buffer.alloc(0), wallTimeMs,
    truncationPolicy: EXEC_OUTPUT_CEILING_POLICY, maxOutputTokens: undefined, exitCode: null,
    originalTokenCount: null, outputOmittedBytes: null };
  return { content: [{ type: "text", text: execCommandResponseText(output) }], structuredContent: execCommandStructuredOutput(output) };
}

export function isPendingTerminalPoll(name: string, args: TerminalArguments, call: CallContext): boolean {
  const id = Number(args.session_id);
  return name === "write_stdin" && !args.chars && !args.declare_persistent &&
    turns.has(id) && !execOwnershipDenied(id, call.workstreamId, call.workstreamClaimId);
}

export async function terminalTurn(name: string, args: TerminalArguments, call: CallContext,
  execute: () => Promise<ToolResult>): Promise<ToolResult> {
  const start = Date.now();
  const opening = name === "exec_command";
  const id = opening ? unifiedExecManager.allocateProcessId() : Number(args.session_id);
  if (!opening && execOwnershipDenied(id, call.workstreamId, call.workstreamClaimId)) {
    return { isError: true, content: [{ type: "text", text:
      `write_stdin failed: session ${id} belongs to a different or superseded workstream claim. Start your own with exec_command under the current workstream_id.` }] };
  }
  const existing = turns.get(id);
  const turn: TerminalTurn = existing ?? { id, receipts: [], lastUsed: start, active: 0 };
  if (!existing) {
    unifiedExecManager.holdTerminalTurn(id, () => turn.active ? Infinity : turn.lastUsed, () => {
      for (const receipt of turn.receipts) receipt.call.cancellation.abort();
      release(turn);
    });
    turns.set(id, turn);
    if (opening) noteExecOwner(id, call.workstreamId, call.workstreamClaimId);
  }
  turn.lastUsed = start;
  if (args.chars === "\u0003" && !unifiedExecManager.hasProcess(id) && existing) {
    for (const receipt of turn.receipts) receipt.call.cancellation.abort();
  }
  const empty = !opening && !args.chars && !args.declare_persistent;
  if (!turn.receipts.length || !empty) {
    const previous = turn.receipts.at(-1)?.result;
    const operation = { ...call, evidence: emptyEvidence(), terminalProcessId: id };
    turn.active++;
    const result = runInCallContext(operation, () => trackInFlight(operation, async () => {
      try {
        await previous;
        return await execute();
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
      } finally {
        turn.active--;
        turn.lastUsed = Date.now();
      }
    }));
    turn.receipts.push({ call: operation, result });
  }
  const requested = typeof args.yield_time_ms === "number" ? args.yield_time_ms :
    opening ? DEFAULT_EXEC_YIELD_TIME_MS : DEFAULT_WRITE_STDIN_YIELD_TIME_MS;
  const budget = empty ? Math.min(DEFAULT_MAX_BACKGROUND_TERMINAL_TIMEOUT_MS, Math.max(requested, MIN_EMPTY_YIELD_TIME_MS)) : clampYieldTime(requested);
  const receipt = turn.receipts[0]!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([receipt.result, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), budget); })]);
    if (result === null) return pending(turn, start);
    if (turn.receipts[0] !== receipt) {
      if (turn.receipts.length || unifiedExecManager.hasProcess(id)) return pending(turn, start);
      return { isError: true, content: [{ type: "text", text: `The final output of session ${id} was collected by another call.` }] };
    }
    turn.receipts.shift();
    Object.assign(currentCall()!.evidence, receipt.call.evidence);
    currentCall()!.outcome = receipt.call.outcome;
    if (!turn.receipts.length) release(turn);
    else if (result.structuredContent?.exit_code !== undefined) {
      result.content.push({ type: "text", text: `Session ${id} has exited. Further queued input cannot be written.` });
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
