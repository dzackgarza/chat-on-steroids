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
import {
  WORKSTREAM_HANDOFF_IDLE_MS,
  WORKSTREAM_LEASE_MS,
  continueWorkstream,
  startWorkstream,
  workstreamClaimLine,
  workstreamWorkspace,
  workstreamStatus,
  ORCHESTRATOR_WORKSTREAM_ID,
  workstreamIdSchema,
  type WorkstreamSetupResult,
} from "../workstreams.js";
import { workerOwnsWorkstream } from "../agents.js";
import { conversationOfRunWorkstream, noteWorkstreamClaim, tasksChanged } from "../scheduled/engine.js";
import { powerSchema } from "../scheduled/states.js";
import { drivenConversationForWorkstream, listTasks, setTask, updateDriven } from "../scheduled/tasks.js";
import { examine } from "../driven/driver.js";
import { bindWorkstreamConversation, claimedConversation } from "../workstreams.js";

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
    `\nWrite this exact line once, as an ordinary assistant prose line (not a tool argument, code block or interrupted commentary), before continuing: ${workstreamClaimLine(lock)}\n` +
    "The app uses this evidence to associate the claim with the conversation. It does not enable automatic continuation. Continue the assigned work using this claim; do not configure another driver or start another chat if the app has not yet observed the line."
  );
}

function lifecycleNotice(id: string): string {
  const row = workstreamStatus().find((candidate) => candidate.id === id);
  if (!row) return "\nLifecycle: unknown; retain your assigned work and do not configure a replacement.";
  if (workerOwnsWorkstream(id))
    return "\nLifecycle: delegated worker; the app and its prime own the worker's lifecycle. Execute the assigned subtask and report through agents action=finish.";
  const tasks = listTasks().filter((task) => task.workstream === id && task.enabled && task.target === "same_chat");
  const driver = tasks.find((task) => task.driven !== null);
  if (driver?.driven)
    return driver.driven.finished
      ? "\nLifecycle: existing driven task is recorded as finished. Do not restart it as part of claiming."
      : "\nLifecycle: an existing driven task owns continuation and recovery. Do the assigned work; call action=done only when the entire assignment is complete. Do not configure drive or cron.";
  if (tasks.length)
    return "\nLifecycle: timed same-chat schedule configured. Deliver its assigned work; a timed message is not a continual driver.";
  if (row.scope === "recurring_run")
    return "\nLifecycle: independent scheduled occurrence. Execute this run; do not create a new occurrence or driver to continue it.";
  if (row.autoAdvance || id === ORCHESTRATOR_WORKSTREAM_ID)
    return "\nLifecycle: controller-managed workstream. Its configured continuation and recovery belong to the controller; no worker lifecycle setup is needed.";
  return "\nLifecycle: identity-only workstream; registration did not configure automatic post-turn continuation. Do the assigned work in this conversation; do not configure lifecycle management unless explicitly assigned.";
}

function workstreamRefusal(
  refusal: Extract<WorkstreamSetupResult, { ok: false }>,
): string {
  switch (refusal.code) {
    case "WORKSTREAM_ALREADY_EXISTS":
      return 'That workstream is already registered. Only if you are assigned that same logical workstream, claim it with action="continue" and the same name; otherwise retain your own identity.';
    case "WORKSTREAM_PATH_TAKEN":
      return (
        `WORKSTREAM_PATH_TAKEN: workstream "${refusal.holder}" already owns that path. ` +
        `One path has one logical workstream. If your task is to execute that workstream, ` +
        `claim it with action="continue" when its current tool activity is idle, even if its automatic scheduling is paused. ` +
        `This does not prevent an independently claimed infrastructure workstream from ` +
        `repairing tooling in that approved repository; do not claim its implementation stream to do so.`
      );
    case "WORKSTREAM_HELD": {
      const held =
        "WORKSTREAM_HELD: this workstream's lock is held, either by another chat or by this chat's own earlier claim. " +
        "If this chat was already given a workstream_id for it (in a claim result or in the message that started this turn), keep using that id on your calls and do not call this tool again. " +
        `Otherwise do not work on it here; explicit handoff is available after ${WORKSTREAM_HANDOFF_IDLE_MS / 60_000} minutes without an admitted tool call, ` +
        "even if the controller paused automatic scheduling. An already-running tool call still holds the claim; " +
        "a demonstrably terminal chat may be released earlier. " +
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
      title: "Register or claim workstream identity",
      description:
        "Identity setup required before ordinary Core/Desktop calls. Use action=start with a new logical " +
        "workstream name and the repository directory it works in, to register and claim it for this chat. Use " +
        "action=continue with an already-registered name to reclaim it once no old tool call is running and its " +
        "two-minute tool-idle handoff grace has elapsed, even when its controller scheduling is paused. " +
        "The returned workstream_id is the identity " +
        "token required on every ordinary connector call. " +
        "Ordinary work uses start or continue only; then execute the assignment. Registration alone does not enable self-driving. " +
        "Control-plane action=drive is ONLY for an explicit owner assignment to configure a continually driven task, not ordinary " +
        "implementation, workstream registration, stall recovery or a request to finish the work. Once configured, the app owns " +
        "continuation and recovery. action=done is the completion signal for an already assigned driven task, only when its " +
        "entire work is actually complete. Do not configure a driver just to be able to call done.",
      inputSchema: z.object({
        action: z
          .enum(["start", "continue", "drive", "done"])
          .describe(
            "start: register and claim a new named workstream. continue: claim an already-registered named workstream. " +
              "drive: explicit lifecycle-configuration assignment only. done: completion of an existing driven task only.",
          ),
        workstream: workstreamIdSchema.describe(
          "Logical workstream name identifying the repository/task being claimed, for example research or orchestrator.",
        ),
        path: z
          .string()
          .optional()
          .describe(
            "start only, and required there: the absolute virtual path of the directory this workstream works in, " +
              "for example /research/math-notes-app. It is fixed for the life of the workstream.",
          ),
        workstream_id: z.string().optional().describe("drive and done only: the current claim; not a second registration step."),
        brief: z.string().optional().describe("drive: the full description of the work. Required the first time."),
        continuation: z.string().nullable().optional().describe("drive: the message that continues the work after a turn; null for the default."),
        power: powerSchema.optional().describe('drive: the position of ChatGPT\'s power control. Default "Extra High".'),
        stall_minutes: z.number().int().optional().describe("drive: minutes with no progress after which the app stops a turn and continues it."),
        state_files: z.array(z.string()).optional().describe("drive: up to 4 files or directories of the workspace whose text starts the next conversation."),
        reset_minutes: z.number().int().nullable().optional().describe("drive: an interval at which the app stops the work and sends the brief again; null for none."),
        enabled: z.boolean().optional().describe("drive: false stops driving the work."),
        statement: z.string().optional().describe("done: what was done, in a few sentences."),
      }),
    },
    async ({ action, workstream, path, workstream_id, brief, continuation, power, stall_minutes, state_files, reset_minutes, enabled, statement }) =>
      guard("workstream", async () => {
        const refused = (text: string) => ({
          content: [{ type: "text" as const, text }],
          isError: true,
        });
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
          return {
            content: [
              {
                type: "text" as const,
                text: `Registered and claimed workstream "${result.id}" on ${workspace} for this chat.\nUse workstream_id="${result.workstreamId}" on every ordinary Core/Desktop call while working under this identity.` + lifecycleNotice(result.id) + claimNotice(result.workstreamId) + rulesNotice(result.id),
              },
            ],
          };
        }
        if (action === "drive" || action === "done") {
          if (!workstream_id)
            return refused(`action="${action}" needs workstream_id: the token of your current claim of "${workstream}". Nothing was changed.`);
          const owner = claimedConversation(workstream, workstream_id);
          const conversation = owner.ok ? owner.conversation : owner.code === "CONVERSATION_NOT_KNOWN" ? conversationOfRunWorkstream(workstream) : null;
          if (!owner.ok && owner.code === "CLAIM_NOT_CURRENT")
            return refused(`workstream_id is not the current claim of "${workstream}". Call workstream action="continue" and use the new workstream_id. Nothing was changed.`);
          const existing = listTasks().find((task) => task.driven !== null && task.workstream === workstream);
          if (action === "done") {
            if (!existing) return refused(`"${workstream}" has no continually driven task. Nothing was changed. Report the actual work result normally; do not create a driver to signal completion.`);
            await updateDriven(existing.id, (driven) => ({ ...driven, finished: { at: Date.now(), statement: (statement ?? "").slice(0, 4_000) || "No statement." } }));
            return { content: [{ type: "text" as const, text: `The work of "${workstream}" is recorded as finished. The app sends no more messages to this chat.` }] };
          }
          if (conversation === null && !existing)
            return refused("CONVERSATION_BINDING_PENDING: the app has not associated this claim with a conversation. Nothing was changed. The workstream claim still identifies ordinary tool calls. Continue the assigned work; do not create another chat, schedule or task to bypass this app binding fault. An explicitly assigned lifecycle maintainer should diagnose the existing binding.");
          if (!existing && !brief)
            return refused('action="drive" needs `brief` the first time: the full description of the work. Nothing was changed.');
          const saved = await setTask({
            ...(existing ? { id: existing.id } : {}),
            title: existing?.title ?? `Driven work of ${workstream}`,
            prompt: brief ?? existing!.prompt, schedule: null, onceAt: null, target: "same_chat",
            conversation: existing?.conversation ?? conversation, workstream,
            ...(power !== undefined ? { power } : {}),
            ...(enabled !== undefined ? { enabled } : {}),
            driven: {
              ...(continuation !== undefined ? { continuation } : {}),
              ...(stall_minutes !== undefined ? { stallMinutes: stall_minutes } : {}),
              ...(state_files !== undefined ? { stateFiles: state_files } : {}),
              ...(reset_minutes !== undefined ? { resetMinutes: reset_minutes } : {}),
            },
          });
          if (!saved.ok) return refused(`${saved.code}: ${saved.message}`);
          await tasksChanged();
          examine(saved.task.id).catch((error: Error) => logWarn(`driven task ${saved.task.id}: ${error.stack ?? error.message}`));
          const driven = saved.task.driven!;
          return { content: [{ type: "text" as const, text: JSON.stringify({
            task: saved.task.id, conversation: saved.task.conversation, enabled: saved.task.enabled, power: saved.task.power,
            stallMinutes: driven.stallMinutes, stateFiles: driven.stateFiles, resetMinutes: driven.resetMinutes,
            note: "The app continues this work after each turn that ends, rescues the chat when it stalls, and moves the work to a new conversation when this one is too long. Call workstream action=done when the whole work is finished.",
          }, null, 2) }] };
        }
        if (path)
          return refused(
            'action="continue" takes no `path`: a workstream keeps the directory it was started on.',
          );
        const result = await continueWorkstream(workstream);
        if (!result.ok) return refused(workstreamRefusal(result));
        noteWorkstreamClaim(result.id);
        const drivenChat = drivenConversationForWorkstream(result.id);
        if (drivenChat !== null) await bindWorkstreamConversation(result.workstreamId, drivenChat);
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
