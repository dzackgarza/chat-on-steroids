import { promises as fs } from "node:fs";
import { z } from "zod";
import { getConfig } from "../config.js";
import { SandboxError, resolvePath } from "../sandbox.js";
import { IsolationError, assertWorkspaceIsolationExclusive, validateIsolationSpec } from "../isolation.js";
import { workstreamIsolation } from "../workstreams.js";
import type { Json } from "./cdp.js";
import { runNow } from "./engine.js";
import { getRun, listRuns, readEvidence } from "./runs.js";
import { getTask, setTask, taskIdSchema, taskInputSchema } from "./tasks.js";

export interface RouteAnswer {
  status: number;
  body: Json;
}

const idBody = z.object({ id: taskIdSchema }).strict();
const plain = (value: object): Json => JSON.parse(JSON.stringify(value)) as Json;

export type WorkspaceCheck = { ok: true; workspace: string } | { ok: false; message: string };

export async function approvedWorkspace(workspace: string): Promise<WorkspaceCheck> {
  try {
    const resolved = await resolvePath(getConfig().roots, workspace);
    if (!(await fs.stat(resolved.real)).isDirectory())
      return { ok: false, message: `${resolved.virtual} is not a directory.` };
    return { ok: true, workspace: resolved.virtual };
  } catch (error) {
    if (error instanceof SandboxError) return { ok: false, message: error.message };
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, message: `${workspace} does not exist.` };
    throw error;
  }
}

export async function scheduledRoute(
  method: string, path: string, query: URLSearchParams, readBody: () => Promise<unknown>,
): Promise<RouteAnswer> {
  if (method === "GET") {
    switch (path) {
      case "/run": {
        const run = getRun(query.get("id") ?? "");
        if (!run) return { status: 404, body: { error: "No run has that id." } };
        const live = workstreamIsolation(run.workstream);
        const projected = live ? { ...run, isolation: live } : run;
        return { status: 200, body: plain({ run: projected, evidence: await readEvidence(run.id) }) };
      }
      case "/runs": {
        const limit = z.coerce.number().int().positive().safeParse(query.get("limit") ?? "20");
        if (!limit.success) return { status: 400, body: { error: "limit must be a whole number above zero." } };
        return { status: 200, body: plain({ runs: listRuns({ task: query.get("task") ?? undefined }).slice(0, limit.data) }) };
      }
      default:
        return { status: 404, body: { error: "No scheduled-work route has that name." } };
    }
  }
  if (method !== "POST") return { status: 405, body: { error: "Use GET or POST." } };
  switch (path) {
    case "/set": {
      const raw = await readBody();
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw) && "isolation" in raw) {
        const body = raw as Record<string, unknown>;
        if (body["isolation"] !== null && body["isolation"] !== undefined) {
          try {
            assertWorkspaceIsolationExclusive(body["workspace"], body["isolation"]);
            body["isolation"] = await validateIsolationSpec(body["isolation"], getConfig().roots);
          } catch (error) {
            if (error instanceof IsolationError) {
              return {
                status: error.code === "strict_admission_required" ? 409 : 400,
                body: { error: error.code, message: error.message },
              };
            }
            throw error;
          }
        }
      }
      const parsed = taskInputSchema.safeParse(raw);
      if (!parsed.success)
        return { status: 400, body: { error: "The task is not valid.", issues: plain(parsed.error.issues) } };
      if (parsed.data.driven !== undefined || (parsed.data.id !== undefined && getTask(parsed.data.id)?.driven))
        return { status: 409, body: { error: "A continually driven task is set up with /driven-tasks/set, not with this route. Nothing was saved." } };
      if (typeof parsed.data.workspace === "string") {
        const workspace = await approvedWorkspace(parsed.data.workspace);
        if (!workspace.ok) return { status: 400, body: { error: `The workspace is not usable: ${workspace.message}` } };
        parsed.data.workspace = workspace.workspace;
      }
      const isolation = parsed.data.isolation === undefined && parsed.data.id !== undefined
        ? getTask(parsed.data.id)?.isolation : parsed.data.isolation;
      if (!isolation)
        return { status: 409, body: { error: "isolation_required", message: "The desktop app keeps only tasks with an isolated workspace. Set any other task in the service. Nothing was saved." } };
      if (typeof parsed.data.schedule === "string")
        return { status: 409, body: { error: "isolated_schedule_unsupported", message: "A task with an isolated workspace starts only through POST /recurring-tasks/run. Nothing was saved." } };
      const changed = await setTask(parsed.data);
      return changed.ok
        ? { status: 200, body: plain({ task: changed.task }) }
        : { status: changed.code === "TASK_NOT_FOUND" ? 404 : 409, body: { error: changed.message, code: changed.code } };
    }
    case "/run": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const task = getTask(parsed.data.id);
      if (task && !task.isolation)
        return { status: 409, body: { error: "isolation_required", message: "The desktop app starts only tasks with an isolated workspace. Nothing was started." } };
      const started = await runNow(parsed.data.id);
      return started.ok
        ? { status: 200, body: plain({ run: started.run }) }
        : { status: started.code === "TASK_NOT_FOUND" ? 404 : 507, body: { error: started.message, code: started.code } };
    }
    default:
      return { status: 404, body: { error: "No scheduled-work route has that name." } };
  }
}
