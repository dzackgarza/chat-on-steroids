import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, test } from "node:test";
import { base, chord, click, closePage, command, evaluate, fake, fakeSend, inject, onlyPrivateOrigin, onlyProgress, openPage, operation, operationPosts, origin, pause, port, posted, press, progressSeconds, progressWords, relay, reply, requests, resetView, setView, retry, retryButton, screenshots, sendFixture, sendPosts, status, storeFollowUp, storeSent, text, thread, toasts, until, type Input, type Item } from "./browser-chat-spike-page.js";

const marker = `Spike send ${process.pid} ${Date.now()}`;

test("the service serves the built interface and the page opens with the ended session", () => openPage("send-", () => {
  resetView();
  storeFollowUp(Math.floor(Date.now() / 1000));
  storeSent(1_000_000_003);
}));

test("Send is disabled with its reason in both send keys; with a session in view, Enter stores the send and an ended session gives notSent with the text kept", async () => {
  await until("banner", `${text(base.banner)}.includes('Sign-in necessary')`);
  await click(base.prepare[0]!);
  for (const deadline = Date.now() + 20_000; !requests.some(request => request.url === `${origin}/api/draft?chat=new` && request.status === 200); await pause(100))
    assert(Date.now() < deadline, "The page did not read the draft of the new chat.");
  await pause(300);
  await click(base.composer);
  await chord("a", "KeyA", 65, 2);
  await chord("Backspace", "Backspace", 8, 0);
  await until("empty composer", `${base.composerText}.trim() === ''`);
  await command("Input.insertText", { text: marker });
  await press("Enter");
  await press("Enter", 2);
  await pause(500);
  assert.deepEqual(sendPosts(), [], "A key sent the message while Send is disabled.");
  assert.equal(await evaluate(`${base.send}.disabled`), true);
  const reason = "Send is disabled. Sign-in necessary: The session ended; cached chats are readable; sign in to ChatGPT in Chromium. No request was sent. The draft is kept.";
  assert.equal(await evaluate(`${base.send}.getAttribute('aria-label')`), `Send message: ${reason}`);
  assert.equal(await evaluate(`${text(base.sendReason)}.trim()`), reason);
  assert.equal(await evaluate(`${base.composerText}.trim()`), marker);
  fake.signedIn = true;
  inject({ kind: "upstream" });
  await until("no banner and Send enabled", `!document.querySelector('nav [role=alert]') && !${base.send}.disabled && !document.querySelector('#send-reason')`);
  await press("Enter");
  await until("notSent text", thread("No response from ChatGPT. Check your connection."));
  const [request] = sendPosts();
  assert(request?.postData, "The page made no send request.");
  assert.equal(sendPosts().length, 1);
  const input = JSON.parse(request.postData) as Input;
  assert.match(input.operation, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual({ ...input, operation: "" }, { kind: "next", operation: "", conversationId: null, parentId: null, text: marker, power: null, attachments: [], temporary: null });
  assert.equal(request.status, 202);
  assert.equal(await evaluate(thread(marker)), true, "The thread does not show the message of the owner.");
  assert.equal(await evaluate(`${text(reply(input.operation))}.includes('No response from ChatGPT. Check your connection.')`), true);
  assert.equal(await evaluate(retry(input.operation)), true, "Retry is not shown disabled with its reason.");
  assert.equal(await evaluate(`${base.composerText}.trim()`), marker, "The composer did not keep the text.");
  await screenshots("not-sent");
});

test("a send in a new chat shows the pending mark, moves to the route of its chat, streams with the Running mark and Stop, whose button and Escape send a stop and show its refusal, and ends with the stored chat", async () => {
  fake.send = input => {
    posted.push(input);
    return { operation: input.operation, message: sendFixture.sentMessage, chat: null, state: "prepared", reason: null };
  };
  const input = await fakeSend("Fixture new chat question.");
  assert.deepEqual({ conversationId: input.conversationId, parentId: input.parentId }, { conversationId: null, parentId: null });
  assert.equal(await evaluate(thread("No response from ChatGPT. Check your connection.")), false, "The older failure still shows.");
  await screenshots("pending");
  const event = { operation: input.operation, message: sendFixture.sentMessage, reason: null };
  operation({ ...event, chat: null, state: "dispatching", text: "" });
  operation({ ...event, chat: sendFixture.sent, state: "accepted", text: "" });
  await until("route of the new chat", `location.pathname === '/c/${sendFixture.sent}' && ${status(input.operation)} === 'Running'`);
  assert.equal(await evaluate(`document.querySelector('#stop-response-button')?.getAttribute('aria-label')`), "Stop");
  assert.equal(await evaluate(`Boolean(${base.send})`), false, "Send shows in place of Stop.");
  const refusal = "Stop: This send has no running stream that the service can stop.";
  await click(`document.querySelector('#stop-response-button')`);
  await until("refusal of the stop", `${toasts}.includes(${JSON.stringify(refusal)})`);
  await click(base.composer);
  await chord("Escape", "Escape", 27, 0);
  for (const deadline = Date.now() + 5000; operationPosts().length < 2 && Date.now() < deadline;) await pause(50);
  assert.deepEqual(operationPosts(), [{ kind: "stop", operation: input.operation }, { kind: "stop", operation: input.operation }]);
  await screenshots("stop-refused");
  operation({ ...event, chat: sendFixture.sent, state: "streaming", text: "Fixture reply part one." });
  await until("4 words", `${progressWords(input.operation)} === 4 && ${onlyProgress(input.operation)}`);
  operation({ ...event, chat: sendFixture.sent, state: "streaming", text: "Fixture reply part one. Fixture reply part two." });
  await until("8 words", `${progressWords(input.operation)} === 8 && ${onlyProgress(input.operation)}`);
  await screenshots("streaming");
  assert.notEqual((await evaluate(base.rows("Recents")) as string[])[0], "Fixture: sent chat");
  storeSent(Math.floor(Date.now() / 1000));
  inject({ kind: "list" });
  operation({ ...event, chat: sendFixture.sent, state: "terminalConfirmed", text: "Fixture reply part one. Fixture reply part two." });
  await until("stored chat", `${thread("Fixture stored reply.")} && !${reply(input.operation)}`);
  await until("the list shows the chat", `(${base.rows("Recents")})[0] === 'Fixture: sent chat'`);
  assert.equal(await evaluate(`Boolean(document.querySelector('#stop-response-button'))`), false, "Stop still shows.");
  assert.equal(sendPosts().length, 2);
  await screenshots("confirmed");
});

let outage: [number, number] = [0, 0];
test("a reload and a returned event connection read the sends again and show their states with no new send", async () => {
  const sendsBefore = sendPosts().length;
  const item: Item = { operation: randomUUID(), kind: "next", message: randomUUID(), chat: sendFixture.followUp, state: "streaming", reason: null,
    text: "Fixture reply after the reload.", sent: "Fixture question before the reload.", parent: "g-answer", at: new Date(Date.now() - 90_000).toISOString() };
  fake.sends = [item];
  const before = requests.length;
  await command("Page.navigate", { url: `${origin}/c/${sendFixture.followUp}` });
  await until("send after the reload", `${thread("Fixture question before the reload.")} && ${progressWords(item.operation)} === 5 && ${onlyProgress(item.operation)} && ${status(item.operation)} === 'Running'`);
  assert(Number(await evaluate(progressSeconds(item.operation))) >= 90, "The timer after the reload does not count from the send.");
  assert(requests.slice(before).some(request => request.url === `${origin}/api/sends?chat=${sendFixture.followUp}`), "The page did not read the sends of the chat.");
  await screenshots("reloaded");
  outage = [requests.length, 0];
  relay.close();
  relay.closeAllConnections();
  await until("lost banner", `${text(base.banner)}.includes('Local connection lost')`);
  fake.sends = [{ ...item, state: "recoveryEnded", reason: "Message delivery timed out. Please try again. Last read of the server record: 2026-12-04T10:05:00.000Z." }];
  relay.listen(port, "127.0.0.1");
  await once(relay, "listening");
  await until("state after the return", `${text(reply(item.operation))}.includes('Last read of the server record: 2026-12-04T10:05:00.000Z.') && ${retryButton(item.operation)}?.disabled === false`);
  outage[1] = requests.length;
  assert(requests.slice(outage[0]).some(request => request.url === `${origin}/api/sends`), "The page did not read the sends after the return.");
  assert.equal(sendPosts().length, sendsBefore, "The page sent again.");
});

test("a reload of a new chat whose send is not yet stored reads the sends with no chat id and shows the pending send", async () => {
  const item: Item = { operation: randomUUID(), kind: "next", message: randomUUID(), chat: null, state: "dispatching", reason: null,
    text: "", sent: "Fixture question of an unsaved chat.", parent: null, at: new Date().toISOString() };
  fake.sends = [item];
  const sendsBefore = sendPosts().length;
  setView({ chat: null });
  const before = requests.length;
  await command("Page.navigate", { url: `${origin}/` });
  await until("pending send after the reload", `${thread("Fixture question of an unsaved chat.")} && ${status(item.operation)} === 'Pending'`);
  assert(requests.slice(before).some(request => request.url === `${origin}/api/sends`), "The page did not read the sends with no chat id.");
  assert.equal(sendPosts().length, sendsBefore, "The page sent again.");
  await screenshots("reloaded-new-chat");
  fake.sends = null;
});

test("the routes of the removed Workspace, Admin Panel, Playground and sign-in pages show the not-found view", async () => {
  for (const route of ["/workspace", "/workspace/models", "/admin", "/admin/settings", "/playground", "/auth"]) {
    await command("Page.navigate", { url: `${origin}${route}` });
    await until(`not found at ${route}`, `location.pathname === ${JSON.stringify(route)} && document.querySelector('#main-content h1')?.textContent.trim() === '404: Not Found'`);
  }
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([outage]));
after(() => {
  storeFollowUp(1_000_000_002);
  storeSent(1_000_000_003);
  closePage();
});
