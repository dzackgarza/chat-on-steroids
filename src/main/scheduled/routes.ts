import { promises as fs } from "node:fs";
import { z } from "zod";
import { getConfig } from "../config.js";
import { SandboxError, resolvePath } from "../sandbox.js";
import { IsolationError, assertWorkspaceIsolationExclusive, validateIsolationSpec } from "../isolation.js";
import { workstreamIsolation } from "../workstreams.js";
import type { Json } from "./cdp.js";
import { probeTask, runNow, scheduledTick, stopRun, tasksChanged, timerStatus } from "./engine.js";
import { archiveConversation, browserStorage } from "./reader.js";
import { audit, report, reportText } from "./report.js";
import { getRun, listRuns, readEvidence } from "./runs.js";
import { scheduledTabs } from "./tabs.js";
import { deleteTask, getTask, setTask, setTaskEnabled, taskIdSchema, taskInputSchema } from "./tasks.js";

export interface RouteAnswer {
  status: number;
  body: Json;
}

const idBody = z.object({ id: taskIdSchema }).strict();
const tickBody = z.object({ scheduledAt: z.number().int().nonnegative().optional() }).strict();
const stopBody = z.object({ run: z.string() }).strict();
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
      case "":
        return { status: 200, body: plain({ timer: timerStatus(), tasks: report(), tabs: scheduledTabs() }) };
      case "/report":
        return { status: 200, body: { text: reportText(Number(query.get("runs") ?? "8")) } };
      case "/browser-storage": {
        const read = await browserStorage();
        return read.ok ? { status: 200, body: plain(read.value) } : { status: 502, body: plain({ error: "The reader page did not answer.", read }) };
      }
      case "/runs": {
        const task = query.get("task") ?? undefined;
        const limit = Number(query.get("limit") ?? "20");
        return { status: 200, body: plain({ runs: listRuns({ task }).slice(0, Number.isFinite(limit) ? limit : 20) }) };
      }
      case "/run": {
        const run = getRun(query.get("id") ?? "");
        if (!run) return { status: 404, body: { error: "No run has that id." } };
        const live = workstreamIsolation(run.workstream);
        const projected = live ? { ...run, isolation: live } : run;
        return { status: 200, body: plain({ run: projected, evidence: await readEvidence(run.id) }) };
      }
      case "/audit": {
        const hours = Number(query.get("hours") ?? "24");
        if (!Number.isFinite(hours) || hours <= 0) return { status: 400, body: { error: "hours must be a number above zero." } };
        return { status: 200, body: plain(await audit(hours)) };
      }
      default:
        return { status: 404, body: { error: "No scheduled-work route has that name." } };
    }
  }
  if (method !== "POST") return { status: 405, body: { error: "Use GET or POST." } };
  switch (path) {
    case "/tick": {
      const parsed = tickBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {scheduledAt?: number}." } };
      const results = await scheduledTick(parsed.data.scheduledAt ?? Date.now());
      const failed = results.some((result) => "error" in result);
      return { status: failed ? 507 : 200, body: plain({ runs: results }) };
    }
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
      const changed = await setTask(parsed.data);
      if (changed.ok) await tasksChanged();
      return changed.ok
        ? { status: 200, body: plain({ task: changed.task, timer: timerStatus() }) }
        : { status: changed.code === "TASK_NOT_FOUND" ? 404 : 409, body: { error: changed.message, code: changed.code } };
    }
    case "/run": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const started = await runNow(parsed.data.id);
      return started.ok
        ? { status: 200, body: plain({ run: started.run }) }
        : { status: started.code === "TASK_NOT_FOUND" ? 404 : 507, body: { error: started.message, code: started.code } };
    }
    case "/stop": {
      const parsed = stopBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {run: <run id>}." } };
      const stopped = await stopRun(parsed.data.run);
      return stopped.ok
        ? { status: 200, body: plain({ run: stopped.run }) }
        : { status: stopped.code === "RUN_NOT_FOUND" ? 404 : 409, body: { error: stopped.message, code: stopped.code } };
    }
    case "/probe": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const probed = await probeTask(parsed.data.id);
      return probed.ok
        ? { status: 200, body: plain({ outcome: probed.outcome, stages: probed.stages }) }
        : { status: 404, body: { error: probed.message, code: probed.code } };
    }
    case "/archive": {
      const parsed = z.object({ run: z.string() }).strict().safeParse(await readBody());
      const run = parsed.success ? getRun(parsed.data.run) : null;
      if (!run || run.conversation === null)
        return { status: 404, body: { error: "No run with a conversation has that id." } };
      const archived = await archiveConversation(run.conversation);
      return archived.ok
        ? { status: 200, body: { archived: true, conversation: run.conversation } }
        : { status: 502, body: plain({ archived: false, read: archived }) };
    }
    case "/enable":
    case "/disable":
    case "/delete": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      if (getTask(parsed.data.id)?.driven)
        return { status: 409, body: { error: `${parsed.data.id} is a continually driven task. Use /driven-tasks${path} for it. Nothing was changed.` } };
      const changed = path === "/delete"
        ? await deleteTask(parsed.data.id)
        : await setTaskEnabled(parsed.data.id, path === "/enable");
      if (changed) await tasksChanged();
      return { status: changed ? 200 : 404, body: { changed } };
    }
    default:
      return { status: 404, body: { error: "No scheduled-work route has that name." } };
  }
}
