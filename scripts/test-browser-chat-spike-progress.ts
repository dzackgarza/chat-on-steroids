import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { base, click, closePage, command, evaluate, fake, fakeSend, inject, node, onlyPrivateOrigin, openPage, operation, origin, pause, posted, reply, requests, resetView, say, screenshots, text, thread, until, withReplica } from "./browser-chat-spike-page.js";

type Recorded = { at: number; kind: string; chat?: string | null; state?: string; reason?: string | null; append?: string; text?: string };
const fixture = JSON.parse(readFileSync("scripts/fixtures/browser-chat-coend-stream/events.json", "utf8")) as { prompt: string; stored: string; events: Recorded[] };
const chat = "c0de0000-0000-4000-8000-0000000000c1";
const message = "c0de0000-0000-4000-8000-0000000000c2";
const opening = fixture.stored.split("\n")[0]!.replace(/\*\*/g, "").slice(0, 30);
const words = (value: string) => value.split(/\s+/).filter(Boolean).length;
const progress = (operation: string) => `${reply(operation)}?.querySelector('[role=status][aria-label="Reply in progress"]')`;
const shownWords = (operation: string) => `Number(${progress(operation)}?.querySelector('.cos-progress-words')?.textContent.match(/^(\\d+) words?$/)?.[1] ?? -1)`;
const shownTime = (operation: string) => `${progress(operation)}?.querySelector('.cos-progress-time')?.textContent.trim() ?? ''`;
const onlyProgress = (operation: string) => `(() => { const box = ${reply(operation)}?.querySelector('#response-content-container'); const row = ${progress(operation)}; return Boolean(box && row) && box.children.length === 1 && box.children[0] === row; })()`;
const seconds = (time: string) => { const [minutes, rest] = time.split(":"); return Number(minutes) * 60 + Number(rest); };
const lastReply = `[...document.querySelectorAll('#messages-container div[id^="message-"]')].at(-1)?.querySelector('#response-content-container')`;
const render = `(() => { const box = ${lastReply}; return box ? [box.textContent.replace(/\\s+/g, ' ').trim(), box.querySelectorAll('mjx-container').length, box.querySelectorAll('h1, h2, h3').length, box.querySelectorAll('img').length] : null; })()`;
const storeChat = () => withReplica(replica => replica.storeBody({
  conversation_id: chat, title: "Fixture: coend stream", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000), current_node: "s-reply",
  mapping: {
    root: node("root", null, [message], null),
    [message]: node(message, "root", ["s-reply"], say(message, "user", { content_type: "text", parts: [fixture.prompt] })),
    "s-reply": node("s-reply", message, [], say("s-reply", "assistant", { content_type: "text", parts: [fixture.stored] })),
  },
}, "test fixture", {}));

test("the service serves the built interface and the page opens", () => openPage("progress-", resetView));

test("a replayed stream of a real reply shows only the progress row, with a growing word count and a timer, and at its end the render of the stored reply", async () => {
  await until("banner", `${text(base.banner)}.includes('Sign-in necessary')`);
  await click(base.prepare[0]!);
  for (const deadline = Date.now() + 20_000; !requests.some(request => request.url === `${origin}/api/draft?chat=new` && request.status === 200); await pause(100))
    assert(Date.now() < deadline, "The page did not read the draft of the new chat.");
  fake.signedIn = true;
  inject({ kind: "upstream" });
  await until("no banner", `!document.querySelector('nav [role=alert]')`);
  fake.send = input => {
    posted.push(input);
    return { operation: input.operation, message, chat: null, state: "prepared", reason: null };
  };
  const input = await fakeSend(fixture.prompt);
  let shown = "";
  let previous = 0;
  const counts: number[] = [];
  const times: string[] = [];
  for (const event of fixture.events.filter(event => event.kind === "operation")) {
    await pause(Math.min(event.at - previous, 150));
    previous = event.at;
    shown = event.text ?? shown + (event.append ?? "");
    if (event.state === "terminalConfirmed") {
      assert.equal(await evaluate(onlyProgress(input.operation)), true, "The reply shows more than the progress row before its end.");
      storeChat();
      inject({ kind: "list" });
    }
    operation({ operation: input.operation, message, chat: event.chat === "CHAT" ? chat : null, state: event.state!, reason: event.reason ?? null, text: shown });
    if (event.state !== "streaming") continue;
    await until(`${words(shown)} words`, `${shownWords(input.operation)} === ${words(shown)}`);
    assert.equal(await evaluate(onlyProgress(input.operation)), true, `The reply shows more than the progress row at ${words(shown)} words.`);
    if (counts.at(-1) !== words(shown)) counts.push(words(shown));
    times.push(String(await evaluate(shownTime(input.operation))));
    if (counts.length === 12) await screenshots("streaming");
  }
  assert(counts.length > 10 && counts.every((count, index) => index === 0 || count > counts[index - 1]!), `The word count did not grow: ${counts.join(", ")}.`);
  assert(times.every(time => /^\d+:\d\d$/.test(time)), `A timer value is not minutes and seconds: ${times.join(", ")}.`);
  assert(seconds(times.at(-1)!) > seconds(times[0]!), `The timer did not count up: ${times[0]} to ${times.at(-1)}.`);
  await until("stored reply", `${thread(opening)} && !${reply(input.operation)}`);
  await pause(1000);
  const ended = await evaluate(render);
  await screenshots("stored");
  await command("Page.navigate", { url: `${origin}/c/${chat}` });
  await until("stored chat after a reload", `${thread(opening)}`);
  await pause(1000);
  assert.deepEqual(ended, await evaluate(render), "The render at the end differs from the render of the stored reply.");
  assert(Array.isArray(ended) && Number(ended[1]) > 10, "The stored reply renders no mathematics.");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  closePage();
});
