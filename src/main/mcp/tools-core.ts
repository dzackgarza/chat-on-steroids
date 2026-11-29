import { rawPromises as fs } from '../rawfs.js';
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import { z } from 'zod';
import { DEFAULT_READ_BYTES, MAX_READ_BYTES, formatBytes } from '../fsops.js';
import { BinaryReadError, listDirectoryLevel, readTextFile, statInfo, walkFiles } from '../codex/read-backend.js';
import {
  VIEW_IMAGE_DESCRIPTION,
  VIEW_IMAGE_PATH_DESCRIPTION,
  ViewImageError,
  viewImage
} from '../codex/view-image.js';
import { logInfo } from '../logger.js';
import { SandboxError, isNativeWindowsPath, resolvePath, strayVirtualPath } from '../sandbox.js';
import { currentWorkspace } from '../workspace.js';
import type { Capabilities, Root } from '../../shared/types.js';
import type { FileChange } from '../../shared/session.js';
import { DEFAULT_EXCLUDES, MAX_CONTENT_FILE_BYTES, globToRegExp, search, searchOneFile } from '../search.js';
import {
  ApplyPatchError,
  PatchParseError,
  executeApplyPatch,
  parsePatch,
  verifyApplyPatchArgs,
  type AppliedPatchDelta,
  type Hunk,
  type PatchPathResolver
} from '../codex/apply-patch/index.js';
import { DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE } from '../codex/apply-patch/mode.js';
import { maybeParseApplyPatchForExec } from '../codex/apply-patch/invocation.js';
import { composeCommandBatch, parseCommandBatchSections } from '../codex/command-batch.js';
import { formatExecOutputForModel, newStreamOutput } from '../codex/exec-output.js';
import { DEFAULT_TRUNCATION_POLICY, EXEC_OUTPUT_CEILING_POLICY, unifiedExecManager } from '../codex/manager.js';
import {
  execOwnershipDenied,
  forgetExecOwner,
  noteExecOwner
} from '../codex/ownership.js';
import {
  UnifiedExecError,
  applyUnifiedExecEnv,
  execCommandResponseText,
  execCommandStructuredOutput,
  type ExecCommandToolOutput
} from '../codex/unified-exec.js';
import {
  DEFAULT_EXEC_YIELD_TIME_MS,
  DEFAULT_TTY,
  DEFAULT_WRITE_STDIN_YIELD_TIME_MS
} from '../codex/unified-exec-constants.js';
import { defaultUserShell, deriveExecArgs, getShellByModelProvidedPath, shlexJoin } from '../codex/shell.js';
import {
  APPLY_PATCH_ARGUMENT_DESCRIPTION,
  APPLY_PATCH_DESCRIPTION,
  EXEC_COMMAND_CMD_DESCRIPTION,
  EXEC_COMMAND_CMDS_DESCRIPTION,
  EXEC_COMMAND_DESCRIPTION,
  EXEC_COMMAND_LOGIN_DESCRIPTION,
  EXEC_COMMAND_SHELL_DESCRIPTION,
  EXEC_COMMAND_TTY_DESCRIPTION,
  EXEC_COMMAND_WORKDIR_DESCRIPTION,
  EXEC_COMMAND_YIELD_TIME_DESCRIPTION,
  MAX_OUTPUT_TOKENS_DESCRIPTION,
  WRITE_STDIN_CHARS_DESCRIPTION,
  WRITE_STDIN_DECLARE_PERSISTENT_DESCRIPTION,
  WRITE_STDIN_DESCRIPTION,
  WRITE_STDIN_SESSION_ID_DESCRIPTION,
  WRITE_STDIN_YIELD_TIME_DESCRIPTION
} from '../codex/tool-specs.js';
import { lineDelta } from '../diffstat.js';
import {
  benignExitNote,
  bindBundledRipgrep,
  execRecoveryHints,
  nonZeroExitIsBenign,
  normalizeShellCommand,
  repairPowerShellQuoting,
  withExecNotes
} from '../exec-hints.js';
import { childEnv } from '../exec.js';
import { locateRipgrep } from '../ripgrep.js';
import { ensureDevToolchain } from '../toolchain.js';
import {
  agentForCaller,
  noteAgentContextTokens,
  persistCriticalSwarmNow,
  PRIME_ID,
  requestWorkerBootstraps,
  requestWorkerRevivals,
  statusForCaller,
  stageFinishAgent,
  stageMessages,
  stageSpawn,
  swarmRunning,
  swarmStateForCaller,
  type Caller
} from '../agents.js';
import { workstreamConversation, workstreamRole } from '../workstreams.js';
import { claimedConversation } from '../workstreams.js';
import { conversationOfRunWorkstream, runNow, tasksChanged, timerStatus } from '../scheduled/engine.js';
import { reportText } from '../scheduled/report.js';
import { powerSchema } from '../scheduled/states.js';
import { approvedWorkspace } from '../scheduled/routes.js';
import { deleteTask, getTask, listTasks, nextOccurrence, setTask, setTaskEnabled } from '../scheduled/tasks.js';
import {
  currentCall,
  noteChanges,
  noteCount,
  noteDetail,
  noteExec
} from './call-context.js';
import { noteRulesRead } from '../rules-gate.js';
import { reuseGateRefusal, settlePendingThroughPatch } from '../reuse-gate.js';
import { recordAgentMessage } from '../session/recorder.js';
import { findSessionByConversation } from '../session/store.js';
import {
  adoptAgent,
  fail,
  formatFileInfo,
  friendlyError,
  guard,
  ok,
  pathArg,
  lineNumberArg,
  resolveCwd,
  resolveIn,
  type SurfaceRegistrar,
  type ToolResult
} from './kernel.js';
import { registerSessionTool as registerSessionSearchReadTool } from './session-tool.js';

const REUSE_SEARCH_SCHEMA = z
              .array(
                z
                  .object({
                    names: z.array(z.string().min(1)).min(1).describe('The new names or new file paths this entry accounts for.'),
                    searched: z
                      .array(z.string().min(1))
                      .min(1)
                      .describe('Searches you actually ran in this chat, quoted as run: a find query or the rg/grep/fd/ast-grep/probe command. Search for the concept and its likely owners, not for the new name.'),
                    found: z.string().describe('Existing code those searches turned up, with paths, or "nothing relevant".'),
                    why_new: z.string().describe('Why nothing found is reused or extended instead.')
                  })
                  .strict()
              );

const MAX_DIR_ENTRIES = 200;
const MAX_GLOB_MATCHES = 20;
const MAX_READ_TARGETS = 40;
const GLOB_SCAN_LIMIT = 5_000;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const int32Number = z
  .number()
  .refine((value) => Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647);
const unsignedIntegerNumber = z.number().refine((value) => Number.isSafeInteger(value) && value >= 0);
const excludeFolderPattern = z
  .string()
  .min(1)
  .max(100)
  .refine(
    (value) =>
      !/[\\/]/.test(value) &&
      (value.indexOf('*') === -1 || (value.endsWith('*') && value.indexOf('*') === value.length - 1)),
    'exclude entries must be folder names with at most one trailing * prefix wildcard'
  );

const unifiedExecOutputSchema = z
  .object({
    chunk_id: z.string().optional().describe('Chunk identifier included when the response reports one.'),
    wall_time_seconds: z.number().describe('Elapsed wall time spent waiting for output in seconds.'),
    exit_code: z.number().optional().describe('Process exit code when the command finished during this call.'),
    session_id: z
      .number()
      .optional()
      .describe('Session identifier to pass to write_stdin when the process is still running.'),
    original_token_count: z.number().optional().describe('Approximate token count before output truncation.'),
    output: z.string().describe('Command output text, possibly truncated.')
  })
  .strict();

let toolchainLogged = false;

function execChildEnvironment(): NodeJS.ProcessEnv {
  const env = childEnv();
  const added = ensureDevToolchain(env);
  if (added.length > 0 && !toolchainLogged) {
    toolchainLogged = true;
    logInfo(`exec_command: filled in unset toolchain variables (${added.join(', ')})`);
  }
  return applyUnifiedExecEnv(env);
}

export function registerCoreTools(reg: SurfaceRegistrar): void {
  const { ctx, caps, exposedCaps } = reg;

  reg.register(
    'recurring_tasks',
    {
      title: 'Lifecycle administration: schedule independent new-chat tasks',
      description:
        'CONTROL PLANE ONLY: use only for an explicit assignment to manage independent scheduled jobs. Never use ' +
        'this to continue, rescue, delegate or replace your own workstream, including when its conversation binding is missing. ' +
        'Each occurrence of a task opens a new ChatGPT conversation, sends the ' +
        'full task prompt with the power setting of the task, and gives the run a workstream of its own. An earlier ' +
        'run is never continued or replaced. A schedule is a five-field cron expression on the clock of this ' +
        'computer; action=list prints that clock. Use set to make or change a task; list for the tasks, their next ' +
        'occurrence and their last runs; runs for more runs of one task; enable, disable and delete; run_now to ' +
        'start one run at once. An ordinary workstream is not a recurring task.',
      inputSchema: z.object({
        action: z.enum(['set', 'list', 'runs', 'enable', 'disable', 'delete', 'run_now']),
        id: z.string().optional().describe('The task id. Required for runs, enable, disable, delete and run_now, and to change a task with set.'),
        title: z.string().optional().describe('set: the name of the task.'),
        prompt: z.string().optional().describe('set: the full text that each run sends as the first message of its new chat.'),
        expression: z.string().optional().describe('set: a five-field cron expression on the clock of this computer, for example "15 * * * *".'),
        power: powerSchema.optional().describe('set: the position of ChatGPT\'s power control for each run. Default "Extra High".'),
        model: z.string().nullable().optional().describe(
          'set: an exact model slug that the send request must name, or null to use the model of the power position.'),
        workspace: z.string().nullable().optional().describe(
          'set: an approved local repository directory for the workstream of each run; null clears it.'),
        enabled: z.boolean().optional().describe('set: whether the task runs.'),
        limit: z.number().int().min(1).max(50).optional().describe('runs: how many of the newest runs to show. Default 8.'),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ action, id, title, prompt, expression, power, model, workspace, enabled, limit }) =>
      guard('recurring_tasks', async () => {
        if (workstreamRole(currentCall()?.workstreamId ?? '') !== 'orchestrator')
          return fail('ROLE_BOUNDARY: scheduling is a designated orchestration operation, not worker continuation.');
        if (action === 'list') return ok(reportText());
        if (!id && action !== 'set')
          return fail('RECURRING_TASK_ID_REQUIRED: this action needs the id of a task. Use action=list to read the ids, or action=set with no id to make a new task. Nothing was changed.');
        const drivenTask = id ? getTask(id) : null;
        if (drivenTask?.driven)
          return fail(`RECURRING_TASK_IS_DRIVEN: ${id} is the continually driven task "${drivenTask.title}", not an independent recurring job. Nothing was changed. Leave its existing execution authority intact; only explicitly assigned lifecycle configuration may change its driver.`);
        if (action === 'runs') {
          const task = getTask(id!);
          if (!task || task.target !== 'new_chat')
            return fail('RECURRING_TASK_NOT_FOUND: no task has that id. Use action=list to read the ids. Nothing was changed.');
          return ok(reportText(limit ?? 8, Date.now(), (entry) => entry.id === task.id));
        }
        if (action === 'enable' || action === 'disable') {
          if (!(await setTaskEnabled(id!, action === 'enable')))
            return fail('RECURRING_TASK_NOT_FOUND: no task has that id. Use action=list to read the ids. Nothing was changed.');
          await tasksChanged();
          return ok(action === 'enable'
            ? `Task ${id} is enabled. Its next occurrence starts a new chat.`
            : `Task ${id} is disabled. No new run starts. A run that has not sent its message yet stops; a run that sent it continues to its end.`);
        }
        if (action === 'delete') {
          if (!(await deleteTask(id!)))
            return fail('RECURRING_TASK_NOT_FOUND: no task has that id. Use action=list to read the ids. Nothing was changed.');
          await tasksChanged();
          return ok(`Task ${id} is deleted. No new run starts. A run that has not sent its message yet stops; a run that sent it continues to its end.`);
        }
        if (action === 'run_now') {
          const started = await runNow(id!);
          return started.ok
            ? ok(`Run ${started.run.id} of task ${id} started. The app opens a new chat for it now. Use action=list to read its status.`)
            : fail(`${started.code}: ${started.message} No run started.`);
        }

        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (id !== undefined && getTask(id)?.target === 'same_chat')
          return fail('RECURRING_TASK_IS_SAME_CHAT: that id is a timed message schedule of a chat, not an independent recurring job. Nothing was saved.');
        let checked: string | null | undefined = workspace;
        if (typeof workspace === 'string') {
          const approved = await approvedWorkspace(workspace);
          if (!approved.ok)
            return fail(`RECURRING_TASK_WORKSPACE_NOT_USABLE: ${approved.message} Give a directory inside an approved folder, or send no workspace. Nothing was saved.`);
          checked = approved.workspace;
        }
        const saved = await setTask({ id, title, prompt, schedule: expression, power, model, workspace: checked, enabled, target: 'new_chat' });
        if (!saved.ok) return fail(`${saved.code}: ${saved.message} Nothing was saved.`);
        const timer = await tasksChanged();
        return ok(JSON.stringify({
          ...saved.task,
          nextAt: saved.task.enabled ? new Date(nextOccurrence(saved.task, Date.now()) ?? 0).toISOString() : null,
          clock: zone,
          timer: timer.error === null ? 'installed' : `not installed: ${timer.error}`,
          timerStopped: timerStatus().stopped,
        }, null, 2));
      }),
  );

  reg.register(
    'cron',
    {
      title: 'Lifecycle administration: schedule timed messages into this chat',
      description:
        'CONTROL PLANE ONLY: use only for an explicit request for time-based messages into this conversation. ' +
        'Not a workstream continuation, stall recovery, or substitute for a driver. An ordinary worker must not ' +
        'schedule itself to continue working. Make, list and remove schedules that send a message into this same conversation. The app sends each ' +
        'message when the chat is not generating. A message that is due while the turn of the last scheduled message ' +
        'still runs is skipped. When ChatGPT says that this conversation is too long, the app starts a new ' +
        'conversation with the continuation message (or the message) and moves the schedule to it. Use set with ' +
        'one of expression (five-field cron on the clock of this computer), at or after_seconds; list; remove with ' +
        'an id; disable to delete all schedules of this chat.',
      inputSchema: z.object({
        action: z.enum(['set', 'list', 'remove', 'disable']),
        id: z.string().optional().describe('remove: the schedule to delete. set: the schedule to change.'),
        expression: z.string().optional().describe('set: a five-field cron expression on the clock of this computer, for example "0 9 * * 1-5".'),
        at: z.string().optional().describe('set: one later instant in ISO 8601 with Z or an offset.'),
        after_seconds: z.number().int().optional().describe('set: one instant this many seconds from now.'),
        message: z.string().optional().describe('set: the full message to send into this chat.'),
        continuation: z.string().nullable().optional().describe(
          'set: the first message of the new conversation when this one is too long; null: the message.'),
        power: powerSchema.optional().describe('set: the position of ChatGPT\'s power control for the scheduled message. Default "Extra High".'),
        model: z.string().nullable().optional().describe(
          'set: an exact model slug that the send request must name, or null to use the model of the power position.'),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ action, id, expression, at, after_seconds, message, continuation, power, model }) =>
      guard('cron', async () => {
        if (workstreamRole(currentCall()?.workstreamId ?? '') !== 'orchestrator')
          return fail('ROLE_BOUNDARY: scheduling is a designated orchestration operation, not worker continuation.');
        const call = currentCall();
        if (!call?.workstreamId || !call.workstreamClaimId)
          return fail('CRON_CLAIM_REQUIRED: this tool needs the workstream_id of a current workstream claim. Call workstream action=continue (or start), then call this tool with the returned workstream_id. Nothing was changed.');
        const workstream = call.workstreamId;
        const mine = () => listTasks().filter((task) => task.driven === null && task.target === 'same_chat' && task.workstream === workstream);
        const driver = listTasks().find((task) => task.driven !== null && task.workstream === workstream && task.enabled);
        const drivenNote = driver
          ? `This chat is continually driven by the app (driven task ${driver.id}, "${driver.title}"). Its driver owns continuation, rescue and replacement; this tool does not change that driver. The assigned worker should perform the work and signal done only on completion.`
          : null;
        if (action === 'list') {
          const schedules = mine().length === 0
            ? 'This chat has no timed message schedule. This does not establish whether its workstream is managed.'
            : reportText(8, Date.now(), (task) => task.driven === null && task.target === 'same_chat' && task.workstream === workstream);
          return ok(drivenNote === null ? schedules : `${drivenNote}\n\n${schedules}`);
        }
        if (action === 'disable') {
          const tasks = mine();
          for (const task of tasks) await deleteTask(task.id);
          await tasksChanged();
          return ok(`${tasks.length} schedules of this chat are deleted. No more scheduled message is sent to it.`);
        }
        if (action === 'remove') {
          const task = id ? getTask(id) : null;
          if (task?.driven)
            return fail(`CRON_ID_IS_THE_DRIVER: ${task.id} is not a schedule. ${drivenNote ?? `It is the continually driven task "${task.title}".`} Nothing was changed.`);
          if (!task || task.workstream !== workstream || task.target !== 'same_chat')
            return fail('CRON_JOB_NOT_FOUND: this chat has no schedule with that id. Use action=list to read the ids. Nothing was changed.');
          await deleteTask(task.id);
          await tasksChanged();
          return ok(`Schedule ${task.id} is deleted. No more message of it is sent.`);
        }

        if (message === undefined)
          return fail('CRON_MESSAGE_REQUIRED: action=set needs message: the full text to send into this chat. Nothing was saved.');
        const given = [expression, at, after_seconds].filter((value) => value !== undefined).length;
        if (given !== 1)
          return fail('CRON_ONE_TIME_FORM: give one of expression (five-field cron), at (ISO 8601 time with Z or an offset), or after_seconds. Nothing was saved.');
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        let onceAt: number | undefined;
        if (after_seconds !== undefined) {
          if (after_seconds < 1) return fail('CRON_TIME_IN_THE_PAST: after_seconds must be 1 or more. Nothing was saved.');
          onceAt = Date.now() + after_seconds * 1000;
        } else if (at !== undefined) {
          const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(at) ? Date.parse(at) : NaN;
          if (!Number.isFinite(instant) || instant <= Date.now())
            return fail('CRON_TIME_NOT_VALID: at must be a later ISO 8601 time with Z or an offset, for example 2026-12-01T09:00:00Z. Nothing was saved.');
          onceAt = instant;
        }
        const owner = claimedConversation(workstream, call.workstreamClaimId);
        if (!owner.ok && owner.code === 'CLAIM_NOT_CURRENT')
          return fail('CRON_CLAIM_NOT_CURRENT: the workstream_id of this call is not the current claim. Call workstream action=continue and use the new workstream_id. Nothing was saved.');
        const conversation = owner.ok ? owner.conversation : conversationOfRunWorkstream(workstream);
        if (conversation === null)
          return fail('CRON_CONVERSATION_NOT_KNOWN: the app has not associated this claim with a conversation. Nothing was saved. The claim still identifies ordinary work. Do not switch to recurring_tasks or another driver as a workaround; an explicitly assigned lifecycle maintainer should diagnose the existing binding.');
        const existing = id ? getTask(id) : null;
        if (existing?.driven)
          return fail(`CRON_ID_IS_THE_DRIVER: ${existing.id} is not a schedule. ${drivenNote ?? `It is the continually driven task "${existing.title}".`} Nothing was saved.`);
        if (id && (!existing || existing.workstream !== workstream || existing.target !== 'same_chat'))
          return fail('CRON_JOB_NOT_FOUND: this chat has no schedule with that id. Use action=list to read the ids. Nothing was saved.');
        const saved = await setTask({
          ...(id ? { id } : {}),
          title: `Scheduled message for ${workstream}`, prompt: message, target: 'same_chat',
          conversation, workstream, power, model,
          ...(continuation !== undefined ? { continuationPrompt: continuation } : {}),
          ...(onceAt !== undefined ? { onceAt, schedule: null } : { schedule: expression!, onceAt: null }),
        });
        if (!saved.ok) return fail(`${saved.code}: ${saved.message} Nothing was saved.`);
        const timer = await tasksChanged();
        const next = nextOccurrence(saved.task, Date.now());
        return ok(JSON.stringify({
          id: saved.task.id,
          schedule: saved.task.schedule ?? 'one time',
          nextAt: next === null ? null : new Date(next).toISOString(),
          clock: zone,
          conversation: saved.task.conversation,
          timer: timer.error === null ? 'installed' : `not installed: ${timer.error}`,
          note: 'The app sends the message into this chat when the chat is not generating. A message that is due while a turn of an earlier scheduled message runs is skipped.',
        }, null, 2));
      }),
  );

  if (exposedCaps.read || exposedCaps.browse || exposedCaps.metadata) {
    reg.register(
      'read',
      {
        title: 'Read files and folders',
        description:
          'Read what is at one or more paths. A folder is listed one level deep, a text file comes back as numbered lines, ' +
          'a PNG/JPEG/GIF/WebP comes back as an image, and anything else returns its metadata and why it was not decoded. ' +
          'Paths may contain * ? and ** and are expanded here. Every result starts with a header giving size, timestamps and line count. ' +
          `The line-number prefix is display metadata, not file content — strip it before quoting text into apply_patch. ` +
          `A line range applies to every file the call resolves to. A typical 1,500-line source file fits in the default read: do not pre-paginate it. ` +
          `Batch related paths in one call; only continue from a line when the returned header says more lines follow. The aggregate payload remains bounded at about ${formatBytes(MAX_READ_BYTES)}.`,
        inputSchema: z
          .object({
            paths: z
              .array(pathArg)
              .min(1)
              .max(20)
              .describe(
                'Paths inside approved roots. Use virtual paths such as /project/src/main.ts, or paste an absolute native path from command output that is inside an approved root; native paths are normalized to the same virtual sandbox. Globs are supported in either spelling.'
              ),
            start_line: lineNumberArg
              .optional()
              .describe('First line, 1-based. Applied to every file the call reads, so prefer one path when the range is file-specific.'),
            end_line: lineNumberArg
              .optional()
              .describe('Last line, inclusive. Applied to every file the call reads, so prefer one path when the range is file-specific.'),
            max_bytes: z
              .number()
              .int()
              .min(1)
              .max(MAX_READ_BYTES)
              .optional()
              .describe(
                `Per-text-file payload cap. Default ${formatBytes(DEFAULT_READ_BYTES)}; maximum ${formatBytes(MAX_READ_BYTES)}. Omit it for ordinary source files.`
              )
          })
          .strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      },
      async ({ paths, start_line, end_line, max_bytes }) =>
        guard('read', async () => {
          if (!caps.read && !caps.browse && !caps.metadata) {
            return fail(
              'TOOL_DISABLED: read is disabled by the current Chat On Steroids permissions. Ask the user to enable reading in the app.'
            );
          }
          const targets: string[] = [];
          const notes: string[] = [];
          for (const requested of paths) {
            if (targets.length >= MAX_READ_TARGETS) {
              notes.push(`(stopped expanding at ${MAX_READ_TARGETS} paths)`);
              break;
            }
            if (!hasGlob(requested)) {
              targets.push(requested);
              continue;
            }
            const expanded = await expandGlob(ctx.roots, requested);
            if (expanded.matches.length === 0) {
              notes.push(
                expanded.truncated === 'scan'
                  ? `${requested}: glob scan stopped after ${GLOB_SCAN_LIMIT} entries before finding a match; narrow the pattern or start from a deeper folder`
                  : `${requested}: no matches`
              );
              continue;
            }
            targets.push(...expanded.matches.slice(0, MAX_READ_TARGETS - targets.length));
            if (expanded.truncated === 'matches') {
              notes.push(`${requested}: more than ${MAX_GLOB_MATCHES} matches, narrow the pattern`);
            } else if (expanded.truncated === 'scan') {
              notes.push(
                `${requested}: glob scan stopped after ${GLOB_SCAN_LIMIT} entries; more matches may exist, narrow the pattern or start from a deeper folder`
              );
            }
          }

          const ranged = start_line !== undefined || end_line !== undefined;
          if (targets.length > 1 && ranged) {
            notes.push(
              `(start_line/end_line applied to each of the ${targets.length} files this call resolved to; ` +
                'every header states the lines actually returned)'
            );
          }
          const sections: string[] = [];
          const images: Array<{ data: string; mimeType: string }> = [];
          let remaining = MAX_READ_BYTES;
          let failures = 0;
          let successes = 0;

          for (const target of targets) {
            if (remaining <= 0) {
              sections.push('(output cap reached; read the remaining paths in another call)');
              break;
            }
            try {
              const section = await readOne(target, {
                roots: ctx.roots,
                canRead: caps.read,
                canBrowse: caps.browse,
                startLine: start_line,
                endLine: end_line,
                maxBytes: Math.min(max_bytes ?? DEFAULT_READ_BYTES, remaining),
                aggregateBytes: remaining
              });
              remaining -= section.bytes;
              successes++;
              sections.push(section.text);
              if (section.lines) {
                await noteRulesRead(section.lines.real, section.lines.first, section.lines.last, section.lines.total);
              }
              if (section.image) images.push(section.image);
            } catch (err) {
              failures++;
              sections.push(`--- ${target} — ERROR ---\n${friendlyError(err)}`);
            }
          }

          logInfo(`tool read (${targets.length} target(s), ${failures} failed)`);
          noteCount(successes);
          const text = [...sections, ...notes].join('\n\n');
          if (targets.length > 0 && failures === targets.length) return fail(text || 'Nothing could be read.');
          if (images.length === 0) return ok(text || 'Nothing to read.');
          return {
            content: [
              { type: 'text' as const, text },
              ...images.map((image) => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }))
            ]
          };
        })
    );
  }

  if (exposedCaps.read) {
    reg.register(
      'view_image',
      {
        description: VIEW_IMAGE_DESCRIPTION,
        inputSchema: z
          .object({
            path: z.string().describe(VIEW_IMAGE_PATH_DESCRIPTION)
          })
          .strict()
      },
      async ({ path }) =>
        guard('view_image', async () => {
          if (!caps.read) {
            return fail(
              'TOOL_DISABLED: view_image is disabled by the current Chat On Steroids permissions. Ask the user to enable reading in the app.'
            );
          }
          const resolved = await resolveIn(ctx.roots, path);
          try {
            const image = await viewImage(resolved.real, null, undefined, resolved.virtual);
            logInfo(`tool view_image ${resolved.virtual} (${formatBytes(image.bytes)})`);
            return {
              content: [{ type: 'image' as const, data: image.base64, mimeType: image.mimeType }]
            };
          } catch (error) {
            if (error instanceof ViewImageError) return fail(error.message);
            throw error;
          }
        })
    );
  }

  if (reg.findExposed) {
    reg.register(
      'find',
      {
        title: 'Find files or text',
        description:
          'Find files by name, or find text inside files, without running a command. ' +
          `Content matches come back as path:line: text; files over ${formatBytes(MAX_CONTENT_FILE_BYTES)} are skipped rather than loaded into search. ` +
          'Build and dependency folders are skipped unless you pass your own exclude list.',
        inputSchema: z
          .object({
            query: z
              .string()
              .max(1000)
              .refine((value) => value.trim().length > 0, 'query must contain non-whitespace text')
              .describe('Text to look for'),
            path: pathArg
              .optional()
              .describe('File or folder to search. Virtual paths and absolute native paths inside approved roots are accepted. Defaults to every approved root.'),
            mode: z.enum(['name', 'content']).optional().describe('Default name.'),
            include: z.string().max(200).optional().describe('Glob filter such as **/*.ts'),
            exclude: z
              .array(excludeFolderPattern)
              .max(50)
              .optional()
              .describe('Folder names to skip; trailing * is a prefix match. Replaces the defaults — pass [] to search everywhere.'),
            case_sensitive: z.boolean().optional().describe('Default false.'),
            regex: z.boolean().optional().describe('Content mode only: treat query as a regex. Default false.'),
            max_results: z.number().int().min(1).max(500).optional().describe('Default 50.')
          })
          .superRefine((input, ctx) => {
            if ((input.mode ?? 'name') !== 'content' && input.regex === true) {
              ctx.addIssue({
                code: 'custom',
                path: ['regex'],
                message: 'regex=true is only valid with mode=content'
              });
            }
          })
          .strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      },
      async ({ query, path: p, mode, include, exclude, case_sensitive, regex, max_results }) =>
        reg.guarded('search', 'find', async () => {
          const limit = Math.min(500, Math.max(1, Math.floor(max_results ?? 50)));
          const deadline = Date.now() + 10_000;
          const scopes: Array<{ real: string; virtual: string }> = [];
          if (p) {
            const resolved = await resolveIn(ctx.roots, p);
            const stat = await fs.stat(resolved.real);
            if (stat.isFile()) {
              const outcome = await searchOneFile(resolved.real, resolved.virtual, {
                query,
                mode: mode ?? 'name',
                include,
                caseSensitive: case_sensitive === true,
                regex: regex === true,
                maxResults: limit,
                deadline
              });
              const hits = outcome.hits.map((hit) =>
                hit.line === undefined ? hit.path : `${hit.path}:${hit.line}: ${hit.text}`
              );
              noteCount(hits.length);
              if (outcome.stoppedBecause === 'size') {
                return fail(
                  `File was not searched: content search skips files over ${formatBytes(MAX_CONTENT_FILE_BYTES)}. ` +
                    'Narrow it with read start_line/end_line, or use exec_command when command execution is available.'
                );
              }
              return ok(hits.length === 0 ? 'No matches' : `${hits.length} matches\n${hits.join('\n')}`);
            }
            if (!stat.isDirectory()) return fail(`${resolved.virtual} is not a regular file or folder`);
            scopes.push({ real: resolved.real, virtual: resolved.virtual });
          } else {
            for (const root of ctx.roots) {
              const resolved = await resolvePath(ctx.roots, `/${root.name}`);
              scopes.push({ real: resolved.real, virtual: resolved.virtual });
            }
          }
          if (scopes.length === 0) return fail('This app has no approved project folder, so nothing can be searched. File tools cannot work until one is approved in the app; say so in your reply instead of retrying.');

          const hits: string[] = [];
          const stopReasons = new Set<string>();
          let scanned = 0;
          let elapsedMs = 0;
          for (const scope of scopes) {
            if (Date.now() >= deadline) {
              stopReasons.add('time');
              break;
            }
            if (hits.length >= limit) break;
            const outcome = await search({
              realDir: scope.real,
              virtualDir: scope.virtual,
              query,
              mode: mode ?? 'name',
              include,
              exclude: exclude ?? DEFAULT_EXCLUDES,
              caseSensitive: case_sensitive === true,
              regex: regex === true,
              maxResults: limit - hits.length,
              deadline
            });
            scanned += outcome.filesScanned;
            elapsedMs += outcome.elapsedMs;
            if (outcome.stoppedBecause) stopReasons.add(outcome.stoppedBecause);
            for (const hit of outcome.hits) {
              hits.push(hit.line === undefined ? hit.path : `${hit.path}:${hit.line}: ${hit.text}`);
            }
          }
          noteCount(hits.length);
          const reason = stopReasons.size > 0 ? `\ntruncated: ${[...stopReasons].join(',')}` : '';
          const contentLimit = (mode ?? 'name') === 'content' ? `\ncontent_file_limit: ${formatBytes(MAX_CONTENT_FILE_BYTES)}` : '';
          const meta = `\n\nfiles_scanned: ${scanned}\nelapsed_ms: ${elapsedMs}\nresults_returned: ${hits.length}${contentLimit}${reason}`;
          if (hits.length === 0) return ok(`No matches${meta}`);
          return ok(`${hits.length} matches\n${hits.join('\n')}${meta}`);
        })
    );
  }

  if (exposedCaps.create || exposedCaps.edit || exposedCaps.move || exposedCaps.deleteFile) {
    reg.register(
      'apply_patch',
      {
        description: APPLY_PATCH_DESCRIPTION,
        inputSchema: z
          .object({
            patch: z.string().describe(APPLY_PATCH_ARGUMENT_DESCRIPTION),
            reuse_search: REUSE_SEARCH_SCHEMA.optional().describe(
              'Required when the patch adds a new code file or a new class, function, method or declaration name: one entry per new name or group of names. The patch is refused without it.'
            )
          })
          .strict()
      },
      async ({ patch, reuse_search }) =>
        guard('apply_patch', async () => {
          if (!caps.create && !caps.edit && !caps.move && !caps.deleteFile) {
            return fail(
              'TOOL_DISABLED: apply_patch is disabled by the current Chat On Steroids permissions. Ask the user to enable changing files in the app.'
            );
          }

          let args: { patch: string; hunks: Hunk[]; workdir: string | null; environmentId: string | null };
          try {
            args = parsePatch(patch);
          } catch (error) {
            return fail(`apply_patch verification failed: ${applyPatchErrorText(error)}`);
          }
          const pendingRefusal = settlePendingThroughPatch(reuse_search);
          if (pendingRefusal) return fail(pendingRefusal);

          if (args.environmentId !== null) {
            return fail('This connector has a single environment, so the patch was not applied. Remove the "*** Environment ID:" line from the patch and send it again.');
          }
          const workspace = currentWorkspace();
          if (!workspace && swarmRunning()) {
            return fail(
              'WORKSPACE_REQUIRED: this multi-agent chat has no proven workspace. Use an absolute path in another tool first so the approved project can be learned.'
            );
          }
          const baseVirtual = workspace?.virtual ?? (ctx.roots[0] ? `/${ctx.roots[0].name}` : null);
          if (baseVirtual === null) {
            return fail('This app has no approved project folder, so the patch was not applied. File tools cannot work until one is approved in the app; say so in your reply instead of retrying.');
          }
          const base = await resolveIn(ctx.roots, baseVirtual);
          const reuseRefusal = await reuseGateRefusal(args.hunks, reuse_search, base.real);
          if (reuseRefusal) return fail(reuseRefusal);
          if (reuse_search?.length) logInfo(`apply_patch reuse_search: ${JSON.stringify(reuse_search).slice(0, 2000)}`);
          return (await runParsedPatch(args, ctx.roots, base, caps)).result;
        })
    );

  }

  if (exposedCaps.command) {
    reg.register(
      'exec_command',
      {
        description: EXEC_COMMAND_DESCRIPTION,
        inputSchema: z
          .object({
            cmd: z.string().optional().describe(EXEC_COMMAND_CMD_DESCRIPTION),
            cmds: z.array(z.string()).min(1).max(20).optional().describe(EXEC_COMMAND_CMDS_DESCRIPTION),
            workdir: z.string().optional().describe(EXEC_COMMAND_WORKDIR_DESCRIPTION),
            tty: z.boolean().optional().describe(EXEC_COMMAND_TTY_DESCRIPTION),
            yield_time_ms: unsignedIntegerNumber.optional().describe(EXEC_COMMAND_YIELD_TIME_DESCRIPTION),
            max_output_tokens: unsignedIntegerNumber.optional().describe(MAX_OUTPUT_TOKENS_DESCRIPTION),
            shell: z.string().optional().describe(EXEC_COMMAND_SHELL_DESCRIPTION),
            login: z.boolean().optional().describe(EXEC_COMMAND_LOGIN_DESCRIPTION)
          })
          .strict()
          .superRefine((input, refinement) => {
            if ((input.cmd === undefined) === (input.cmds === undefined)) {
              refinement.addIssue({
                code: 'custom',
                path: [],
                message: 'exec_command requires exactly one of cmd or cmds'
              });
            }
          }),
        outputSchema: unifiedExecOutputSchema
      },
      async (input) =>
        reg.guarded('command', 'exec_command', async () => {
          const dir = await resolveCwd(ctx, input.workdir);
          const rawCommands = input.cmd === undefined ? input.cmds! : [input.cmd];
          const isBatch = input.cmd === undefined;
          for (const [index, rawCommand] of rawCommands.entries()) {
            const virtualCommandPath = strayVirtualPath(rawCommand, ctx.roots);
            if (virtualCommandPath) {
              return fail(
                `INVALID_COMMAND_PATH${isBatch ? ` in command ${index + 1}` : ''}: ${virtualCommandPath} is an app virtual path, but shell commands do not understand virtual paths. ` +
                  `Use workdir plus a relative path, or use the approved folder's native filesystem path. No command was run.`
              );
            }
          }
          const shell = input.shell === undefined ? defaultUserShell() : getShellByModelProvidedPath(input.shell, dir.real);
          if (!shell) {
            return fail(
              `SHELL_NOT_FOUND: the explicitly requested shell ${JSON.stringify(input.shell)} could not be resolved. ` +
                'No command was run. Omit shell to use the configured default, or provide an existing recognised shell binary.'
            );
          }
          const commandNotes: string[] = [];
          const boundCommands = rawCommands.map((rawCommand, index) => {
            const repaired = repairPowerShellQuoting(rawCommand, shell.shellType);
            const normalized = normalizeShellCommand(repaired.cmd, shell.shellType, (relativeDirectory = '.') =>
              nodeFs.readdirSync(nodePath.resolve(dir.real, relativeDirectory))
            );
            const prefix = (note: string): string => (isBatch ? `Command ${index + 1}: ${note}` : note);
            commandNotes.push(...repaired.notes.map(prefix), ...normalized.notes.map(prefix));
            return bindBundledRipgrep(
              normalized.cmd,
              shell.shellType,
              shell.shellType === 'cmd' ? null : locateRipgrep()
            );
          });
          const boundCommand = isBatch ? composeCommandBatch(boundCommands, shell.shellType) : boundCommands[0]!;
          const commandDetail = isBatch
            ? `[batch ${rawCommands.length}] ${rawCommands.join(' ; ')}`
            : rawCommands[0]!;
          const useLoginShell = input.login ?? process.platform !== 'win32';
          const command = deriveExecArgs(shell, boundCommand, useLoginShell);
          const processId = unifiedExecManager.allocateProcessId();
          forgetExecOwner(processId);
          try {
            if (!isBatch) {
              const interceptedPatch = maybeParseApplyPatchForExec(command, dir.real);
              if (interceptedPatch.kind === 'correctness_error') {
                unifiedExecManager.releaseProcessId(processId);
                return fail(`apply_patch verification failed: ${interceptedPatch.error.message}`);
              }
              if (interceptedPatch.kind === 'body') {
                const reuseRefusal = await reuseGateRefusal(interceptedPatch.args.hunks, undefined, dir.real);
                if (reuseRefusal) {
                  unifiedExecManager.releaseProcessId(processId);
                  return fail(`${reuseRefusal} A shell apply_patch cannot carry the record: use the apply_patch tool.`);
                }
                try {
                  const patchRun = await runParsedPatch(interceptedPatch.args, ctx.roots, dir);
                  if (patchRun.result.isError || patchRun.content === null) return patchRun.result;

                  const output: ExecCommandToolOutput = {
                    chunkId: '',
                    wallTimeMs: 0,
                    rawOutput: Buffer.from(patchRun.content, 'utf8'),
                    truncationPolicy: EXEC_OUTPUT_CEILING_POLICY,
                    maxOutputTokens: input.max_output_tokens,
                    processId: null,
                    exitCode: null,
                    originalTokenCount: null,
                    outputOmittedBytes: null
                  };
                  noteExec({ running: false, exitCode: null, timedOut: false, durationMs: 0 });
                  noteDetail(commandDetail.replace(/\s+/g, ' ').slice(0, 120));
                  return {
                    content: [{ type: 'text' as const, text: execCommandResponseText(output) }],
                    structuredContent: execCommandStructuredOutput(output)
                  };
                } finally {
                  unifiedExecManager.releaseProcessId(processId);
                }
              }
            }

            const output = await unifiedExecManager.execCommand({
              command,
              shellType: shell.shellType,
              hookCommand: commandDetail,
              processId,
              yieldTimeMs: input.yield_time_ms ?? DEFAULT_EXEC_YIELD_TIME_MS,
              maxOutputTokens: input.max_output_tokens,
              truncationPolicy: EXEC_OUTPUT_CEILING_POLICY,
              cwd: dir.real,
              displayCwd: dir.virtual,
              env: execChildEnvironment(),
              tty: input.tty ?? DEFAULT_TTY,
              cancelSignal: currentCall()?.cancellation.signal
            });
            if (output.processId === null) {
              forgetExecOwner(processId);
            } else {
              const call = currentCall();
              noteExecOwner(
                output.processId,
                call?.workstreamId ?? null,
                call?.workstreamClaimId ?? null
              );
            }
            const responseText = execCommandResponseText(output);
            const batchSections = isBatch ? parseCommandBatchSections(responseText) : [];
            const nonZeroSections = batchSections.filter((section) => section.exitCode !== 0);
            const benign = isBatch
              ? batchSections.length === rawCommands.length &&
                nonZeroSections.length > 0 &&
                nonZeroSections.every((section) =>
                  nonZeroExitIsBenign(boundCommands[section.index - 1] ?? '', section.exitCode, section.text)
                )
              : nonZeroExitIsBenign(boundCommand, output.exitCode, responseText);
            noteExec({
              ...(output.processId === null ? {} : { id: String(output.processId) }),
              running: output.processId !== null,
              exitCode: output.exitCode,
              timedOut: false,
              durationMs: output.wallTimeMs,
              benignExit: benign
            });
            noteDetail(commandDetail.replace(/\s+/g, ' ').slice(0, 120));
            logInfo(`tool exec_command ${shell.shellType} -> ${output.processId ?? `exit ${output.exitCode ?? 'unknown'}`}`);
            const notes = [
              ...commandNotes,
              ...(benign
                ? isBatch
                  ? nonZeroSections.map(
                      (section) =>
                        `Command ${section.index}: ${benignExitNote(boundCommands[section.index - 1] ?? '', shell.shellType)}`
                    )
                  : [benignExitNote(boundCommand, shell.shellType)]
                : []),
              ...execRecoveryHints(rawCommands.join('\n'), responseText, shell.shellType)
            ];
            return {
              content: [{ type: 'text' as const, text: withExecNotes(responseText, notes) }],
              structuredContent: execCommandStructuredOutput(output)
            };
          } catch (error) {
            const detail = error instanceof UnifiedExecError ? error.debug() : friendlyError(error);
            return fail(`exec_command failed for \`${shlexJoin(command)}\`: ${detail}`);
          }
        })
    );

    reg.register(
      'write_stdin',
      {
        description: WRITE_STDIN_DESCRIPTION,
        inputSchema: z
          .object({
            session_id: int32Number.describe(WRITE_STDIN_SESSION_ID_DESCRIPTION),
            chars: z.string().optional().describe(WRITE_STDIN_CHARS_DESCRIPTION),
            yield_time_ms: unsignedIntegerNumber.optional().describe(WRITE_STDIN_YIELD_TIME_DESCRIPTION),
            max_output_tokens: unsignedIntegerNumber.optional().describe(MAX_OUTPUT_TOKENS_DESCRIPTION),
            declare_persistent: z.boolean().optional().describe(WRITE_STDIN_DECLARE_PERSISTENT_DESCRIPTION)
          })
          .strict(),
        outputSchema: unifiedExecOutputSchema
      },
      async (input) =>
        reg.guarded('command', 'write_stdin', async () => {
          const call = currentCall();
          if (
            execOwnershipDenied(
              input.session_id,
              call?.workstreamId ?? null,
              call?.workstreamClaimId ?? null
            )
          ) {
            return fail(
              `write_stdin failed: session ${input.session_id} belongs to a different or superseded workstream claim. Start your own with exec_command under the current workstream_id.`
            );
          }
          if (input.declare_persistent) {
            if (!unifiedExecManager.declareSessionPersistent(input.session_id)) {
              return fail(
                `write_stdin failed: declare_persistent found no live exec session ${input.session_id}. ` +
                  'Only a running session started by exec_command can be declared persistent; nothing was declared and nothing was written.'
              );
            }
            logInfo(`tool write_stdin declared exec session ${input.session_id} persistent`);
          }
          try {
            const output = await unifiedExecManager.writeStdin({
              processId: input.session_id,
              input: input.chars ?? '',
              yieldTimeMs: input.yield_time_ms ?? DEFAULT_WRITE_STDIN_YIELD_TIME_MS,
              maxOutputTokens: input.max_output_tokens,
              truncationPolicy: EXEC_OUTPUT_CEILING_POLICY,
              cancelSignal: currentCall()?.cancellation.signal
            });
            if (output.processId === null) forgetExecOwner(input.session_id);
            noteExec({
              ...(output.processId === null ? {} : { id: String(output.processId) }),
              running: output.processId !== null,
              exitCode: output.exitCode,
              timedOut: false,
              durationMs: output.wallTimeMs
            });
            logInfo(`tool write_stdin ${input.session_id} (${(input.chars ?? '').length} chars)`);
            const notes = input.declare_persistent
              ? [
                  `session ${input.session_id} is declared persistent: the orphan reaper will spare it until it exits or the daemon restarts.`
                ]
              : [];
            return {
              content: [{ type: 'text' as const, text: withExecNotes(execCommandResponseText(output), notes) }],
              structuredContent: execCommandStructuredOutput(output)
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return fail(`write_stdin failed: ${message}`);
          }
        })
    );
  }

  if (reg.sessionToolsExposed) registerSessionSearchReadTool(reg);

  if (reg.agentToolsExposed) registerAgentsTool(reg);
}


async function measureSleepingWorkers(caller: Caller): Promise<void> {
  for (const info of swarmStateForCaller(caller).agents) {
    if (info.role !== 'worker' || info.state !== 'sleeping' || !info.conversationId) continue;
    const summary = await findSessionByConversation(info.conversationId, { requireUnique: true }).catch(() => null);
    if (summary) noteAgentContextTokens(info.conversationId, summary.contextTokens);
  }
  try {
    if (!(await persistCriticalSwarmNow())) {
      throw new Error('the broker has no immediate durable persistence sink');
    }
  } catch (error) {
    throw new Error(
      `Worker context/revival state could not cross its durable barrier. Retry the agents call. (${error instanceof Error ? error.message : String(error)})`
    );
  }
}

function registerAgentsTool(reg: SurfaceRegistrar): void {
  reg.register(
    'agents',
    {
      title: 'Explicitly commissioned coordination (legacy broker)',
      description:
        'Only for explicitly designated orchestrators and workers already assigned to their runs. Ordinary workstream workers must execute their own assignment, not spawn, dispatch, delegate to, or recover other agents. Claiming a workstream does not designate its holder as an orchestrator. ' +
        'spawn is for a designated orchestrator to commission authorized work, not for continuing its own assignment. Sleeping/terminal workers stay in that coordinator’s durable history. ' +
        'message: prime→worker or worker→prime; messaging a sleeping worker revives that exact existing chat when a slot is free. Replies arrive on later tool results, so never poll. ' +
        'status shows this prime’s full worker history, including sleeping/revivable and terminal/non-revivable workers, even while no run is active. finish reports a worker result and normally puts it to sleep.',
      inputSchema: z.object({
        action: z.enum(['spawn', 'message', 'status', 'finish']).describe('Coordinator actions require explicit orchestration assignment; an existing swarm worker reports its own result using message or finish.'),
        context: z
          .string()
          .max(4000)
          .optional()
          .describe(
            'spawn: shared instructions prepended to every task, e.g. repo, conventions, edit limits and validation.'
          ),
        workers: z
          .array(
            z.object({
              label: z.string().max(60).optional().describe('Short name shown to the user, e.g. "Security".'),
              task: z
                .string()
                .min(1)
                .max(4000)
                .describe(
                  'This worker\'s job: objective, relevant files, constraints and expected handoff.'
                )
            }).strict()
          )
          .min(1)
          .max(8)
          .optional()
          .describe(
            'spawn: fresh workers to create. Existing sleeping workers are never silently reused; revive one explicitly with message.'
          ),
        messages: z
          .array(
            z.object({
              to: z.string().min(1).max(40).describe('Recipient.'),
              text: z.string().min(1).max(4000).describe('What to say.')
            }).strict()
          )
          .min(1)
          .max(16)
          .optional()
          .describe(
            'message: atomic batch; prefer this to one call per recipient.'
          ),
        to: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe('message: one recipient; messaging a sleeping worker wakes it.'),
        text: z.string().min(1).max(4000).optional().describe('message: what to say.'),
        result: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe(
            'finish: factual handoff under RESULT / CHANGES / VALIDATION / BLOCKERS.'
          )
      })
      .superRefine((input, ctx) => {
        const reject = (field: 'context' | 'workers' | 'messages' | 'to' | 'text' | 'result', message: string): void => {
          if (input[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message });
        };
        if (input.action !== 'spawn') {
          reject('context', 'context is only valid with action=spawn');
          reject('workers', 'workers is only valid with action=spawn');
        }
        if (input.action !== 'message') {
          reject('messages', 'messages is only valid with action=message');
          reject('to', 'to is only valid with action=message');
          reject('text', 'text is only valid with action=message');
        }
        if (input.action !== 'finish') reject('result', 'result is only valid with action=finish');
      })
      .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (input) => {
      return guard('agents', async () => {
        if (!reg.agentToolsLive) return reg.featureDisabled('Multi-agent mode', 'Multi-agent mode (experimental)');

        if (input.action === 'spawn') {
          if (workstreamRole(currentCall()?.workstreamId ?? '') !== 'orchestrator')
            return fail('ROLE_BOUNDARY: ordinary workers cannot spawn or delegate their assignment. Only an explicitly designated orchestrator may commission workers.');
          if (!input.workers) return fail('agents action=spawn needs workers=[{label: "short name", task: "what this worker must do"}]. Nothing was created; add it and call again.');
          const staged = stageSpawn({
            workers: input.workers,
            context: input.context ?? null,
            caller: await callerNow()
          });
          let accepted = false;
          try {
            let durable = false;
            try {
              durable = await persistCriticalSwarmNow();
            } catch (error) {
              throw new Error(
                `The worker run could not cross its durable acceptance barrier. The spawn was rolled back; retry this same request. (${error instanceof Error ? error.message : String(error)})`
              );
            }
            if (!durable) {
              throw new Error(
                'The worker run could not cross its durable acceptance barrier. The spawn was rolled back; retry this same request.'
              );
            }
            staged.commit();
            accepted = true;
          } catch (error) {
            if (!accepted) staged.rollback();
            throw error;
          }
          const { created, becamePrime, runId } = staged;
          requestWorkerBootstraps(created.map((worker) => worker.id), runId);
          await adoptAgent(PRIME_ID);
          const invited = created.filter((worker) => worker.state === 'invited');
          const sleeping = created.filter((worker) => worker.state === 'sleeping' && worker.revivable);
          return {
            content: [
              {
                type: 'text' as const,
                text:
                  (becamePrime ? `This workstream is now the prime agent of run ${runId}. ` : '') +
                  `${created.length} worker(s) matched: ${created.map((info) => `${info.id} (${info.label}, ${info.state})`).join(', ')}. ` +
                  (invited.length > 0 ? 'New worker chats are opening with their briefs already in them. ' : '') +
                  (sleeping.length > 0
                    ? `${sleeping.map((worker) => worker.id).join(', ')} already finished that earlier piece and is sleeping in its existing chat; wake it with action=message instead of spawning a duplicate. `
                    : '') +
                  'Carry on with your own work — results and ' +
                  'messages arrive at the end of later tool results, so there is nothing to wait for and never anything ' +
                  'to poll. A short correction with action=message while a worker is still going is far cheaper than ' +
                  'the alternative.'
              }
            ],
            structuredContent: {
              action: 'spawn',
              run_id: runId,
              self: PRIME_ID,
              became_prime: becamePrime,
              workers: created.map((info) => ({ id: info.id, label: info.label, state: info.state }))
            }
          };
        }

        if (input.action === 'message') {
          const batch = input.messages ?? [];
          const single = input.to && input.text ? [{ to: input.to, text: input.text }] : [];
          if (batch.length > 0 && single.length > 0) {
            return fail('agents action=message takes either to and text (one message) or messages=[{to, text}] (several), not both. Nothing was sent; use one form and call again.');
          }
          const items = batch.length > 0 ? batch : single;
          if (items.length === 0) return fail('agents action=message needs to and text (one message) or messages=[{to, text}]. Nothing was sent; add them and call again.');
          const caller = await callerNow();
          await measureSleepingWorkers(caller);
          const staged = stageMessages(caller, items);
          let accepted = false;
          try {
            let durable = false;
            try {
              durable = await persistCriticalSwarmNow();
            } catch (error) {
              throw new Error(
                `The agent message could not cross its durable acceptance barrier. Nothing was queued; retry the same message request. (${error instanceof Error ? error.message : String(error)})`
              );
            }
            if (!durable) {
              throw new Error('The agent message could not cross its durable acceptance barrier. Nothing was queued; retry the same message request.');
            }
            staged.commit();
            accepted = true;
          } catch (error) {
            if (!accepted) staged.rollback();
            throw error;
          }
          const sent = staged.messages;
          const woken = staged.waking;
          if (woken.length > 0) requestWorkerRevivals(woken, staged.runId);
          for (const message of sent) await recordAgentMessage(message, 'sent');
          return {
            content: [
              {
                type: 'text' as const,
                text:
                  `Queued for ${sent.map((message) => message.to).join(', ')}. ` +
                  (woken.length > 0
                    ? `${woken.join(', ')} ${woken.length === 1 ? 'was' : 'were'} asleep and ${woken.length === 1 ? 'is' : 'are'} ` +
                      'being woken in the same chat, with everything already known there still in it; your message is ' +
                      'the next thing it reads. '
                    : '') +
                  'Carry on with the work — a reply, if there is one, arrives at the end of a later tool result.'
              }
            ],
            structuredContent: {
              action: 'message',
              queued: sent.map((message) => ({ id: message.id, to: message.to })),
              waking: woken
            }
          };
        }

        if (input.action === 'finish') {
          if (!input.result) return fail('agents action=finish needs result: your report to the prime (what you did, what changed, anything left). Nothing was finished; call again with it.');
          const staged = stageFinishAgent(await callerNow(), input.result);
          let accepted = staged.repeat;
          try {
            if (!staged.repeat) {
              let durable = false;
              try {
                durable = await persistCriticalSwarmNow();
              } catch (error) {
                throw new Error(
                  `The worker finish could not cross its durable acceptance barrier. Nothing was published; retry the same finish result. (${error instanceof Error ? error.message : String(error)})`
                );
              }
              if (!durable) {
                throw new Error(
                  'The worker finish could not cross its durable acceptance barrier. Nothing was published; retry the same finish result.'
                );
              }
              staged.commit();
              accepted = true;
            }
          } catch (error) {
            if (!accepted) staged.rollback();
            throw error;
          }
          const { info, report, repeat } = staged;
          if (report) await recordAgentMessage(report, 'sent');
          return {
            content: [
              {
                type: 'text' as const,
                text: repeat
                  ? `${info.id} was already ${info.state} and the prime agent already has that result, so nothing was ` +
                    'sent again. Stop working and stop calling tools.'
                  : info.state === 'finished'
                    ? `${info.id} is finished. The prime agent has your result. This chat has also reached its context ` +
                      'limit, so there will be no more work in it: stop working and stop calling tools.'
                    : `${info.id} reported and is now asleep. The prime agent has your result and your worker slot is ` +
                      'free. Stop working and stop calling tools; if the prime has more for you it will say so here in ' +
                      'this same chat, and you pick up from what you already know.'
              }
            ],
            structuredContent: { action: 'finish', self: info.id, state: info.state, repeat }
          };
        }

        const caller = await callerNow();
        await measureSleepingWorkers(caller);
        const status = statusForCaller(caller);
        const me = status.self;
        const state = status.state;
        const failed = state.agents.filter((info) => info.state === 'failed');
        const shown = (info: { state: string; revivable: boolean }): string =>
          info.state === 'sleeping'
            ? info.revivable
              ? 'sleeping (reported; waiting for new instructions)'
              : 'sleeping'
            : info.state === 'waking'
              ? 'waking (your message is being delivered to its chat)'
              : info.state;
        const asleep = state.agents.filter((info) => info.state === 'sleeping' && info.revivable);
        const slots = status.freeWorkerSlots;
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `You are ${me.id}.\n` +
                state.agents
                  .map(
                    (info) =>
                      `${info.id}  ${info.role}  ${shown(info)}  waiting ${info.pending}  ${info.label}` +
                      (info.result
                        ? `\n    ${info.state === 'failed' ? 'failure' : info.state === 'finished' ? 'result' : 'latest result'}: ${info.result.slice(0, 300)}`
                        : '')
                  )
                  .join('\n') +
                (me.id === PRIME_ID
                  ? `\n\n${slots} of your worker slots ${slots === 1 ? 'is' : 'are'} free.` +
                    (asleep.length > 0
                      ? ` ${asleep.map((info) => info.id).join(', ')} ${asleep.length === 1 ? 'is' : 'are'} asleep and ` +
                        'can be woken with agents action=message, in the chat they already have and with everything ' +
                        'they learned there still in it. Prefer that to action=spawn' +
                        (slots === 0 ? ', once a slot frees up.' : '.')
                      : '')
                  : '') +
                (failed.length > 0
                  ? `\n\n${failed.map((info) => info.id).join(', ')} will not report. Do that work yourself or wake ` +
                    'another worker; do not wait for them.'
                  : '')
            }
          ],
          structuredContent: {
            action: 'status',
            run_id: status.runId,
            self: me.id,
            free_worker_slots: slots,
            agents: state.agents.map((info) => ({
              id: info.id,
              role: info.role,
              label: info.label,
              state: info.state,
              revivable: info.revivable,
              waiting: info.pending,
              result: info.result ?? null
            }))
          }
        };
      });
    }
  );
}

async function callerNow(): Promise<Caller> {
  const call = currentCall();
  const workstreamId = call?.workstreamId ?? null;
  const caller: Caller = {
    workstreamId,
    conversationId: workstreamId ? workstreamConversation(workstreamId) : null
  };
  await adoptAgent(agentForCaller(caller));
  return caller;
}

function applyPatchErrorText(error: unknown): string {
  return error instanceof PatchParseError || error instanceof ApplyPatchError ? error.message : friendlyError(error);
}

interface ParsedPatchRun {
  result: ToolResult;
  content: string | null;
  exitCode: number | null;
}

interface PatchRollbackSnapshot {
  virtual: string;
  bytes: Buffer | null;
}

const MAX_PATCH_ROLLBACK_BYTES = 64 * 1024 * 1024;

async function readOptionalPatchBytes(real: string): Promise<Buffer | null> {
  try {
    const stat = await fs.lstat(real);
    if (!stat.isFile()) throw new Error('apply_patch target changed from a file before execution');
    return await fs.readFile(real);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function capturePatchRollbackSnapshots(resolution: PatchResolution): Promise<Map<string, PatchRollbackSnapshot>> {
  const snapshots = new Map<string, PatchRollbackSnapshot>();
  let total = 0;
  for (const [real, virtual] of resolution.virtualPaths) {
    const bytes = await readOptionalPatchBytes(real);
    total += bytes?.length ?? 0;
    if (total > MAX_PATCH_ROLLBACK_BYTES) {
      throw new Error(
        `apply_patch touches more than ${formatBytes(MAX_PATCH_ROLLBACK_BYTES)} of existing file data; split it into smaller patches so atomic rollback stays bounded.`
      );
    }
    snapshots.set(real, { virtual, bytes });
  }
  return snapshots;
}

function samePatchState(left: Buffer | null, right: Buffer | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function expectedPatchStates(
  snapshots: ReadonlyMap<string, PatchRollbackSnapshot>,
  delta: AppliedPatchDelta
): Map<string, Buffer | null> {
  const expected = new Map<string, Buffer | null>();
  for (const [real, snapshot] of snapshots) expected.set(real, snapshot.bytes);
  for (const { path: real, change } of delta.changes) {
    if (change.kind === 'add') {
      expected.set(real, Buffer.from(change.content, 'utf8'));
    } else if (change.kind === 'delete') {
      expected.set(real, null);
    } else if (change.movePath === null) {
      expected.set(real, Buffer.from(change.newContent, 'utf8'));
    } else {
      expected.set(real, null);
      expected.set(change.movePath, Buffer.from(change.newContent, 'utf8'));
    }
  }
  return expected;
}

async function rollbackFailedPatch(
  snapshots: Map<string, PatchRollbackSnapshot>,
  delta: AppliedPatchDelta
): Promise<{ complete: boolean; note: string }> {
  const expected = expectedPatchStates(snapshots, delta);
  const problems: string[] = [];

  for (const [real, snapshot] of snapshots) {
    let current: Buffer | null;
    try {
      current = await readOptionalPatchBytes(real);
    } catch {
      problems.push(`${snapshot.virtual}: could not inspect current state`);
      continue;
    }
    if (samePatchState(current, snapshot.bytes)) continue;
    const patchState = expected.get(real) ?? null;
    if (!samePatchState(current, patchState)) {
      problems.push(`${snapshot.virtual}: changed outside the recorded patch state`);
      continue;
    }
    try {
      if (snapshot.bytes === null) await fs.rm(real, { force: true });
      else await fs.writeFile(real, snapshot.bytes);
    } catch {
      problems.push(`${snapshot.virtual}: restore failed`);
    }
  }

  for (const [real, snapshot] of snapshots) {
    try {
      if (!samePatchState(await readOptionalPatchBytes(real), snapshot.bytes)) {
        if (!problems.some((problem) => problem.startsWith(`${snapshot.virtual}:`))) {
          problems.push(`${snapshot.virtual}: restore verification failed`);
        }
      }
    } catch {
      if (!problems.some((problem) => problem.startsWith(`${snapshot.virtual}:`))) {
        problems.push(`${snapshot.virtual}: restore verification failed`);
      }
    }
  }

  if (problems.length === 0) {
    delta.changes.splice(0);
    delta.exact = true;
    return { complete: true, note: 'All file changes from this failed patch were rolled back.' };
  }
  delta.exact = false;
  return { complete: false, note: `WARNING: failed patch rollback was incomplete: ${problems.join('; ')}` };
}

async function runParsedPatch(
  args: { patch: string; hunks: Hunk[]; workdir: string | null; environmentId: string | null },
  roots: readonly Root[],
  base: { real: string; virtual: string },
  caps?: Capabilities
): Promise<ParsedPatchRun> {
  if (caps !== undefined) {
    const denial = patchCapabilityDenial(args.hunks, caps);
    if (denial !== null) return { result: fail(denial), content: null, exitCode: null };
  }

  let effectiveBase = base;
  let effectiveArgs = args;
  if (args.workdir !== null) {
    try {
      effectiveBase = await resolveIn(roots, args.workdir, { base: base.virtual });
      const stat = await fs.stat(effectiveBase.real);
      if (!stat.isDirectory()) {
        return { result: fail('apply_patch workdir must be an existing folder'), content: null, exitCode: null };
      }
    } catch (error) {
      return { result: fail(friendlyError(error)), content: null, exitCode: null };
    }
    effectiveArgs = { ...args, workdir: null };
  }

  let resolution: PatchResolution;
  try {
    resolution = await resolvePatchPaths(roots, effectiveBase.virtual, effectiveArgs.hunks);
  } catch (error) {
    return { result: fail(friendlyError(error)), content: null, exitCode: null };
  }
  if (caps !== undefined) {
    try {
      const denial = await patchEffectCapabilityDenial(effectiveArgs.hunks, caps, resolution.resolve);
      if (denial !== null) return { result: fail(denial), content: null, exitCode: null };
    } catch (error) {
      return { result: fail(friendlyError(error)), content: null, exitCode: null };
    }
  }
  const patchUpdateMode = caps !== undefined && !caps.edit ? 'preserve_line_endings' : DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE;

  try {
    await verifyApplyPatchArgs(
      effectiveArgs,
      effectiveBase.real,
      patchUpdateMode,
      resolution.resolve
    );
  } catch (error) {
    return {
      result: fail(`apply_patch verification failed: ${safePatchOutput(applyPatchErrorText(error), resolution)}`),
      content: null,
      exitCode: null
    };
  }

  let rollbackSnapshots: Map<string, PatchRollbackSnapshot> | null = null;
  if (caps !== undefined) {
    try {
      rollbackSnapshots = await capturePatchRollbackSnapshots(resolution);
    } catch (error) {
      return { result: fail(friendlyError(error)), content: null, exitCode: null };
    }
  }

  const execution = await executeApplyPatch({
    patch: effectiveArgs.patch,
    cwd: effectiveBase.real,
    updateFileMode: patchUpdateMode,
    resolvePath: resolution.resolve
  });
  let rollbackNote = '';
  if (execution.exitCode !== 0 && rollbackSnapshots !== null) {
    const rollback = await rollbackFailedPatch(rollbackSnapshots, execution.delta);
    rollbackNote = rollback.note;
  }
  const stdout = safePatchOutput(execution.stdout, resolution);
  const stderr = safePatchOutput(`${execution.stderr}${rollbackNote ? `${execution.stderr.endsWith('\n') || execution.stderr === '' ? '' : '\n'}${rollbackNote}\n` : ''}`, resolution);
  const aggregatedOutput = `${stdout}${stderr}`;
  const content = formatExecOutputForModel(
    {
      exitCode: execution.exitCode,
      stdout: newStreamOutput(stdout),
      stderr: newStreamOutput(stderr),
      aggregatedOutput: newStreamOutput(aggregatedOutput),
      durationMs: execution.durationMs,
      timedOut: false
    },
    DEFAULT_TRUNCATION_POLICY
  );

  noteChanges(patchFileChanges(execution.delta, resolution.virtualPaths));
  logInfo(`tool apply_patch (${execution.delta.changes.length} file(s), exit ${execution.exitCode})`);
  return {
    result: execution.exitCode === 0 ? ok(content) : fail(content),
    content,
    exitCode: execution.exitCode
  };
}

function patchCapabilityDenial(hunks: readonly Hunk[], caps: Capabilities): string | null {
  for (const hunk of hunks) {
    if (hunk.kind === 'add_file') {
      if (!caps.create) return 'TOOL_DISABLED: this patch adds a file but Create files and folders is disabled.';
      continue;
    }
    if (hunk.kind === 'delete_file') {
      if (!caps.deleteFile) return 'TOOL_DISABLED: this patch deletes a file but Delete files is disabled.';
      continue;
    }

    const contentChange =
      hunk.movePath === null ||
      hunk.chunks.some(
        (chunk) =>
          chunk.oldLines.length !== chunk.newLines.length ||
          chunk.oldLines.some((line, index) => line !== chunk.newLines[index])
      );
    if (contentChange && !caps.edit) {
      return 'TOOL_DISABLED: this patch updates a file but Edit files is disabled.';
    }
    if (hunk.movePath !== null && !caps.move) {
      return 'TOOL_DISABLED: this patch moves a file but Move / rename is disabled.';
    }
  }
  return null;
}

async function patchEffectCapabilityDenial(
  hunks: readonly Hunk[],
  caps: Capabilities,
  resolve: PatchPathResolver
): Promise<string | null> {
  const exists = async (target: string): Promise<boolean> => {
    try {
      await fs.lstat(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  };
  const samePath = (left: string, right: string): boolean =>
    process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;

  for (const hunk of hunks) {
    if (hunk.kind === 'add_file') {
      if (!caps.edit && (await exists(resolve(hunk.path, '')))) {
        return 'TOOL_DISABLED: this patch replaces an existing file but Edit files is disabled.';
      }
      continue;
    }
    if (hunk.kind !== 'update_file' || hunk.movePath === null || caps.edit) continue;
    const source = resolve(hunk.path, '');
    const destination = resolve(hunk.movePath, '');
    if (!samePath(source, destination) && (await exists(destination))) {
      return 'TOOL_DISABLED: this patch replaces an existing move destination but Edit files is disabled.';
    }
  }
  return null;
}

interface PatchResolution {
  resolve: PatchPathResolver;
  virtualPaths: Map<string, string>;
  displayRewrites: Map<string, string>;
}

function safePatchOutput(text: string, resolution: PatchResolution): string {
  let safe = text;
  const rewrites = [...resolution.displayRewrites].sort(([a], [b]) => b.length - a.length);
  for (const [from, to] of rewrites) {
    if (from === '' || from === to || !safe.includes(from)) continue;
    safe = safe.split(from).join(to);
  }
  return safe;
}

async function resolvePatchPaths(
  roots: readonly Root[],
  baseVirtual: string,
  hunks: readonly Hunk[]
): Promise<PatchResolution> {
  const realBySpelling = new Map<string, string>();
  const virtualPaths = new Map<string, string>();
  const displayRewrites = new Map<string, string>();
  const pendingPresence = new Map<string, boolean>();
  const pathKey = (real: string): string => (process.platform === 'win32' ? real.toLowerCase() : real);

  const add = async (spelledPath: string, requireExisting: boolean): Promise<string> => {
    let resolved = await resolveIn(roots, spelledPath, { base: baseVirtual, allowMissing: true });
    const state = pendingPresence.get(pathKey(resolved.real));
    if (requireExisting && state === undefined) {
      resolved = await resolveIn(roots, spelledPath, { base: baseVirtual, allowMissing: false });
    }
    realBySpelling.set(spelledPath, resolved.real);
    virtualPaths.set(resolved.real, resolved.virtual);
    displayRewrites.set(resolved.real, resolved.virtual);
    if (isNativeWindowsPath(spelledPath)) displayRewrites.set(spelledPath, resolved.virtual);
    return resolved.real;
  };

  for (const hunk of hunks) {
    if (hunk.kind === 'add_file') {
      const target = await add(hunk.path, false);
      pendingPresence.set(pathKey(target), true);
      continue;
    }
    if (hunk.kind === 'delete_file') {
      const target = await add(hunk.path, true);
      pendingPresence.set(pathKey(target), false);
      continue;
    }

    const source = await add(hunk.path, true);
    if (hunk.movePath === null) {
      pendingPresence.set(pathKey(source), true);
      continue;
    }
    const destination = await add(hunk.movePath, false);
    pendingPresence.set(pathKey(source), false);
    pendingPresence.set(pathKey(destination), true);
  }

  const resolve: PatchPathResolver = (spelledPath) => {
    const resolved = realBySpelling.get(spelledPath);
    if (resolved === undefined) {
      throw new SandboxError(`Patch path was not validated before use: ${spelledPath}`);
    }
    return resolved;
  };
  return { resolve, virtualPaths, displayRewrites };
}

function patchFileChanges(delta: AppliedPatchDelta, virtualPaths: ReadonlyMap<string, string>): FileChange[] {
  return delta.changes.map(({ path, change }) => {
    let realPath = path;
    let before: string;
    let after: string;
    if (change.kind === 'add') {
      before = change.overwrittenContent ?? '';
      after = change.content;
    } else if (change.kind === 'delete') {
      before = change.content;
      after = '';
    } else {
      realPath = change.movePath ?? path;
      before = change.oldContent;
      after = change.newContent;
    }
    const counts = lineDelta(before, after);
    return {
      path: virtualPaths.get(realPath) ?? '[unresolved patch path]',
      added: counts.added,
      removed: counts.removed,
      approximate: counts.approximate || !delta.exact
    };
  });
}

function hasGlob(path: string): boolean {
  return path.includes('*') || path.includes('?');
}

async function expandGlob(
  roots: Parameters<typeof resolvePath>[0],
  pattern: string
): Promise<{ matches: string[]; truncated: 'matches' | 'scan' | null }> {
  const normalised = process.platform === 'win32' ? pattern.replace(/\\/g, '/') : pattern;
  const segments = normalised.split('/');
  const baseSegments: string[] = [];
  for (const segment of segments) {
    if (hasGlob(segment)) break;
    baseSegments.push(segment);
  }
  const base = baseSegments.join('/') || (normalised.startsWith('/') ? '/' : '');
  const rest = segments.slice(baseSegments.length).join('/');
  if (!rest) return { matches: [normalised], truncated: null };

  const resolved = await resolveIn(roots, base);
  const info = await statInfo(resolved.real, resolved.virtual, { scanContent: false });
  if (info.type !== 'directory') throw new SandboxError(`${resolved.virtual} is not a folder, so it cannot be globbed`);

  let candidates: string[];
  let scanTruncated = false;
  if (rest.includes('**')) {
    const walked = await walkFiles(resolved.real, resolved.virtual, {
      maxEntries: GLOB_SCAN_LIMIT,
      exclude: DEFAULT_EXCLUDES
    });
    candidates = walked.files;
    scanTruncated = walked.truncated;
  } else {
    const listed = await listDirectoryLevel(resolved.real, resolved.virtual, GLOB_SCAN_LIMIT, false);
    candidates = listed.entries.filter((entry) => entry.type === 'file').map((entry) => entry.virtualPath);
    scanTruncated = listed.truncated;
  }

  const matcher = globToRegExp(rest, false);
  const prefixLength = resolved.virtual.length + 1;
  const matches: string[] = [];
  for (const candidate of candidates) {
    if (!matcher.test(candidate.slice(prefixLength))) continue;
    if (matches.length >= MAX_GLOB_MATCHES) return { matches, truncated: 'matches' };
    matches.push(candidate);
  }
  return { matches, truncated: scanTruncated ? 'scan' : null };
}

interface ReadOneOptions {
  roots: Parameters<typeof resolvePath>[0];
  canRead: boolean;
  canBrowse: boolean;
  startLine?: number;
  endLine?: number;
  maxBytes: number;
  aggregateBytes: number;
}

async function readOne(
  requested: string,
  options: ReadOneOptions
): Promise<{
  text: string;
  bytes: number;
  image?: { data: string; mimeType: string };
  lines?: { real: string; first: number; last: number; total: number | null };
}> {
  const resolved = await resolveIn(options.roots, requested);
  const info = await statInfo(resolved.real, resolved.virtual, { scanContent: !options.canRead });

  if (info.type === 'directory') {
    if (!options.canBrowse) {
      return { text: `--- ${resolved.virtual} ---\nTOOL_DISABLED: listing folders needs the Browse folders permission.`, bytes: 0 };
    }
    const { entries, truncated } = await listDirectoryLevel(resolved.real, resolved.virtual, MAX_DIR_ENTRIES);
    const prefixLength = resolved.virtual.length + 1;
    const body = entries
      .map((entry) => {
        const kind = entry.type === 'directory' ? 'd' : entry.type === 'file' ? 'f' : '?';
        const size = entry.bytes === null ? '' : `  ${formatBytes(entry.bytes)}`;
        return `${kind} ${entry.virtualPath.slice(prefixLength)}${size}`;
      })
      .join('\n');
    const note = truncated
      ? `\n(stopped at ${MAX_DIR_ENTRIES} entries — read a subfolder, or use a glob such as ${resolved.virtual}/**/*.ts)`
      : '';
    const text =
      entries.length === 0
        ? `--- ${resolved.virtual} — empty folder ---`
        : `--- ${resolved.virtual} — ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, one level ---\n${body}${note}`;
    return { text, bytes: Buffer.byteLength(text, 'utf8') };
  }

  if (info.type !== 'file') {
    const text = `--- ${resolved.virtual} ---\n${formatFileInfo(info)}\nNot a regular file, so there is nothing to read.`;
    return { text, bytes: Buffer.byteLength(text, 'utf8') };
  }

  if (!options.canRead) {
    const text = `--- ${resolved.virtual} ---\n${formatFileInfo(info)}\n(file contents need the Read files permission)`;
    return { text, bytes: Buffer.byteLength(text, 'utf8') };
  }

  const extension = nodePath.extname(resolved.virtual).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) {
    const image = await viewImage(resolved.real, null, undefined, resolved.virtual);
    logInfo(`tool read image ${resolved.virtual} (${formatBytes(image.bytes)})`);
    const text = `--- ${resolved.virtual} — ${formatBytes(image.bytes)} ${image.mimeType} ---`;
    const responseBytes = Buffer.byteLength(text, 'utf8') + image.base64.length;
    if (responseBytes > options.aggregateBytes) {
      throw new Error(
        `Image response would exceed read's ${formatBytes(MAX_READ_BYTES)} aggregate output cap; use view_image for this file.`
      );
    }
    return {
      text,
      bytes: responseBytes,
      image: { data: image.base64, mimeType: image.mimeType }
    };
  }

  if (info.binary) {
    const text =
      `--- ${resolved.virtual} ---\n${formatFileInfo(info)}\n` +
      'Binary file, so its bytes are not returned. Use exec_command if you need to inspect or convert it.';
    return { text, bytes: Buffer.byteLength(text, 'utf8') };
  }

  let result;
  try {
    result = await readTextFile(resolved.real, {
      startLine: options.startLine,
      endLine: options.endLine,
      maxBytes: options.maxBytes
    });
  } catch (error) {
    if (!(error instanceof BinaryReadError)) throw error;
    info.binary = true;
    const text =
      `--- ${resolved.virtual} ---\n${formatFileInfo(info)}\n` +
      'Binary file, so its bytes are not returned. Use exec_command if you need to inspect or convert it.';
    return { text, bytes: Buffer.byteLength(text, 'utf8') };
  }
  if (result.lastLine >= result.firstLine) noteDetail(`lines ${result.firstLine}–${result.lastLine}`);
  const numbered = boundedNumberedRead(
    result.text,
    result.firstLine,
    result.lastLine >= result.firstLine,
    options.maxBytes
  );
  const visibleLastLine = numbered.lastLine;
  const range =
    visibleLastLine < result.firstLine
      ? result.totalLines === null
        ? 'no lines in that range'
        : `no lines in that range; the file has ${result.totalLines}`
      : result.totalLines === null
        ? `lines ${result.firstLine}-${visibleLastLine}`
        : `lines ${result.firstLine}-${visibleLastLine} of ${result.totalLines}`;
  const note = result.truncated || numbered.truncated
    ? `\n(output cap reached; continue from line ${visibleLastLine + 1} or raise max_bytes up to ${MAX_READ_BYTES})`
    : result.hasMore
      ? `\n(more lines follow — continue from line ${visibleLastLine + 1})`
      : '';
  const header = `--- ${resolved.virtual} — ${range}, ${formatBytes(info.bytes)}, modified ${info.modified} ---`;
  const text = `${header}${numbered.text === '' && visibleLastLine < result.firstLine ? '' : `\n${numbered.text}`}${note}`;
  return {
    text,
    lines: { real: resolved.real, first: result.firstLine, last: visibleLastLine, total: result.totalLines },
    bytes: Buffer.byteLength(text, 'utf8')
  };
}

function boundedNumberedRead(
  text: string,
  firstLine: number,
  hasLine: boolean,
  maxBytes: number
): { text: string; lastLine: number; truncated: boolean } {
  if (!hasLine) return { text: '', lastLine: firstLine - 1, truncated: false };
  const lines = text.split('\n');
  const kept: string[] = [];
  let bytes = 0;
  for (let index = 0; index < lines.length; index++) {
    const rendered = `${firstLine + index}\t${lines[index] ?? ''}`;
    const cost = Buffer.byteLength(rendered, 'utf8') + (kept.length === 0 ? 0 : 1);
    if (kept.length > 0 && bytes + cost > maxBytes) break;
    kept.push(rendered);
    bytes += cost;
  }
  return {
    text: kept.join('\n'),
    lastLine: firstLine + kept.length - 1,
    truncated: kept.length < lines.length
  };
}

export type { ToolResult };
