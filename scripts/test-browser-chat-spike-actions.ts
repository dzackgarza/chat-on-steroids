import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { base, chord, click, closePage, command, evaluate, fake, inject, messageOf, node, onlyPrivateOrigin, openChat, openPage, operation, operationPosts, pause, posted, reply, requests, resetView, row, viewPosts, say, screenshots, sendPosts, settingsTab, status, text, thread, toasts, until, withReplica, type Action, type Input } from "./browser-chat-spike-page.js";

const chats = { regenerate: "c0de0000-0000-4000-8000-0000000000f1", edit: "c0de0000-0000-4000-8000-0000000000f2", pinned: "c0de0000-0000-4000-8000-0000000000f3",
  branch: "c0de0000-0000-4000-8000-0000000000f4" };
const user = (id: string, words: string) => say(id, "user", { content_type: "text", parts: [words] });
const assistant = (id: string, words: string) => say(id, "assistant", { content_type: "text", parts: [words] });

function storeRegenerate(updated: number, regenerated: boolean) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.regenerate, title: "Fixture: regenerate chat", create_time: 1_000_000_000, update_time: updated,
    current_node: regenerated ? "r-answer-2" : "r-answer",
    mapping: {
      root: node("root", null, ["r-ask"], null),
      "r-ask": node("r-ask", "root", regenerated ? ["r-answer", "r-answer-2"] : ["r-answer"], user("r-ask", "Fixture question to regenerate.")),
      "r-answer": node("r-answer", "r-ask", [], assistant("r-answer", "Fixture answer before the regeneration.")),
      ...(regenerated ? { "r-answer-2": node("r-answer-2", "r-ask", [], { ...assistant("r-answer-2", "Fixture regenerated answer."), metadata: { finish_details: { type: "interrupted" } } }) } : {}),
    },
  }, "test fixture", {}));
}
function storeEdit(updated: number, edited: string | null) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.edit, title: "Fixture: edit chat", create_time: 1_000_000_000, update_time: updated,
    current_node: edited ? "e-answer-3" : "e-answer-2",
    mapping: {
      root: node("root", null, ["e-ask-1"], null),
      "e-ask-1": node("e-ask-1", "root", ["e-answer-1"], user("e-ask-1", "Fixture first question.")),
      "e-answer-1": node("e-answer-1", "e-ask-1", edited ? ["e-ask-2", edited] : ["e-ask-2"], assistant("e-answer-1", "Fixture first answer.")),
      "e-ask-2": node("e-ask-2", "e-answer-1", ["e-answer-2"], user("e-ask-2", "Fixture second question.")),
      "e-answer-2": node("e-answer-2", "e-ask-2", [], assistant("e-answer-2", "Fixture second answer.")),
      ...(edited ? {
        [edited]: node(edited, "e-answer-1", ["e-answer-3"], user(edited, "Fixture edited question.")),
        "e-answer-3": node("e-answer-3", edited, [], assistant("e-answer-3", "Fixture answer to the edit.")),
      } : {}),
    },
  }, "test fixture", {}));
}
function storeBranch(updated: number, ask: string) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.branch, title: "Branch · Fixture: regenerate chat", create_time: 1_000_000_000, update_time: updated, current_node: "b-answer",
    mapping: {
      root: node("root", null, ["r-ask"], null),
      "r-ask": node("r-ask", "root", ["r-answer-2"], user("r-ask", "Fixture question to regenerate.")),
      "r-answer-2": node("r-answer-2", "r-ask", [ask], assistant("r-answer-2", "Fixture regenerated answer.")),
      [ask]: node(ask, "r-answer-2", ["b-answer"], user(ask, "Fixture branch question.")),
      "b-answer": node("b-answer", ask, [], assistant("b-answer", "Fixture branch answer.")),
    },
  }, "test fixture", {}));
}
function storePinned(updated: number, starred: boolean) {
  withReplica(replica => replica.storeBody({
    conversation_id: chats.pinned, title: "Fixture: pinned chat", create_time: 1_000_000_000, update_time: updated, current_node: "p-answer", is_starred: starred,
    mapping: {
      root: node("root", null, ["p-ask"], null),
      "p-ask": node("p-ask", "root", ["p-answer"], user("p-ask", "Fixture pinned question.")),
      "p-answer": node("p-answer", "p-ask", [], assistant("p-answer", "Fixture pinned answer.")),
    },
  }, "test fixture", {}));
}

const accepted = (input: Input) => {
  posted.push(input);
  return { operation: input.operation, message: input.replaces ?? messageOf(input.operation), chat: input.conversationId, state: "prepared", reason: null };
};
const menuItem = (label: string) => `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const deleteDialog = `document.querySelector('[role=dialog][aria-label="Delete chat?"]')`;
const button = (label: string) => `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const powerLabel = `document.querySelector('#cos-power-label')?.textContent.trim()`;
const project = { id: "", name: "" };

test("the service serves the built interface and the page opens with a session in view", () => {
  fake.signedIn = true;
  const now = Math.floor(Date.now() / 1000);
  return openPage("actions-", () => {
    withReplica(replica => {
      replica.setMeta("view", JSON.stringify({ theme: "dark", ctrlEnterToSend: true, power: "extraHigh", unread: [] }));
      Object.assign(project, replica.projects()[0]);
    });
    storeRegenerate(now, false);
    storeEdit(now - 1, null);
    storePinned(now - 2, true);
  });
});

test("the page takes the theme, the send key and the power from the view state of the service at its start", async () => {
  await until("dark theme of the service", `document.documentElement.classList.contains('dark')`);
  await until("power of the service", `${powerLabel} === 'Extra High'`);
  for (const control of [...base.openSettings, settingsTab("General")]) await click(control);
  await until("send key of the service", `document.querySelector('#ctrl-enter-to-send-state')?.textContent.trim() === 'Ctrl+Enter to Send'`);
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("Retry of a reply sends a regenerate, shows its states and ends with the new reply of the stored chat", async () => {
  fake.send = accepted;
  await click(base.prepare[0]!);
  await openChat(chats.regenerate, "Fixture answer before the regeneration.");
  await chord("M", "KeyM", 77, 2 | 8);
  await until("power control", `Boolean(document.querySelector('#cos-power-slider'))`);
  assert.equal(await evaluate(`document.querySelector('#model-selector-model-button').getAttribute('aria-label')`), "Select ChatGPT model");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#cos-power span')].map(el => el.textContent.trim())`), ["Instant", "Medium", "High", "Extra High", "Pro"]);
  await evaluate(`document.querySelector('#cos-power-slider').focus()`);
  await chord("ArrowRight", "ArrowRight", 39, 0);
  await until("power Pro", `${powerLabel} === 'Pro'`);
  await screenshots("power-control", async () => {
    await chord("Escape", "Escape", 27, 0);
    await until("power control closed", `!document.querySelector('#cos-power-slider')`);
  });
  assert.deepEqual(viewPosts(), [{ power: "pro" }]);
  await click(`document.querySelector('#message-r-answer .regenerate-response-button')`);
  for (const deadline = Date.now() + 5000; posted.length === 0 && Date.now() < deadline;) await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual({ ...input, operation: "" }, { kind: "regenerate", operation: "", conversationId: chats.regenerate, parentId: "r-ask", replaces: "r-answer", power: "pro" });
  await until("pending mark", `${status(input.operation)} === 'Pending'`);
  const event = { operation: input.operation, message: "r-answer", chat: chats.regenerate, reason: null };
  operation({ ...event, state: "accepted", text: "" });
  operation({ ...event, state: "streaming", text: "Fixture regenerated answer." });
  await until("Running", `${status(input.operation)} === 'Running' && ${text(reply(input.operation))}.includes('Fixture regenerated answer.')`);
  assert.equal(await evaluate(`document.querySelector('#message-r-answer')`), null, "The replaced reply still shows.");
  await screenshots("regenerate-streaming");
  storeRegenerate(Math.floor(Date.now() / 1000), true);
  operation({ ...event, state: "terminalConfirmed", text: "Fixture regenerated answer." });
  inject({ kind: "list" });
  await until("stored new reply", `Boolean(document.querySelector('#message-r-answer-2')) && !${reply(input.operation)}`);
  await until("stopped mark", `document.querySelector('#cos-stopped-r-answer-2')?.textContent.trim() === 'Stopped'`);
  await screenshots("regenerate-stopped");
  assert.equal(await evaluate(thread("Fixture answer before the regeneration.")), false, "The thread shows the old reply.");
});

test("the first message has Edit disabled with its reason; an edit of a later message sends next with the parent of the message and ends with two versions", async () => {
  fake.send = accepted;
  await openChat(chats.edit, "Fixture second answer.");
  const reason = "Not available for the first message: the shown chat does not hold the id of its root node.";
  assert.equal(await evaluate(`document.querySelector('#message-e-ask-1 .edit-user-message-button').getAttribute('aria-label')`), `Edit message: ${reason}`);
  assert.equal(await evaluate(`document.querySelector('#message-e-ask-1 .edit-user-message-button').disabled`), true);
  const before = posted.length;
  await click(`document.querySelector('#message-e-ask-2 .edit-user-message-button')`);
  await click(`document.querySelector('#message-edit-e-ask-2')`);
  await chord("a", "KeyA", 65, 2);
  await command("Input.insertText", { text: "Fixture edited question." });
  await until("edited text", `document.querySelector('#message-edit-e-ask-2').value === 'Fixture edited question.'`);
  await click(`document.querySelector('#confirm-edit-message-button')`);
  for (const deadline = Date.now() + 5000; posted.length === before && Date.now() < deadline;) await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual({ ...input, operation: "" }, { kind: "next", operation: "", conversationId: chats.edit, parentId: "e-answer-1", text: "Fixture edited question.", power: "pro" });
  await until("pending edit", `${status(input.operation)} === 'Pending' && ${thread("Fixture edited question.")}`);
  const event = { operation: input.operation, message: messageOf(input.operation), chat: chats.edit, reason: null };
  operation({ ...event, state: "streaming", text: "Fixture answer to the edit." });
  await until("edit streams", `${status(input.operation)} === 'Running'`);
  await screenshots("edit-streaming");
  storeEdit(Math.floor(Date.now() / 1000), messageOf(input.operation));
  operation({ ...event, state: "terminalConfirmed", text: "Fixture answer to the edit." });
  await until("two versions", `!${reply(input.operation)} && ${base.seeVersions("Fixture edited question.")}?.textContent.trim() === '2'`);
  await screenshots("edit-confirmed");
});

test("Pin and Move to project show the refusal of the server word for word, an accepted Unpin shows Pending change, the chat menu moves the chat to a project and out of it, and Delete asks with the dialog and deletes", async () => {
  const pinLimit = "ChatGPT answered 429: You have reached the maximum number of pinned items. You cannot pin more than 10 items.";
  const moveRefusal = "ChatGPT answered 404: Project not found.";
  fake.operation = (action: Action) => action.kind === "pin"
    ? { operation: randomUUID(), state: "refused", reason: pinLimit }
    : action.kind === "move" && action.id === chats.regenerate
      ? { operation: randomUUID(), state: "refused", reason: moveRefusal }
    : action.kind === "unpin"
      ? { operation: randomUUID(), state: "accepted", reason: "The batch call does not show the new value yet." }
      : { operation: randomUUID(), state: "confirmed", reason: null };
  await click(`document.querySelector('#sidebar-chat-menu-${chats.regenerate}')`);
  await click(menuItem("Pin"));
  await until("pin refusal", `${toasts}.includes(${JSON.stringify(`${pinLimit} The chat did not change.`)})`);
  assert.equal(await evaluate(row(chats.regenerate, "Pending change")), false, "The refused pin shows a pending mark.");
  await screenshots("pin-refused");
  await click(`document.querySelector('#sidebar-chat-menu-${chats.regenerate}')`);
  await click(menuItem("Move to project"));
  await click(menuItem(project.name));
  await until("move refusal", `${toasts}.includes(${JSON.stringify(`${moveRefusal} The chat did not change.`)})`);
  await until("row menu closed", `!${menuItem("Move to project")}`);
  await click(`document.querySelector('#chat-context-menu-button')`);
  await click(button("Move to project"));
  await click(button(project.name));
  await until("moved", `${toasts}.includes('Chat moved successfully')`);
  await click(`document.querySelector('#chat-context-menu-button')`);
  await screenshots("chat-menu-in-project");
  if (!(await evaluate(`Boolean(${button("Remove from project")})`))) await click(`document.querySelector('#chat-context-menu-button')`);
  await click(button("Remove from project"));
  await until("removed from the project", `${toasts}.includes('Chat removed from the project.')`);
  await click(`document.querySelector('#sidebar-chat-unpin-${chats.pinned}')`);
  await until("pending change", row(chats.pinned, "Pending change"));
  await screenshots("pending-change");
  await chord("Backspace", "Backspace", 8, 2 | 8);
  await until("delete dialog of the key", `${text(`document.querySelector('#cos-delete-dialog-open')`)}.includes('Deletion is permanent.')`);
  await click(`[...${deleteDialog}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Cancel')`);
  await until("dialog closed", `!${deleteDialog}`);
  const openDelete = async () => {
    await click(`document.querySelector('#sidebar-chat-menu-${chats.edit}')`);
    await click(menuItem("Delete"));
    await until("delete dialog of the row", `${text(`document.querySelector('#cos-delete-dialog-${chats.edit}')`)}.includes('Fixture: edit chat. Deletion is permanent.') && ${text(`document.querySelector('#cos-delete-dialog-${chats.edit}')`)}.includes('Delete files')`);
  };
  await openDelete();
  await screenshots("delete-dialog", async () => {
    if (await evaluate(`Boolean(${deleteDialog})`)) await click(`[...${deleteDialog}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Cancel')`);
    await until("dialog closed", `!${deleteDialog}`);
  });
  await openDelete();
  assert.equal(await evaluate(`${deleteDialog}.querySelector('input[type=checkbox]').checked`), true, "Delete files does not start checked.");
  await click(`[...${deleteDialog}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Delete')`);
  await until("deleted", `${toasts}.includes('Chat deleted.') && location.pathname === '/'`);
  for (const deadline = Date.now() + 5000; requests.some(request => request.status === null) && Date.now() < deadline;) await pause(50);
  assert.deepEqual(operationPosts(), [{ kind: "pin", id: chats.regenerate }, { kind: "move", id: chats.regenerate, project: project.id },
    { kind: "move", id: chats.edit, project: project.id }, { kind: "move", id: chats.edit, project: null }, { kind: "unpin", id: chats.pinned }, { kind: "delete", id: chats.edit, deleteFiles: true }]);
  assert.equal(sendPosts().length, 2);
});

test("Delete with Delete files cleared sends deleteFiles false", async () => {
  const before = operationPosts().length;
  await openChat(chats.pinned, "Fixture pinned answer.");
  await chord("Backspace", "Backspace", 8, 2 | 8);
  await until("delete dialog of the open chat", `${text(`document.querySelector('#cos-delete-dialog-open')`)}.includes('Delete files') && ${deleteDialog}.querySelector('input[type=checkbox]').checked`);
  await click(`${deleteDialog}.querySelector('input[type=checkbox]')`);
  await until("Delete files cleared", `!${deleteDialog}.querySelector('input[type=checkbox]').checked`);
  await click(`[...${deleteDialog}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Confirm')`);
  await until("deleted", `${toasts}.includes('Chat deleted.') && location.pathname === '/'`);
  assert.deepEqual(operationPosts().slice(before), [{ kind: "delete", id: chats.pinned, deleteFiles: false }]);
});

test("Branch in new chat of the More actions of a reply opens an unsaved chat with the source up to that reply, and its first send names the branch", async () => {
  fake.send = accepted;
  await openChat(chats.regenerate, "Fixture regenerated answer.");
  await click(`document.querySelector('#message-r-answer-2 [aria-label="More actions"]')`);
  await click(menuItem("Branch conversation"));
  await click(menuItem("Branch in new chat"));
  await until("branch view", `location.pathname === '/' && ${thread("Fixture question to regenerate.")} && ${thread("Fixture regenerated answer.")} && document.body.textContent.includes('Branch · Fixture: regenerate chat')`);
  assert.equal(await evaluate(thread("Fixture answer before the regeneration.")), false, "The branch shows a reply that is not on its path.");
  await screenshots("branch-new-chat");
  const before = posted.length;
  await click(base.composer);
  await command("Input.insertText", { text: "Fixture branch question." });
  await click(base.send);
  for (const deadline = Date.now() + 5000; posted.length === before && Date.now() < deadline;) await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual({ ...input, operation: "" }, { kind: "next", operation: "", conversationId: null, parentId: "r-answer-2", text: "Fixture branch question.", power: "pro",
    branchFrom: { conversation: chats.regenerate, message: "r-answer-2" } });
  await until("pending branch send", `${status(input.operation)} === 'Pending' && ${thread("Fixture branch question.")} && ${thread("Fixture regenerated answer.")}`);
  storeBranch(Math.floor(Date.now() / 1000), messageOf(input.operation));
  const event = { operation: input.operation, message: messageOf(input.operation), chat: chats.branch, reason: null };
  operation({ ...event, state: "streaming", text: "Fixture branch answer." });
  await until("route of the branch", `location.pathname === '/c/${chats.branch}'`);
  operation({ ...event, state: "terminalConfirmed", text: "Fixture branch answer." });
  await until("stored branch", `${thread("Fixture branch answer.")} && !${reply(input.operation)}`);
  await screenshots("branch-stored");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  storeBranch(1_000_000_004, "b-ask");
  storeRegenerate(1_000_000_004, false);
  storeEdit(1_000_000_004, null);
  storePinned(1_000_000_004, false);
  closePage();
});
