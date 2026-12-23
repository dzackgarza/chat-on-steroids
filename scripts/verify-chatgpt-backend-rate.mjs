import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { bridge } from "./scheduled-work.mjs";

const INTERVAL_MS = 30_000;
export const DEVTOOLS = `http://127.0.0.1:${process.env.CHROME_DEVTOOLS_PORT ?? 9222}`;
const requests = new Map();
const connections = new Set();
let nextId = 1;

function connect(target, onEvent) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) {
      onEvent?.(message);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  };
  connections.add(ws);
  return {
    opened,
    close() {
      ws.close();
      connections.delete(ws);
    },
    async call(method, params = {}) {
      await opened;
      const id = nextId++;
      const answer = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      ws.send(JSON.stringify({ id, method, params }));
      return Promise.race([
        answer,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`CDP ${method} timed out`)), 15_000)),
      ]);
    },
  };
}

export async function extensionWorker(targets) {
  for (const target of targets.filter((row) => row.type === "service_worker")) {
    const worker = connect(target);
    const result = await worker.call("Runtime.evaluate", {
      expression: "chrome.runtime.getManifest().name",
      returnByValue: true,
    });
    if (result.result.value === "Chat On Steroids companion") return worker;
    worker.close();
  }
  throw new Error("Chat On Steroids extension worker is not running");
}

async function history(dashboard, since) {
  const response = await dashboard.call("Runtime.evaluate", {
    expression: `new Promise(resolve => chrome.runtime.sendMessage({type:"chatgpt_request_history",since:${since}},resolve))`,
    awaitPromise: true,
    returnByValue: true,
  });
  const value = response.result.value;
  assert(value?.ok, value?.error || "request history failed");
  for (const request of value.requests) requests.set(`${request.startedAt}:${request.path}`, request);
}

function assertPaced() {
  const ordered = [...requests.values()].sort((a, b) => a.startedAt - b.startedAt);
  for (let index = 1; index < ordered.length; index++) {
    const prior = ordered[index - 1];
    const current = ordered[index];
    assert(
      current.startedAt - prior.startedAt >= INTERVAL_MS,
      `${current.path} started ${current.startedAt - prior.startedAt} ms after ${prior.path}; required >= ${INTERVAL_MS} ms`,
    );
  }
}

export async function extensionRequest(worker, route, body) {
  const { BRIDGE_PROTOCOL } = await import("../src/main/version.ts");
  const answer = await worker.call("Runtime.evaluate", {
    expression: `(async () => {
      const saved = await chrome.storage.local.get(["port", "token", "disconnected"]);
      if (![8765, 8766, 8767, 8768, 8769].includes(saved.port) ||
          typeof saved.token !== "string" || saved.disconnected)
        throw new Error("The installed extension is not paired with the running app");
      const body = ${JSON.stringify(body ?? null)};
      const response = await fetch("http://127.0.0.1:" + saved.port + ${JSON.stringify(route)}, {
        method: body === null ? "GET" : "POST",
        headers: {
          authorization: "Bearer " + saved.token,
          "x-extension-version": chrome.runtime.getManifest().version,
          "x-extension-protocol": ${JSON.stringify(String(BRIDGE_PROTOCOL))},
          ...(body === null ? {} : { "content-type": "application/json" }),
        },
        ...(body === null ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10000),
      });
      return { status: response.status, body: await response.json() };
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  assert.equal(answer.exceptionDetails, undefined, "the installed extension could not call its authenticated bridge");
  return answer.result.value;
}

async function scheduledReaderPacing(runId) {
  assert(runId, "give the finished disposable scheduled-check run to archive");
  const api = await bridge();
  const detail = await api(`/recurring-tasks/run?id=${encodeURIComponent(runId)}`);
  assert.equal(detail.status, 200, "the named disposable run is not available");
  const { run } = detail.body;
  assert(run.title.startsWith("Scheduled work check:"), "only a disposable scheduled-check run may be used");
  assert.equal(run.status, "finished", "the disposable run is still active");
  assert(run.conversation && run.messageId, "the disposable run has no accepted native conversation/message");
  const targets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  const worker = await extensionWorker(targets);
  const baseline = await extensionRequest(worker, `/chatgpt-backend/requests?since=${Date.now()}`);
  assert.equal(baseline.status, 200, "restart the current app first: its backend-job history route is unavailable");
  assert(Array.isArray(baseline.body.requests), "the running app has no backend-job history");
  const storage = await api("/recurring-tasks/browser-storage");
  assert.equal(storage.status, 200, "the installed scheduler reader could not open");
  const held = (await api("/recurring-tasks")).body.tabs.find((tab) => tab.purpose === "reader");
  assert(held, "the installed scheduler has no native reader target");
  const currentTargets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  const readerTarget = currentTargets.find((target) => target.id === held.targetId);
  assert(readerTarget, "the installed reader target is not in the actual browser");
  const archivePath = `/backend-api/conversation/${run.conversation}`;
  const pageRequests = [];
  const reader = connect(readerTarget, (event) => {
    if (event.method !== "Network.requestWillBeSent") return;
    const url = new URL(event.params.request.url);
    if (url.origin === "https://chatgpt.com" && url.pathname === archivePath &&
        event.params.request.method === "PATCH")
      pageRequests.push({ method: event.params.request.method, path: url.pathname, at: event.params.wallTime * 1000 });
  });
  await reader.call("Network.enable");
  const id = randomUUID();
  const beforeRequest = Date.now();
  const seedPath = `/backend-api/conversation/${run.conversation}/stream_status`;
  const queued = await extensionRequest(worker, "/chatgpt-backend/request", { id, path: seedPath, method: "GET" });
  assert.equal(queued.status, 202, "the installed app did not accept the native stream-status read");
  const deadline = Date.now() + 90_000;
  let seed;
  for (;;) {
    const answer = await extensionRequest(worker, `/chatgpt-backend/request?id=${id}`);
    assert([200, 202].includes(answer.status), "the installed app lost the stream-status job");
    if (answer.status === 200) { seed = answer.body.result; break; }
    assert(Date.now() < deadline, "the existing app request queue did not complete the setup read within 90 seconds");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.equal(seed.error, null, "the installed app could not authenticate to ChatGPT");
  assert.equal(seed.status, 200, "ChatGPT did not return the disposable conversation's stream status");
  assert.equal(seed.body?.status, "COMPLETE", "ChatGPT says the disposable conversation is still generating");
  const requestedAt = Date.now();
  const archived = await api("/recurring-tasks/archive", { run: run.id });
  const completedAt = Date.now();
  assert.equal(archived.status, 200, "the actual scheduled archive failed");
  assert.equal(archived.body.archived, true);
  assert.equal(archived.body.conversation, run.conversation);
  const observed = await extensionRequest(worker, `/chatgpt-backend/requests?since=${beforeRequest}`);
  assert.equal(observed.status, 200, "the installed app lost its request history");
  assert.equal(pageRequests.length, 0,
    `the scheduled archive PATCH was issued from its page instead of the app: ${JSON.stringify(pageRequests)}`);
  for (const request of observed.body.requests) requests.set(`${request.startedAt}:${request.path}`, request);
  assert([...requests.values()].some((request) => request.path === seedPath && request.startedAt === seed.startedAt),
    "the accepted extension read is absent from the common request owner");
  const archives = [...requests.values()].filter((request) => request.path === archivePath &&
    request.startedAt >= requestedAt && request.startedAt <= completedAt);
  assert.equal(archives.length, 1, "the scheduler archive is absent from the common request owner");
  assert.equal(archives[0].status, 200);
  assert.equal(archives[0].error, null);
  assertPaced();
  const stateDir = process.env.COS_STATE_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids", "state");
  const persisted = JSON.parse(readFileSync(path.join(stateDir, "chatgpt-backend-request.json"), "utf8"));
  assert(Number.isSafeInteger(persisted.lastStartedAt) && persisted.lastStartedAt >= requestedAt && persisted.lastStartedAt <= Date.now(),
    "the scheduled request did not leave a durable pacing start for restart");
  console.log(JSON.stringify({ ok: true, intervalMs: INTERVAL_MS, pageArchiveRequests: pageRequests.length,
    observedRequests: requests.size, schedulerGapMs: archives[0].startedAt - seed.startedAt }, null, 2));
}

async function foregroundFixture(runId) {
  assert(runId, "setup: name a finished disposable scheduled-check run");
  const api = await bridge();
  const detail = await api(`/recurring-tasks/run?id=${encodeURIComponent(runId)}`);
  assert.equal(detail.status, 200, "setup: the disposable run is unavailable");
  const { run } = detail.body;
  assert(run.title.startsWith("Scheduled work check:"), "setup: only a disposable scheduled-check run may be read");
  assert.equal(run.status, "finished", "setup: the disposable run is active");
  assert(run.conversation && run.messageId, "setup: the disposable run lacks native acceptance");
  const stateDir = process.env.COS_STATE_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids", "state");
  const saved = JSON.parse(readFileSync(path.join(stateDir, "scheduled-runs.json"), "utf8"));
  const oldConversations = new Set(saved.runs.filter((entry) =>
    ["sent", "working"].includes(entry.status) && entry.conversation && entry.messageId &&
    typeof entry.sentAt === "number" && entry.sentAt < Date.now() - 120_000)
    .map((entry) => entry.conversation));
  assert(oldConversations.size >= 3, "setup: fewer than three actual late tracker conversations are active");
  assert(!oldConversations.has(run.conversation), "setup: the disposable target is itself an active tracker conversation");
  const targets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  const worker = await extensionWorker(targets);
  const baseline = await extensionRequest(worker, `/chatgpt-backend/requests?since=${Date.now() - 10 * INTERVAL_MS}`);
  assert.equal(baseline.status, 200, "setup: the installed app's native job history is unavailable");
  assert(Array.isArray(baseline.body.requests), "setup: the native job history has no requests");
  const recent = baseline.body.requests.filter((entry) => entry.source === "scheduled_reader" && entry.method === "GET" &&
    entry.status === 200 && entry.error === null && [...oldConversations].some((conversation) =>
      entry.path === `/backend-api/conversation/${conversation}/stream_status`));
  assert(new Set(recent.map((entry) => entry.path)).size >= 2,
    "setup: the retained history does not show successful recent polls of two actual late tracker conversations");
  for (const entry of [...new Map(recent.map((item) => [item.path, item])).values()].slice(-2)) {
    const captured = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(entry.id)}`);
    assert.equal(captured.status, 200, "setup: the successful native tracker response is no longer retained");
    assert.equal(captured.body.result.status, 200);
    assert.equal(captured.body.result.error, null);
    assert(["IS_STREAMING", "IS_STOP_REQUESTED", "COMPLETE"].includes(captured.body.result.body?.status),
      "setup: the retained job did not receive an actual native stream-status response");
  }
  for (const entry of baseline.body.requests) requests.set(`${entry.startedAt}:${entry.path}`, entry);
  console.log(JSON.stringify({ phase: "ready", oldTrackerConversations: oldConversations.size,
    recentSuccessfulPolls: recent.length, fixtureRun: run.id }));
  return { worker, run, oldConversations };
}

async function foregroundAdmission({ worker, run, oldConversations }) {
  const id = randomUUID();
  const requestPath = `/backend-api/conversation/${run.conversation}/stream_status`;
  const requestedAt = Date.now();
  const queued = await extensionRequest(worker, "/chatgpt-backend/request", { id, path: requestPath, method: "GET" });
  assert.equal(queued.status, 202, "the installed app did not accept the foreground request");
  assert.equal(queued.body.id, id, "the installed app returned a different foreground job identity");
  const acceptedAt = Date.now();
  const deadline = acceptedAt + 3 * INTERVAL_MS + 60_000 + 15_000;
  const background = new Map();
  const classified = new Set();
  console.log(JSON.stringify({ phase: "accepted", foregroundJob: id, path: requestPath, acceptedAt }));
  for (;;) {
    const observed = await extensionRequest(worker, `/chatgpt-backend/requests?since=${requestedAt}`);
    assert.equal(observed.status, 200, "the app lost its native grant history after accepting the foreground job");
    assert(Array.isArray(observed.body.requests), "the app returned no native grant history");
    for (const entry of observed.body.requests) requests.set(`${entry.startedAt}:${entry.path}`, entry);
    const foreground = observed.body.requests.find((entry) => entry.id === id);
    let pendingEvidence = false;
    for (const entry of observed.body.requests) {
      if (entry.source !== "scheduled_reader" || entry.startedAt <= acceptedAt ||
          (foreground && entry.startedAt >= foreground.startedAt) || classified.has(entry.id)) continue;
      const conversation = /^\/backend-api\/conversation\/([^/?]+)\/stream_status$/.exec(entry.path)?.[1];
      let knownOldPoll = entry.method === "GET" && oldConversations.has(conversation);
      if (entry.method === "POST" && entry.path === "/backend-api/conversations/batch") {
        if (!entry.finishedAt) { pendingEvidence = true; continue; }
        if (entry.status === 200 && entry.error === null) {
          const captured = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(entry.id)}`);
          assert.equal(captured.status, 200, "observation setup: the actual tracker metadata job was not retained");
          assert.equal(captured.body.result.startedAt, entry.startedAt, "the metadata response belongs to another job");
          const items = captured.body.result.body;
          knownOldPoll = Array.isArray(items) && items.length > 0 && items.every((item) => oldConversations.has(item.id));
        }
      }
      classified.add(entry.id);
      if (knownOldPoll) background.set(entry.id, { id: entry.id, path: entry.path, startedAt: entry.startedAt });
    }
    const preceding = observed.body.requests.filter((entry) => entry.startedAt > acceptedAt &&
      (!foreground || entry.startedAt < foreground.startedAt))
      .sort((left, right) => left.startedAt - right.startedAt);
    let consecutive = [];
    for (const entry of preceding) {
      const prior = consecutive.at(-1);
      if (!background.has(entry.id) || (prior && entry.startedAt - prior.startedAt >= 2 * INTERVAL_MS)) consecutive = [];
      if (background.has(entry.id)) consecutive.push(background.get(entry.id));
      assert(consecutive.length < 3,
        `foreground job ${id} was accepted at ${acceptedAt}, but three consecutive qualifying background grants preceded it without intervening foreground progress: ${JSON.stringify(consecutive)}`);
    }
    if (foreground && !pendingEvidence) {
      assert.equal(foreground.path, requestPath);
      assert.equal(foreground.method, "GET");
      const completed = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(id)}`);
      assert([200, 202].includes(completed.status), "the app lost the accepted foreground job");
      if (completed.status === 200) {
        assert.equal(completed.body.result.startedAt, foreground.startedAt);
        assert.equal(completed.body.result.error, null);
        assert.equal(completed.body.result.status, 200);
        assert.equal(completed.body.result.body?.status, "COMPLETE");
        assertPaced();
        console.log(JSON.stringify({ ok: true, foregroundJob: id,
          grantsBeforeForeground: preceding.map((entry) => ({ id: entry.id, path: entry.path, source: entry.source,
            startedAt: entry.startedAt, qualifyingBackground: background.has(entry.id) })),
          dispatchWaitMs: foreground.startedAt - acceptedAt, intervalMs: INTERVAL_MS }, null, 2));
        return;
      }
    }
    if (Date.now() >= deadline) throw Object.assign(new Error(
      `Native ordering observation unavailable: foreground ${id}, qualifying prior grants ${background.size}; no ordering assertion was established.`),
      { code: "NATIVE_OBSERVATION_UNAVAILABLE" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
if (process.argv[2] === "--scheduled-run") {
  const { test } = await import("node:test");
  await test("the installed scheduled reader shares app-owned backend pacing", { timeout: 120_000 }, async () => {
    try {
      await scheduledReaderPacing(process.argv[3]);
    } finally {
      for (const connection of connections) connection.close();
    }
  });
} else if (process.argv[2] === "--foreground-run") {
  const { test } = await import("node:test");
  let fixture;
  try {
    await test("native foreground ordering setup has real active tracker load", { timeout: 30_000 }, async () => {
      fixture = await foregroundFixture(process.argv[3]);
    });
    if (fixture) await test("a waiting foreground job is not bypassed by three consecutive qualifying background grants", { timeout: 6 * INTERVAL_MS }, async () => {
      await foregroundAdmission(fixture);
    });
  } finally {
    for (const connection of connections) connection.close();
  }
} else {
let dashboardId = null;
let worker;
let dashboardTargetId = null;
try {
  const targets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  worker = await extensionWorker(targets);
  const startedAt = Date.now();
  const opened = await worker.call("Runtime.evaluate", {
    expression: "chrome.tabs.create({url: chrome.runtime.getURL('sidebar-chats.html'), active: false})",
    awaitPromise: true,
    returnByValue: true,
  });
  dashboardId = opened.result.value.id;
  assert(Number.isInteger(dashboardId), "the sidebar overview did not open");

  const deadline = Date.now() + 15 * 60_000;
  let dashboard;
  let state;
  for (;;) {
    const currentTargets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
    const dashboardTarget = currentTargets.find((target) => target.url.endsWith("sidebar-chats.html"));
    assert(dashboardTarget, "the sidebar overview closed before completion");
    dashboardTargetId = dashboardTarget.id;
    dashboard ??= connect(dashboardTarget);
    const answer = await dashboard.call("Runtime.evaluate", {
      expression: "({finished: document.getElementById('refresh')?.disabled === false, rows: document.getElementById('conversations')?.children.length ?? 0, notice: document.getElementById('notice')?.textContent ?? ''})",
      returnByValue: true,
    });
    state = answer.result.value;
    await history(dashboard, startedAt);
    assertPaced();
    if (state.finished) break;
    assert(Date.now() < deadline, "the sidebar overview did not finish within fifteen minutes");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert(state.rows > 0, `the sidebar did not return real rows: ${state.notice}`);
  assert(requests.size >= 2, `only ${requests.size} app-issued ChatGPT requests observed`);
  assertPaced();
  console.log(JSON.stringify({ ok: true, intervalMs: INTERVAL_MS, rows: state.rows, requests: [...requests.values()] }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, requests: [...requests.values()] }, null, 2));
  process.exitCode = 1;
} finally {
  if (dashboardTargetId) await fetch(`${DEVTOOLS}/json/close/${dashboardTargetId}`).catch(() => undefined);
  else if (worker && Number.isInteger(dashboardId)) {
    await worker.call("Runtime.evaluate", {
      expression: `chrome.tabs.remove(${dashboardId})`,
      awaitPromise: true,
      returnByValue: true,
    }).catch(() => undefined);
  }
  for (const connection of connections) connection.close();
}
}
}
