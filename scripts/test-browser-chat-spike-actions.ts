import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { localPinSchema } from "../src/main/browser-chat/replica.js";

import { after, before, test } from "node:test";
import {
  base,
  chord,
  click,
  closePage,
  command,
  env,
  evaluate,
  fake,
  inject,
  messageOf,
  node,
  onlyPrivateOrigin,
  onlyProgress,
  openChat,
  openPage,
  operation,
  operationPosts,
  pause,
  posted,
  progressWords,
  reply,
  requests,
  resetView,
  row,
  viewPosts,
  say,
  screenshot,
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
const settingsDialog = `document.querySelector('[role=dialog][aria-label="Project settings"]')`;
const button = (label: string) =>
  `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const powerLabel = `document.querySelector('#cos-power-label')?.textContent.trim()`;
const project = { id: "", name: "" };
const fixtureProject = (item: { name: string }) =>
  ["Fixture actions project", "Fixture local sub-project"].includes(item.name);
async function waitFor(label: string, check: () => boolean) {
  for (
    const deadline = Date.now() + 20_000;
    Date.now() < deadline;
    await pause(200)
  )
    if (check()) return;
  assert.fail(`${label}: not reached in 20 seconds.`);
}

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
      for (
        let left = replica.projects().find(fixtureProject);
        left;
        left = replica.projects().find(fixtureProject)
      )
        replica.organize({ kind: "project.delete", id: left.id });
      replica.organize({
        kind: "project.new",
        name: "Fixture actions project",
        parent: null,
      });
      Object.assign(project, replica.projects().find(fixtureProject));
    });
    const replica = new DatabaseSync(
      path.join(
        path.resolve(env("COS_SPIKE_DATA")),
        "chat-on-steroids/browser-chat/spike-account.sqlite",
      ),
    );
    replica
      .prepare("update local_project set observed_id = ? where id = ?")
      .run("g-p-fixture", project.id);
    replica.close();
    storeRegenerate(now, false);
    storeEdit(now - 1, null);
    storePinned(now - 2, true);
  });
  await until(
    "initial page",
    "location.pathname === '/' && document.readyState === 'complete' && Boolean(document.querySelector('#chat-input'))",
  );
  for (const control of base.prepare) await click(control);
  await until(
    "fixture chats in the sidebar",
    `Boolean(document.querySelector('#sidebar-chat-menu-${chats.regenerate}'))`,
  );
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
    `${status(input.operation)} === 'Running' && ${progressWords(input.operation)} === 3 && ${onlyProgress(input.operation)}`,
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
      power: viewPosts().at(-1)?.power ?? "extraHigh",
      attachments: [],
      temporary: null,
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

const projectActions = () =>
  `document.querySelector('#folder-${project.id}-button [aria-label="Project actions"]')`;
const organisedOnChatGpt = () =>
  operationPosts().filter((action) =>
    ["pin", "unpin", "move"].includes(action.kind),
  );

test("chat and project pins stay local", async () => {
  const savedPins = () =>
    z.object({ pins: z.array(localPinSchema) }).parse(viewPosts().at(-1)).pins;
  const sent = sendPosts().length;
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
  assert.equal(
    await evaluate(
      `${base.rows("Recents")}.some((title) => title.startsWith("Fixture: pinned chat"))`,
    ),
    true,
    "a chat pinned only on ChatGPT shows in Recents",
  );
  await click(projectActions());
  await click(menuItem("Pin project"));
  const projectIn = (section: string) =>
    `Boolean(document.querySelector('#${section}-content #folder-${project.id}-button'))`;
  await until("project in local Pinned", projectIn("sidebar-pinned"));
  assert.equal(await evaluate(projectIn("sidebar-folders")), false);
  assert.deepEqual(
    savedPins().map((pin) => `${pin.kind}:${pin.id}`),
    [`chat:${chats.regenerate}`, `project:${project.id}`],
  );
  assert.equal(
    await evaluate(
      `Boolean(document.querySelector('#folder-${project.id}-button').compareDocumentPosition(document.querySelector('#sidebar-chat-unpin-${chats.regenerate}')) & Node.DOCUMENT_POSITION_FOLLOWING)`,
    ),
    true,
    "the newest pin is first",
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('#sidebar-pinned-button, #sidebar-folders-button, #sidebar-chats-button')].map((el) => el.textContent.trim())`,
    ),
    ["Pinned", "Projects", "Recents"],
  );
  await screenshots("local-project-pin");
  await click(
    `document.querySelector('#sidebar-chat-unpin-${chats.regenerate}')`,
  );
  await until(
    "chat out of local Pinned",
    `!${base.rows("Pinned")}.includes('Fixture: regenerate chat')`,
  );
  assert.equal(await evaluate(row(chats.regenerate, "Pending change")), false);

  await click(projectActions());
  await click(menuItem("Unpin project"));
  await until("project back in Projects", projectIn("sidebar-folders"));
  assert.equal(await evaluate(projectIn("sidebar-pinned")), false);
  assert.deepEqual(savedPins(), []);
  assert.deepEqual(organisedOnChatGpt(), []);
  assert.equal(sendPosts().length, sent);
});

test("local moves, a new sub-project and a chat drag stay local", async () => {
  const sent = sendPosts().length;
  await openChat(chats.pinned, "Fixture pinned answer.");
  await click(`document.querySelector('#sidebar-chat-menu-${chats.pinned}')`);
  await click(menuItem("Move to project"));
  await click(menuItem(project.name));
  await waitFor("local chat place saved", () =>
    withReplica(
      (replica) => replica.place(chats.pinned)?.project === project.id,
    ),
  );
  await click(`document.querySelector('#chat-context-menu-button')`);
  await click(button("Remove from project"));
  await until(
    "chat removed locally",
    `${toasts}.includes('Chat removed from the project.')`,
  );
  assert.equal(
    withReplica((replica) => replica.place(chats.pinned)?.project ?? null),
    null,
  );

  await click(projectActions());
  await click(menuItem("New sub-project"));
  await click(`document.querySelector('#folder-name')`);
  await command("Input.insertText", { text: "Fixture local sub-project" });
  await click(button("Save"));
  await waitFor("sub-project stored", () =>
    withReplica((replica) =>
      replica
        .projects()
        .some((item) => item.name === "Fixture local sub-project"),
    ),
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
  await click(`document.querySelector('#folder-${project.id}-expand-button')`);
  await until(
    "sub-project in the sidebar",
    `Boolean(document.querySelector('#folder-${subId}-button') && document.querySelector('[data-sidebar-chat-id="${chats.edit}"]'))`,
  );
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    const source = document.querySelector('[data-sidebar-chat-id="${chats.edit}"]');
    const target = document.querySelector('#folder-${subId}-button');
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
  })()`);
  await waitFor("dragged chat stored in sub-project", () =>
    withReplica((replica) => replica.place(chats.edit)?.project === subId),
  );
  await until(
    "a project with a sub-project shows no empty line",
    `!document.querySelector('#folder-${project.id}-button').closest('[role=listitem]').textContent.includes('This project has no chats in the local copy.')`,
  );
  await screenshots("local-sub-project-drag");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 500,
    height: 900,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await evaluate(`document.querySelector('#sidebar-toggle-button').click()`);
  await until(
    "narrow project row",
    `document.querySelector('#folder-${project.id}-expand-button')?.getClientRects().length > 0`,
  );
  await evaluate(
    `document.querySelector('#folder-${project.id}-expand-button[aria-expanded="false"]')?.click()`,
  );
  await until(
    "narrow sidebar",
    `document.querySelector('#folder-${subId}-button')?.getClientRects().length > 0`,
  );
  await pause(300);
  await screenshot("local-sub-project-sidebar-500");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  assert.deepEqual(organisedOnChatGpt(), []);
  assert.equal(sendPosts().length, sent);
});

test("Project settings shows the project of ChatGPT and sends only the changed settings", async () => {
  const held = {
    name: project.name,
    instructions: "Fixture instructions.",
    emoji: null,
    theme: null,
    memoryScope: "global",
    files: [
      {
        id: "file_1",
        name: "fixture-notes.txt",
        mimeType: "text/plain",
        size: 2048,
      },
    ],
    at: "2026-12-24T12:00:00.000Z",
    error: null,
  };
  const results = [
    { state: "refused", reason: "Fixture refusal of ChatGPT" },
    { state: "confirmed", reason: null },
    { state: "confirmed", reason: null },
  ];
  fake.settings = held;
  fake.operation = () => ({ operation: randomUUID(), ...results.shift() });
  const before = operationPosts().length;
  const openSettings = async () => {
    await click(projectActions());
    await click(menuItem("Project settings"));
    await until(
      "settings of the project",
      `${settingsDialog}?.querySelector('textarea')?.value === 'Fixture instructions.' && ${settingsDialog}.querySelector('input[value=global]').checked`,
    );
  };
  const closeSettings = async () => {
    await click(`${settingsDialog}.querySelector('[aria-label="Close"]')`);
    await until("settings closed", `!${settingsDialog}`);
  };
  const projectMemory = `${settingsDialog}.querySelector('input[value=project_v2]')`;
  const save = `${settingsDialog}.querySelector('button[type=submit]')`;
  await openSettings();
  assert.equal(await evaluate(`${save}.disabled`), true);
  await click(projectMemory);
  await screenshots("project-settings", async () => {
    assert.equal(await evaluate(`${projectMemory}.checked`), true);
    await closeSettings();
  });
  await openSettings();
  assert.equal(
    await evaluate(`${text(settingsDialog)}.includes('fixture-notes.txt')`),
    true,
  );
  await click(projectMemory);
  await until("Save available", `!${save}.disabled`);
  await click(save);
  await until(
    "refusal of the change",
    `${toasts}.includes('Fixture refusal of ChatGPT') && !${save}.disabled`,
  );
  fake.settings = { ...held, files: [] };
  await click(
    `${settingsDialog}.querySelector('[aria-label="Remove fixture-notes.txt"]')`,
  );
  await until(
    "file removed and the unsaved change kept",
    `!${text(settingsDialog)}.includes('fixture-notes.txt') && ${settingsDialog}.querySelector('input[value=project_v2]').checked`,
  );
  await click(save);
  await until("settings closed", `!${settingsDialog}`);
  const change = {
    kind: "projectSettings",
    id: project.id,
    memoryScope: "project_v2",
  };
  assert.deepEqual(operationPosts().slice(before), [
    change,
    { kind: "projectFileRemove", id: project.id, file: "file_1" },
    change,
  ]);

  fake.settings = { ...held, error: "ChatGPT answered 429" };
  await openSettings();
  await until(
    "stored settings with the failure",
    `${text(`${settingsDialog}?.querySelector('[role=alert]')`)}.startsWith('ChatGPT answered 429 The settings are from')`,
  );
  await closeSettings();
});

test("Delete with Delete files cleared sends deleteFiles false", async () => {
  fake.operation = () => ({
    operation: randomUUID(),
    state: "confirmed",
    reason: null,
  });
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
