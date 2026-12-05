import assert from "node:assert/strict";
import { after, test } from "node:test";
import { base, chord, click, closePage, command, evaluate, hover, later, pause, thread, fake, fakeSend, messageOf, onlyPrivateOrigin, openChat, openPage, operation, origin, posted, reply, requests, resetView, retry, row, screenshots, sendFixture, sendPosts, status, storeFollowUp, storeSent, text, until, viewPosts, withReplica, type Input } from "./browser-chat-spike-page.js";

const project = { id: "", name: "" };

test("the service serves the built interface and the page opens with a session in view", () => {
  fake.signedIn = true;
  return openPage("states-", () => {
    resetView();
    withReplica(replica => Object.assign(project, replica.projects()[0]));
    storeFollowUp(Math.floor(Date.now() / 1000));
    storeSent(1_000_000_003);
  });
});

test("the Temporary chat control of a new chat is disabled with the tooltip Not available yet, and a click starts no request, changes no address and claims no temporary chat", async () => {
  const control = `document.querySelector('#temporary-chat-button')`;
  const settled = () => requests.some(request => request.method === "GET" && request.url.endsWith("/api/draft?chat=new")) && requests.every(request => request.status !== null);
  for (const deadline = Date.now() + 20_000; !settled(); await pause(50)) assert(Date.now() < deadline, "The new chat page did not end its requests in 20 seconds.");
  await until("new chat with the Temporary chat control", `location.pathname === '/' && Boolean(${base.composer}) && Boolean(${control})`);
  const state = `(() => { const el = ${control}; return el && { disabled: el.disabled, label: el.getAttribute('aria-label'), text: el.textContent.trim(), address: location.pathname + location.search, claim: [...document.querySelectorAll('#chat-container, #chat-pane')].some(box => box.textContent.includes('Temporary Chat')) }; })()`;
  const expected = { disabled: true, label: `Temporary Chat: ${later}`, text: "", address: "/", claim: false };
  const shown = await evaluate(state);
  await hover(control);
  const tooltip = `[...document.querySelectorAll('[data-tippy-root]')].some(el => el.textContent.trim() === 'Temporary Chat: ${later}')`;
  for (const deadline = Date.now() + 2000; !(await evaluate(tooltip)) && Date.now() < deadline;) await pause(100);
  const hovered = await evaluate(tooltip);
  const before = requests.length;
  await click(control);
  const clicked = await evaluate(state);
  await pause(1000);
  assert.deepEqual({ shown, hovered, clicked, after: await evaluate(state), requests: requests.slice(before).map(request => `${request.method} ${new URL(request.url).pathname}`) },
    { shown: expected, hovered: true, clicked: expected, after: expected, requests: [] });
  await screenshots("temporary-chat-not-available");
});

async function closeActivity() {
  await chord("Escape", "Escape", 27, 0);
  await until("activity view closed", `!document.querySelector('#cos-activity')`);
}

test("a send into a stored chat gives the Running mark in the list and in Activity, the texts of uncertain, recoveryEnded and unknownAnswer with Retry disabled, refused with a Retry that sends a retry of the failed message, and Unread when its reply ends out of view", async () => {
  fake.send = input => {
    posted.push(input);
    return { operation: input.operation, message: messageOf(input.operation), chat: input.conversationId, state: "prepared", reason: null };
  };
  await click(base.prepare[0]!);
  await openChat(sendFixture.followUp, "Fixture answer before the follow-up.");
  await until("draft of the chat read", `performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/api/draft?chat=${sendFixture.followUp}'))`);
  const first = await fakeSend("Fixture follow-up one.");
  assert.deepEqual({ conversationId: first.conversationId, parentId: first.parentId }, { conversationId: sendFixture.followUp, parentId: "g-answer" });
  const event = (input: Input) => ({ operation: input.operation, message: messageOf(input.operation), chat: sendFixture.followUp });
  operation({ ...event(first), state: "accepted", text: "", reason: null });
  operation({ ...event(first), state: "streaming", text: "Fixture partial follow-up.", reason: null });
  await until("Running in the list", row(sendFixture.followUp, "Running"));
  assert.equal(await evaluate(`document.querySelector('#sidebar-activity-count')?.textContent.trim()`), "1");
  withReplica(replica => replica.setProject(sendFixture.followUp, project.id, {}));
  await chord("u", "KeyU", 85, 1 | 2);
  await until("Activity row", `${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Fixture: follow-up chat') && ${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Running') && ${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes(${JSON.stringify(project.name)})`);
  await screenshots("activity-running", closeActivity);
  withReplica(replica => replica.setProject(sendFixture.followUp, null, {}));
  operation({ ...event(first), state: "uncertain", text: "Fixture partial follow-up.", reason: null });
  await until("uncertain", `${status(first.operation)} === 'Connection interrupted. Waiting for the complete answer'`);
  assert.equal(await evaluate(`${text(reply(first.operation))}.includes('Fixture partial follow-up.')`), true, "The partial reply did not stay.");
  assert.equal(await evaluate(`${text(base.sendReason)}.trim()`), "Send is disabled: the message before it is not yet answered. The draft is kept.");
  await screenshots("uncertain");
  const ended = "Message delivery timed out. Please try again. Last read of the server record: 2026-12-04T10:00:00.000Z.";
  operation({ ...event(first), state: "recoveryEnded", text: "Fixture partial follow-up.", reason: ended });
  await until("recoveryEnded", `${text(reply(first.operation))}.includes(${JSON.stringify(ended)}) && ${retry(first.operation)}`);
  await until("Needs input in the list", row(sendFixture.followUp, "Needs input"));
  await screenshots("recovery-ended");

  const second = await fakeSend("Fixture follow-up two.");
  assert.equal(second.parentId, "g-answer");
  operation({ ...event(second), state: "dispatching", text: "", reason: null });
  operation({ ...event(second), state: "refused", text: "", reason: "Fixture refusal detail." });
  const retryButton = (operation: string) => `${reply(operation)}?.querySelector('.cos-retry-button[aria-label="Retry"]')`;
  await until("refused", `${text(reply(second.operation))}.includes('Fixture refusal detail.') && !${retryButton(second.operation)}.disabled && !${reply(first.operation)}`);
  await screenshots("refused");
  const beforeRetry = posted.length;
  await click(retryButton(second.operation));
  for (const deadline = Date.now() + 5000; posted.length === beforeRetry && Date.now() < deadline;) await pause(50);
  const retried = posted.at(-1)!;
  assert.deepEqual({ ...retried, operation: "" }, { kind: "retry", operation: "", conversationId: sendFixture.followUp, parentId: messageOf(second.operation), power: null });
  await until("pending retry", `${status(retried.operation)} === 'Pending' && ${thread("Fixture follow-up two.")} && !${reply(second.operation)}`);
  operation({ operation: retried.operation, message: messageOf(second.operation), chat: sendFixture.followUp, state: "refused", text: "", reason: "Fixture second refusal." });
  await until("refused retry", `${text(reply(retried.operation))}.includes('Fixture second refusal.') && !${retryButton(retried.operation)}.disabled && ${thread("Fixture follow-up two.")}`);
  await screenshots("retry-refused");

  const third = await fakeSend("Fixture follow-up three.");
  operation({ ...event(third), state: "dispatching", text: "", reason: null });
  operation({ ...event(third), state: "uncertain", text: "", reason: null });
  operation({ ...event(third), state: "unknownAnswer", text: "", reason: "unknown (fixture value)" });
  await until("unknownAnswer", `${text(reply(third.operation))}.includes('unknown (fixture value)') && ${retry(third.operation)}`);
  await screenshots("unknown-answer");

  const fourth = await fakeSend("Fixture follow-up four.");
  operation({ ...event(fourth), state: "accepted", text: "", reason: null });
  operation({ ...event(fourth), state: "streaming", text: "Fixture reply out of view.", reason: null });
  await until("fourth streams", row(sendFixture.followUp, "Running"));
  await openChat(sendFixture.sent, "Fixture stored reply.");
  await evaluate(`(() => { window.cosNotes = []; window.Notification = class { static permission = 'granted'; constructor(title, options) { window.cosNotes.push([title, options.body]); } }; })()`);
  operation({ ...event(fourth), state: "terminalConfirmed", text: "Fixture reply out of view.", reason: null });
  await until("Unread in the list", row(sendFixture.followUp, "Unread"));
  await until("notification", `window.cosNotes.length === 1`);
  assert.deepEqual(await evaluate(`window.cosNotes`), [["Fixture: follow-up chat", "The reply ended."]]);
  const unreadSaved = () => viewPosts().some(value => JSON.stringify(value).includes(sendFixture.followUp));
  for (const deadline = Date.now() + 5000; !unreadSaved() && Date.now() < deadline;) await pause(50);
  assert.equal((viewPosts().at(-1) as { unread: { id: string }[] }).unread.map(item => item.id).join(), sendFixture.followUp);
  await command("Page.navigate", { url: `${origin}/c/${sendFixture.sent}` });
  await until("Unread after the reload", row(sendFixture.followUp, "Unread"));
  await chord("u", "KeyU", 85, 1 | 2);
  await until("Unread in Activity", `${text(`document.querySelector('#cos-activity-${sendFixture.followUp}')`)}.includes('Unread')`);
  await screenshots("activity-unread", closeActivity);
  await chord("u", "KeyU", 85, 1 | 2);
  await click(`[...document.querySelectorAll('#cos-activity button')].find(el => el.textContent.trim() === 'Mark all as read')`);
  await until("marked as read", `${text(`document.querySelector('#cos-activity')`)}.includes('No chat is running, waits for input or is unread.')`);
  await chord("Escape", "Escape", 27, 0);
  await until("no mark in the list", `!${row(sendFixture.followUp, "Unread")} && !document.querySelector('#sidebar-activity-count')`);
  for (const deadline = Date.now() + 5000; requests.some(request => request.status === null) && Date.now() < deadline;) await pause(50);
  assert.deepEqual(viewPosts().at(-1), { unread: [] });
  assert.equal(sendPosts().length, 5);
});

test("the sidebar names a sync that did not complete in the warning colour, with its reason and the interval in its title", async () => {
  if (await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`)) await click(base.prepare[0]!);
  await until("sync status line", `document.querySelector('#cos-sync-status')?.textContent.trim().startsWith('Sync failed just now; ')`);
  const line = await evaluate(`(() => { const el = document.querySelector('#cos-sync-status'); return { warning: el.classList.contains('text-yellow-700'), title: el.title }; })()`);
  assert(line !== null && typeof line === "object" && !Array.isArray(line));
  assert.equal(line.warning, true);
  assert.match(String(line.title), /Last sync that did not complete: .*: The ChatGPT session in .* ended/);
  assert.match(String(line.title), /The service syncs the chat list and the open chats every 5 min\./);
  await screenshots("sync-failed");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  storeFollowUp(1_000_000_002);
  withReplica(replica => replica.setProject(sendFixture.followUp, null, {}));
  closePage();
});
