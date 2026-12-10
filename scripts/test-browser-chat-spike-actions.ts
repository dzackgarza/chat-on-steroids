import assert from "node:assert/strict";
import { z } from "zod";
import { localPinSchema } from "../src/main/browser-chat/replica.js";

import { after, before, test } from "node:test";
import {
  base,
  chord,
  click,
  closePage,
  command,
  evaluate,
  fake,
  inject,
  messageOf,
  node,
  onlyPrivateOrigin,
  openChat,
  openPage,
  operation,
  operationPosts,
  pause,
  posted,
  reply,
  requests,
  resetView,
  row,
  viewPosts,
  say,
  screenshots,
  sendPosts,
  settingsTab,
  status,
  text,
  thread,
  toasts,
  until,
  withReplica,
  type Input,
} from "./browser-chat-spike-page.js";

const chats = {
  regenerate: "c0de0000-0000-4000-8000-0000000000f1",
  edit: "c0de0000-0000-4000-8000-0000000000f2",
  pinned: "c0de0000-0000-4000-8000-0000000000f3",
};
const user = (id: string, words: string) =>
  say(id, "user", { content_type: "text", parts: [words] });
const assistant = (id: string, words: string) =>
  say(id, "assistant", { content_type: "text", parts: [words] });

function storeRegenerate(updated: number, regenerated: boolean) {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chats.regenerate,
        title: "Fixture: regenerate chat",
        create_time: 1_000_000_000,
        update_time: updated,
        current_node: regenerated ? "r-answer-2" : "r-answer",
        mapping: {
          root: node("root", null, ["r-ask"], null),
          "r-ask": node(
            "r-ask",
            "root",
            regenerated ? ["r-answer", "r-answer-2"] : ["r-answer"],
            user("r-ask", "Fixture question to regenerate."),
          ),
          "r-answer": node(
            "r-answer",
            "r-ask",
            [],
            assistant("r-answer", "Fixture answer before the regeneration."),
          ),
          ...(regenerated
            ? {
                "r-answer-2": node("r-answer-2", "r-ask", [], {
                  ...assistant("r-answer-2", "Fixture regenerated answer."),
                  metadata: { finish_details: { type: "interrupted" } },
                }),
              }
            : {}),
        },
      },
      "test fixture",
      {},
    ),
  );
}
function storeEdit(updated: number, edited: string | null) {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chats.edit,
        title: "Fixture: edit chat",
        create_time: 1_000_000_000,
        update_time: updated,
        current_node: edited ? "e-answer-3" : "e-answer-2",
        mapping: {
          root: node("root", null, ["e-ask-1"], null),
          "e-ask-1": node(
            "e-ask-1",
            "root",
            ["e-answer-1"],
            user("e-ask-1", "Fixture first question."),
          ),
          "e-answer-1": node(
            "e-answer-1",
            "e-ask-1",
            edited ? ["e-ask-2", edited] : ["e-ask-2"],
            assistant("e-answer-1", "Fixture first answer."),
          ),
          "e-ask-2": node(
            "e-ask-2",
            "e-answer-1",
            ["e-answer-2"],
            user("e-ask-2", "Fixture second question."),
          ),
          "e-answer-2": node(
            "e-answer-2",
            "e-ask-2",
            [],
            assistant("e-answer-2", "Fixture second answer."),
          ),
          ...(edited
            ? {
                [edited]: node(
                  edited,
                  "e-answer-1",
                  ["e-answer-3"],
                  user(edited, "Fixture edited question."),
                ),
                "e-answer-3": node(
                  "e-answer-3",
                  edited,
                  [],
                  assistant("e-answer-3", "Fixture answer to the edit."),
                ),
              }
            : {}),
        },
      },
      "test fixture",
      {},
    ),
  );
}
function storePinned(updated: number, starred: boolean) {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chats.pinned,
        title: "Fixture: pinned chat",
        create_time: 1_000_000_000,
        update_time: updated,
        current_node: "p-answer",
        is_starred: starred,
        mapping: {
          root: node("root", null, ["p-ask"], null),
          "p-ask": node(
            "p-ask",
            "root",
            ["p-answer"],
            user("p-ask", "Fixture pinned question."),
          ),
          "p-answer": node(
            "p-answer",
            "p-ask",
            [],
            assistant("p-answer", "Fixture pinned answer."),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
}

const accepted = (input: Input) => {
  posted.push(input);
  return {
    operation: input.operation,
    message: input.replaces ?? messageOf(input.operation),
    chat: input.conversationId,
    state: "prepared",
    reason: null,
  };
};
const menuItem = (label: string) =>
  `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const deleteDialog = `document.querySelector('[role=dialog][aria-label="Delete chat?"]')`;
const button = (label: string) =>
  `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const powerLabel = `document.querySelector('#cos-power-label')?.textContent.trim()`;
const project = { id: "", name: "" };

before(async () => {
  fake.signedIn = true;
  const now = Math.floor(Date.now() / 1000);
  await openPage("actions-", () => {
    withReplica((replica) => {
      replica.setMeta(
        "view",
        JSON.stringify({
          theme: "dark",
          ctrlEnterToSend: true,
          power: "extraHigh",
          unread: [],
        }),
      );
      Object.assign(project, replica.projects()[0]);
    });
    storeRegenerate(now, false);
    storeEdit(now - 1, null);
    storePinned(now - 2, true);
  });
});

test("the page takes the theme, the send key and the power from the view state of the service at its start", async () => {
  await until(
    "dark theme of the service",
    `document.documentElement.classList.contains('dark')`,
  );
  await until("power of the service", `${powerLabel} === 'Extra High'`);
  for (const control of [...base.openSettings, settingsTab("General")])
    await click(control);
  await until(
    "send key of the service",
    `document.querySelector('#ctrl-enter-to-send-state')?.textContent.trim() === 'Ctrl+Enter to Send'`,
  );
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("Retry of a reply sends a regenerate, shows its states and ends with the new reply of the stored chat", async () => {
  fake.send = accepted;
  await click(base.prepare[0]!);
  await openChat(chats.regenerate, "Fixture answer before the regeneration.");
  await chord("M", "KeyM", 77, 2 | 8);
  await until(
    "power control",
    `Boolean(document.querySelector('#cos-power-slider'))`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('#model-selector-model-button').getAttribute('aria-label')`,
    ),
    "Select ChatGPT model",
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('#cos-power span')].map(el => el.textContent.trim())`,
    ),
    ["Instant", "Medium", "High", "Extra High", "Pro"],
  );
  await evaluate(`document.querySelector('#cos-power-slider').focus()`);
  await chord("ArrowRight", "ArrowRight", 39, 0);
  await until("power Pro", `${powerLabel} === 'Pro'`);
  await screenshots("power-control", async () => {
    await chord("Escape", "Escape", 27, 0);
    await until(
      "power control closed",
      `!document.querySelector('#cos-power-slider')`,
    );
  });
  assert.deepEqual(viewPosts(), [{ power: "pro" }]);
  await click(
    `document.querySelector('#message-r-answer .regenerate-response-button')`,
  );
  for (
    const deadline = Date.now() + 5000;
    posted.length === 0 && Date.now() < deadline;
  )
    await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual(
    { ...input, operation: "" },
    {
      kind: "regenerate",
      operation: "",
      conversationId: chats.regenerate,
      parentId: "r-ask",
      replaces: "r-answer",
      power: "pro",
    },
  );
  await until("pending mark", `${status(input.operation)} === 'Pending'`);
  const event = {
    operation: input.operation,
    message: "r-answer",
    chat: chats.regenerate,
    reason: null,
  };
  operation({ ...event, state: "accepted", text: "" });
  operation({
    ...event,
    state: "streaming",
    text: "Fixture regenerated answer.",
  });
  await until(
    "Running",
    `${status(input.operation)} === 'Running' && ${text(reply(input.operation))}.includes('Fixture regenerated answer.')`,
  );
  assert.equal(
    await evaluate(`document.querySelector('#message-r-answer')`),
    null,
    "The replaced reply still shows.",
  );
  await screenshots("regenerate-streaming");
  storeRegenerate(Math.floor(Date.now() / 1000), true);
  operation({
    ...event,
    state: "terminalConfirmed",
    text: "Fixture regenerated answer.",
  });
  inject({ kind: "list" });
  await until(
    "stored new reply",
    `Boolean(document.querySelector('#message-r-answer-2')) && !${reply(input.operation)}`,
  );
  await until(
    "stopped mark",
    `document.querySelector('#cos-stopped-r-answer-2')?.textContent.trim() === 'Stopped'`,
  );
  await screenshots("regenerate-stopped");
  assert.equal(
    await evaluate(thread("Fixture answer before the regeneration.")),
    false,
    "The thread shows the old reply.",
  );
});

test("the first message has Edit disabled with its reason; an edit of a later message sends next with the parent of the message and ends with two versions", async () => {
  fake.send = accepted;
  await openChat(chats.edit, "Fixture second answer.");
  const reason =
    "Not available for the first message: the shown chat does not hold the id of its root node.";
  assert.equal(
    await evaluate(
      `document.querySelector('#message-e-ask-1 .edit-user-message-button').getAttribute('aria-label')`,
    ),
    `Edit message: ${reason}`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('#message-e-ask-1 .edit-user-message-button').disabled`,
    ),
    true,
  );
  const before = posted.length;
  await click(
    `document.querySelector('#message-e-ask-2 .edit-user-message-button')`,
  );
  await click(`document.querySelector('#message-edit-e-ask-2')`);
  await chord("a", "KeyA", 65, 2);
  await command("Input.insertText", { text: "Fixture edited question." });
  await until(
    "edited text",
    `document.querySelector('#message-edit-e-ask-2').value === 'Fixture edited question.'`,
  );
  await click(`document.querySelector('#confirm-edit-message-button')`);
  for (
    const deadline = Date.now() + 5000;
    posted.length === before && Date.now() < deadline;
  )
    await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual(
    { ...input, operation: "" },
    {
      kind: "next",
      operation: "",
      conversationId: chats.edit,
      parentId: "e-answer-1",
      text: "Fixture edited question.",
      power: "pro",
      attachments: [],
    },
  );
  await until(
    "pending edit",
    `${status(input.operation)} === 'Pending' && ${thread("Fixture edited question.")}`,
  );
  const event = {
    operation: input.operation,
    message: messageOf(input.operation),
    chat: chats.edit,
    reason: null,
  };
  operation({
    ...event,
    state: "streaming",
    text: "Fixture answer to the edit.",
  });
  await until("edit streams", `${status(input.operation)} === 'Running'`);
  await screenshots("edit-streaming");
  storeEdit(Math.floor(Date.now() / 1000), messageOf(input.operation));
  operation({
    ...event,
    state: "terminalConfirmed",
    text: "Fixture answer to the edit.",
  });
  await until(
    "two versions",
    `!${reply(input.operation)} && ${base.seeVersions("Fixture edited question.")}?.textContent.trim() === '2'`,
  );
  await screenshots("edit-confirmed");
});

test("chat and project pins, local moves, a new sub-project and a chat drag stay local", async () => {
  const savedPins = () => z.object({ pins: z.array(localPinSchema) }).parse(viewPosts().at(-1)).pins;
  await pause(500);
  await evaluate(
    `[...document.querySelectorAll('#sidebar-chat-menu-${chats.regenerate}')].find(el => el.getClientRects().length > 0).click()`,
  );

  await click(menuItem("Pin"));
  await until(
    "chat in local Pinned",
    `${base.rows("Pinned")}.includes('Fixture: regenerate chat')`,
  );
  assert.equal(await evaluate(row(chats.regenerate, "Pending change")), false);
  assert.deepEqual(
    savedPins().map((pin) => `${pin.kind}:${pin.id}`),
    [`chat:${chats.regenerate}`],
  );
  await screenshots("local-pin");
  assert.equal(
    await evaluate(
      `Boolean(document.querySelector('#sidebar-chat-unpin-${chats.pinned}'))`,
    ),
    false,
    "a server-only pin has no local Unpin control",
  );
  await click(
    `document.querySelector('#sidebar-chat-unpin-${chats.regenerate}')`,
  );
  await until(
    "chat out of local Pinned",
    `!${base.rows("Pinned")}.includes('Fixture: regenerate chat')`,
  );
  assert.equal(await evaluate(row(chats.regenerate, "Pending change")), false);

  const projectActions = `document.querySelector('#folder-${project.id}-button [aria-label="Project actions"]')`;
  await click(projectActions);
  await click(menuItem("Pin project"));
  assert.equal(
    savedPins().some((pin) => pin.kind === "project" && pin.id === project.id),
    true,
  );
  await screenshots("local-project-pin");

  await openChat(chats.regenerate, "Fixture answer before the regeneration.");
  await click(
    `document.querySelector('#sidebar-chat-menu-${chats.regenerate}')`,
  );
  await click(menuItem("Move to project"));
  await click(menuItem(project.name));
  await until(
    "local chat place saved",
    `Boolean(${JSON.stringify(withReplica((replica) => replica.place(chats.regenerate)?.project ?? ""))})`,
  );
  assert.equal(
    withReplica((replica) => replica.place(chats.regenerate)?.project ?? null),
    project.id,
  );
  await click(`document.querySelector('#chat-context-menu-button')`);
  await click(button("Remove from project"));
  await until(
    "chat removed locally",
    `${toasts}.includes('Chat removed from the project.')`,
  );
  assert.equal(
    withReplica((replica) => replica.place(chats.regenerate)?.project ?? null),
    null,
  );

  await click(projectActions);
  await click(menuItem("New sub-project"));
  await click(`document.querySelector('#folder-name')`);
  await command("Input.insertText", { text: "Fixture local sub-project" });
  await click(button("Save"));
  await until(
    "sub-project stored",
    `Boolean(${JSON.stringify(withReplica((replica) => replica.projects().find((item) => item.name === "Fixture local sub-project")?.id ?? ""))})`,
  );
  const subId = withReplica(
    (replica) =>
      replica
        .projects()
        .find((item) => item.name === "Fixture local sub-project")!.id,
  );
  assert.equal(
    withReplica(
      (replica) =>
        replica.projects().find((item) => item.id === subId)?.parent ?? null,
    ),
    project.id,
  );
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    const source = document.querySelector('[data-sidebar-chat-id="${chats.edit}"]');
    const target = document.querySelector('#folder-${subId}-button');
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
  })()`);
  await until(
    "dragged chat stored in sub-project",
    `Boolean(${JSON.stringify(withReplica((replica) => replica.place(chats.edit)?.project ?? ""))})`,
  );
  assert.equal(
    withReplica((replica) => replica.place(chats.edit)?.project ?? null),
    subId,
  );
  await screenshots("local-sub-project-drag");
  assert.deepEqual(
    operationPosts().filter((action) =>
      ["pin", "unpin", "move"].includes(action.kind),
    ),
    [],
  );
  assert.equal(sendPosts().length, 2);
});

test("Delete with Delete files cleared sends deleteFiles false", async () => {
  const before = operationPosts().length;
  await openChat(chats.pinned, "Fixture pinned answer.");
  await chord("Backspace", "Backspace", 8, 2 | 8);
  await until(
    "delete dialog of the open chat",
    `${text(`document.querySelector('#cos-delete-dialog-open')`)}.includes('Delete files') && ${deleteDialog}.querySelector('input[type=checkbox]').checked`,
  );
  await click(`${deleteDialog}.querySelector('input[type=checkbox]')`);
  await until(
    "Delete files cleared",
    `!${deleteDialog}.querySelector('input[type=checkbox]').checked`,
  );
  await click(
    `[...${deleteDialog}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Confirm')`,
  );
  await until(
    "deleted",
    `${toasts}.includes('Chat deleted.') && location.pathname === '/'`,
  );
  for (
    const deadline = Date.now() + 5000;
    requests.some((request) => request.status === null) &&
    Date.now() < deadline;
  )
    await pause(50);
  assert.deepEqual(operationPosts().slice(before), [
    { kind: "delete", id: chats.pinned, deleteFiles: false },
  ]);
});

test("the page made requests to the private origin only and the service opened no network socket", () =>
  onlyPrivateOrigin([]));
after(() => {
  resetView();
  storeRegenerate(1_000_000_004, false);
  storeEdit(1_000_000_004, null);
  storePinned(1_000_000_004, false);
  closePage();
});
