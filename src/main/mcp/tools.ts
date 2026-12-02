
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createRegistrar, guard, type ToolContext } from "./kernel.js";
import { registerCoreTools } from "./tools-core.js";
import { registerDesktopTools } from "./tools-desktop.js";
import { registerCodeMode } from "./code-mode-tool.js";
import { surfaceDefinition, type SurfaceId } from "./surfaces.js";
import { serverInstructions } from "./instructions.js";
import { APP_VERSION } from "./../version.js";
import { rawPromises as fs } from "../rawfs.js";
import { SandboxError, resolvePath, toVirtualPath } from "../sandbox.js";
import { logWarn } from "../logger.js";
import { inboundRequestId } from "./inbound.js";
import {
  WORKSTREAM_LEASE_MS,
  continueWorkstream,
  completeWorkstreamClaim,
  startWorkstream,
  workstreamClaimLine,
  associateWorkstreamRequest,
  workstreamWorkspace,
  workstreamStatus,
  WORKSTREAM_OUTCOME_INSTRUCTION,
  workstreamIdSchema,
  type WorkstreamSetupResult,
} from "../workstreams.js";
import { workerOwnsWorkstream } from "../agents.js";

function rulesNotice(id: string): string {
  const workspace = workstreamWorkspace(id);
  if (!workspace) return "";
  const rules = `${workspace.replace(/\/+$/, "")}/AGENTS.md`;
  return (
    `\nYour next call: read with paths=["${rules}"], continuing until every line is read if that file exists; then follow it and carry on. ` +
    "`read` is a tool of this same connector, beside `workstream`, `exec_command` and `apply_patch`. If it is not " +
    "among the tools you have loaded, look it up in this connector by the name `read` and call it; a tool you have not " +
    "looked up yet is not a missing tool. " +
    "If it exists, the app refuses every tool except read, find and view_image until this chat has read every line. If it does not exist, locate and follow the actual repository rules. " +
    "Reading it is a step to do, not a blocker to report: never end your turn on it."
  );
}

function claimNotice(lock: string): string {
  return (
    `\n${workstreamClaimLine(lock)}\n` +
    "The app associates this claim using connector request evidence. Continue the assigned work with this claim."
  );
}

function lifecycleNotice(id: string): string {
  const row = workstreamStatus().find((candidate) => candidate.id === id);
  if (!row) return "\nWorkstream lifecycle unknown. Retain your assignment.";
  if (workerOwnsWorkstream(id))
    return "\nRole: delegated worker. Execute the assigned subtask and report through agents action=finish; do not create another swarm.";
  return `\nRole: ${row.role}. Assignment revision: ${row.assignment.revision}. The application owns recovery and continuation; do not create a second driver. ` + WORKSTREAM_OUTCOME_INSTRUCTION;
}

function workstreamRefusal(
  refusal: Extract<WorkstreamSetupResult, { ok: false }>,
): string {
  switch (refusal.code) {
    case "WORKSTREAM_ALREADY_EXISTS":
      return 'That workstream is already registered. Only if you are assigned that same logical workstream, claim it with action="continue" and the same name; otherwise retain your own identity.';
    case "WORKSTREAM_CONVERSATION_TAKEN":
      return `WORKSTREAM_CONVERSATION_TAKEN: workstream "${refusal.holder}" already owns that conversation. Retain the existing owner association.`;
    case "WORKSTREAM_PATH_TAKEN":
      return (
        `WORKSTREAM_PATH_TAKEN: workstream "${refusal.holder}" already owns that path. ` +
        `One path has one logical workstream. If your task is to execute that workstream, ` +
        `claim it with action="continue" only when it is active and available. ` +
        `This does not prevent an independently claimed infrastructure workstream from ` +
        `repairing tooling in that approved repository; do not claim its implementation stream to do so.`
      );
    case "WORKSTREAM_HELD": {
      const held =
        "WORKSTREAM_HELD: this workstream's lock is held, either by another chat or by this chat's own earlier claim. " +
        "If this chat was already given a workstream_id for it (in a claim result or in the message that started this turn), keep using that id on your calls and do not call this tool again. " +
        "Otherwise do not work on it here; the ordinary lease expires five minutes after its holder's last call, " +
        "but the controller can release a terminal chat immediately after observing ChatGPT's typed error. " +
        "The `sleep` named below is this connector's own tool, not a shell command. ";
      const recheckSeconds = Math.min(SLEEP_MAX_SECONDS, 20);
      if (refusal.freesAt == null)
        return (
          held +
          `A tool call under it is running now. Call \`sleep\` with seconds=${recheckSeconds}, then call this tool with action="continue" again. Do not end your turn.`
        );
      const seconds = Math.min(
        recheckSeconds,
        Math.max(1, Math.ceil((refusal.freesAt - Date.now()) / 1000) + 1),
      );
      return (
        held +
        `It frees at ${new Date(refusal.freesAt).toISOString()}. Call \`sleep\` with seconds=${seconds}, then call this tool with action="continue" again. ` +
        "If its holder makes another call first, you get this refusal again with a later time; repeat. Do not end your turn."
      );
    }
    case "WORKSTREAM_NOT_FOUND":
      return 'No workstream has that name. Check the name you were given; to create a new one, call this tool with action="start".';
    case "WORKSTREAM_UNAVAILABLE":
      return (
        "WORKSTREAM_UNAVAILABLE: the controller has fenced this workstream for an archive/recovery transition. " +
        "This does NOT prove a successor chat has opened, claimed the workstream, or performed any work. " +
        "Do not edit its repository under a different claim; retry the normal workstream claim once the transition has completed."
      );
    case "WORKSTREAM_PAUSED":
      return (
        "WORKSTREAM_PAUSED: the owner has paused this workstream. Do not claim it or " +
        "perform its implementation work; only the owner may resume it. " +
        "This refusal applies to that workstream alone. If the task is to repair separate " +
        "orchestration, QC, repository tooling or another independent workstream, continue " +
        "under the already-authorized identity for that task. A paused implementation " +
        "workstream is not a blocker to independent infrastructure repair."
      );
  }
}

export function buildServer(
  ctx: ToolContext,
  surface: SurfaceId,
  liveContext: () => ToolContext = () => ctx,
): McpServer {
  const definition = surfaceDefinition(surface);
  const server = new McpServer(
    { name: definition.serverName, version: APP_VERSION },
    {
      capabilities: { tools: {} },
      instructions: serverInstructions(ctx, surface),
    },
  );

  if (surface === "core") {
    registerWorkstreamSetupTool(server, liveContext);
    registerSleepTool(server);
  }

  const registrar = createRegistrar(server, ctx, surface);
  if (surface === "core") {
    registerCoreTools(registrar);
    registerCodeMode(registrar, (name, args, parent) => {
      const nested = createRegistrar(null, liveContext(), surface);
      registerCoreTools(nested);
      return nested.invokeNested(name, args, parent);
    });
  } else {
    registerDesktopTools(registrar);
  }

  const declared = new Set(definition.tools);
  for (const name of registrar.registered()) {
    if (!declared.has(name)) {
      logWarn(
        `MCP surface ${surface} registered "${name}", which it does not declare — check surfaces.ts`,
      );
    }
  }

  return server;
}

const SLEEP_MAX_SECONDS = WORKSTREAM_LEASE_MS / 1000;

function registerSleepTool(server: McpServer): void {
  server.registerTool(
    "sleep",
    {
      title: "Wait",
      description:
        `Wait the given number of seconds, then return. Needs no workstream_id. Use it to wait for a time the app told you, ` +
        `for example a held workstream lock to free, instead of ending your turn. It does not renew your workstream lock. ` +
        `At most ${SLEEP_MAX_SECONDS} seconds per call.`,
      inputSchema: z.object({
        seconds: z
          .number()
          .int()
          .min(1)
          .max(SLEEP_MAX_SECONDS)
          .describe(`Seconds to wait, 1 to ${SLEEP_MAX_SECONDS}.`),
      }),
    },
    async ({ seconds }, ctx) =>
      guard("sleep", async () => {
        const signal = ctx.mcpReq.signal;
        const started = Date.now();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, seconds * 1000);
          signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        const slept = Math.round((Date.now() - started) / 1000);
        return {
          content: [
            {
              type: "text" as const,
              text: signal.aborted ? `Cancelled after ${slept} s.` : `Slept ${slept} s. It is now ${new Date().toISOString()}.`,
            },
          ],
        };
      }),
  );
}

function registerWorkstreamSetupTool(
  server: McpServer,
  liveContext: () => ToolContext,
): void {
  server.registerTool(
    "workstream",
    {
      title: "Claim or release workstream identity",
      description:
        "Claim your own assigned workstream, perform the work, and release it with done when the assignment is complete. " +
        "The app owns its conversation association, continuation, recovery and replacement.",
      inputSchema: z.object({
        action: z.enum(["start", "continue", "done"]).describe("start: register and claim a new workstream; continue: claim an assigned existing workstream; done: finish the current assignment and release your current claim."),
        workstream: workstreamIdSchema.describe(
          "Logical workstream name identifying the assigned repository or task.",
        ),
        path: z
          .string()
          .optional()
          .describe(
            "start only, and required there: the absolute virtual path of the directory this workstream works in, " +
              "for example /research/math-notes-app. It is fixed for the life of the workstream.",
          ),
        workstream_id: z.string().optional().describe("done: your current workstream claim, required."),
        statement: z.string().max(4000).optional().describe("done: optional substantive completion result."),
      }),
    },
    async ({ action, workstream, path, workstream_id, statement }) =>
      guard("workstream", async () => {
        const refused = (text: string) => ({
          content: [{ type: "text" as const, text }],
          isError: true,
        });
        if (action === "done") {
          if (path || !workstream_id) return refused("done requires your current workstream_id and takes no path.");
          const result = await completeWorkstreamClaim(workstream, workstream_id, statement);
          if (result === "not_current") return refused("The claim is not current. No workstream was released.");
          if (result === "busy") return refused("Ordinary tool calls under this workstream are still running. Finish them before releasing the claim.");
          if (result === "transition_pending") return refused("An execution transition is still pending. The app must settle it before the claim can be released.");
          return { content: [{ type: "text" as const, text: "Assignment complete; claim released. Automatic continuation of this assignment is stopped. The workstream and its history remain available for a later explicit claim." }] };
        }
        if (workstream_id !== undefined || statement !== undefined)
          return refused("workstream_id and statement are only used with done.");
        if (action === "start") {
          if (!path)
            return refused(
              'action="start" requires `path`: the absolute virtual path of the directory this workstream works in.',
            );
          let workspace: string;
          try {
            const resolved = await resolvePath(liveContext().roots, path);
            if (!(await fs.stat(resolved.real)).isDirectory())
              return refused(`${resolved.virtual} is not a directory.`);
            workspace = resolved.virtual;
          } catch (error) {
            if (error instanceof SandboxError) return refused(error.message);
            throw error;
          }
          const result = await startWorkstream(workstream, workspace);
          if (!result.ok) return refused(workstreamRefusal(result));
          await associateWorkstreamRequest(result.workstreamId, inboundRequestId());
          return {
            content: [
              {
                type: "text" as const,
                text: `Registered and claimed workstream "${result.id}" on ${workspace} for this chat.\nUse workstream_id="${result.workstreamId}" on every ordinary Core/Desktop call while working under this identity.` + lifecycleNotice(result.id) + claimNotice(result.workstreamId) + rulesNotice(result.id),
              },
            ],
          };
        }
        if (path)
          return refused(
            'action="continue" takes no `path`: a workstream keeps the directory it was started on.',
          );
        const result = await continueWorkstream(workstream);
        if (!result.ok) return refused(workstreamRefusal(result));
        await associateWorkstreamRequest(result.workstreamId, inboundRequestId());
        return {
          content: [
            {
              type: "text" as const,
              text: `Claimed existing workstream "${result.id}" for this chat.\nUse workstream_id="${result.workstreamId}" on every ordinary Core/Desktop call while working under this identity.` + lifecycleNotice(result.id) + claimNotice(result.workstreamId) + rulesNotice(result.id),
            },
          ],
        };
      }),
  );
}

export { toVirtualPath };
export type { ToolContext };
export {
  chunkText,
  lastToolCallAt,
  resetToolClock,
  transportIdentityStatus,
} from "./kernel.js";
