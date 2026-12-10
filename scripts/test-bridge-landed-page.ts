import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { configureCdpBrowser, configureCdpSleepWake } from "../src/main/cdp-browser.js";
import { initConfigPath, loadConfig } from "../src/main/config.js";
import { initDurableStore } from "../src/main/durable.js";
import { enableHeadlessSecretStore, initSecretsPath } from "../src/main/secrets.js";
import { initSessionStore } from "../src/main/session/store.js";
import {
  bindWorkstreamConversation,
  restoreWorkstreams,
  setWorkstreamAutoAdvance,
  startWorkstream,
} from "../src/main/workstreams.js";

type Target = { id: string; type: string; url: string };

const CONVERSATION = "6b18d5df-5808-83e9-8c2e-5803f11d4f3d";
const HOME = "https://chatgpt.com/";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function chatgptLanding(t: TestContext, dir: string): Promise<number> {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
    "-days", "1", "-subj", "/CN=chatgpt.com",
  ], { stdio: "ignore" });
  const server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
    if (request.url?.startsWith("/c/")) {
      response.writeHead(302, { location: HOME });
      response.end();
      return;
    }
    response.writeHead(request.url === "/" ? 200 : 404, { "content-type": "text/html" });
    response.end("<!doctype html><title>ChatGPT</title>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

async function isolatedBrowser(t: TestContext, dir: string, landing: number): Promise<number> {
  const chrome = spawn(process.env.COS_BROWSER_CHAT_CHROME ?? "chromium", [
    ...(process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? "").split(" ").filter(Boolean),
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${path.join(dir, "profile")}`,
    "--no-first-run",
    "--disable-gpu",
    "--ignore-certificate-errors",
    `--host-resolver-rules=MAP chatgpt.com 127.0.0.1:${landing}, MAP * ~NOTFOUND`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(chrome, "exit");
  t.after(async () => {
    chrome.kill("SIGTERM");
    await exited;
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

test("the bridge closes the page it opened for a managed workstream when the page lands on the ChatGPT home page", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cos-landed-page-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const port = await isolatedBrowser(t, dir, await chatgptLanding(t, dir));
  process.env["CLF_BRIDGE_PORTS"] = "0";
  initConfigPath(dir);
  initDurableStore(dir);
  initSessionStore(dir);
  initSecretsPath(dir);
  enableHeadlessSecretStore();
  await loadConfig();
  await restoreWorkstreams();
  const started = await startWorkstream("run-landing", path.join(dir, "workspace"));
  assert.ok(started.ok);
  assert.ok(await setWorkstreamAutoAdvance("run-landing", true));
  assert.equal(await bindWorkstreamConversation(started.workstreamId, CONVERSATION), "run-landing");
  configureCdpBrowser();
  configureCdpSleepWake();
  const bridge = await import("../src/main/bridge.js");
  t.after(() => bridge.shutdownBridge());
  const bridgeStarted = Date.now();
  assert.notEqual(await bridge.startBridge(), null);

  let landed: Target | undefined;
  while (landed === undefined) {
    landed = (await pages(port)).find((page) => page.url === HOME);
    if (landed === undefined) await sleep(200);
  }
  const landedId = landed.id;
  while (Date.now() - bridgeStarted < 36_000 && (await pages(port)).some((page) => page.id === landedId)) await sleep(500);

  assert.deepEqual((await pages(port)).filter((page) => page.url.startsWith("https://chatgpt.com/")), []);
});
