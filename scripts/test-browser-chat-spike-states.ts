import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import {
  base,
  chord,
  click,
  closePage,
  command,
  evaluate,
  later,
  node,
  onlyPrivateOrigin,
  openChat,
  openPage,
  operation,
  operationPosts,
  origin,
  pause,
  posted,
  reply,
  requests,
  resetView,
  retryButton,
  row,
  say,
  screenshots,
  sendFixture,
  sendPosts,
  status,
  storeFollowUp,
  storeSent,
  text,
  thread,
  typeAndSend,
  until,
  viewPosts,
  withReplica,
  fake,
  fakeSend,
  inject,
  messageOf,
  type Input,
} from "./browser-chat-spike-page.js";

const project = { id: "", name: "" };
let initialized = false;

beforeEach(async () => {
  if (initialized) return;
  initialized = true;
  fake.signedIn = true;
  await openPage("states-", () => {
    resetView();
    withReplica((replica) => Object.assign(project, replica.projects()[0]));
    storeFollowUp(Math.floor(Date.now() / 1000));
    storeSent(1_000_000_003);
  });
});

test("a real temporary chat sends its personalization choice, stays out of ordinary chat views and leaves no replica row", async () => {
  const control = `document.querySelector('#temporary-chat-button')`;
  const settled = () =>
    requests.some(
      (request) =>
        request.method === "GET" &&
        request.url.endsWith("/api/draft?chat=new") &&
        request.status !== null,
    );
  for (const deadline = Date.now() + 20_000; !settled(); await pause(50))
    assert(
      Date.now() < deadline,
      "The new chat page did not end its requests in 20 seconds.",
    );
  await until(
    "new chat with the Temporary chat control",
    `location.pathname === '/' && Boolean(${base.composer}) && Boolean(${control})`,
  );
  assert.equal(
    await evaluate(`${control}?.disabled === false`),
    true,
    "The Temporary chat control is still disabled.",
  );
  await click(control);
  await until(
    "temporary chat selected",
    `${control}?.getAttribute('aria-pressed') === 'true' && location.search === '?temporary-chat=true'`,
  );
  const personalized = `document.querySelector('#cos-temporary-personalized')`;
  const unpersonalized = `document.querySelector('#cos-temporary-unpersonalized')`;
  await until(
    "personalization choices",
    `${personalized}?.getAttribute('aria-pressed') === 'true' && Boolean(${unpersonalized})`,
  );
  await click(unpersonalized);
  await until(
    "unpersonalized selected",
    `${unpersonalized}?.getAttribute('aria-pressed') === 'true' && ${personalized}?.getAttribute('aria-pressed') === 'false'`,
  );
  await screenshots("temporary-chat-empty");

  const chat = "c0de0000-0000-4000-8000-0000000000e2";
  const marker = `Temporary marker ${crypto.randomUUID()}`;
  fake.send = (input) => {
    posted.push(input);
    return {
      operation: input.operation,
      message: messageOf(input.operation),
      chat: null,
      state: "prepared",
      reason: null,
    };
  };
  const sent = await fakeSend(`Reply with the single word ok. ${marker}`);
  assert.equal(sent.temporary, "unpersonalized");
  const event = (state: string, text: string) => ({
    operation: sent.operation,
    message: messageOf(sent.operation),
    chat,
    state,
    reason: null,
    text,
    temporary: true,
  });
  operation(event("accepted", ""));
  await until(
    "the server named the temporary chat",
    `location.pathname === '/c/${chat}'`,
  );
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chat,
        title: "Fixture temporary title",
        create_time: 1_000_000_000,
        update_time: 1_000_000_003,
        current_node: "temporary-answer",
        is_temporary_chat: true,
        mapping: {
          root: node("root", null, [messageOf(sent.operation)], null),
          [messageOf(sent.operation)]: node(
            messageOf(sent.operation),
            "root",
            ["temporary-answer"],
            say(messageOf(sent.operation), "user", {
              content_type: "text",
              parts: [marker],
            }),
          ),
          "temporary-answer": node(
            "temporary-answer",
            messageOf(sent.operation),
            [],
            say("temporary-answer", "assistant", {
              content_type: "text",
              parts: ["ok"],
            }),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
  operation(event("terminalConfirmed", "ok"));
  await until("stored temporary reply", thread("ok"));
  assert.equal(
    await evaluate(
      `Boolean(document.querySelector('#sidebar-chats-content a[href="/c/${chat}"]'))`,
    ),
    false,
  );
  await chord("u", "KeyU", 85, 1 | 2);
  await until(
    "Activity has no temporary chat",
    `Boolean(document.querySelector('#cos-activity')) && !document.querySelector('#cos-activity-${chat}')`,
  );
  await closeActivity();

  const save = `document.querySelector('#save-temporary-chat-button')`;
  await until(
    "Save is available",
    `${save}?.disabled === false && ${save}?.getAttribute('aria-label') === 'Save Chat'`,
  );
  const more = `[...document.querySelectorAll('#messages-container button[aria-label="More actions"]')].at(-1)`;
  await click(more);
  const branchConversation = `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Branch conversation')`;
  await click(branchConversation);
  const branch = `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Branch in new chat')`;
  await until(
    "Branch is not available",
    `${branch}?.disabled === true && ${branch}?.getAttribute('aria-label') === 'Branch in new chat: ${later}'`,
  );
  await screenshots("temporary-chat-open");
  await chord("Escape", "Escape", 27, 0);

  await chord("o", "KeyO", 79, 2 | 8);
  await until(
    "new chat after leaving",
    `location.pathname === '/' && ${control}?.getAttribute('aria-pressed') === 'false'`,
  );
  assert.deepEqual(
    operationPosts().filter((action) => action.kind === "leave"),
    [{ kind: "leave", id: chat, operation: null }],
  );
  withReplica((replica) => assert.equal(replica.chat(chat), null));
  assert.deepEqual(
    requests.filter(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname === "/api/draft" &&
        (request.postData ?? "").includes(marker),
    ),
    [],
  );
  for (
    const deadline = Date.now() + 5000;
    requests.some((request) => request.status === null) &&
    Date.now() < deadline;
    await pause(50)
  ) {}
  assert.equal(
    requests.every((request) => request.status !== null),
    true,
    "The new chat requests did not settle.",
  );
});

test("a temporary send that did not leave keeps no draft or attachment metadata after leaving", async () => {
  posted.splice(0);
  const earlier = operationPosts().length;
  const control = `document.querySelector('#temporary-chat-button')`;
  for (
    const deadline = Date.now() + 20_000;
    !requests.some(
      (request) =>
        request.method === "GET" &&
        request.url.endsWith("/api/draft?chat=new") &&
        request.status !== null,
    ) && Date.now() < deadline;
    await pause(50)
  ) {}
  await until(
    "new chat with the Temporary chat control",
    `location.pathname === '/' && Boolean(${base.composer}) && Boolean(${control})`,
  );
  await click(control);
  await until(
    "temporary chat selected",
    `${control}?.getAttribute('aria-pressed') === 'true'`,
  );
  const marker = `Temporary failed draft ${crypto.randomUUID()}`;
  const fileName = `temporary-${crypto.randomUUID()}.txt`;
  fake.upload = async (name) => [
    200,
    {
      id: "file_temporarydraft",
      libraryFileId: null,
      name,
      mime: "text/plain",
      size: 12,
    },
  ];
  fake.send = (input) => {
    posted.push(input);
    return {
      operation: input.operation,
      message: messageOf(input.operation),
      chat: null,
      state: "notSent",
      reason: "Fixture: temporary send did not leave.",
    };
  };
  await evaluate(`(() => {
    const input = document.querySelector('input[type=file][multiple]');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['fixture bytes'], ${JSON.stringify(fileName)}, { type: 'text/plain' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await until(
    "attachment uploaded",
    `[...document.querySelectorAll('.cos-attachment-state')].some(el => el.textContent.trim().startsWith('Complete'))`,
  );
  await typeAndSend(marker);
  await until(
    "failed temporary send restored its draft",
    `${base.composerText}.trim() === ${JSON.stringify(marker)}`,
  );

  const operationId = posted.at(-1)!.operation;
  withReplica((replica) =>
    replica.saveSend({
      operation: operationId,
      kind: "next",
      chat: null,
      message: messageOf(operationId),
      parent: null,
      text: marker,
      temporary: "personalized",
    }),
  );
  await chord("o", "KeyO", 79, 2 | 8);
  await until(
    "new chat after failed temporary send",
    `location.pathname === '/' && ${control}?.getAttribute('aria-pressed') === 'false'`,
  );
  const privateDrafts = requests.filter(
    (request) =>
      request.method === "POST" &&
      new URL(request.url).pathname === "/api/draft" &&
      (request.postData ?? "").includes(marker),
  );
  const browserDrafts = await evaluate(
    `Object.entries(sessionStorage).filter(([key, value]) => key.startsWith('chat-input') && (key.includes('chat-input') || value.includes(${JSON.stringify(fileName)}) || value.includes(${JSON.stringify(marker)})))`,
  );
  assert.deepEqual(
    { privateDrafts, browserDrafts },
    { privateDrafts: [], browserDrafts: [] },
  );
  withReplica((replica) => {
    assert.equal(replica.draft("new"), null);
    assert.equal(replica.send(operationId), null);
  });
  for (
    const deadline = Date.now() + 5000;
    requests.some((request) => request.status === null) &&
    Date.now() < deadline;
    await pause(50)
  ) {}
  assert.equal(
    requests.every((request) => request.status !== null),
    true,
    "The new chat requests did not settle.",
  );
  assert.deepEqual(
    operationPosts()
      .slice(earlier)
      .filter((action) => action.kind === "leave"),
    [{ kind: "leave", id: null, operation: operationId }],
  );
  posted.splice(0);
});

test("opening an ordinary chat leaves the outgoing temporary chat and clears its browser draft", async () => {
  for (
    const deadline = Date.now() + 20_000;
    !requests.some(
      (request) =>
        request.url === `${origin}/api/draft?chat=new` &&
        request.status === 200,
    ) || requests.some((request) => request.status === null);
    await pause(50)
  )
    assert(
      Date.now() < deadline,
      "The initial page did not finish its requests before navigation.",
    );
  const chat = "c0de0000-0000-4000-8000-0000000000e4";
  const marker = `Temporary existing-chat draft ${crypto.randomUUID()}`;
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chat,
        title: "Temporary before an ordinary chat",
        create_time: 1_000_000_000,
        update_time: 1_000_000_003,
        current_node: "temporary-answer",
        is_temporary_chat: true,
        mapping: {
          root: node("root", null, ["temporary-question"], null),
          "temporary-question": node(
            "temporary-question",
            "root",
            ["temporary-answer"],
            say("temporary-question", "user", {
              content_type: "text",
              parts: [marker],
            }),
          ),
          "temporary-answer": node(
            "temporary-answer",
            "temporary-question",
            [],
            say("temporary-answer", "assistant", {
              content_type: "text",
              parts: ["ok"],
            }),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
  await command("Page.navigate", { url: `${origin}/c/${chat}` });
  await until("outgoing temporary chat", thread(marker));
  await evaluate(
    `sessionStorage.setItem('chat-input-${chat}', JSON.stringify({ prompt: ${JSON.stringify(marker)}, files: [] }))`,
  );
  const before = operationPosts().length;
  await openChat(sendFixture.followUp, "Fixture answer before the follow-up.");
  assert.deepEqual(operationPosts().slice(before), [
    { kind: "leave", id: chat, operation: null },
  ]);
  withReplica((replica) => assert.equal(replica.chat(chat), null));
  assert.equal(
    await evaluate(
      `Object.entries(sessionStorage).some(([key, value]) => key === 'chat-input-${chat}' && value.includes(${JSON.stringify(marker)}))`,
    ),
    false,
  );
  for (
    const deadline = Date.now() + 5000;
    requests.some((request) => request.status === null) &&
    Date.now() < deadline;
    await pause(50)
  ) {}
  assert.equal(
    requests.every((request) => request.status !== null),
    true,
    "The ordinary chat requests did not settle.",
  );
});

test("Save makes an open temporary chat regular without posting its leave", async () => {
  const control = `document.querySelector('#temporary-chat-button')`;
  for (
    const deadline = Date.now() + 20_000;
    !requests.some(
      (request) =>
        request.method === "GET" &&
        request.url.endsWith("/api/draft?chat=new") &&
        request.status !== null,
    ) && Date.now() < deadline;
    await pause(50)
  ) {}
  await chord("o", "KeyO", 79, 2 | 8);
  await until(
    "new chat before Save",
    `Boolean(${base.composer}) && Boolean(${control})`,
  );
  await click(control);
  const marker = `Temporary saved chat ${crypto.randomUUID()}`;
  const chat = "c0de0000-0000-4000-8000-0000000000e3";
  const savedChat = "c0de0000-0000-4000-8000-0000000000e4";
  fake.send = (input) => {
    posted.push(input);
    return {
      operation: input.operation,
      message: messageOf(input.operation),
      chat: null,
      state: "prepared",
      reason: null,
    };
  };
  const sent = await fakeSend(marker);
  const event = (state: string, text: string) => ({
    operation: sent.operation,
    message: messageOf(sent.operation),
    chat,
    state,
    reason: null,
    text,
    temporary: true,
  });
  operation(event("accepted", ""));
  await until("temporary chat named", `location.pathname === '/c/${chat}'`);
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: chat,
        title: "Saved temporary title",
        create_time: 1_000_000_000,
        update_time: 1_000_000_003,
        current_node: "saved-answer",
        is_temporary_chat: true,
        mapping: {
          root: node("root", null, [messageOf(sent.operation)], null),
          [messageOf(sent.operation)]: node(
            messageOf(sent.operation),
            "root",
            ["saved-answer"],
            say(messageOf(sent.operation), "user", {
              content_type: "text",
              parts: [marker],
            }),
          ),
          "saved-answer": node(
            "saved-answer",
            messageOf(sent.operation),
            [],
            say("saved-answer", "assistant", {
              content_type: "text",
              parts: ["ok"],
            }),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
  operation(event("terminalConfirmed", "ok"));
  await until("stored temporary reply", thread("ok"));
  fake.operation = (action) => {
    if (action.kind !== "save")
      throw new Error(`Unexpected operation: ${JSON.stringify(action)}`);
    withReplica((replica) =>
      replica.storeBody(
        {
          conversation_id: savedChat,
          title: "Saved temporary title",
          create_time: 1_000_000_000,
          update_time: Math.floor(Date.now() / 1000),
          current_node: "saved-answer",
          is_temporary_chat: false,
          mapping: {
            root: node("root", null, [messageOf(sent.operation)], null),
            [messageOf(sent.operation)]: node(
              messageOf(sent.operation),
              "root",
              ["saved-answer"],
              say(messageOf(sent.operation), "user", {
                content_type: "text",
                parts: [marker],
              }),
            ),
            "saved-answer": node(
              "saved-answer",
              messageOf(sent.operation),
              [],
              say("saved-answer", "assistant", {
                content_type: "text",
                parts: ["ok"],
              }),
            ),
          },
        },
        "test fixture",
        {},
      ),
    );
    inject({ kind: "list" });
    return {
      operation: sent.operation,
      state: "confirmed",
      reason: null,
      chat: savedChat,
    };
  };
  const before = operationPosts().length;
  await click(`document.querySelector('#save-temporary-chat-button')`);
  await until(
    "chat is regular after Save",
    `location.pathname === '/c/${savedChat}' && !document.querySelector('#save-temporary-chat-button') && !document.querySelector('#temporary-chat-button')`,
  );
  assert.deepEqual(operationPosts().slice(before), [
    { kind: "save", id: chat },
  ]);
  withReplica((replica) => {
    assert.equal(replica.row(chat), null);
    assert.equal(replica.row(savedChat)?.temporary, 0);
  });
  await chord("s", "KeyS", 83, 2 | 8);
  const recents = await evaluate(base.rows("Recents"));
  assert.ok(Array.isArray(recents));
  assert.equal(recents[0], "Saved temporary title");
  await chord("s", "KeyS", 83, 2 | 8);
  await until(
    "sidebar closed",
    `Boolean(document.querySelector('#sidebar-open-button'))`,
  );
  posted.splice(0);
});

const placeFollowUp = (place: string | null) =>
  withReplica((replica) =>
    replica.organize({
      kind: "chat.place",
      chats: [sendFixture.followUp],
      project: place,
      position: null,
    }),
  );

async function closeActivity() {
  await chord("Escape", "Escape", 27, 0);
  await until(
    "activity view closed",
    `!document.querySelector('#cos-activity')`,
  );
}

test("a send into a stored chat gives the Running mark in the list and in Activity, the texts of uncertain, recoveryEnded, unknownAnswer and refused with a Retry that sends a retry of the failed message, and Unread when its reply ends out of view", async () => {
  const sendStart = sendPosts().length;
  fake.send = (input) => {
    posted.push(input);
    return {
      operation: input.operation,
      message: messageOf(input.operation),
      chat: input.conversationId,
      state: "prepared",
      reason: null,
    };
  };
  await click(base.prepare[0]!);
  await openChat(sendFixture.followUp, "Fixture answer before the follow-up.");
  await until(
    "draft of the chat read",
    `performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/api/draft?chat=${sendFixture.followUp}'))`,
  );
  const first = await fakeSend("Fixture follow-up one.");
  assert.deepEqual(
    { conversationId: first.conversationId, parentId: first.parentId },
    { conversationId: sendFixture.followUp, parentId: "g-answer" },
  );
  const event = (input: Input) => ({
    operation: input.operation,
    message: messageOf(input.operation),
    chat: sendFixture.followUp,
  });
  operation({ ...event(first), state: "accepted", text: "", reason: null });
  operation({
    ...event(first),
    state: "streaming",
    text: "Fixture partial follow-up.",
    reason: null,
  });
  await until("Running in the list", row(sendFixture.followUp, "Running"));
  assert.equal(
    await evaluate(
      `document.querySelector('#sidebar-activity-count')?.textContent.trim()`,
    ),
    "1",
  );
  placeFollowUp(project.id);
  await chord("u", "KeyU", 85, 1 | 2);
  await until(
    "Activity row",
    `${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Fixture: follow-up chat') && ${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Running') && ${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes(${JSON.stringify(project.name)})`,
  );
  await screenshots("activity-running", closeActivity);
  placeFollowUp(null);
  operation({
    ...event(first),
    state: "uncertain",
    text: "Fixture partial follow-up.",
    reason: null,
  });
  await until(
    "uncertain",
    `${status(first.operation)} === 'Connection interrupted. Waiting for the complete answer'`,
  );
  assert.deepEqual(
    await evaluate(
      `(shown => [shown.includes('3 words'), shown.includes('Fixture partial follow-up.')])(${text(reply(first.operation))})`,
    ),
    [true, false],
    "The progress row of the partial reply did not stay.",
  );
  assert.equal(
    await evaluate(`${text(base.sendReason)}.trim()`),
    "Send is disabled: the message before it is not yet answered. The draft is kept.",
  );
  await screenshots("uncertain");
  const ended =
    "Message delivery timed out. Please try again. Last read of the server record: 2026-12-04T10:00:00.000Z.";
  operation({
    ...event(first),
    state: "recoveryEnded",
    text: "Fixture partial follow-up.",
    reason: ended,
  });
  await until(
    "recoveryEnded",
    `${text(reply(first.operation))}.includes(${JSON.stringify(ended)}) && ${retryButton(first.operation)}?.disabled === false`,
  );
  await until(
    "Needs input in the list",
    row(sendFixture.followUp, "Needs input"),
  );
  await screenshots("recovery-ended");
  await click(retryButton(first.operation));
  const again = () => posted.at(-1)!;
  for (
    const deadline = Date.now() + 5000;
    again().kind !== "retry" && Date.now() < deadline;
  )
    await pause(50);
  assert.deepEqual(
    [again().kind, again().parentId],
    ["retry", messageOf(first.operation)],
  );
  const repeated = {
    operation: again().operation,
    message: messageOf(first.operation),
    chat: sendFixture.followUp,
    text: "",
  };
  await until(
    "pending retry after the end of recovery",
    `${status(repeated.operation)} === 'Pending'`,
  );
  operation({ ...repeated, state: "refused", reason: "Fixture refusal." });
  await until(
    "refused retry after the end of recovery",
    `${retryButton(repeated.operation)}?.disabled === false`,
  );

  const second = await fakeSend("Fixture follow-up two.");
  assert.equal(second.parentId, "g-answer");
  operation({ ...event(second), state: "dispatching", text: "", reason: null });
  operation({
    ...event(second),
    state: "refused",
    text: "",
    reason: "Fixture refusal detail.",
  });
  await until(
    "refused",
    `${text(reply(second.operation))}.includes('Fixture refusal detail.') && !${retryButton(second.operation)}.disabled && !${reply(first.operation)}`,
  );
  await screenshots("refused");
  const beforeRetry = posted.length;
  await click(retryButton(second.operation));
  for (
    const deadline = Date.now() + 5000;
    posted.length === beforeRetry && Date.now() < deadline;
  )
    await pause(50);
  const retried = posted.at(-1)!;
  assert.deepEqual(
    { ...retried, operation: "" },
    {
      kind: "retry",
      operation: "",
      conversationId: sendFixture.followUp,
      parentId: messageOf(second.operation),
      power: null,
    },
  );
  await until(
    "pending retry",
    `${status(retried.operation)} === 'Pending' && ${thread("Fixture follow-up two.")} && !${reply(second.operation)}`,
  );
  operation({
    operation: retried.operation,
    message: messageOf(second.operation),
    chat: sendFixture.followUp,
    state: "refused",
    text: "",
    reason: "Fixture second refusal.",
  });
  await until(
    "refused retry",
    `${text(reply(retried.operation))}.includes('Fixture second refusal.') && !${retryButton(retried.operation)}.disabled && ${thread("Fixture follow-up two.")}`,
  );
  await screenshots("retry-refused");

  const third = await fakeSend("Fixture follow-up three.");
  operation({ ...event(third), state: "dispatching", text: "", reason: null });
  operation({ ...event(third), state: "uncertain", text: "", reason: null });
  operation({
    ...event(third),
    state: "unknownAnswer",
    text: "",
    reason: "unknown (fixture value)",
  });
  await until(
    "unknownAnswer",
    `${text(reply(third.operation))}.includes('unknown (fixture value)') && ${retryButton(third.operation)}?.disabled === false`,
  );
  await screenshots("unknown-answer");

  const fourth = await fakeSend("Fixture follow-up four.");
  operation({ ...event(fourth), state: "accepted", text: "", reason: null });
  operation({
    ...event(fourth),
    state: "streaming",
    text: "Fixture reply out of view.",
    reason: null,
  });
  await until("fourth streams", row(sendFixture.followUp, "Running"));
  await openChat(sendFixture.sent, "Fixture stored reply.");
  await evaluate(
    `(() => { window.cosNotes = []; window.Notification = class { static permission = 'granted'; constructor(title, options) { window.cosNotes.push([title, options.body]); } }; })()`,
  );
  operation({
    ...event(fourth),
    state: "terminalConfirmed",
    text: "Fixture reply out of view.",
    reason: null,
  });
  await until("Unread in the list", row(sendFixture.followUp, "Unread"));
  await until("notification", `window.cosNotes.length === 1`);
  assert.deepEqual(await evaluate(`window.cosNotes`), [
    ["Fixture: follow-up chat", "The reply ended."],
  ]);
  const unreadSaved = () =>
    viewPosts().some((value) =>
      JSON.stringify(value).includes(sendFixture.followUp),
    );
  for (
    const deadline = Date.now() + 5000;
    !unreadSaved() && Date.now() < deadline;
  )
    await pause(50);
  assert.equal(
    (viewPosts().at(-1) as { unread: { id: string }[] }).unread
      .map((item) => item.id)
      .join(),
    sendFixture.followUp,
  );
  await command("Page.navigate", { url: `${origin}/c/${sendFixture.sent}` });
  await until("Unread after the reload", row(sendFixture.followUp, "Unread"));
  await chord("u", "KeyU", 85, 1 | 2);
  await until(
    "Unread in Activity",
    `${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Unread')`,
  );
  await screenshots("activity-unread", closeActivity);
  await chord("u", "KeyU", 85, 1 | 2);
  await click(
    `[...document.querySelectorAll('#cos-activity button')].find(el => el.textContent.trim() === 'Mark all as read')`,
  );
  await until(
    "marked as read",
    `${text(`document.querySelector('#cos-activity')`)}.includes('No chat is running, waits for input or is unread.')`,
  );
  await chord("Escape", "Escape", 27, 0);
  await until(
    "no mark in the list",
    `!${row(sendFixture.followUp, "Unread")} && !document.querySelector('#sidebar-activity-count')`,
  );
  for (
    const deadline = Date.now() + 5000;
    requests.some((request) => request.status === null) &&
    Date.now() < deadline;
  )
    await pause(50);
  assert.deepEqual(viewPosts().at(-1), { unread: [] });
  assert.equal(sendPosts().length - sendStart, 6);
});

test("the header of a chat shows the name of its GPT when the service has read it", async () => {
  await openChat(sendFixture.sent, "Fixture stored reply.");
  inject({ kind: "gpt", id: sendFixture.sent, name: "Fixture proof reader" });
  await until(
    "name of the GPT",
    `[...document.querySelectorAll('[role=status]')].some((line) => line.textContent.includes('Fixture proof reader') && line.textContent.includes('Synced'))`,
  );
  await screenshots("gpt-name");
});

test("the sidebar names a sync that did not complete in the warning colour, with its reason and the interval in its title", async () => {
  if (await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`))
    await click(base.prepare[0]!);
  await until(
    "sync status line",
    `document.querySelector('#cos-sync-status')?.textContent.trim().startsWith('Sync failed just now; ')`,
  );
  const line = await evaluate(
    `(() => { const el = document.querySelector('#cos-sync-status'); return { warning: el.classList.contains('text-yellow-700'), title: el.title }; })()`,
  );
  assert(line !== null && typeof line === "object" && !Array.isArray(line));
  assert.equal(line.warning, true);
  assert.match(
    String(line.title),
    /Last sync that did not complete: .*: The ChatGPT session in .* ended/,
  );
  assert.match(
    String(line.title),
    /The service syncs the chat list and the open chats every 5 min\./,
  );
  await screenshots("sync-failed");
});

after(async () => {
  await onlyPrivateOrigin([]);
  resetView();
  storeFollowUp(1_000_000_002);
  placeFollowUp(null);
  closePage();
});
