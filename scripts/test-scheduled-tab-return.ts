import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { stopTurn } from "../src/main/driven/stop.js";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";
import { trySend } from "../src/main/scheduled/deliver.js";
import { scheduledTabTargets } from "../src/main/scheduled/tabs.js";

type Target = { id: string; type: string; url: string };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function isolatedBrowser(t: TestContext): Promise<number> {
  const profile = await mkdtemp(path.join(os.tmpdir(), "cos-tab-return-"));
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

async function crashPageAt(port: number, before: Set<string>, prefix: string): Promise<void> {
  let found: Target | undefined;
  while (found === undefined) {
    found = (await pages(port)).find((page) => !before.has(page.id) && page.url.startsWith(prefix));
    if (found === undefined) await sleep(100);
  }
  const opened = await CdpConnection.open(port);
  assert.ok(opened.ok);
  const attached = await CdpPage.attach(opened.connection, found.id);
  assert.ok(attached.ok);
  const crashed = new Promise<void>((resolve) => {
    attached.page.subscribe((event) => {
      if (event.method === "Inspector.targetCrashed") resolve();
    });
  });
  void attached.page.send("Page.crash");
  await crashed;
  opened.connection.close();
}

const ids = (targets: Target[]): string[] => targets.map((target) => target.id).sort();

test("a scheduled try whose page crashes closes the tab that it opened", async (t) => {
  const port = await isolatedBrowser(t);
  const before = await pages(port);
  const crash = crashPageAt(port, new Set(ids(before)), "https://chatgpt.com/");
  const outcome = await trySend({
    target: "new_chat", conversation: null, text: "Reply with the word ready.", power: "Instant",
    requiredModel: null, stopBeforeText: false, lostTurnMs: null, keepPage: null,
    stage: async () => {},
    accepted: async () => { throw new Error("The try sent a message."); },
  });
  await crash;
  assert.equal(outcome.kind, "waiting");
  assert.equal(outcome.kind === "waiting" ? outcome.reason : null, "page_lost");
  assert.deepEqual(ids(await pages(port)), ids(before));
  assert.deepEqual(scheduledTabTargets(), []);
});

test("a stop of a driven turn whose page crashes closes the tab that it opened", async (t) => {
  const port = await isolatedBrowser(t);
  const conversation = "00000000-0000-4000-8000-000000000001";
  const before = await pages(port);
  const crash = crashPageAt(port, new Set(ids(before)), `https://chatgpt.com/c/${conversation}`);
  await stopTurn(conversation);
  await crash;
  assert.deepEqual(ids(await pages(port)), ids(before));
  assert.deepEqual(scheduledTabTargets(), []);
});

test("a page whose unload takes time is gone when the close answers", async (t) => {
  const port = await isolatedBrowser(t);
  const before = await pages(port);
  const opened = await CdpConnection.open(port);
  assert.ok(opened.ok);
  t.after(() => opened.connection.close());
  const made = await CdpPage.open(opened.connection);
  assert.ok(made.ok);
  const armed = await made.page.evaluate("addEventListener('pagehide', () => { const end = Date.now() + 500; while (Date.now() < end); }), true");
  assert.ok(armed.ok);
  const closed = await made.page.close();
  assert.ok(closed.ok);
  assert.deepEqual(ids(await pages(port)), ids(before));
});
