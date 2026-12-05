import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { recorderEvidence } from "../src/main/browser-chat/evidence.js";
import { openReplica } from "../src/main/browser-chat/replica.js";
import { initConfigPath } from "../src/main/config.js";
import { initDurableStore } from "../src/main/durable.js";
import { requestCorrelation } from "../src/main/session/correlation.js";
import { sessionIdForConversation } from "../src/main/session/recorder.js";
import { initSessionStore, readEvents } from "../src/main/session/store.js";
import { restoreWorkstreams } from "../src/main/workstreams.js";

const chat = "6b13a000-0000-4000-8000-000000000001";
const operation = "6b13a000-0000-4000-8000-0000000000aa";

const node = (
  id: string,
  parent: string | null,
  children: string[],
  role: string,
  text: string,
  metadata: Record<string, string> = {},
) => ({
  id,
  parent,
  children,
  message: {
    id,
    author: { role },
    recipient: "all",
    create_time: 1_800_000_000,
    metadata,
    content: { content_type: "text", parts: [text] },
    status: "finished_successfully",
  },
});

test("a send of the browser chat gives the recorder of its process the turn, the reply, the title and the request ids of the turn", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "browser-chat-evidence-"));
  initConfigPath(temp);
  initDurableStore(temp);
  initSessionStore(temp);
  await restoreWorkstreams();
  const replica = openReplica(path.join(temp, "replica.sqlite"), "account-a");
  replica.saveSend({
    operation,
    kind: "next",
    chat: null,
    message: "user-1",
    parent: null,
    text: "Read the file list.",
    temporary: null,
  });
  replica.storeBody(
    {
      conversation_id: chat,
      title: "File list",
      create_time: 1_800_000_000,
      update_time: 1_800_000_100,
      current_node: "reply-1",
      is_archived: false,
      mapping: {
        root: { id: "root", parent: null, children: ["user-1"], message: null },
        "user-1": node(
          "user-1",
          "root",
          ["call-1"],
          "user",
          "Read the file list.",
        ),
        "call-1": node("call-1", "user-1", ["reply-1"], "assistant", "", {
          request_id: "wfr_01abc",
        }),
        "reply-1": node("reply-1", "call-1", [], "assistant", "Three files."),
      },
    },
    "test body",
    { chat },
  );
  const evidence = recorderEvidence(replica);
  const event = (
    state: "dispatching" | "accepted" | "streaming" | "terminalConfirmed",
    text: string,
  ) =>
    evidence({
      kind: "operation",
      operation,
      chat,
      message: "user-1",
      state,
      text,
      reason: null,
      temporary: false,
    });
  await event("accepted", "");
  await event("streaming", "Three");
  await event("terminalConfirmed", "Three files.");

  const session = sessionIdForConversation(chat);
  assert.ok(session, "the conversation has a recording session");
  const events = await readEvents(session);
  assert.deepEqual(
    events.map((item) => `${item.kind} ${item.source}`).sort(),
    [
      "assistant_message app",
      "session_start app",
      "turn_end app",
      "turn_start app",
      "user_message app",
    ],
    "every event of the turn names the app, not the extension, as its source",
  );
  const start = events.find((item) => item.kind === "turn_start");
  assert.equal(
    start && "sendOrigin" in start ? start.sendOrigin : null,
    "app",
    "the recorder takes the turn as a send of the app, not as one from outside",
  );
  assert.equal(
    requestCorrelation("wfr_01abc")?.conversationId,
    chat,
    "the request id of the turn joins the connector request to the chat",
  );
  replica.close();
});

test("a temporary send of the browser chat gives the recorder ids, times and the turn only, with no message text and no title", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "browser-chat-evidence-"));
  initConfigPath(temp);
  initDurableStore(temp);
  initSessionStore(temp);
  await restoreWorkstreams();
  const temporaryChat = "6b13a000-0000-4000-8000-000000000002";
  const replica = openReplica(path.join(temp, "replica.sqlite"), "account-a");
  replica.saveSend({
    operation,
    kind: "next",
    chat: null,
    message: "user-1",
    parent: null,
    text: "Marker 7f3a question.",
    temporary: "personalized",
  });
  replica.storeBody(
    {
      conversation_id: temporaryChat,
      title: "Marker 7f3a title",
      create_time: 1_800_000_000,
      update_time: 1_800_000_100,
      current_node: "reply-1",
      is_archived: false,
      is_temporary_chat: true,
      mapping: {
        root: { id: "root", parent: null, children: ["user-1"], message: null },
        "user-1": node(
          "user-1",
          "root",
          ["reply-1"],
          "user",
          "Marker 7f3a question.",
        ),
        "reply-1": node(
          "reply-1",
          "user-1",
          [],
          "assistant",
          "Marker 7f3a reply.",
        ),
      },
    },
    "test body",
    { chat: temporaryChat },
  );
  const evidence = recorderEvidence(replica);
  const event = (state: "accepted" | "terminalConfirmed", text: string) =>
    evidence({
      kind: "operation",
      operation,
      chat: temporaryChat,
      message: "user-1",
      state,
      text,
      reason: null,
      temporary: true,
    });
  await event("accepted", "");
  await event("terminalConfirmed", "Marker 7f3a reply.");

  const session = sessionIdForConversation(temporaryChat);
  assert.ok(session, "the conversation has a recording session");
  const events = await readEvents(session);
  assert.deepEqual(events.map((item) => item.kind).sort(), [
    "session_start",
    "turn_end",
    "turn_start",
  ]);
  assert.equal(
    JSON.stringify(events).includes("7f3a"),
    false,
    "no record holds the message text or the title",
  );
  replica.close();
});

test("a failed temporary send keeps arbitrary upstream text out of the recorder", async () => {
  const marker = `Temporary failure ${crypto.randomUUID()}`;
  const temp = await mkdtemp(path.join(tmpdir(), "browser-chat-evidence-"));
  initConfigPath(temp);
  initDurableStore(temp);
  initSessionStore(temp);
  await restoreWorkstreams();
  const temporaryChat = "6b13a000-0000-4000-8000-000000000003";
  const replica = openReplica(path.join(temp, "replica.sqlite"), "account-a");
  replica.saveSend({
    operation,
    kind: "next",
    chat: null,
    message: "user-1",
    parent: null,
    text: marker,
    temporary: "personalized",
  });
  const evidence = recorderEvidence(replica);
  await evidence({
    kind: "operation",
    operation,
    chat: temporaryChat,
    message: "user-1",
    state: "accepted",
    text: "",
    reason: null,
    temporary: true,
  });
  await evidence({
    kind: "operation",
    operation,
    chat: temporaryChat,
    message: "user-1",
    state: "unknownAnswer",
    text: "",
    reason: marker,
    temporary: true,
  });

  const session = sessionIdForConversation(temporaryChat);
  assert.ok(session, "the conversation has a recording session");
  const events = await readEvents(session);
  assert.deepEqual(events.map((item) => item.kind).sort(), [
    "session_start",
    "turn_end",
    "turn_start",
  ]);
  const ended = events.find((item) => item.kind === "turn_end");
  assert.equal(ended && "detail" in ended ? ended.detail : null, null);
  async function files(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    return (
      await Promise.all(
        entries.map(async (entry) =>
          entry.isDirectory()
            ? files(path.join(directory, entry.name))
            : [path.join(directory, entry.name)],
        ),
      )
    ).flat();
  }
  for (const directory of ["sessions", "state"]) {
    for (const file of await files(path.join(temp, directory))) {
      assert.equal(
        (await readFile(file)).includes(marker),
        false,
        `${file} holds upstream text of a temporary send`,
      );
    }
  }
  replica.close();
});
