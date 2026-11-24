/** Exercise fresh-chat delivery through the bridge and its durable recorder on an isolated port. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { flushDurable, initDurableStore, writeDurableNow } from "../src/main/durable";
import { appendEvent, createSession, flushSessions, initSessionStore } from "../src/main/session/store";
import { enableHeadlessSecretStore, initSecretsPath, setSecret } from "../src/main/secrets";
import { BRIDGE_PROTOCOL } from "../src/main/version";
import { type RecurringTask } from "../src/main/recurring-tasks";

async function run() {
  process.env.CLF_BRIDGE_PORTS = "0";
  const bridge = await import("../src/main/bridge");
  const root = await mkdtemp(path.join(tmpdir(), "recurring-delivery-"));
  const originalPath = process.env.PATH;
  process.env.PATH = root; // The fixture cannot call the production crontab.
  try {
    initDurableStore(root);
    initSessionStore(root);
    initSecretsPath(root);
    enableHeadlessSecretStore();
    const bearer = randomUUID();
    await setSecret("bridgeToken", bearer);
    const due = new Date();
    const task = { id: "rt_123456789abc", revision: "rv_123456789ab", title: "Fixture",
      prompt: "Review the assigned issue.", expression: `${due.getUTCMinutes()} ${due.getUTCHours()} * * *`, timezone: "UTC",
      workspace: null, workstreamPrefix: "fixture", enabled: true, autoAdvance: false,
      createdAt: Date.now(), updatedAt: Date.now(), runs: [] } satisfies RecurringTask;
    await writeDurableNow("recurring-tasks", {version: 1, tasks: [task]});
    bridge.setBrowserOpener(async () => {});
    const port = await bridge.startBridge();
    assert.ok(port);
    const local = (await readFile(path.join(root, "state/local-token"), "utf8")).trim();
    async function request(route: string, token: string, body?: Record<string, string | boolean | number>) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: body ? "POST" : "GET", headers: {authorization: `Bearer ${token}`,
          "x-extension-protocol": String(BRIDGE_PROTOCOL), "content-type": "application/json"},
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      return data;
    }
    for (const scenario of ["exact", "changed task", "later message", "truncated"]) {
      const run = await request("/recurring-tasks/run", local, {id: task.id});
      assert.equal(run.status, "queued");
      const client = randomUUID();
      const {command} = await request("/commands/redeem", bearer, {id: run.commandId, client});
      const conversationId = randomUUID();
      const session = await createSession({conversationId});
      async function record(text: string, truncated = false) {
        const messageId = randomUUID();
        await appendEvent(session.id, {kind: "user_message", source: "extension", messageId,
          time: Date.now(), message: {text, chars: text.length, truncated}});
        return messageId;
      }
      if (scenario === "later message") await record("A different initial request.");
      const text = scenario === "changed task" ? command.text.replace(task.prompt, "Do other work.") : command.text;
      const messageId = await record(text, scenario === "truncated");
      await request("/commands/ack", bearer, {id: run.commandId, client, conversationId, messageId, status: "sent"});
      const status = (await request("/recurring-tasks", local)).tasks[0].runs
        .find((entry: {id: string}) => entry.id === run.runId).status;
      assert.equal(status === "verified", scenario === "exact", scenario);
    }
    for (const preSubmissionFailure of [true, false]) {
      const run = await request("/recurring-tasks/run", local, {id: task.id});
      const client = randomUUID();
      await request("/commands/redeem", bearer, {id: run.commandId, client});
      await request("/commands/ack", bearer, {id: run.commandId, client, status: "failed",
        error: "The document stopped responding.", preSubmissionFailure});
      const status = (await request("/recurring-tasks", local)).tasks[0].runs
        .find((entry: {id: string}) => entry.id === run.runId).status;
      assert.equal(status, preSubmissionFailure ? "failed" : "unconfirmed",
        "An error after the browser attempted submission cannot establish that the task was never sent.");
    }
    const tick = () => request("/recurring-tasks/tick", local, {scheduledAt: due.getTime()});
    const scheduled = (await tick()).scheduled[0];
    const scheduledClient = randomUUID();
    await request("/commands/redeem", bearer, {id: scheduled.commandId, client: scheduledClient});
    const deadlineError = 'the chat this app opened did not report back in time. ' +
      'The automation browser showed "Just a moment..." while this command was waiting for ChatGPT. ' +
      'The browser no longer listed the command tab at the delivery deadline.';
    await request("/commands/ack", bearer, {id: scheduled.commandId, client: scheduledClient,
      status: "failed", error: deadlineError});
    const duplicate = (await tick()).scheduled[0];
    assert.equal(duplicate.runId, scheduled.runId);
    assert.equal(duplicate.status, "unconfirmed", "a repeated system tick must report the actual delivery result");
    assert.equal(duplicate.error, deadlineError, "the receipt must retain both browser observations");
    // curl's connect-to keeps the installed script and its real HTTP request intact
    // while routing every loopback destination to this fixture's ephemeral port.
    await writeFile(path.join(root, ".curlrc"), `connect-to = "127.0.0.1::127.0.0.1:${port}"\n`);
    const runner = path.join(root, "state", "recurring-tasks-tick.sh");
    const {stdout} = await promisify(execFile)("/bin/sh", [runner], {
      env: {...process.env, PATH: originalPath, CURL_HOME: root, NO_PROXY: "*"},
    });
    assert.ok(Array.isArray(JSON.parse(stdout).scheduled));
    assert.ok(stdout.endsWith("\n"), "each system cron response must occupy its own log line");
    const opened = new Promise<void>(resolve => {
      bridge.setBrowserOpener(async () => { resolve(); return "blank-target"; });
    });
    bridge.setBrowserTabs({list: async () => [{id: "blank-target", url: ""}], close: async () => {}});
    mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.now()});
    try {
      const run = await request("/recurring-tasks/run", local, {id: task.id});
      await opened;
      await nextTurn();
      mock.timers.tick(4 * 60_000);
      let result;
      for (let i = 0; i < 20; i++) {
        result = (await request("/recurring-tasks", local)).tasks[0].runs
          .find((entry: {id: string}) => entry.id === run.runId);
        if (result.status === "failed") break;
      }
      assert.equal(result.status, "failed");
      assert.match(result.error, /blank/i, "the ledger must preserve the state seen on the actual command tab");
    } finally {
      mock.timers.reset();
    }
  } finally {
    await bridge.shutdownBridge();
    await Promise.all([flushDurable(), flushSessions()]);
    process.env.PATH = originalPath;
    const { rm } = await import("node:fs/promises");
    await rm(root, {recursive: true, force: true});
  }
}
void run().catch(error => {console.error(error); process.exitCode = 1;});
