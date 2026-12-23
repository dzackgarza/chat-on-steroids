import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { initConfigPath } from "../src/main/config";
import { flushDurable, initDurableStore } from "../src/main/durable";
import { restoreWorkstreams } from "../src/main/workstreams";
import { closeConversation, recordChatObservations, rebindConversation } from "../src/main/session/recorder";
import { endSession, flushSessions, initSessionStore, readEvents, readEverySummary, rebindSession, upsertMessageEvent } from "../src/main/session/store";

test("native conversation attribution survives recorder replacement and identical-message refresh", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "recorder-conversation-"));
  initConfigPath(temp);
  initDurableStore(temp);
  initSessionStore(temp);
  await restoreWorkstreams();
  try {
    const first = randomUUID();
    const second = randomUUID();
    const start = Date.now();
    const recorded = await recordChatObservations(first, [
      { kind: "user_message", messageId: "first-user", time: start, text: "First conversation request.", turnId: "first-turn" },
      { kind: "turn_start", time: start + 1, turnId: "first-turn" },
      { kind: "assistant_message", messageId: "first-answer", time: start + 2, text: "First conversation result.", turnId: "first-turn", final: true },
      { kind: "turn_end", time: start + 3, turnId: "first-turn", outcome: "completed" },
    ], "extension");
    assert.ok(recorded.sessionId);
    const id = recorded.sessionId;
    assert.equal(await rebindSession(id, first, second), true);
    rebindConversation(id, first, second);
    await upsertMessageEvent(id, { kind: "assistant_message", time: start + 4, source: "extension", messageId: "legacy-answer", turnId: "legacy-turn", message: { text: "Retained exact prose.", chars: 21, truncated: false }, state: "final", final: true });
    const legacy = (await readEvents(id)).find(event => event.kind === "assistant_message" && event.messageId === "legacy-answer");
    assert.ok(legacy?.kind === "assistant_message");
    await recordChatObservations(second, [{ kind: "assistant_message", messageId: "legacy-answer", time: start + 4, text: "Retained exact prose.", turnId: "legacy-turn", final: true }], "extension");
    await recordChatObservations(second, [
      { kind: "user_message", messageId: "second-user", time: start + 5, text: "Second conversation request.", turnId: "second-turn" },
      { kind: "turn_start", time: start + 6, turnId: "second-turn" },
    ], "extension");
    await recordChatObservations(second, [{ kind: "assistant_message", messageId: "second-answer", time: start + 7, text: "Second conversation result.", turnId: "second-turn", final: true }], "extension");
    await recordChatObservations(second, [{ kind: "turn_start", time: start + 8, turnId: "detached-turn" }], "extension");
    await closeConversation(second);
    await flushSessions();
    initSessionStore(temp);
    const events = await readEvents(id);
    const messages = events.filter(event => event.kind === "user_message" || event.kind === "assistant_message");
    assert.equal(messages.length, 5);
    assert.deepEqual(messages.map(event => [event.messageId, "conversationId" in event ? event.conversationId : null]), [
      ["first-user", first], ["first-answer", first], ["legacy-answer", second], ["second-user", second], ["second-answer", second],
    ]);
    const promoted = messages.find(event => event.messageId === "legacy-answer")!;
    assert.equal(promoted.time, legacy.time);
    assert.equal(promoted.origin, legacy.origin);
    assert.ok(promoted.seq > legacy.seq);
    const turns = events.filter(event => event.kind === "turn_start" || event.kind === "turn_end");
    assert.deepEqual(turns.map(event => [event.turnId, event.kind, "conversationId" in event ? event.conversationId : null]), [
      ["first-turn", "turn_start", first], ["first-turn", "turn_end", first],
      ["second-turn", "turn_start", second], ["second-turn", "turn_end", second],
      ["detached-turn", "turn_start", second], ["detached-turn", "turn_end", second],
    ]);
    console.log("PASS: durable messages and lifecycle events retain their native conversation through replacement and same-text attribution promotion");
  } finally {
    await flushSessions();
    await flushDurable();
    execFileSync("trash", [temp]);
  }
});

test("one session with an unreadable history does not stop the recording of other conversations", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "recorder-damaged-"));
  initConfigPath(temp);
  initDurableStore(temp);
  initSessionStore(temp);
  await restoreWorkstreams();
  try {
    const said = (id: string, text: string) => [{ kind: "user_message" as const, messageId: id, time: Date.now(), text, turnId: `turn-${id}` }];
    const damagedConversation = randomUUID();
    const damaged = (await recordChatObservations(damagedConversation, said("damaged", "Damaged request."), "app")).sessionId;
    assert.ok(damaged);
    await closeConversation(damagedConversation);
    await flushSessions();
    await endSession(damaged);
    const history = path.join(temp, "sessions", damaged, "messages.json");
    await writeFile(history, "");
    initSessionStore(temp);

    const recorded = await recordChatObservations(randomUUID(), said("next", "Next request."), "app");

    assert.ok(recorded.sessionId);
    assert.deepEqual((await readEvents(recorded.sessionId)).filter(event => event.kind === "user_message").map(event => event.messageId), ["next"]);
    assert.ok((await readEverySummary()).some(summary => summary.id === damaged));
    await assert.rejects(readEvents(damaged), SyntaxError);
    assert.equal(await readFile(history, "utf8"), "");
  } finally {
    await flushSessions();
    await flushDurable();
    execFileSync("trash", [temp]);
  }
});
