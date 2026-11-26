import { z } from "zod";
import type { Json } from "../scheduled/cdp.js";
import { approvedWorkspace } from "../scheduled/routes.js";
import { listRuns } from "../scheduled/runs.js";
import { powerSchema } from "../scheduled/states.js";
import { deleteTask, getTask, listTasks, setTask, setTaskEnabled, taskIdSchema } from "../scheduled/tasks.js";
import { tasksChanged } from "../scheduled/engine.js";
import { reserveRunWorkstream, workstreamStatus } from "../workstreams.js";
import { examine } from "./driver.js";
import { stopTurn } from "./stop.js";
import { drivenReport, drivenState } from "./report.js";

type Answer = { status: number; body: Json };
const plain = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;

const setBody = z.object({
  id: taskIdSchema.optional(),
  title: z.string().min(1).max(160).optional(),
  brief: z.string().min(1).max(40_000).optional(),
  workstream: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).optional(),
  workspace: z.string().nullable().optional(),
  power: powerSchema.optional(),
  model: z.string().nullable().optional(),
  stallMinutes: z.number().int().optional(),
  stateFiles: z.array(z.string()).optional(),
  stateCommand: z.string().nullable().optional(),
  resetMinutes: z.number().int().nullable().optional(),
  continuation: z.string().nullable().optional(),
  conversation: z.string().regex(/^[0-9a-f]{8}-[0-9a-f-]{27}$/).optional(),
  enabled: z.boolean().optional(),
}).strict();
const idBody = z.object({ id: taskIdSchema }).strict();

export async function drivenRoute(method: string, path: string, query: URLSearchParams, readBody: () => Promise<unknown>): Promise<Answer> {
  if (method === "GET") {
    switch (path) {
      case "":
        return {
          status: 200, body: plain({
            tasks: listTasks().filter((task) => task.driven !== null).map((task) => {
              const runs = listRuns({ task: task.id });
              return { task, state: drivenState(task, runs), drives: runs.slice(0, Number(query.get("drives") ?? "5")) };
            }),
          }),
        };
      case "/report":
        return { status: 200, body: { text: drivenReport(Number(query.get("drives") ?? "5")) } };
      default:
        return { status: 404, body: { error: "No such route." } };
    }
  }
  switch (path) {
    case "/set": {
      const parsed = setBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The driven task is not valid.", issues: plain(parsed.error.issues) } };
      const input = parsed.data;
      const old = input.id ? getTask(input.id) : null;
      if (input.id && (old === null || old.driven === null))
        return { status: 404, body: { error: `No driven task has the id ${input.id}.` } };
      let workspace = input.workspace;
      if (typeof workspace === "string") {
        const checked = await approvedWorkspace(workspace);
        if (!checked.ok) return { status: 400, body: { error: `The workspace is not usable: ${checked.message}` } };
        workspace = checked.workspace;
      }
      const workstream = input.workstream ?? old?.workstream ?? null;
      if (workstream === null) return { status: 400, body: { error: "A new driven task needs a workstream: the name of the work's identity in this app." } };
      const brief = input.brief ?? old?.prompt;
      if (brief === undefined) return { status: 400, body: { error: "A new driven task needs a brief." } };
      const saved = await setTask({
        ...(input.id ? { id: input.id } : {}),
        title: input.title ?? old?.title ?? workstream, prompt: brief, schedule: null, onceAt: null,
        target: "same_chat", conversation: input.conversation ?? old?.conversation ?? null, workstream,
        ...(input.power !== undefined ? { power: input.power } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(workspace !== undefined ? { workspace } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        driven: {
          ...(input.continuation !== undefined ? { continuation: input.continuation } : {}),
          ...(input.stallMinutes !== undefined ? { stallMinutes: input.stallMinutes } : {}),
          ...(input.stateFiles !== undefined ? { stateFiles: input.stateFiles } : {}),
          ...(input.stateCommand !== undefined ? { stateCommand: input.stateCommand } : {}),
          ...(input.resetMinutes !== undefined ? { resetMinutes: input.resetMinutes } : {}),
        },
      });
      if (!saved.ok) return { status: saved.code === "TASK_NOT_FOUND" ? 404 : saved.code === "CONVERSATION_HELD" ? 409 : 400, body: { error: saved.message, code: saved.code } };
      if (!workstreamStatus().some((row) => row.id === workstream))
        await reserveRunWorkstream(workstream, `Driven task ${saved.task.title} (${saved.task.id}).`, saved.task.workspace, Date.now(), "project");
      await tasksChanged();
      const examined = await examine(saved.task.id);
      return { status: 200, body: plain({ task: saved.task, examined }) };
    }
    case "/stop": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const task = getTask(parsed.data.id);
      if (task === null || task.driven === null) return { status: 404, body: { error: `No driven task has the id ${parsed.data.id}.` } };
      if (task.conversation === null) return { status: 409, body: { error: "The task has no conversation yet. Nothing was stopped." } };
      const stopped = await stopTurn(task.conversation, task.id);
      return { status: 200, body: plain({ outcome: stopped }) };
    }
    case "/enable":
    case "/disable":
    case "/delete": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const task = getTask(parsed.data.id);
      if (task === null || task.driven === null) return { status: 404, body: { error: `No driven task has the id ${parsed.data.id}.` } };
      const changed = path === "/delete" ? await deleteTask(task.id) : await setTaskEnabled(task.id, path === "/enable");
      await tasksChanged();
      await examine(task.id);
      return { status: 200, body: { changed } };
    }
    default:
      return { status: 404, body: { error: "No such route." } };
  }
}
