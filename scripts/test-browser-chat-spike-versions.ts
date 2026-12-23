import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { base, click, closePage, command, evaluate, fake, inject, messageOf, node, onlyPrivateOrigin, openChat, openPage, operation, operationPosts, pause, posted, reply, resetView, row, say, screenshots, status, thread, toasts, until, withReplica, type Input } from "./browser-chat-spike-page.js";

const chats = { versions: "c0de0000-0000-4000-8000-0000000000f5", branch: "c0de0000-0000-4000-8000-0000000000f4" };
const user = (id: string, words: string) => say(id, "user", { content_type: "text", parts: [words] });
const assistant = (id: string, words: string) => say(id, "assistant", { content_type: "text", parts: [words] });
const ask = node("v-ask", "root", ["v-answer", "v-answer-2"], user("v-ask", "Fixture question with two replies."));
const first = node("v-answer", "v-ask", [], assistant("v-answer", "Fixture first reply."));
function storeVersions(updated: number, current: string) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.versions, title: "Fixture: versions chat", create_time: 1_000_000_000, update_time: updated, current_node: current,
    mapping: { root: node("root", null, ["v-ask"], null), "v-ask": ask, "v-answer": first, "v-answer-2": node("v-answer-2", "v-ask", [], assistant("v-answer-2", "Fixture second reply.")) },
  }, "test fixture", {}));
}
function storeBranch(updated: number, question: string) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.branch, title: "Branch · Fixture: versions chat", create_time: 1_000_000_000, update_time: updated, current_node: "b-answer",
    mapping: {
      root: node("root", null, ["v-ask"], null),
      "v-ask": node("v-ask", "root", ["v-answer-2"], user("v-ask", "Fixture question with two replies.")),
      "v-answer-2": node("v-answer-2", "v-ask", [question], assistant("v-answer-2", "Fixture second reply.")),
      [question]: node(question, "v-answer-2", ["b-answer"], user(question, "Fixture branch question.")),
      "b-answer": node("b-answer", question, [], assistant("b-answer", "Fixture branch answer.")),
    },
  }, "test fixture", {}));
}
const menuItem = (label: string) => `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;

test("the service serves the built interface and the page opens with a session in view", () => {
  fake.signedIn = true;
  return openPage("versions-", () => {
    resetView();
    storeVersions(Math.floor(Date.now() / 1000), "v-answer-2");
  });
});

test("Branch in new chat of the More actions of a reply opens an unsaved chat with the source up to that reply, and its first send names the branch", async () => {
  fake.send = (input: Input) => {
    posted.push(input);
    return { operation: input.operation, message: messageOf(input.operation), chat: input.conversationId, state: "prepared", reason: null };
  };
  await click(base.prepare[0]!);
  await openChat(chats.versions, "Fixture second reply.");
  await click(`document.querySelector('#message-v-answer-2 [aria-label="More actions"]')`);
  await click(menuItem("Branch conversation"));
  await click(menuItem("Branch in new chat"));
  await until("branch view", `location.pathname === '/' && ${thread("Fixture question with two replies.")} && ${thread("Fixture second reply.")} && document.body.textContent.includes('Branch · Fixture: versions chat')`);
  assert.equal(await evaluate(thread("Fixture first reply.")), false, "The branch shows a reply that is not on its path.");
  await screenshots("branch-new-chat");
  await click(base.composer);
  await command("Input.insertText", { text: "Fixture branch question." });
  await click(base.send);
  for (const deadline = Date.now() + 5000; posted.length === 0 && Date.now() < deadline;) await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual({ ...input, operation: "" }, { kind: "next", operation: "", conversationId: null, parentId: "v-answer-2", text: "Fixture branch question.", power: null, attachments: [], temporary: null,
    branchFrom: { conversation: chats.versions, message: "v-answer-2" } });
  await until("pending branch send", `${status(input.operation)} === 'Pending' && ${thread("Fixture branch question.")} && ${thread("Fixture second reply.")}`);
  storeBranch(Math.floor(Date.now() / 1000), messageOf(input.operation));
  const event = { operation: input.operation, message: messageOf(input.operation), chat: chats.branch, reason: null };
  operation({ ...event, state: "streaming", text: "Fixture branch answer." });
  await until("route of the branch", `location.pathname === '/c/${chats.branch}'`);
  operation({ ...event, state: "terminalConfirmed", text: "Fixture branch answer." });
  await until("stored branch", `${thread("Fixture branch answer.")} && !${reply(input.operation)}`);
  await screenshots("branch-stored");
});

test("the sibling control of a regenerated reply sends select with the newest node below the sibling, shows a refusal word for word, the pending mark while accepted, and the server branch after the read", async () => {
  const refusal = "ChatGPT answered 404: Fixture node not found.";
  let answer: { state: string; reason: string | null } = { state: "refused", reason: refusal };
  fake.operation = () => ({ operation: randomUUID(), ...answer });
  await openChat(chats.versions, "Fixture second reply.");
  const index = `document.querySelector('#message-v-answer-2 .cos-sibling-index')?.textContent.trim()`;
  await until("sibling control", `${index} === '2/2'`);
  await screenshots("sibling-control");
  await click(`document.querySelector('#message-v-answer-2 .previous-message-button')`);
  await until("select refusal", `${toasts}.includes(${JSON.stringify(`${refusal} The chat did not change.`)})`);
  assert.equal(await evaluate(`${index} === '2/2' && ${thread("Fixture second reply.")}`), true, "The refused select changed the thread.");
  answer = { state: "accepted", reason: "The read of the chat does not show the new current node yet." };
  await click(`document.querySelector('#message-v-answer-2 .previous-message-button')`);
  await until("pending change", row(chats.versions, "Pending change"));
  assert.equal(await evaluate(thread("Fixture second reply.")), true, "The thread changed before the server read.");
  storeVersions(Math.floor(Date.now() / 1000), "v-answer");
  inject({ kind: "chat", id: chats.versions, state: "verified" });
  await until("server branch", `document.querySelector('#message-v-answer .cos-sibling-index')?.textContent.trim() === '1/2' && ${thread("Fixture first reply.")} && !${thread("Fixture second reply.")}`);
  await screenshots("sibling-selected");
  assert.deepEqual(operationPosts(), [{ kind: "select", id: chats.versions, node: "v-answer" }, { kind: "select", id: chats.versions, node: "v-answer" }]);
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  storeVersions(1_000_000_005, "v-answer-2");
  storeBranch(1_000_000_004, "b-ask");
  closePage();
});
