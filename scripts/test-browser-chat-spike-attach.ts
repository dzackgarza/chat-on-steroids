import assert from "node:assert/strict";
import { after, test } from "node:test";
import { base, click, closePage, command, evaluate, fake, onlyPrivateOrigin, openPage, pause, posted, press, requests, resetView, screenshots, status, toasts, until, type Input } from "./browser-chat-spike-page.js";

const uploads: { name: string; type: string; text: string }[] = [];
const held: (() => void)[] = [];
const refused = { index: -1 };
const attachment = (name: string, size: number) => ({ id: `file_${name.split(".")[0]}`, libraryFileId: `lib-${name}`, name, mime: "text/plain", size });
const chip = (name: string) => `[...document.querySelectorAll('.cos-attachment')].find(el => el.textContent.includes(${JSON.stringify(name)}))`;
const chipState = (name: string) => `${chip(name)}?.querySelector('.cos-attachment-state')?.textContent.trim()`;
const attach = (name: string, words: string) => evaluate(`(() => {
  const input = document.querySelector('input[type=file][multiple]');
  const transfer = new DataTransfer();
  transfer.items.add(new File([${JSON.stringify(words)}], ${JSON.stringify(name)}, { type: 'text/plain' }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

test("the service serves the built interface and the page opens with a session in view", () => {
  fake.signedIn = true;
  return openPage("attach-", () => resetView());
});

test("attached files upload one after the other with their state on the chip; a refused upload keeps the message, and the send waits for the uploads and carries the attachments", async () => {
  fake.send = (input: Input) => {
    posted.push(input);
    return { operation: input.operation, message: "c0de0000-0000-4000-8000-0000000000e7", chat: null, state: "prepared", reason: null };
  };
  fake.upload = async (name, type, bytes) => {
    uploads.push({ name, type, text: bytes.toString("utf8") });
    if (name === "refused.txt") return [422, { reason: "ChatGPT answered 400: Fixture file refused." }];
    await new Promise<void>(resolve => held.push(resolve));
    return [200, attachment(name, bytes.length)];
  };
  await click(base.prepare[0]!);
  await until("composer", `Boolean(${base.composer})`);
  await attach("refused.txt", "refused bytes");
  await until("refused chip", `${chipState("refused.txt")}?.startsWith('Error: ChatGPT answered 400: Fixture file refused.')`);
  const refusedIndex = requests.findIndex(request => new URL(request.url).pathname === "/api/upload");
  await click(base.composer);
  await command("Input.insertText", { text: "Fixture question with a file." });
  await press("Enter");
  await until("refusal of the send", `${toasts}.includes('refused.txt: ChatGPT answered 400: Fixture file refused. The message was not sent.')`);
  assert.equal(posted.length, 0, "The page sent a message with a refused attachment.");
  assert.equal(await evaluate(`${base.composerText}.trim()`), "Fixture question with a file.");
  await screenshots("upload-refused");
  await click(`${chip("refused.txt")}.querySelector('button')`);
  await until("refused chip removed", `!${chip("refused.txt")}`);

  await attach("first.txt", "first bytes");
  await attach("second.txt", "second bytes!");
  await until("first uploads, second waits", `${chipState("first.txt")}?.startsWith('Uploading') && ${chipState("second.txt")}?.startsWith('Waiting')`);
  await screenshots("uploading");
  await click(base.send);
  for (const deadline = Date.now() + 1000; Date.now() < deadline;) await pause(50);
  assert.equal(posted.length, 0, "The page sent before the uploads ended.");
  held.shift()!();
  await until("second uploads", `${chipState("first.txt")}?.startsWith('Complete') && ${chipState("second.txt")}?.startsWith('Uploading')`);
  held.shift()!();
  for (const deadline = Date.now() + 5000; posted.length === 0 && Date.now() < deadline;) await pause(50);
  const input = posted.at(-1)!;
  assert.deepEqual({ ...input, operation: "" }, { kind: "next", operation: "", conversationId: null, parentId: null, text: "Fixture question with a file.", power: null, temporary: null,
    attachments: [attachment("first.txt", 11), attachment("second.txt", 13)] });
  assert.deepEqual(uploads, [{ name: "refused.txt", type: "text/plain", text: "refused bytes" }, { name: "first.txt", type: "text/plain", text: "first bytes" },
    { name: "second.txt", type: "text/plain", text: "second bytes!" }]);
  await until("sent", `${status(input.operation)} === 'Pending' && !document.querySelector('.cos-attachment')`);
  await screenshots("sent-with-files");
  refused.index = refusedIndex;
});

test("the page made requests to the private origin only, apart from the refused upload, and the service opened no network socket", () =>
  onlyPrivateOrigin([[refused.index, refused.index + 1]]));
after(() => {
  resetView();
  closePage();
});
