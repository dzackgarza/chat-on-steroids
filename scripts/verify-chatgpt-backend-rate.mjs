import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const INTERVAL_MS = 30_000;
export const DEVTOOLS = `http://127.0.0.1:${process.env.CHROME_DEVTOOLS_PORT ?? 9222}`;
const requests = new Map();
const connections = new Set();
let nextId = 1;

function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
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
