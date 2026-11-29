import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDurableStore } from "../src/main/durable";
import * as workstreams from "../src/main/workstreams";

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
    process.stdout.write("Assignment lifecycle regression passed.\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
