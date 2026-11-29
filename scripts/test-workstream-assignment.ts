import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDurableStore } from "../src/main/durable";
import * as workstreams from "../src/main/workstreams";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/main/mcp/tools";
import { defaultConfig } from "../src/main/config";

void (async () => {
  const root = await mkdtemp(path.join(tmpdir(), "assignment-lifecycle-"));
  try {
    initDurableStore(root);
    await workstreams.restoreWorkstreams();
    const now = Date.now();
    const row = (id: string) => workstreams.workstreamStatus().find((value) => value.id === id)!;
    const start = async (id: string, conversation: string) => {
      const claimed = await workstreams.startWorkstream(id, path.join(root, id), now);
      assert.ok(claimed.ok);
      await workstreams.bindWorkstreamConversation(claimed.workstreamId, conversation);
      return claimed.workstreamId;
    };
    const claim = await start("bounded", "conversation-bounded");
    assert.equal(row("bounded").autoAdvance, true, "registration must enable application-owned recovery");
    const api = workstreams as typeof workstreams & {
      reportWorkstreamOutcome(id: string, claim: string, disposition: string, statement: string, at?: number): Promise<boolean>;
      setWorkstreamRole(id: string, role: string): Promise<boolean>;
      workstreamRole(id: string): string;
    };
    assert.equal(api.workstreamRole("bounded"), "worker");
    assert.equal(await api.reportWorkstreamOutcome("bounded", claim, "completed", "Acceptance passed.", now + 1), true);
    await workstreams.noteSuccessfulWorkstreamTool("bounded", claim, now + 2);
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-bounded", "turn-1", "completed", now + 3, now + 3), true);
    assert.equal(row("bounded").actionId, null, "a complete assignment is parked even after successful tool calls");
    assert.equal(row("bounded").error, null);
    const ready = await start("ready", "conversation-ready");
    assert.equal(await api.reportWorkstreamOutcome("ready", ready, "ready", "The next implementation step is ready.", now + 4), true);
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-ready", "turn-1", "completed", now + 5, now + 5), true);
    assert.equal(row("ready").phase, "advancing", "ready work continues even without an ordinary tool call");
    assert.ok(row("ready").actionId);
    const yielded = await start("yielded", "conversation-yielded");
    assert.equal(await api.reportWorkstreamOutcome("yielded", yielded, "yielded", "Current scheduled episode complete.", now + 6), true);
    await workstreams.scheduleWorkstreamAfterTurn("conversation-yielded", "turn-1", "completed", now + 7, now + 7);
    assert.equal(row("yielded").actionId, null);
    const blocked = await start("blocked", "conversation-blocked");
    assert.equal(await api.reportWorkstreamOutcome("blocked", blocked, "blocked", "Prerequisite is unavailable.", now + 8), true);
    await workstreams.scheduleWorkstreamAfterTurn("conversation-blocked", "turn-1", "completed", now + 9, now + 9);
    assert.equal(row("blocked").actionId, null);
    await start("stopped", "conversation-stopped");
    await workstreams.scheduleWorkstreamAfterTurn("conversation-stopped", "turn-1", "stopped", now + 10, now + 10);
    assert.equal(row("stopped").actionId, null);
    assert.notEqual(row("stopped").phase, "recovering");
    await start("failed", "conversation-failed");
    await workstreams.scheduleWorkstreamAfterTurn("conversation-failed", "turn-1", "failed", now + 11, now + 11);
    assert.equal(row("failed").phase, "recovering");
    await start("unknown", "conversation-unknown");
    await workstreams.scheduleWorkstreamAfterTurn("conversation-unknown", "turn-1", "completed", now + 12, now + 12);
    assert.equal(row("unknown").phase, "advancing", "an unreported normal boundary requests semantic reconciliation, not error recovery");
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-unknown", "turn-1", "completed", now + 12, now + 12), false);
    assert.equal(await api.setWorkstreamRole("bounded", "orchestrator"), true);
    assert.equal(api.workstreamRole("bounded"), "orchestrator");
    assert.equal(api.workstreamRole("ready"), "worker");
    assert.equal(await api.reportWorkstreamOutcome("ready", "not-the-claim", "completed", "Invalid.", now + 13), false);
    const prose = await start("authored", "conversation-authored");
    const objective = "Establish the requested result";
    await workstreams.observeWorkstreamTurnStart("conversation-authored", "authored-1", now + 20, objective);
    const revision = row("authored").assignment.revision;
    const episode = row("authored").assignment.episode;
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-authored", "authored-1",
      "completed", now + 21, now + 21, false,
      { source: "page", finalText: "A necessary proof remains to be completed.\nWorkstream outcome: ready" }), true);
    assert.equal(row("authored").assignment.objective, objective);
    assert.equal(row("authored").assignment.revision, revision);
    assert.equal(row("authored").assignment.episode, episode);
    assert.equal(row("authored").boundary?.decision, "continue");
    const action = row("authored").actionId!;
    assert.equal(await workstreams.recordWorkstreamCommand("authored", action, "continuation-1"), true);
    assert.equal(await workstreams.recordWorkstreamCommand("authored", action, "other-command"), false);
    assert.equal(await workstreams.noteWorkstreamRecoveryDelivered("authored", action, "continuation-1", now + 22), true);
    assert.equal(row("authored").actionId, null);
    await workstreams.observeWorkstreamTurnStart("conversation-authored", "authored-2", now + 23);
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-authored", "authored-2",
      "completed", now + 24, now + 24, false,
      { source: "page", finalText: "The proof is complete.\nWorkstream outcome: completed" }), true);
    assert.equal(row("authored").assignment.disposition, "completed");
    assert.equal(row("authored").actionId, null);
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn("conversation-authored", "authored-2",
      "completed", now + 24, now + 25, false,
      { source: "page", finalText: "The proof is complete.\nWorkstream outcome: completed" }), false);
    await workstreams.observeWorkstreamTurnStart("conversation-authored", "authored-3", now + 26, "New owner request");
    assert.notEqual(row("authored").assignment.episode, episode);
    assert.equal(row("authored").assignment.objective, "New owner request");
    assert.equal(await workstreams.admitWorkstreamCall(prose, now + 27).then(result => result.ok), true);

    const cfg = defaultConfig();
    const server = buildServer({ roots: [], caps: cfg.capabilities, readOnly: false, sessionTools: true, agentTools: true }, "core");
    const [transport, client] = InMemoryTransport.createLinkedPair();
    const pending = new Map<number, (message: any) => void>();
    let requestId = 0;
    client.onmessage = (message) => {
      if ("id" in message && typeof message.id === "number" && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      }
    };
    await server.connect(transport);
    await client.start();
    const call = (method: string, params: Record<string, unknown>): Promise<any> =>
      new Promise((resolve, reject) => {
        const id = ++requestId;
        pending.set(id, resolve);
        client.send({ jsonrpc: "2.0", id, method, params }).catch(reject);
      });
    try {
      const init = await call("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "role-boundary-regression", version: "1" } });
      assert.ok(init.result, JSON.stringify(init));
      await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      const listing = await call("tools/list", {});
      assert.ok(listing.result, JSON.stringify(listing));
      const tools = listing.result.tools as { name: string; inputSchema: { properties: Record<string, any> } }[];
      const ws = tools.find(tool => tool.name === "workstream")!;
      assert.deepEqual(ws.inputSchema.properties.action.enum, ["start", "continue"]);
      assert.deepEqual(Object.keys(ws.inputSchema.properties).sort(), ["action", "path", "workstream"]);
      for (const name of ["drive", "cron", "recurring_tasks"]) assert.ok(!tools.some(tool => tool.name === name), name);
      for (const action of ["drive", "done", "report"]) {
        const answer = await call("tools/call", { name: "workstream", arguments: { action, workstream: "schema-regression-only" } });
        assert.ok(answer.error || answer.result?.isError, JSON.stringify(answer));
      }
      assert.ok(!workstreams.workstreamStatus().some(row => row.id === "schema-regression-only"));
    } finally {
      await server.close();
      await client.close();
    }
    process.stdout.write("Assignment lifecycle regression passed.\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
