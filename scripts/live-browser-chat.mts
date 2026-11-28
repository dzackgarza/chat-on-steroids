import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";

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

