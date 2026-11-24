/** Run with tsx. The bridge uses a private data directory and an ephemeral port. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { initDurableStore } from "../src/main/durable";
import { appendEvent, createSession, initSessionStore } from "../src/main/session/store";
import { enableHeadlessSecretStore, initSecretsPath, setSecret } from "../src/main/secrets";
import { BRIDGE_PROTOCOL } from "../src/main/version";
import * as workstreams from "../src/main/workstreams";

async function run() {
  process.env.CLF_BRIDGE_PORTS = "0";
  const bridge = await import("../src/main/bridge");
  const root = await mkdtemp(path.join(tmpdir(), "same-chat-delivery-"));
  const originalPath = process.env.PATH;
  // The independent recurring-task scheduler shares bridge startup. Keep the
  // host crontab entirely out of reach in this same-chat delivery fixture.
  process.env.PATH = root;
  try {
    initDurableStore(root);
    initSessionStore(root);
    initSecretsPath(root);
    enableHeadlessSecretStore();
    const token = randomUUID();
    await setSecret("bridgeToken", token);
    const priorChat = randomUUID();
    await workstreams.restoreWorkstreams();
    const prior = await workstreams.startWorkstream("persisted-turn", path.join(root, "persisted-project"));
    assert.ok(prior.ok);
    await workstreams.bindWorkstreamConversation(prior.workstreamId, priorChat);
    const priorSession = await createSession({conversationId: priorChat});
    await workstreams.setWorkstreamRecordingSession("persisted-turn", priorSession.id);
    await appendEvent(priorSession.id, {kind: "turn_start", source: "extension",
      time: Date.now(), turnId: "still-running"});
    await workstreams.setCronMode("persisted-turn", prior.workstreamId, true);
    const waiting = await workstreams.setCronJob("persisted-turn", prior.workstreamId,
      {afterSeconds: 1, message: "Resume after the running turn."});
    const opened: string[] = [];
    bridge.setBrowserOpener(async url => { opened.push(url); });
    const port = await bridge.startBridge();
    assert.ok(port);
    const local = (await readFile(path.join(root, "state", "local-token"), "utf8")).trim();
    const dueDeadline = Date.now() + 10_000;
    while (!workstreams.cronStatus("persisted-turn", prior.workstreamId).jobs[0]?.pendingAt &&
           Date.now() < dueDeadline) await delay(100);
    await delay(300);
    assert.equal(workstreams.cronStatus("persisted-turn", prior.workstreamId).jobs[0]?.pendingAt, waiting.nextAt);
    assert.deepEqual(opened, [], "restart must hold a due calendar while the recorded turn is still open");
    const state = await (await fetch(`http://127.0.0.1:${port}/conversation/status?conversationId=${priorChat}`,
      {headers: {authorization: `Bearer ${local}`}})).json();
    assert.equal(state.activeTurnId, "still-running");
    assert.equal(state.lastContactAt, null, "restoring a recorded turn cannot manufacture browser contact");
    const liveIds = async (): Promise<string[]> => {
      const response = await fetch(`http://127.0.0.1:${port}/commands/live`, {
        headers: {authorization: `Bearer ${token}`, "x-extension-protocol": String(BRIDGE_PROTOCOL)},
      });
      assert.equal(response.status, 200);
      return (await response.json()).ids;
    };
    const queued = await liveIds();
    assert.equal(queued.length, 1);
    mock.timers.enable({apis: ["Date"], now: Date.now() + 31 * 60_000});
    try {
      assert.deepEqual(await liveIds(), queued,
        "a wake held for an open turn must survive the ordinary browser-command lifetime");
    } finally {
      mock.timers.reset();
    }
    const ended = await fetch(`http://127.0.0.1:${port}/events`, {method: "POST",
      headers: {authorization: `Bearer ${token}`, "x-extension-protocol": String(BRIDGE_PROTOCOL),
        "content-type": "application/json"}, body: JSON.stringify({conversationId: priorChat,
        events: [{kind: "turn_end", turnId: "still-running", outcome: "completed", time: Date.now()}]})});
    assert.equal(ended.status, 200);
    const resumeDeadline = Date.now() + 10_000;
    while (!opened.length && Date.now() < resumeDeadline) await delay(100);
    assert.equal(opened.length, 1, "observing completion releases the pending wake");
    assert.equal(new URL(opened[0]!).searchParams.get("clf"), queued[0]);
    await workstreams.removeCronJob("persisted-turn", prior.workstreamId, waiting.id);
    const request = (route: string, bearer: string, body: Record<string, string | boolean>) =>
      fetch(`http://127.0.0.1:${port}${route}`, {method: "POST",
        headers: {authorization: `Bearer ${bearer}`, "x-extension-protocol": String(BRIDGE_PROTOCOL),
          "content-type": "application/json"}, body: JSON.stringify(body)});
    const fixtureId = "cancelled-bootstrap";
    const started = await request("/workstreams/start", local,
      {id: fixtureId, context: "Disposable workstream.", autoAdvance: false});
    assert.equal(started.status, 202);
    const {commandId} = await started.json();
    assert.equal((await request("/workstreams/pause", local, {id: fixtureId})).status, 200);
    assert.equal((await request("/workstreams/retire", local, {id: fixtureId})).status, 200);
    const stale = await request("/commands/redeem", token, {id: commandId, client: "late-tab"});
    assert.ok([404, 409].includes(stale.status),
      `a retired workstream's fresh-chat marker must refuse redemption, got ${stale.status}`);
    bridge.setBrowserOpener(async () => { throw new Error("Fixture browser unavailable"); });
    const unavailable = "unopened-workstream";
    const opening = await request("/workstreams/start", local,
      {id: unavailable, context: "Disposable workstream.", autoAdvance: false});
    assert.equal(opening.status, 202);
    const openingId = (await opening.json()).commandId;
    const receiptDeadline = Date.now() + 10_000;
    while (Date.now() < receiptDeadline) {
      const state = JSON.parse(await readFile(path.join(root, "state", "bridge-commands.json"), "utf8"));
      if (state.receipts.some((receipt: {id: string}) => receipt.id === openingId)) break;
      await delay(100);
    }
    await bridge.sweepWorkstreams();
    const unavailableRow = workstreams.workstreamStatus().find(row => row.id === unavailable)!;
    assert.equal(unavailableRow.phase, "blocked", "a terminal opening failure must reach workstream status");
    assert.match(unavailableRow.error ?? "", /Fixture browser unavailable/);
    const attempts: string[] = [];
    bridge.setBrowserOpener(async url => {
      attempts.push(url);
      if (attempts.length === 1) throw new Error("Browser opener timed out before redemption");
    });
    const conversationId = randomUUID();
    const work = await workstreams.startWorkstream("same-chat", root);
    assert.ok(work.ok);
    await workstreams.bindWorkstreamConversation(work.workstreamId, conversationId);
    const session = await createSession({conversationId});
    await workstreams.setWorkstreamRecordingSession("same-chat", session.id);
    await workstreams.setCronMode("same-chat", work.workstreamId, true);
    const text = "Resume this assignment.";
    const job = await workstreams.setCronJob("same-chat", work.workstreamId,
      {afterSeconds: 1, message: text});
    const status = () => workstreams.cronStatus("same-chat", work.workstreamId).jobs[0]!;
    const deadline = Date.now() + 60_000;
    while (attempts.length < 2 && Date.now() < deadline) await delay(200);
    assert.equal(attempts.length, 2);
    assert.notEqual(attempts[0], attempts[1]);
    assert.equal(status().pendingAt, job.nextAt);
    const id = new URL(attempts[1]!).searchParams.get("clf");
    const projected = await (await fetch(`http://127.0.0.1:${port}/workstreams`, {
      headers: {authorization: `Bearer ${local}`},
    })).json();
    const calendar = projected.workstreams.find((entry: {id: string}) => entry.id === "same-chat").cronJobs[0];
    assert.equal(calendar.pendingCommandId, id, "the pending occurrence must name its current delivery command");
    const client = "fixture-document";
    async function post(route: string, body: Record<string, string | null>) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {method: "POST",
        headers: {authorization: `Bearer ${token}`, "x-extension-protocol": String(BRIDGE_PROTOCOL),
          "content-type": "application/json"}, body: JSON.stringify(body)});
      assert.equal(response.status, 200, `${route}: ${await response.text()}`);
    }
    await post("/commands/redeem", {id, client, conversationId});
    assert.ok(status().issuedAt);
    const messageId = randomUUID();
    await post("/commands/ack", {id, client, conversationId, messageId, status: "sent"});
    assert.equal(status().pendingAt, job.nextAt, "a receipt alone cannot finish the occurrence");
    await appendEvent(session.id, {kind:"user_message", source:"extension", messageId,
      message:{text, chars:text.length, truncated:false}, time:Date.now()});
    while (status().pendingAt !== null && Date.now() < deadline) await delay(200);
    assert.equal(status().lastOutcome, "sent");
    assert.equal(status().nextAt, 0);
    assert.deepEqual(status().history?.map(entry => [entry.dueAt, entry.outcome]),
      [[job.nextAt, "failed"], [job.nextAt, "sent"]]);
    assert.equal(status().history?.at(-1)?.messageId, messageId);
    console.log("PASS: same-chat one-shot survives an opener failure and closes on its recorded message");
    const browserTarget = {id: "unclaimed-target", url: `https://chatgpt.com/c/${conversationId}`,
      title: "Just a moment..."};
    const original = {id: "original-chat", url: browserTarget.url, title: "Original conversation"};
    const pages = new Map([[original.id, original]]);
    bridge.setBrowserOpener(async url => {
      if (new URL(url).pathname !== new URL(original.url).pathname) {
        const id = randomUUID();
        pages.set(id, {id, url, title: "Other managed conversation"});
        return id;
      }
      browserTarget.url = url;
      pages.set(browserTarget.id, browserTarget);
      return browserTarget.id;
    });
    bridge.setBrowserTabs({
      list: async () => [...pages.values()].reverse(),
      close: async id => { pages.delete(id); },
    });
    const unanswered = await workstreams.setCronJob("same-chat", work.workstreamId,
      {afterSeconds: 1, message: "Resume after an unclaimed tab."});
    const unansweredStatus = () => workstreams.cronStatus("same-chat", work.workstreamId)
      .jobs.find(entry => entry.id === unanswered.id)!;
    const expiryDeadline = Date.now() + 120_000;
    while (!unansweredStatus().lastOutcome && Date.now() < expiryDeadline) await delay(200);
    const expired = unansweredStatus();
    assert.equal(expired.issuedAt, undefined);
    assert.equal(expired.lastOutcome, "failed",
      "a tab that never redeemed the prompt is a proven pre-submission failure");
    assert.equal(expired.pendingAt, unanswered.nextAt);
    assert.ok(expired.retryAt);
    assert.match(expired.lastError ?? "", /Just a moment/, "report the page that blocked this command");
    const sameChatTabs = [...pages.values()].filter(page =>
      new URL(page.url).pathname === new URL(original.url).pathname);
    assert.deepEqual(sameChatTabs.map(page => page.id), [original.id],
      "an unredeemed same-chat tab must relinquish its duplicate to the original conversation");
    console.log("PASS: the same occurrence retries after an unclaimed browser tab expires");
    await workstreams.removeCronJob("same-chat", work.workstreamId, unanswered.id);
    browserTarget.title = original.title;
    const uncertain = await workstreams.setCronJob("same-chat", work.workstreamId,
      {afterSeconds: 1, message: "Check the outstanding assignment."});
    const uncertainStatus = () => workstreams.cronStatus("same-chat", work.workstreamId)
      .jobs.find(entry => entry.id === uncertain.id)!;
    const openDeadline = Date.now() + 10_000;
    while (!pages.has(browserTarget.id) && Date.now() < openDeadline) await delay(50);
    assert.ok(pages.has(browserTarget.id));
    await post("/commands/redeem", {id: new URL(browserTarget.url).searchParams.get("clf"),
      client, conversationId});
    original.title = "Just a moment...";
    const ackDeadline = Date.now() + 120_000;
    while (!uncertainStatus().lastOutcome && Date.now() < ackDeadline) await delay(200);
    assert.equal(uncertainStatus().lastOutcome, "unconfirmed");
    assert.match(uncertainStatus().lastError ?? "", /Just a moment/,
      "the original chat's verification page is evidence even after a duplicate redeemed the wake");
  } finally {
    await bridge.shutdownBridge();
    process.env.PATH = originalPath;
    await rm(root, {recursive:true, force:true});
  }
}
void run().catch(error => {console.error(error); process.exitCode = 1;});
