import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { initDurableStore } from "../src/main/durable.js";
import { startScheduled, stopScheduled } from "../src/main/scheduled/engine.js";
import { restoreWorkstreams } from "../src/main/workstreams.js";
import { readEvidence } from "../src/main/scheduled/runs.js";
import { scheduledTabTargets } from "../src/main/scheduled/tabs.js";
import { restoreTasks, setTaskEnabled } from "../src/main/scheduled/tasks.js";

type Target = { id: string; type: string; url: string };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function isolatedBrowser(t: TestContext): Promise<number> {
  const profile = await mkdtemp(path.join(os.tmpdir(), "cos-restart-tab-"));
  const chrome = spawn(process.env.COS_BROWSER_CHAT_CHROME ?? "chromium", [
    ...(process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? "").split(" ").filter(Boolean),
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--disable-gpu",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(chrome, "exit");
  t.after(async () => {
    chrome.kill("SIGTERM");
    await exited;
    await rm(profile, { recursive: true, force: true });
  });
  let printed = "";
  const port = await new Promise<number>((resolve, reject) => {
    chrome.stderr.on("data", (chunk: Buffer) => {
      printed += chunk.toString();
      const listening = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(printed);
      if (listening) resolve(Number(listening[1]));
    });
    void exited.then(() => reject(new Error(`The isolated Chromium exited before it listened: ${printed}`)));
  });
  process.env["CHROME_DEVTOOLS_PORT"] = String(port);
  return port;
}

async function pages(port: number): Promise<Target[]> {
  const listed = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
  return listed.filter((target) => target.type === "page");
}

const ids = (targets: Target[]): string[] => targets.map((target) => target.id).sort();

const firstApp = (data: string): string => `(async () => {
  const { initDurableStore } = await import(${JSON.stringify(path.resolve("src/main/durable.ts"))});
  const tasks = await import(${JSON.stringify(path.resolve("src/main/scheduled/tasks.ts"))});
  const engine = await import(${JSON.stringify(path.resolve("src/main/scheduled/engine.ts"))});
  const workstreams = await import(${JSON.stringify(path.resolve("src/main/workstreams.ts"))});
  initDurableStore(${JSON.stringify(data)});
  await workstreams.restoreWorkstreams();
  await engine.startScheduled();
  const made = await tasks.setTask({
    title: "restart check", prompt: "Reply with the word ready.", schedule: "0 3 * * *",
    target: "new_chat", conversation: null, power: "Instant", model: null, workspace: null, enabled: true,
  });
  if (!made.ok) throw new Error(made.message);
  const started = await engine.runNow(made.task.id);
  if (!started.ok) throw new Error(started.message);
  console.log("RUN " + started.run.id + " TASK " + made.task.id);
})();`;

test("a try cut off by an app stop has its page closed when the app starts again", async (t) => {
  const port = await isolatedBrowser(t);
  const data = await mkdtemp(path.join(os.tmpdir(), "cos-restart-data-"));
  const home = await mkdtemp(path.join(os.tmpdir(), "cos-restart-home-"));
  t.after(async () => {
    await stopScheduled();
    await rm(data, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  const env = { ...process.env, HOME: home, PATH: path.dirname(process.execPath) };
  const before = await pages(port);
  const app = spawn(process.execPath, ["--import", "tsx", "-e", firstApp(data)], { env, stdio: ["ignore", "pipe", "inherit"] });
  let printed = "";
  app.stdout.on("data", (chunk: Buffer) => { printed += chunk.toString(); });
  const appExited = once(app, "exit");
  initDurableStore(data);
  let runId: string | undefined;
  let staged = false;
  while (!staged) {
    runId ??= /RUN (\S+) TASK/.exec(printed)?.[1];
    staged = runId !== undefined && (await readEvidence(runId)).some(
      (record) => (record["facts"] as { stage?: string } | undefined)?.stage === "tab_opened");
    if (!staged) await sleep(100);
  }
  assert.ok(runId);
  const opened = (await pages(port)).find((page) => !ids(before).includes(page.id));
  assert.ok(opened, "The try did not open a page.");
  app.kill("SIGKILL");
  await appExited;
  assert.ok(ids(await pages(port)).includes(opened.id));

  process.env["HOME"] = home;
  process.env["PATH"] = path.dirname(process.execPath);
  await restoreWorkstreams();
  await restoreTasks();
  assert.ok(await setTaskEnabled(/TASK (\S+)/.exec(printed)![1]!, false));
  await startScheduled();

  const open = ids(await pages(port));
  assert.deepEqual(open, [...ids(before), ...scheduledTabTargets()].sort());
  assert.ok(!scheduledTabTargets().includes(opened.id));
});
