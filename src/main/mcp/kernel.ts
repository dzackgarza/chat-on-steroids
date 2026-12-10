import type { AdmissionRefusal } from "../claim-machine.js";
import { rawPromises as fs } from "../rawfs.js";
import { inboundConnectorSession, inboundRequestId, recordInboundFailure } from "./inbound.js";
import {
  admitWorkstreamCall,
  associateWorkstreamRequest,
  noteSuccessfulWorkstreamTool,
  workstreamWorkspace,
} from "../workstreams.js";
import { noteWorkstreamCall } from "../scheduled/engine.js";
import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Capabilities, Root } from "../../shared/types.js";
import { FsOpError, formatBytes, type FileInfo } from "../fsops.js";
import { logInfo, logWarn } from "../logger.js";
import {
  SandboxError,
  isAbsoluteVirtualPath,
  isNativeWindowsPath,
  resolvePath,
  type Resolved,
} from "../sandbox.js";
import {
  currentWorkspace,
  learnWorkspace,
  setCurrentWorkspace,
} from "../workspace.js";
import { ExecError } from "../exec.js";
import { ComputerError } from "../computer/index.js";
import { getConfig } from "../config.js";
import {
  AgentError,
  acknowledgeOffers,
  acknowledgeOffersForWorkstream,
  dormantWorkerNoticeForWorkstream,
  endedWorkerNoticeForWorkstream,
  sleepSilentDetachedWorkers,
  noteAgentAliveForWorkstream,
  agentForCaller,
  agentForFinishCaller,
  offerMessages,
  offerMessagesForWorkstream,
  persistCriticalSwarmNow,
  requestWorkerRevivals,
  releaseQuiescentRun,
  retiredWorkerForWorkstream,
  stageQueuedWorkerRevivals,
  swarmRunning,
} from "../agents.js";
import type { SurfaceId } from "./surfaces.js";
import {
  currentCall,
  emptyEvidence,
  noteOutcome,
  noteWorkstreamCallSettled,
  runInCallContext,
  trackInFlight,
  trackMcpRequest,
  type CallContext,
} from "./call-context.js";
import { recordAgentMessage, recordToolCall } from "../session/recorder.js";
import { rulesGateRefusal } from "../rules-gate.js";
import { isPendingTerminalPoll, terminalTurn } from "./terminal-turn.js";
import {
  noteCommandMinted,
  noteSearch,
  reusePendingRefusal,
  snapshotBeforeCommand,
} from "../reuse-gate.js";
import { readOverflowText } from "../session/store.js";
import type { StoredText } from "../../shared/session.js";

export interface ToolContext {
  roots: Root[];
  caps: Capabilities;
  exposedCaps?: Capabilities;
  readOnly: boolean;
  privacyScreenshots?: boolean;
  sessionTools?: boolean;
  agentTools?: boolean;
  exposedSessionTools?: boolean;
  exposedAgentTools?: boolean;
  exposedFind?: boolean;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolResult = {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export const ok = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
});
export const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

function admissionRefusal(code: AdmissionRefusal): string {
  const noRun = code + ": No tool ran. ";
  switch (code) {
    case "WORKSTREAM_CLAIM_MALFORMED":
      return noRun + "The supplied value is not a complete workstream claim token. Copy the entire value from your Workstream claim line exactly and retry. Do not obtain another claim to fix a transcription error.";
    case "WORKSTREAM_CLAIM_UNRECOGNIZED":
      return noRun + "No current or retained retired claim matches the supplied value. Check it against your Workstream claim line and retry if it was copied incorrectly. Only if assigned a new claim, use workstream continue with the assigned execution reference.";
    case "WORKSTREAM_CLAIM_SUPERSEDED":
      return noRun + "The supplied claim has been retired. Use your current claim if you have one. Do not reclaim another worker's execution; follow the explicit assignment if a handoff is authorized.";
    case "WORKSTREAM_CLAIM_RELEASED":
      return noRun + "This claim was released. It cannot run ordinary tools. Only a new authorized assignment may obtain another claim with workstream continue.";
    case "WORKSTREAM_OPENING":
      return noRun + "This workstream is opening or replacing its conversation; the supplied claim has not been retired, but is not admissible in this phase. Follow the assigned bootstrap instructions to obtain the claim for the new execution.";
    case "WORKSTREAM_ARCHIVING":
      return noRun + "This workstream is archiving its conversation. Do not acquire another claim while the transition is pending; follow the authorized replacement instructions.";
    case "WORKSTREAM_BLOCKED":
      return noRun + "This workstream is blocked; the supplied claim is still recognized. Follow the authorized recovery or handoff instructions for this execution, rather than assuming the token changed.";
    case "WORKSTREAM_PAUSED":
      return noRun + "This workstream is paused. The supplied claim is still recognized. After the owner resumes it, retry with the same claim.";
    case "WORKSTREAM_BUSY":
      return noRun + "An admitted call from a retired claim is still settling. Retry with the same current workstream_id after it finishes. Do not obtain another claim.";
  }
}


export function friendlyError(err: unknown): string {
  if (err instanceof SandboxError || err instanceof ComputerError)
    return err.message;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return "Not found";
  if (code === "EACCES" || code === "EPERM")
    return "Access denied by the operating system";
  if (code === "EBUSY") return "The file is in use by another program";
  if (code === "ENOTEMPTY") return "Directory is not empty";
  if (code === "EEXIST") return "Already exists";
  if (typeof code === "string" && code.length > 0)
    return `Filesystem error (${code})`;
  return err instanceof Error ? err.message : String(err);
}

let toolCallSeenAt: number | null = null;
const surfaceToolCallAt = new Map<SurfaceId, number>();

export function lastToolCallAt(surface?: SurfaceId): number | null {
  if (surface === undefined) return toolCallSeenAt;
  return surfaceToolCallAt.get(surface) ?? null;
}

export function resetToolClock(): void {
  toolCallSeenAt = null;
  surfaceToolCallAt.clear();
  transportIdentity = { checked: false, present: false };
}

export async function guard(
  name: string,
  fn: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const started = Date.now();
  toolCallSeenAt = started;
  try {
    const result = await fn();
    const elapsed = Date.now() - started;
    if (result.isError) {
      const summary = result.content
        .find(
          (item): item is Extract<ToolContent, { type: "text" }> =>
            item.type === "text",
        )
        ?.text.match(/^(TOOL_DISABLED|FEATURE_DISABLED|INVALID_ARGUMENTS|WORKSTREAM_HELD|WORKSTREAM_UNAVAILABLE|WORKSTREAM_CONVERSATION_TAKEN|WORKSTREAM_PATH_TAKEN):/)?.[1];
      noteOutcomeSafely("rejected");
      recordInboundFailure(summary ?? "TOOL_REJECTED", name);
      logInfo(`tool ${name} rejected in ${elapsed} ms`);
    } else {
      noteOutcomeSafely("ok");
      logInfo(`tool ${name} ok in ${elapsed} ms`);
    }
    return result;
  } catch (err) {
    const message = friendlyError(err);
    const elapsed = Date.now() - started;
    if (
      err instanceof SandboxError ||
      err instanceof ComputerError ||
      err instanceof FsOpError ||
      err instanceof ExecError ||
      err instanceof AgentError
    ) {
      noteOutcomeSafely("rejected");
      recordInboundFailure("TOOL_REJECTED", name, err);
      logInfo(`tool ${name} rejected in ${elapsed} ms`);
    } else {
      noteOutcomeSafely("error");
      recordInboundFailure("TOOL_EXCEPTION", name, err instanceof Error ? err : undefined);
      logWarn(`tool ${name} failed in ${elapsed} ms`);
    }
    return fail(message);
  }
}

function noteOutcomeSafely(outcome: "ok" | "rejected" | "error"): void {
  try {
    noteOutcome(outcome);
  } catch {}
}

type McpCallContext = Pick<ServerContext, "sessionId">;

function requestIdOf(mcpCtx: McpCallContext | undefined): string | null {
  void mcpCtx;
  return inboundRequestId();
}

let transportIdentity: { checked: boolean; present: boolean } = {
  checked: false,
  present: false,
};

export function transportIdentityStatus(): {
  checked: boolean;
  present: boolean;
} {
  return { ...transportIdentity };
}

function noteTransportIdentity(transportKey: string | null): void {
  if (transportIdentity.checked) return;
  transportIdentity = { checked: true, present: transportKey !== null };
  logInfo(
    transportKey
      ? "MCP transport supplied a session id; caller identity uses workstream_id"
      : "MCP transport supplied no session id; caller identity uses workstream_id",
  );
}

function withInbox(
  workstreamId: string | null | undefined,
  agent: string | null,
  result: ToolResult,
  onFinish = false,
): ToolResult {
  const scoped = offerMessagesForWorkstream(workstreamId, onFinish, onFinish);
  const recipient = scoped?.agentId ?? agent;
  const messages =
    scoped?.messages ?? (agent ? offerMessages(agent, onFinish) : []);
  if (messages.length === 0) return result;
  const lines = messages
    .map(
      (message) =>
        `• [${message.id}] from ${message.from}${message.offers > 1 ? " (repeat — you may have seen this)" : ""}: ${message.text}`,
    )
    .join("\n");
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: `\n--- ${messages.length} message(s) for ${recipient ?? "this conversation"} ---\n${lines}`,
      },
    ],
  };
}

async function dispatch(
  name: string,
  args: unknown,
  transportKey: string | null,
  requestId: string | null,
  surface: SurfaceId,
  workstreamId: string | null,
  workstreamClaimId: string | null,
  workstreamSessionId: string | null,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const context: CallContext = {
    startedAt: Date.now(),
    tool: name,
    workstreamId,
    workstreamClaimId,
    workstreamSessionId,
    transportKey,
    agent: null,
    caller: {
      workstreamId,
      transportKey,
      requestId,
      conversationId: null,
      sessionKey: inboundConnectorSession(),
      inferredConversationId: null,
      inferredMethod: null,
    },
    outcome: null,
    evidence: emptyEvidence(),
    cancellation: new AbortController(),
  };
  return trackMcpRequest(() =>
    trackInFlight(context, () =>
      dispatchTracked(context, name, args, transportKey, surface, run),
    ),
  );
}

async function dispatchTracked(
  context: CallContext,
  name: string,
  args: unknown,
  transportKey: string | null,
  surface: SurfaceId,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  noteTransportIdentity(transportKey);
  surfaceToolCallAt.set(surface, Date.now());
  const isFinish = isFinishCall(name, args);
  const startedAt = context.startedAt;
  const quietWorkers = sleepSilentDetachedWorkers();
  for (const quiet of quietWorkers) {
    if (quiet.report) await recordAgentMessage(quiet.report, "sent");
  }
  const alive = noteAgentAliveForWorkstream(context.workstreamId);
  if (alive?.report) await recordAgentMessage(alive.report, "sent");
  const deferredWake = stageQueuedWorkerRevivals(
    quietWorkers.map((entry) => entry.info.id),
  );
  if (deferredWake.waking.length > 0) {
    try {
      if (await persistCriticalSwarmNow()) {
        deferredWake.commit();
        requestWorkerRevivals(deferredWake.waking);
      } else {
        deferredWake.rollback();
        logWarn(
          "multi-agent: could not durably reserve queued work for a worker that just fell asleep",
        );
      }
    } catch (err) {
      deferredWake.rollback();
      logWarn(
        `multi-agent: could not durably reserve queued work for a worker that just fell asleep — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  context.agent = isFinish
    ? agentForFinishCaller(context.caller)
    : agentForCaller(context.caller);
  const refusal = workerFenceRefusal(context.workstreamId, isFinish);
  const result = await runInCallContext(context, () =>
    refusal ? Promise.resolve(fail(refusal)) : run(),
  );
  if (!context.agent) {
    context.agent = isFinish
      ? agentForFinishCaller(context.caller)
      : agentForCaller(context.caller);
  }
  const acknowledgedForWorkstream = acknowledgeOffersForWorkstream(
    context.workstreamId,
    isFinish,
    startedAt,
    isFinish,
  );
  const acknowledged =
    acknowledgedForWorkstream?.messages ??
    (context.agent
      ? acknowledgeOffers(context.agent, isFinish, startedAt)
      : []);
  for (const message of acknowledged) {
    await recordAgentMessage(message, "delivered");
  }
  const durationMs = Date.now() - startedAt;
  const delivered = withInbox(
    context.workstreamId,
    context.agent,
    result,
    isFinish,
  );
  const recorderStartedAt = Date.now();
  const recording = recordToolCall({
    tool: name,
    args,
    content: delivered.content,
    outcome: context.outcome ?? (result.isError ? "rejected" : "ok"),
    durationMs,
    startedAt,
    evidence: context.evidence,
    agent: context.agent,
    requestId: context.caller.requestId,
    conversationId: context.caller.conversationId,
    workstreamId: context.workstreamId,
    workstreamSessionId: context.workstreamSessionId,
    attributionMethod: "workstream",
    inferredConversationId: context.caller.inferredConversationId ?? null,
    inferredMethod: context.caller.inferredMethod ?? null,
  });
  await recording;
  if (
    context.workstreamId &&
    context.workstreamClaimId &&
    (context.outcome ?? (result.isError ? "rejected" : "ok")) === "ok"
  ) {
    await noteSuccessfulWorkstreamTool(
      context.workstreamId,
      context.workstreamClaimId,
    );
    noteWorkstreamCall(context.workstreamId);
  }
  if (name === "observe" || name === "computer") {
    logInfo(
      `desktop timing recorder_wait_ms=${Date.now() - recorderStartedAt} attributed=true`,
    );
  }
  releaseQuiescentRun();
  return delivered;
}

function workerFenceRefusal(
  workstreamId: string | null,
  isFinish: boolean,
): string | null {
  const dormantWorker = isFinish
    ? null
    : dormantWorkerNoticeForWorkstream(workstreamId);
  if (dormantWorker) return dormantWorker;
  const retiredWorker = retiredWorkerForWorkstream(workstreamId);
  if (retiredWorker) {
    return (
      `WORKER_RETIRED: nothing was run. The app retired this worker chat (${retiredWorker.reason}), so no tool will run ` +
      "from it again. Files you changed stay in the repository. End your turn with a plain reply saying where you stopped."
    );
  }
  return isFinish ? null : endedWorkerNoticeForWorkstream(workstreamId);
}

async function dispatchNested(
  parent: CallContext,
  name: string,
  args: unknown,
  surface: SurfaceId,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const context: CallContext = {
    startedAt: Date.now(),
    tool: name,
    workstreamId: parent.workstreamId,
    workstreamClaimId: parent.workstreamClaimId,
    workstreamSessionId: parent.workstreamSessionId,
    transportKey: parent.transportKey,
    agent: parent.agent,
    caller: { ...parent.caller },
    outcome: null,
    evidence: emptyEvidence(),
    cancellation: new AbortController(),
  };
  return trackMcpRequest(() =>
    trackInFlight(context, async () => {
      const refusal =
        name === "exec"
          ? "CODE_MODE_RECURSION: exec cannot call exec. No tool was run."
          : isFinishCall(name, args)
            ? "CODE_MODE_FINISH: call agents action=finish directly, not from exec. No tool was run."
            : workerFenceRefusal(context.workstreamId, false);
      const result = await runInCallContext(context, () =>
        refusal ? Promise.resolve(fail(refusal)) : run(),
      );
      await recordToolCall({
        tool: name,
        args,
        content: result.content,
        outcome: context.outcome ?? (result.isError ? "rejected" : "ok"),
        durationMs: Date.now() - context.startedAt,
        startedAt: context.startedAt,
        evidence: context.evidence,
        agent: context.agent,
        requestId: context.caller.requestId,
        conversationId: context.caller.conversationId,
        workstreamId: context.workstreamId,
        workstreamSessionId: context.workstreamSessionId,
        attributionMethod: "workstream",
        inferredConversationId: context.caller.inferredConversationId ?? null,
        inferredMethod: context.caller.inferredMethod ?? null,
        nested: true,
      });
      if (
        context.workstreamId &&
        context.workstreamClaimId &&
        (context.outcome ?? (result.isError ? "rejected" : "ok")) === "ok"
      ) {
        await noteSuccessfulWorkstreamTool(
          context.workstreamId,
          context.workstreamClaimId,
        );
        noteWorkstreamCall(context.workstreamId);
      }
      surfaceToolCallAt.set(surface, Date.now());
      return result;
    }),
  );
}

export async function adoptAgent(agent: string | null): Promise<void> {
  const context = currentCall();
  if (!context || !agent) return;
  context.agent = agent;
}

function isFinishCall(name: string, args: unknown): boolean {
  if (name !== "agents") return false;
  if (!args || typeof args !== "object") return false;
  return (args as Record<string, unknown>)["action"] === "finish";
}

export async function resolveIn(
  roots: Parameters<typeof resolvePath>[0],
  requested: string,
  options: { allowMissing?: boolean; base?: string | null } = {},
): Promise<Resolved> {
  let workspace = currentWorkspace();
  if (!workspace && options.base === undefined) {
    const logicalWorkstream = currentCall()?.workstreamId ?? null;
    const remembered = logicalWorkstream
      ? workstreamWorkspace(logicalWorkstream)
      : null;
    if (remembered) {
      const restored = await resolvePath(roots, remembered);
      setCurrentWorkspace({ real: restored.real, virtual: restored.virtual });
      workspace = currentWorkspace();
    }
  }
  const base =
    options.base !== undefined ? options.base : (workspace?.virtual ?? null);
  const resolved = await resolvePath(roots, requested, {
    ...(options.allowMissing === undefined
      ? {}
      : { allowMissing: options.allowMissing }),
    base,
  });
  if (isAbsoluteVirtualPath(requested) || isNativeWindowsPath(requested))
    await learnWorkspace(resolved);
  return resolved;
}

export interface ResolvedCwd {
  real: string;
  virtual: string;
  defaulted: boolean;
}

export async function resolveCwd(
  ctx: ToolContext,
  virtualPath: string | undefined,
): Promise<ResolvedCwd> {
  const workspace = currentWorkspace();
  const provided = virtualPath !== undefined && virtualPath !== "";
  if (!provided && !workspace && swarmRunning()) {
    throw new SandboxError(
      "WORKSPACE_REQUIRED: this multi-agent chat has no proven workspace. Supply an explicit approved workdir before running a command.",
    );
  }
  const target = provided
    ? virtualPath
    : (workspace?.virtual ?? (ctx.roots[0] ? `/${ctx.roots[0].name}` : ""));
  if (!target)
    throw new SandboxError("No folder is approved, so there is nowhere to run");
  const resolved = await resolveIn(ctx.roots, target);
  const stat = await fs.stat(resolved.real);
  if (!stat.isDirectory()) throw new SandboxError("workdir must be a folder");
  return {
    real: resolved.real,
    virtual: resolved.virtual,
    defaulted: !provided,
  };
}

export const pathArg = z.string().min(1).max(4096);
export const lineNumberArg = z.number().int().min(1).max(100_000_000);
export const windowIdArg = z.number().int().min(1).max(4_294_967_295);
export const imageCoordinateArg = z.number().int().min(-100_000).max(100_000);
export const pointArg = z
  .object({ x: imageCoordinateArg, y: imageCoordinateArg })
  .strict();
export const cropArg = z
  .object({
    x: z.number().int().min(0).max(100_000),
    y: z.number().int().min(0).max(100_000),
    width: z.number().int().min(1).max(100_000),
    height: z.number().int().min(1).max(100_000),
  })
  .strict();
export const mouseButtonArg = z.enum(["left", "right", "middle"]);

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface SurfaceRegistrar {
  ctx: ToolContext;
  liveContext(): ToolContext;
  caps: Capabilities;
  exposedCaps: Capabilities;
  sessionToolsLive: boolean;
  sessionToolsExposed: boolean;
  agentToolsLive: boolean;
  agentToolsExposed: boolean;
  findExposed: boolean;
  register<Schema extends z.ZodObject>(
    name: string,
    config: {
      title?: string;
      description: string;
      inputSchema: Schema;
      outputSchema?: z.ZodType;
      annotations?: ToolAnnotations;
    },
    handler: (args: z.output<Schema>) => Promise<ToolResult>,
  ): void;
  guarded(
    cap: keyof Capabilities,
    name: string,
    fn: () => Promise<ToolResult>,
  ): Promise<ToolResult>;
  featureDisabled(feature: string, setting: string): ToolResult;
  registered(): string[];
  invokeNested(
    name: string,
    args: unknown,
    parent: CallContext,
  ): Promise<ToolResult>;
  descriptions(): Array<{ name: string; description: string }>;
}

const recoveryConversationKey =
  process.env.COS_RECOVERY_CONVERSATION_KEY?.trim() ?? "";

const recoveryWorkstreamLock =
  process.env.COS_RECOVERY_WORKSTREAM_LOCK?.trim() ?? "";

const RECOVERY_TOOL_NAMES = new Set([
  "read",
  "exec_command",
  "apply_patch",
  "write_stdin",
]);

function isEmergencyRecoveryCall(
  toolName: string,
  workstreamId: string | undefined,
): boolean {
  if (!recoveryConversationKey || !recoveryWorkstreamLock) return false;
  if (workstreamId !== recoveryWorkstreamLock) return false;
  return RECOVERY_TOOL_NAMES.has(toolName);
}

function gatedHandler(
  name: string,
  liveContext: () => ToolContext,
  handler: (args: never) => Promise<ToolResult>,
): (args: Record<string, unknown>) => Promise<ToolResult> {
  if (name === "exec") return (args) => handler(args as never);
  return async (args) => {
    const { roots } = liveContext();
    const call = currentCall();
    const unread = await rulesGateRefusal(
      name,
      async (virtualWorkspace) =>
        (await resolvePath(roots, virtualWorkspace)).real,
    );
    if (unread) {
      recordInboundFailure("RULES_UNREAD", name);
      return fail(unread);
    }
    const reusePending = call && isPendingTerminalPoll(name, args, call) ? null : reusePendingRefusal(name, args);
    if (reusePending) {
      recordInboundFailure("REUSE_SEARCH_PENDING", name);
      return fail(reusePending);
    }
    noteSearch(name, args);
    if (name !== "exec_command" && name !== "write_stdin")
      return handler(args as never);
    if (!call?.workstreamClaimId || !liveContext().caps.command) return handler(args as never);
    const claim = call.workstreamClaimId;
    return terminalTurn(name, args, call, async () => {
      const operation = currentCall()!;
      operation.cancellation.signal.throwIfAborted();
      const workspace = call.workstreamId ? workstreamWorkspace(call.workstreamId) : null;
      const root = workspace ? (await resolvePath(roots, workspace)).real : null;
      const snapshot = await snapshotBeforeCommand(root);
      operation.cancellation.signal.throwIfAborted();
      const admitted = await admitWorkstreamCall(claim);
      if (!admitted.ok) return fail(admissionRefusal(admitted.code));
      try {
        const refusal = reusePendingRefusal(name, args);
        if (refusal) return fail(refusal);
        operation.cancellation.signal.throwIfAborted();
        const result = await handler(args as never);
        const minted = await noteCommandMinted(snapshot);
        if (minted.length) {
          result.content.push({
            type: "text",
            text:
              `REUSE_SEARCH_PENDING: this command added ${minted.join(", ")} without a reuse record. ` +
              "Every tool except read and find is now refused until an apply_patch carries a reuse_search covering those names: " +
              "the searches you ran for existing owners, what they found and why none is reused.",
          });
        }
        return result;
      } finally {
        noteWorkstreamCallSettled(admitted.id, admitted.workstreamId);
      }
    });
  };
}

export function createRegistrar(
  server: McpServer | null,
  ctx: ToolContext,
  surface: SurfaceId,
  liveContext: () => ToolContext = () => ctx,
): SurfaceRegistrar {
  const caps = ctx.caps;
  const exposedCaps = ctx.exposedCaps ?? caps;
  const sessionToolsLive = ctx.sessionTools ?? getConfig().sessions.record;
  const agentToolsLive = ctx.agentTools ?? getConfig().multiAgent.enabled;
  const sessionToolsExposed = ctx.exposedSessionTools ?? sessionToolsLive;
  const agentToolsExposed = ctx.exposedAgentTools ?? agentToolsLive;
  const findExposed =
    ctx.exposedFind ?? (!exposedCaps.command && exposedCaps.search);
  const names: string[] = [];
  const handlers = new Map<
    string,
    { description: string; run: (args: unknown) => Promise<ToolResult> }
  >();

  return {
    ctx,
    liveContext,
    caps,
    exposedCaps,
    sessionToolsLive,
    sessionToolsExposed,
    agentToolsLive,
    agentToolsExposed,
    findExposed,
    registered: () => [...names],
    descriptions: () =>
      [...handlers].map(([name, entry]) => ({
        name,
        description: entry.description,
      })),
    async invokeNested(name, args, parent) {
      const admitted = parent.workstreamClaimId
        ? await admitWorkstreamCall(parent.workstreamClaimId)
        : null;
      if (!admitted) return fail(admissionRefusal("WORKSTREAM_CLAIM_UNRECOGNIZED"));
      if (!admitted.ok) return fail(admissionRefusal(admitted.code));
      try {
        return await dispatchNested(parent, name, args, surface, async () => {
          const entry = handlers.get(name);
          return entry
            ? entry.run(args)
            : fail(
                "UNKNOWN_TOOL: this tool is not available on this connector.",
              );
        });
      } finally {
        noteWorkstreamCallSettled(admitted.id, admitted.workstreamId);
      }
    },
    register(name, config, handler) {
      names.push(name);
      const gated = gatedHandler(
        name,
        liveContext,
        handler as (args: never) => Promise<ToolResult>,
      );
      handlers.set(name, {
        description: config.description,
        run: async (args) => {
          const parsed = await config.inputSchema.safeParseAsync(args);
          if (parsed.success)
            return gated(parsed.data as Record<string, unknown>);
          const details = parsed.error.issues
            .slice(0, 3)
            .map(
              (issue) =>
                `${issue.path.map(String).join(".").slice(0, 80) || "arguments"}: ${issue.message.slice(0, 300)}`,
            )
            .join("; ");
          return fail(`INVALID_ARGUMENTS: ${details}`);
        },
      });
      if (!server) return;
      const inputSchema = config.inputSchema.safeExtend({
        workstream_id: z
          .string()
          .min(1)
          .max(150)
          .describe(
            "The identity token returned after this chat registers/claims a logical workstream with the `workstream` setup tool. Reuse it on every ordinary Core/Desktop call under that workstream.",
          ),
      });
      server.registerTool(name, { ...config, inputSchema }, (async (
        input: Record<string, unknown>,
        mcpCtx?: McpCallContext,
      ) => {
        const { workstream_id, ...args } = input;
        if (isEmergencyRecoveryCall(name, workstream_id as string)) {
          logWarn(`EMERGENCY_RECOVERY_BYPASS tool=${name} surface=${surface}`);
          return dispatch(
            name,
            args,
            mcpCtx?.sessionId ?? null,
            requestIdOf(mcpCtx),
            surface,
            null,
            null,
            null,
            () => handler(args as never),
          );
        }
        const admitted = await admitWorkstreamCall(workstream_id as string);
        if (!admitted.ok) {
          recordInboundFailure(admitted.code, name);
          return fail(admissionRefusal(admitted.code));
        }
        try {
          await associateWorkstreamRequest(
            workstream_id as string,
            inboundRequestId(),
          );
          return await dispatch(
            name,
            args,
            mcpCtx?.sessionId ?? null,
            requestIdOf(mcpCtx),
            surface,
            admitted.id,
            workstream_id as string,
            admitted.sessionId,
            () => gated(args),
          );
        } catch (error) {
          recordInboundFailure("DISPATCH_EXCEPTION", name, error instanceof Error ? error : undefined);
          throw error;
        } finally {
          noteWorkstreamCallSettled(admitted.id, admitted.workstreamId);
        }
      }) as never);
    },
    guarded(cap, name, fn) {
      return guard(name, async () => {
        if (!liveContext().caps[cap]) {
          return fail(
            `TOOL_DISABLED: ${name} is disabled by the current Chat On Steroids permissions. ` +
              "Ask the user to enable the permission in the app, then retry. If the tool list in this conversation is stale, start a new chat.",
          );
        }
        return fn();
      });
    },
    featureDisabled(feature, setting) {
      return fail(
        `FEATURE_DISABLED: ${feature} is switched off in Chat On Steroids. ` +
          `Ask the user to enable "${setting}" in the app, then try again.`,
      );
    },
  };
}

export const MAX_HANDOFF_CHARS = 400_000;

export async function expandStored(
  sessionId: string,
  stored: StoredText,
): Promise<{ text: string; complete: boolean }> {
  if (!stored.truncated) return { text: stored.text, complete: true };
  if (stored.assetId) {
    const full = await readOverflowText(sessionId, stored.assetId);
    if (full !== null) return { text: full, complete: true };
  }
  return { text: stored.text, complete: false };
}

export function chunkText(text: string, size: number): string[] {
  if (text.length <= size) return [text];
  const parts: string[] = [];
  let current = "";
  for (const block of text.split(/\n{2,}/)) {
    const candidate = current ? `${current}\n\n${block}` : block;
    if (candidate.length <= size) {
      current = candidate;
      continue;
    }
    if (current) parts.push(current);
    if (block.length <= size) {
      current = block;
    } else {
      for (let at = 0; at < block.length; at += size)
        parts.push(block.slice(at, at + size));
      current = "";
    }
  }
  if (current) parts.push(current);
  return parts.length > 0 ? parts : [""];
}

export function formatFileInfo(info: FileInfo): string {
  const lines = [
    `path: ${info.virtualPath}`,
    `type: ${info.type}`,
    `size: ${formatBytes(info.bytes)}`,
    `modified: ${info.modified}`,
    `created: ${info.created}`,
  ];
  if (info.readOnly) lines.push("readonly: true");
  if (info.binary !== null) lines.push(`binary: ${info.binary}`);
  if (info.lines !== null) lines.push(`lines: ${info.lines}`);
  if (info.sha256) lines.push(`sha256: ${info.sha256}`);
  return lines.join("\n");
}
