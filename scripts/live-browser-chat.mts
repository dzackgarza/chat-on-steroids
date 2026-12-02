import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";

if (process.argv.includes("--shared-owner")) {
  const { test } = await import("node:test");
  const { DEVTOOLS, extensionWorker, extensionRequest } = await import("./verify-chatgpt-backend-rate.mjs");
  const runtime = await mkdtemp(path.join(os.tmpdir(), "cos-browser-chat-owner-"));
  const privateSocket = path.join(runtime, "cos-browser-chat", "http.sock");
  let sidecar: ReturnType<typeof spawn> | null = null;
  let worker: Awaited<ReturnType<typeof extensionWorker>> | null = null;
  let nonce: string | null = null;
  let ready = false;
  const requestSocket = (route: string, presented?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = http.request({ socketPath: privateSocket, path: route, method: "GET",
      headers: { host: "127.0.0.1:8780", ...(presented ? { "x-cos-chat": presented } : {}) },
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      response.once("error", reject);
    });
    request.setTimeout(165_000, () => request.destroy(new Error("The private sidecar did not finish its real read within 165 seconds.")));
    request.once("error", reject);
    request.end();
  });
  try {
    await test("fresh private sidecar and running app owner are available", { timeout: 30_000 }, async () => {
      const targets = await (await fetch(`${DEVTOOLS}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      worker = await extensionWorker(targets);
      const baseline = await extensionRequest(worker, `/chatgpt-backend/requests?since=${Date.now() - 300_000}`);
      assert.equal(baseline.status, 200, "setup: the actual main app's authenticated request history is unavailable");
      assert(Array.isArray(baseline.body.requests), "setup: the main app returned no native request history");
      sidecar = spawn(process.execPath, ["--import", "tsx", "src/main/browser-chat/server.ts"], {
        cwd: process.cwd(), env: { ...process.env, XDG_RUNTIME_DIR: runtime }, stdio: "ignore",
      });
      const deadline = Date.now() + 15_000;
      for (;;) {
        assert.equal(sidecar.exitCode, null, "setup: the actual source sidecar exited before opening its private socket");
        assert.equal(sidecar.signalCode, null, "setup: the actual source sidecar stopped before opening its private socket");
        if (await lstat(privateSocket).catch(() => null)) break;
        assert(Date.now() < deadline, "setup: the actual source sidecar did not create its private socket");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const directory = await lstat(path.dirname(privateSocket));
      assert.equal(directory.uid, process.getuid?.());
      assert.equal(directory.mode & 0o077, 0);
      const index = await requestSocket("/");
      assert.equal(index.status, 200);
      nonce = /<meta\s+name="cos-chat-nonce"\s+content="([0-9a-f]{64})"/.exec(index.text)?.[1] ?? null;
      assert(nonce, "setup: the real private client did not supply its nonce");
      assert.equal((await requestSocket("/api/list")).status, 403, "the private sidecar accepted a read without its nonce");
      ready = true;
      console.log(JSON.stringify({ phase: "ready", source: "src/main/browser-chat/server.ts", pid: sidecar.pid }));
    });
    if (ready) await test("the fresh private sidecar reads through the running app's single request owner", { timeout: 180_000 }, async () => {
      assert(worker && nonce);
      const startedAt = Date.now();
      const response = await requestSocket("/api/list", nonce);
      assert.equal(response.status, 200,
        `the actual new-source private sidecar returned HTTP ${response.status} for /api/list: ${response.text.slice(0, 300)}`);
      const value = JSON.parse(response.text);
      const observed = await extensionRequest(worker, `/chatgpt-backend/requests?since=${startedAt - 30_000}`);
      assert.equal(observed.status, 200);
      const owned = observed.body.requests.filter((entry: { source: string; method: string; path: string; startedAt: number }) =>
        entry.source === "browser_chat" && entry.method === "GET" && entry.startedAt >= startedAt &&
        entry.path === "/backend-api/conversations?order=updated&limit=50&offset=0&is_archived=false");
      assert.equal(owned.length, 1, "the private sidecar's list read did not pass through the actual main app request owner exactly once");
      const job = owned[0];
      const captured = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(job.id)}`);
      assert.equal(captured.status, 200, "the actual main app did not retain the sidecar's completed native job");
      const result = captured.body.result;
      assert.equal(result.startedAt, job.startedAt);
      assert.equal(result.status, 200);
      assert.equal(result.error, null);
      const page = result.body;
      const next = page.offset + page.items.length;
      assert.deepEqual(value, { items: page.items.map((item: { id: string; title?: string | null; update_time?: string | null }) =>
        ({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null })),
        nextOffset: page.items.length && next < page.total ? next : null });
      const ordered = [...observed.body.requests].sort((left, right) => left.startedAt - right.startedAt);
      assert.equal(new Set(ordered.map(entry => entry.id)).size, ordered.length, "one physical request was recorded more than once");
      for (let index = 1; index < ordered.length; index++)
        assert(ordered[index].startedAt - ordered[index - 1].startedAt >= 30_000, "the private sidecar bypassed shared 30-second request starts");
      const stateDir = process.env.COS_STATE_DIR ?? path.join(process.env.COS_DATA_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids"), "state");
      const persisted = JSON.parse(await readFile(path.join(stateDir, "chatgpt-backend-request.json"), "utf8"));
      assert(persisted.lastStartedAt >= startedAt && persisted.lastStartedAt <= Date.now(), "the actual owner did not persist the sidecar request's pacing start");
      console.log(JSON.stringify({ ok: true, source: "browser_chat", job: job.id, startedAt: result.startedAt,
        finishedAt: result.finishedAt, status: result.status, rows: value.items.length }));
    });
  } finally {
    worker?.close();
    if (sidecar && sidecar.exitCode === null && sidecar.signalCode === null) {
      const exited = once(sidecar, "exit");
      sidecar.kill("SIGTERM");
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
      if (timer) clearTimeout(timer);
      if (sidecar.exitCode === null && sidecar.signalCode === null) {
        sidecar.kill("SIGKILL");
        await exited;
      }
    }
    await rm(runtime, { recursive: true, force: true });
  }
} else {
const browser = process.env.COS_BROWSER_CHAT_CHROME;
if (!browser) throw new Error("Set COS_BROWSER_CHAT_CHROME to a Chrome executable.");
const send = process.argv.includes("--send");
const origin = "http://127.0.0.1:8780";
const rack = process.argv.includes("--rack");
const socketPath = path.join(process.env.XDG_RUNTIME_DIR || "/run/user/" + process.getuid?.(), "cos-browser-chat", "http.sock");
const temp = await mkdtemp(path.join(os.tmpdir(), "cos-browser-chat-live-"));
const proof = randomBytes(32).toString("hex");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const relay = rack ? http.createServer((req, res) => {
  if (req.headers["x-cos-test"] !== proof) { res.writeHead(403).end(); return; }
  const headers = { ...req.headers };
  delete headers["x-cos-test"];
  const upstream = http.request({ socketPath, path: req.url, method: req.method, headers }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
  });
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
}) : null;
let chrome: ReturnType<typeof spawn> | null = null;
let connection: CdpConnection | null = null;
try {
  if (relay) { relay.listen(8780, "127.0.0.1"); await once(relay, "listening"); }
  chrome = spawn(browser, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + temp,
    "--no-first-run", "--disable-dev-shm-usage", "--disable-gpu", "--disable-background-networking", "--disable-component-update", ...(rack ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let i = 0; i < 40; i++) {
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error("Isolated test browser exited during startup.");
    const contents = await readFile(path.join(temp, "DevToolsActivePort"), "utf8").catch(() => "");
    if (contents) { port = Number(contents.split("\n")[0]); break; }
    await pause(500);
  }
  if (!port) throw new Error("Isolated browser did not start.");
  const opened = await CdpConnection.open(port);
  if (!opened.ok) throw new Error("Isolated browser connection failed.");
  connection = opened.connection;
  const made = await CdpPage.open(connection);
  if (!made.ok) throw new Error("Isolated browser page could not be opened.");
  const page = made.page;
  if (relay) assert((await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Cos-Test": proof } })).ok);
  assert((await page.send("Page.navigate", { url: origin })).ok);
  const evaluate = async (expression: string) => {
    const result = await page.evaluate(expression);
    if (!result.ok) throw new Error("Browser evaluation failed: " + result.kind);
    return result.value;
  };
  const wait = async (label: string, expression: string, timeout = 180_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression).catch(() => false)) { console.log(label + ": passed"); return; }
      await pause(500);
    }
    const status = await evaluate("document.querySelector('#error:not([hidden])')?.innerText || document.querySelector('#list-status')?.innerText || document.querySelector('#receipt:not([hidden])')?.innerText || ''").catch(() => "");
    throw new Error(label + " did not pass; UI status: " + String(status).slice(0, 300));
  };
  await wait("Live sidebar", "document.querySelectorAll('#list .chat-row').length > 0");
  assert.equal(await evaluate("fetch('/api/list').then(r=>r.status)"), 403);
  assert.equal(await evaluate("fetch('/api/unknown',{headers:{'x-cos-chat':document.querySelector('meta[name=cos-chat-nonce]').content}}).then(r=>r.status)"), 404);
  console.log("Missing nonce and unknown route rejected");
  await evaluate("document.querySelector('[data-list=archived]').click()");
  await wait("Archived sidebar", "state.mode==='archived' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('[data-list=projects]').click()");
  await wait("Project sidebar", "state.mode==='projects' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .project').length>0");
  await evaluate("document.querySelector('#list .project').click()");
  await wait("Project conversations", "state.mode==='project' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('[data-list=recent]').click()");
  await wait("Recent sidebar again", "state.mode==='recent' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('#list .chat-row').click()");
  await wait("Selected conversation", "state.ready && state.view?.id === state.id && state.view.messages.length === document.querySelectorAll('#transcript .message').length");
  await evaluate("document.querySelectorAll('#list .chat-row')[1].click()");
  await wait("Second selected conversation", "state.ready && state.view?.id === state.id && state.view.messages.every((m,i)=>document.querySelectorAll('#transcript .message')[i]?.dataset.messageId===m.id)");
  if (send) {
    const marker = "COS_BROWSER_TEST_" + randomBytes(8).toString("hex");
    await evaluate("document.querySelector('#new').click()");
    await evaluate("document.querySelector('#message').value=" + JSON.stringify("Reply with exactly " + marker + " and nothing else.") + ";document.querySelector('#message').dispatchEvent(new Event('input'));document.querySelector('#send').click()");
    await wait("New conversation delivered", "Boolean(state.id && !state.pending)", 240_000);
    await wait("New reply displayed", "state.view?.messages.some(m=>m.role==='assistant' && m.text.includes(" + JSON.stringify(marker) + "))", 120_000);
    const id = await evaluate("state.id");
    await wait("New conversation in live sidebar", "state.rows.has(state.id)", 60_000);
    await wait("Ready for follow-up", "!state.generating && state.ready");
    await evaluate("document.querySelector('#message').value=" + JSON.stringify("Reply with exactly " + marker + "_SECOND and nothing else.") + ";document.querySelector('#message').dispatchEvent(new Event('input'));document.querySelector('#send').click()");
    await wait("Follow-up delivered", "!state.pending && state.id===" + JSON.stringify(id), 240_000);
    await wait("Follow-up reply displayed", "state.view?.messages.some(m=>m.role==='assistant' && m.text.includes(" + JSON.stringify(marker + "_SECOND") + "))", 120_000);
  }
  await page.close();
} finally {
  connection?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill("SIGTERM");
    await Promise.race([once(chrome, "exit"), pause(5_000)]);
    if (chrome.exitCode === null) chrome.kill("SIGKILL");
  }
  if (relay) { relay.closeAllConnections(); relay.close(); }
  await rm(temp, { recursive: true, force: true });
}
}
