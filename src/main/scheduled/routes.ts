/**
 * The local routes of scheduled work (specs/001-scheduled-work/contracts/interfaces.md §2).
 * The bridge checks the local credential before it calls this.
 */
import { z } from "zod";
import type { Json } from "./cdp.js";
import { runNow, scheduledTick } from "./engine.js";
import { audit, report, reportText } from "./report.js";
import { getRun, listRuns, readEvidence } from "./runs.js";
import { scheduledTabs } from "./tabs.js";
import { deleteTask, setTask, setTaskEnabled, taskIdSchema, taskInputSchema } from "./tasks.js";

export interface RouteAnswer {
  status: number;
  body: Json;
}

const idBody = z.object({ id: taskIdSchema }).strict();
const tickBody = z.object({ scheduledAt: z.number().int().nonnegative().optional() }).strict();
const plain = (value: object): Json => JSON.parse(JSON.stringify(value)) as Json;

/** `path` is the route below the mount point: "", "/runs", "/set", and so on. */
export async function scheduledRoute(
  method: string, path: string, query: URLSearchParams, readBody: () => Promise<unknown>,
): Promise<RouteAnswer> {
  if (method === "GET") {
    switch (path) {
      case "":
        return { status: 200, body: plain({ tasks: report(), tabs: scheduledTabs() }) };
      case "/report":
        return { status: 200, body: { text: reportText(Number(query.get("runs") ?? "8")) } };
      case "/runs": {
        const task = query.get("task") ?? undefined;
        const limit = Number(query.get("limit") ?? "20");
        return { status: 200, body: plain({ runs: listRuns({ task }).slice(0, Number.isFinite(limit) ? limit : 20) }) };
      }
      case "/run": {
        const run = getRun(query.get("id") ?? "");
        if (!run) return { status: 404, body: { error: "No run has that id." } };
        return { status: 200, body: plain({ run, evidence: await readEvidence(run.id) }) };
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
      const parsed = taskInputSchema.safeParse(await readBody());
      if (!parsed.success)
        return { status: 400, body: { error: "The task is not valid.", issues: plain(parsed.error.issues) } };
      const changed = await setTask(parsed.data);
      return changed.ok
        ? { status: 200, body: plain({ task: changed.task }) }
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
    case "/enable":
    case "/disable":
    case "/delete": {
      const parsed = idBody.safeParse(await readBody());
      if (!parsed.success) return { status: 400, body: { error: "The body must be {id: <task id>}." } };
      const changed = path === "/delete"
        ? await deleteTask(parsed.data.id)
        : await setTaskEnabled(parsed.data.id, path === "/enable");
      return { status: changed ? 200 : 404, body: { changed } };
    }
    default:
      return { status: 404, body: { error: "No scheduled-work route has that name." } };
  }
}
