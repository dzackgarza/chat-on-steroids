import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AssetRef,
  FileChange,
  ToolOutcome,
} from "../../shared/session.js";

export interface CallEvidence {
  changes: FileChange[];
  assets: AssetRef[];
  count: number | null;
  detail: string | null;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number | null;
  running: boolean | null;
  processSessionId: string | null;
}

export interface CallCaller {
  workstreamId?: string | null;
  transportKey: string | null;
  requestId: string | null;
  conversationId: string | null;
  sessionKey?: string | null;
  inferredConversationId?: string | null;
  inferredMethod?:
    "push_correlated" | "temporal_unique" | "connector_session" | null;
}

export interface CallContext {
  startedAt: number;
  tool: string;
  workstreamId: string | null;
  workstreamClaimId: string | null;
  workstreamSessionId: string | null;
  transportKey: string | null;
  agent: string | null;
  caller: CallCaller;
  outcome: ToolOutcome | null;
  evidence: CallEvidence;
  cancellation: AbortController;
  terminalProcessId?: number;
}

const storage = new AsyncLocalStorage<CallContext>();

export function emptyEvidence(): CallEvidence {
  return {
    changes: [],
    assets: [],
    count: null,
    detail: null,
    exitCode: null,
    timedOut: false,
    durationMs: null,
    running: null,
    processSessionId: null,
  };
}

export function runInCallContext<T>(context: CallContext, fn: () => T): T {
  return storage.run(context, fn);
}

const running = new Set<CallContext>();
const settling = new Set<CallContext>();
let inFlightRequests = 0;

export type UnattributedChargeScope = (
  conversationId: string,
  arrivedAt: number,
  workstreamId?: string | null,
) => boolean;

function countFor(
  calls: Iterable<CallContext>,
  conversationId: string | null,
  scope: UnattributedChargeScope | null,
): number {
  let count = 0;
  for (const call of calls) {
    if (charged(call, conversationId, scope)) count += 1;
  }
  return count;
}

function charged(
  call: CallContext,
  conversationId: string | null,
  scope: UnattributedChargeScope | null,
): boolean {
  if (conversationId === null) return true;
  const owner =
    call.caller.conversationId ?? call.caller.inferredConversationId ?? null;
  if (owner !== null) return owner === conversationId;
  return (
    scope === null || scope(conversationId, call.startedAt, call.workstreamId)
  );
}

export function runningToolCalls(
  conversationId: string | null = null,
  scope: UnattributedChargeScope | null = null,
): number {
  return countFor(running, conversationId, scope);
}

export interface InFlightCall {
  tool: string;
  ageMs: number;
  workstreamId: string | null;
  workstreamClaimId: string | null;
  conversationId: string | null;
  attribution:
    | "exact"
    | "push_correlated"
    | "temporal_unique"
    | "connector_session"
    | "unattributed";
}

export function inFlightCallCensus(
  conversationId: string | null = null,
  limit = 20,
  scope: UnattributedChargeScope | null = null,
): InFlightCall[] {
  const now = Date.now();
  const rows: InFlightCall[] = [];
  for (const call of running) {
    if (!charged(call, conversationId, scope)) continue;
    const exact = call.caller.conversationId ?? null;
    const owner = exact ?? call.caller.inferredConversationId ?? null;
    rows.push({
      tool: call.tool,
      ageMs: Math.max(0, now - call.startedAt),
      workstreamId: call.workstreamId,
      workstreamClaimId: call.workstreamClaimId,
      conversationId: owner,
      attribution: exact
        ? "exact"
        : (call.caller.inferredMethod ?? "unattributed"),
    });
  }
  rows.sort((left, right) => right.ageMs - left.ageMs);
  return rows.slice(0, limit);
}

const admittedWorkstreamCalls = new Map<string, number>();

function admissionKey(workstreamId: string, claimId: string): string {
  return `${workstreamId}\0${claimId}`;
}

export function noteWorkstreamCallAdmitted(
  workstreamId: string,
  claimId: string,
): void {
  const key = admissionKey(workstreamId, claimId);
  admittedWorkstreamCalls.set(key, (admittedWorkstreamCalls.get(key) ?? 0) + 1);
}

export function noteWorkstreamCallSettled(
  workstreamId: string,
  claimId: string,
): void {
  const key = admissionKey(workstreamId, claimId);
  const count = admittedWorkstreamCalls.get(key);
  if (count === undefined)
    throw new Error(`Settled an unadmitted tool call for ${workstreamId}`);
  if (count === 1) admittedWorkstreamCalls.delete(key);
  else admittedWorkstreamCalls.set(key, count - 1);
}

function admittedToolCalls(
  workstreamId: string,
  claimId: string | null,
): number {
  let count = 0;
  for (const [key, calls] of admittedWorkstreamCalls) {
    const [id, claim] = key.split("\0");
    if (id !== workstreamId || (claimId !== null && claim !== claimId))
      continue;
    count += calls;
  }
  return count;
}

export function runningToolCallsForWorkstream(
  workstreamId: string,
  claimId: string | null = null,
): number {
  let count = admittedToolCalls(workstreamId, claimId);
  for (const call of running) {
    if (call.workstreamId !== workstreamId) continue;
    if (claimId !== null && call.workstreamClaimId !== claimId) continue;
    count += 1;
  }
  return count;
}

export function cancelOverlongTerminalCalls(
  workstreamId: string,
  minimumAgeMs: number,
  now = Date.now(),
): { requested: number; unsupported: string[]; remaining: number } {
  const unsupported: string[] = [];
  let requested = 0;
  for (const call of running) {
    if (
      call.workstreamId !== workstreamId ||
      now - call.startedAt < minimumAgeMs
    )
      continue;
    if (call.tool !== "exec_command" && call.tool !== "write_stdin") {
      unsupported.push(call.tool);
      continue;
    }
    if (!call.cancellation.signal.aborted) {
      call.cancellation.abort();
      requested++;
    }
  }
  return {
    requested,
    unsupported,
    remaining: runningToolCallsForWorkstream(workstreamId),
  };
}

export function inFlightCallsForWorkstream(
  workstreamId: string,
  limit = 20,
): InFlightCall[] {
  const now = Date.now();
  return [...running]
    .filter((call) => call.workstreamId === workstreamId)
    .map((call) => {
      const exact = call.caller.conversationId ?? null;
      const owner = exact ?? call.caller.inferredConversationId ?? null;
      const attribution: InFlightCall["attribution"] = exact
        ? "exact"
        : (call.caller.inferredMethod ?? "unattributed");
      return {
        tool: call.tool,
        ageMs: Math.max(0, now - call.startedAt),
        workstreamId: call.workstreamId,
        workstreamClaimId: call.workstreamClaimId,
        conversationId: owner,
        attribution,
      };
    })
    .sort((left, right) => right.ageMs - left.ageMs)
    .slice(0, limit);
}

export function settlingToolCalls(
  conversationId: string | null = null,
  scope: UnattributedChargeScope | null = null,
): number {
  return countFor(settling, conversationId, scope);
}

export function inFlightToolCalls(
  conversationId: string | null = null,
  scope: UnattributedChargeScope | null = null,
): number {
  const seen = new Set<CallContext>();
  for (const call of running) seen.add(call);
  for (const call of settling) seen.add(call);
  return countFor(seen, conversationId, scope);
}

export function holdWhileSettling(
  context: CallContext,
  work: Promise<unknown>,
): void {
  settling.add(context);
  void work.then(
    () => settling.delete(context),
    () => settling.delete(context),
  );
}

export function inFlightMcpRequests(): number {
  return inFlightRequests;
}

export async function trackMcpRequest<T>(fn: () => Promise<T>): Promise<T> {
  inFlightRequests += 1;
  try {
    return await fn();
  } finally {
    inFlightRequests -= 1;
  }
}

export async function trackInFlight<T>(
  context: CallContext,
  fn: () => Promise<T>,
): Promise<T> {
  running.add(context);
  try {
    return await fn();
  } finally {
    running.delete(context);
  }
}

export function currentCall(): CallContext | null {
  return storage.getStore() ?? null;
}

export function currentAgent(): string | null {
  return storage.getStore()?.agent ?? null;
}

export function currentCaller(): CallCaller {
  return (
    storage.getStore()?.caller ?? {
      transportKey: null,
      requestId: null,
      conversationId: null,
    }
  );
}

export function noteOutcome(outcome: ToolOutcome): void {
  const store = storage.getStore();
  if (!store) return;
  const rank: Record<ToolOutcome, number> = { ok: 0, rejected: 1, error: 2 };
  if (store.outcome === null || rank[outcome] > rank[store.outcome])
    store.outcome = outcome;
}

export function noteChange(change: FileChange): void {
  storage.getStore()?.evidence.changes.push(change);
}

export function noteChanges(changes: readonly FileChange[]): void {
  const store = storage.getStore();
  if (store) store.evidence.changes.push(...changes);
}

export function noteAsset(asset: AssetRef): void {
  storage.getStore()?.evidence.assets.push(asset);
}

export function noteCount(count: number): void {
  const store = storage.getStore();
  if (store) store.evidence.count = count;
}

export function noteDetail(detail: string): void {
  const store = storage.getStore();
  if (store) store.evidence.detail = detail;
}

export function noteProcess(result: {
  id?: string;
  running?: boolean;
  exitCode: number | null;
  durationMs?: number;
}): void {
  const store = storage.getStore();
  if (!store) return;
  store.evidence.exitCode = result.exitCode;
  if (typeof result.running === "boolean")
    store.evidence.running = result.running;
  if (typeof result.id === "string" && result.id)
    store.evidence.processSessionId = result.id;
  if (typeof result.durationMs === "number")
    store.evidence.durationMs = result.durationMs;
}

export function noteExec(result: {
  id?: string;
  running?: boolean;
  exitCode: number | null;
  timedOut?: boolean;
  durationMs?: number;
  benignExit?: boolean;
}): void {
  const store = storage.getStore();
  if (!store) return;
  noteProcess(result);
  store.evidence.timedOut = result.timedOut === true;
  const failed =
    result.timedOut === true ||
    (result.exitCode !== null && result.exitCode !== 0);
  const exempt = result.benignExit === true && result.timedOut !== true;
  if (!store.outcome && failed && !exempt) {
    store.outcome = "error";
  }
}
