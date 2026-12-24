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
  WORKSTREAM_HANDOFF_IDLE_MS,
  WORKSTREAM_LEASE_MS,
  continueWorkstream,
  completeWorkstreamClaim,
  startWorkstream,
  workstreamClaimLine,
  associateWorkstreamRequest,
  workstreamWorkspace,
  logicalWorkstreamName,
  workstreamExecutionReference,
  WORKSTREAM_OUTCOME_INSTRUCTION,
  workstreamIdSchema,
  type WorkstreamSetupResult,
} from "../workstreams.js";
import { workerOwnsWorkstream } from "../agents.js";
import { noteWorkstreamClaim } from "../scheduled/engine.js";
import { getConfig } from "../config.js";

function rulesNotice(id: string): string {
  const workspace = workstreamWorkspace(id);
  if (!workspace) return "";
  const rules = `${workspace.replace(/\/+$/, "")}/AGENTS.md`;
  return `\nFirst call read with paths=["${rules}"]. If the file exists, read all lines and follow its instructions before using other tools. If it does not exist, locate and follow the applicable project rules.`;
}

function claimNotice(lock: string): string {
  return `\n${workstreamClaimLine(lock)}\nUse that value as workstream_id on ordinary Core/Desktop calls.`;
}

function lifecycleNotice(id: string): string {
  if (workerOwnsWorkstream(id))
    return "\nReport the assigned subtask's result using agents action=finish.";
  return "\n" + WORKSTREAM_OUTCOME_INSTRUCTION;
}

interface WorkstreamRefusal {
  text: string;
  error: string;
}

function workstreamRefusal(
  refusal: Extract<WorkstreamSetupResult, { ok: false }>,
): WorkstreamRefusal {
  switch (refusal.code) {
    case "WORKSTREAM_ALREADY_EXISTS":
      return {
        error: "workstream_already_exists",
        text: 'That workstream is already registered. Only if you are assigned that same logical workstream, claim it with action="continue" and the same name; otherwise retain your own identity.',
      };
    case "WORKSTREAM_CONVERSATION_TAKEN":
      return {
        error: "workstream_conversation_taken",
        text: `WORKSTREAM_CONVERSATION_TAKEN: workstream "${refusal.holder}" already owns that conversation. Retain the existing owner association.`,
      };
    case "WORKSTREAM_PATH_TAKEN":
      return {
        error: "workstream_path_taken",
        text:
          `WORKSTREAM_PATH_TAKEN: workstream "${refusal.holder}" already owns that path. ` +
          `One path has one logical workstream. If your task is to execute that workstream, ` +
          `claim it with action="continue" only when it is active and available. ` +
          `This does not prevent an independently claimed infrastructure workstream from ` +
          `repairing tooling in that approved repository; do not claim its implementation stream to do so.`,
      };
    case "WORKSTREAM_HELD": {
      const held =
        "WORKSTREAM_HELD: no eligible claim slot of this workstream is available. This does not establish that another claimant exists. " +
        "If this chat was already given a workstream_id for it (in a claim result or in the message that started this turn), check the exact value against your claim line and use that id on ordinary calls; do not call this tool again to correct a mistyped token. " +
        `Otherwise do not work on it here; explicit handoff is available after ${WORKSTREAM_HANDOFF_IDLE_MS / 60_000} minutes without an admitted tool call. ` +
        "An already-running tool call still holds the claim. " +
        "The `sleep` named below is this connector's own tool, not a shell command. ";
      const recheckSeconds = Math.min(SLEEP_MAX_SECONDS, 20);
      if (refusal.freesAt == null)
        return {
          error: "workstream_held",
          text:
            held +
            `No claim slot is currently available. Call \`sleep\` with seconds=${recheckSeconds}, then call this tool with action="continue" again. Do not end your turn.`,
        };
      const seconds = Math.min(
        recheckSeconds,
        Math.max(1, Math.ceil((refusal.freesAt - Date.now()) / 1000) + 1),
      );
      return {
        error: "workstream_held",
        text:
          held +
          `It frees at ${new Date(refusal.freesAt).toISOString()}. Call \`sleep\` with seconds=${seconds}, then call this tool with action="continue" again. ` +
          "If its holder makes another call first, you get this refusal again with a later time; repeat. Do not end your turn.",
      };
    }
    case "WORKSTREAM_NOT_FOUND":
      return {
        error: "workstream_not_found",
        text: 'No workstream has that name. Check the name you were given; to create a new one, call this tool with action="start".',
      };
    case "WORKSTREAM_UNAVAILABLE":
      return {
        error: "workstream_unavailable",
        text:
          "WORKSTREAM_UNAVAILABLE: no claim acquired. This workstream is temporarily unavailable. " +
          "Call sleep with seconds=20, then retry the same claim before using tools for this workstream.",
      };
    case "INVALID_CLAIM_TOKEN":
      return {
        error: "invalid_claim_token",
        text:
          "invalid_claim_token: the claim token is missing or does not match this workstream. No claim was issued. " +
          "Use the exact claim_token from the assigned workstream setup without changing it.",
      };
    case "ISOLATED_WORKSPACE_CLEANED":
      return {
        error: "isolated_workspace_cleaned",
        text:
          "isolated_workspace_cleaned: the isolated workspace of this workstream was cleaned and is terminal. No claim was issued and no workspace was created. A fresh isolated launch is required.",
      };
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

  const registrar = createRegistrar(server, ctx, surface, liveContext);
  if (surface === "core") {
    registerCoreTools(registrar);
    registerCodeMode(registrar, (name, args, parent) => {
      const nested = createRegistrar(null, liveContext(), surface, liveContext);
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
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        const slept = Math.round((Date.now() - started) / 1000);
        return {
          content: [
            {
              type: "text" as const,
              text: signal.aborted
                ? `Cancelled after ${slept} s.`
                : `Slept ${slept} s. It is now ${new Date().toISOString()}.`,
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
        "Claim a workstream to obtain the workstream_id required by ordinary tools. Release it with done when the assignment is complete.",
      inputSchema: z.object({
        action: z
          .enum(["start", "continue", "done"])
          .describe(
            "start: register and claim a new workstream; continue: claim an assigned existing workstream; done: finish the current assignment and release your current claim.",
          ),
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
        workstream_id: z
          .string()
          .optional()
          .describe("done: your current workstream claim, required."),
        claim_token: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "continue: the per-workstream claim token supplied in the assigned workstream setup when strict admission is enabled.",
          ),
        statement: z
          .string()
          .max(4000)
          .optional()
          .describe("done: optional substantive completion result."),
      }),
    },
    async ({ action, workstream, path, workstream_id, statement, claim_token }) =>
      guard("workstream", async () => {
        const refused = (text: string, error?: string) => ({
          content: [{ type: "text" as const, text }],
          isError: true,
          ...(error ? { structuredContent: { error } } : {}),
        });
        if (action === "done") {
          if (path !== undefined || !workstream_id || claim_token !== undefined)
            return refused(
              "done requires your current workstream_id and takes no path. No workstream was released. Retry done with your current workstream_id and omit path.",
            );
          const result = await completeWorkstreamClaim(
            workstream,
            workstream_id,
            statement,
          );
          if (result === "not_current")
            return refused(
              "The claim is not current. No workstream was released. Start or continue the assigned workstream to obtain its current workstream_id, then retry done with that claim.",
            );
          if (result === "busy")
            return refused(
              "Ordinary tool calls under this workstream are still running. No workstream was released. Wait for those calls to finish, then retry done with the same current workstream_id.",
            );
          if (result === "transition_pending")
            return refused(
              "The claim was not released. Retry done after the pending operation finishes.",
            );
          return {
            content: [
              {
                type: "text" as const,
                text: "Assignment complete; claim released.",
              },
            ],
          };
        }
        if (workstream_id !== undefined || statement !== undefined)
          return refused(
            "workstream_id and statement are only used with done.",
          );
        if (action === "start") {
          if (claim_token !== undefined)
            return refused("claim_token is only used with action=continue.");
          if (getConfig().requirePreProvisionedWorkstreams)
            return refused(
              "workstream_start_disabled: starting a new workstream is disabled while requirePreProvisionedWorkstreams is enabled. Use the pre-provisioned workstream and its claim_token.",
              "workstream_start_disabled",
            );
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
          if (!result.ok) {
            const refusal = workstreamRefusal(result);
            return refused(refusal.text, refusal.error);
          }
          await associateWorkstreamRequest(
            result.workstreamId,
            inboundRequestId(),
          );
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `Registered and claimed workstream "${result.id}" on ${workspace}.` +
                  claimNotice(result.workstreamId) +
                  lifecycleNotice(result.id) +
                  `\nIf you must reclaim this workstream, use action="continue" and workstream="${workstreamExecutionReference(result.id)}". Use workstream="${logicalWorkstreamName(result.id)}" with done.` +
                  rulesNotice(result.id),
              },
            ],
          };
        }
        if (path)
          return refused(
            'action="continue" takes no `path`: a workstream keeps the directory it was started on.',
          );
        const result = await continueWorkstream(workstream, Date.now(), claim_token ?? null);
        if (!result.ok) {
          const refusal = workstreamRefusal(result);
          return refused(refusal.text, refusal.error);
        }
        await associateWorkstreamRequest(
          result.workstreamId,
          inboundRequestId(),
        );
        noteWorkstreamClaim(result.id);
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Claimed workstream "${logicalWorkstreamName(result.id)}".` +
                claimNotice(result.workstreamId) +
                lifecycleNotice(result.id) +
                `\nIf you must reclaim this workstream, use action="continue" and workstream="${workstreamExecutionReference(result.id)}". Use workstream="${logicalWorkstreamName(result.id)}" with done.` +
                rulesNotice(result.id),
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
