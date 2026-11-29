import assert from "node:assert/strict";

const INTERVAL_MS = 30_000;
const DEVTOOLS = "http://127.0.0.1:9222";
const requests = [];
const connections = new Set();
let nextId = 1;

function relevantPath(value) {
  const url = new URL(value);
  if (url.origin !== "https://chatgpt.com") return null;
  if (url.pathname === "/api/auth/session") return url.pathname;
  if (url.pathname === "/backend-api/conversations" && url.searchParams.get("order") === "updated") return url.pathname;
  if (url.pathname === "/backend-api/conversations/batch") return url.pathname;
  if (/^\/backend-api\/conversation\/[0-9a-f-]{8,64}\/stream_status$/i.test(url.pathname)) return "/backend-api/conversation/<id>/stream_status";
  return null;
}

function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "Network.requestWillBeSent") {
      const path = relevantPath(message.params.request.url);
      if (path) requests.push({ path, startedAt: Date.now(), target: target.url });
    }
  };
  connections.add(ws);
  return {
    opened,
    async call(method, params = {}) {
      await opened;
      const id = nextId++;
      const answer = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      ws.send(JSON.stringify({ id, method, params }));
      return answer;
    },
  };
}

async function extensionWorker(targets) {
  for (const target of targets.filter((row) => row.type === "service_worker")) {
    const worker = connect(target);
    const result = await worker.call("Runtime.evaluate", {
      expression: "chrome.runtime.getManifest().name",
      returnByValue: true,
    });
    if (result.result.value === "Chat On Steroids companion") return { target, worker };
    worker.close?.();
  }
  throw new Error("Chat On Steroids extension worker is not running");
}

function assertPaced() {
  const ordered = [...requests].sort((a, b) => a.startedAt - b.startedAt);
  for (let index = 1; index < ordered.length; index++) {
    const prior = ordered[index - 1];
    const current = ordered[index];
    assert(
      current.startedAt - prior.startedAt >= INTERVAL_MS,
      `${current.path} started ${current.startedAt - prior.startedAt} ms after ${prior.path}; required >= ${INTERVAL_MS} ms`,
    );
  }
}

let dashboardId = null;
let worker;
try {
  const targets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  const found = await extensionWorker(targets);
  worker = found.worker;
  const pages = targets.filter((target) => target.type === "page" && target.url.startsWith("https://chatgpt.com/"));
  assert(pages.length > 0, "a signed-in ChatGPT page is required");
  await Promise.all([worker, ...pages.map(connect)].map((connection) => connection.call("Network.enable")));
  const opened = await worker.call("Runtime.evaluate", {
    expression: "chrome.tabs.create({url: chrome.runtime.getURL('sidebar-chats.html'), active: false})",
    awaitPromise: true,
    returnByValue: true,
  });
  dashboardId = opened.result.value.id;
  assert(Number.isInteger(dashboardId), "the sidebar overview did not open");

  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    assertPaced();
    const currentTargets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
    const dashboardTarget = currentTargets.find((target) => target.url.endsWith("sidebar-chats.html"));
    if (dashboardTarget) {
      const dashboard = connect(dashboardTarget);
      const state = await dashboard.call("Runtime.evaluate", {
        expression: "({finished: document.getElementById('refresh')?.disabled === false, rows: document.getElementById('conversations')?.children.length ?? 0})",
        returnByValue: true,
      });
      if (state.result.value.finished) break;
    }
    assert(Date.now() < deadline, "the sidebar overview did not finish within ten minutes");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assertPaced();
  assert(requests.length >= 2, `only ${requests.length} relevant ChatGPT requests observed`);
  console.log(JSON.stringify({ ok: true, intervalMs: INTERVAL_MS, requests }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, requests }, null, 2));
  process.exitCode = 1;
} finally {
  if (worker && Number.isInteger(dashboardId)) {
    await worker.call("Runtime.evaluate", {
      expression: `chrome.tabs.remove(${dashboardId})`,
      awaitPromise: true,
      returnByValue: true,
    });
  }
  for (const connection of connections) connection.close();
}
