import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  base,
  click,
  closePage,
  command,
  evaluate,
  fake,
  node,
  onlyPrivateOrigin,
  openChat,
  openPage,
  pause,
  requests,
  resetView,
  say,
  screenshots,
  toasts,
  until,
  withReplica,
} from "./browser-chat-spike-page.js";

const id = "c0de0000-0000-4000-8000-000000000f11";
const file = (name: string) => `${id}.${name}`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const archive = Buffer.from([80, 75, 3, 4, 0, 255, 128, 10, 13]);
const held = new Map([[file("seen"), png], [file("tool"), png]]);
const remote = new Map([[file("later"), png], [file("archive"), archive]]);
const calls: string[] = [];
const download = mkdtempSync(path.join(os.tmpdir(), "cos-files-download-"));
const chip = (name: string) =>
  `[...document.querySelectorAll('.cos-file button')].find(el => el.textContent.includes(${JSON.stringify(name)}))`;
const picture = (name: string) =>
  `document.querySelector('#messages-container img[alt=${JSON.stringify(name)}]')`;
const shown = (name: string) =>
  `Boolean(${picture(name)}?.src.startsWith('data:image/png;base64,') && ${picture(name)}.naturalWidth === 1)`;
const attachment = (key: string, name: string, mimeType: string | null, size: number | null) => ({
  id: file(key), name, mimeType, size, stored: held.has(file(key)),
});

before(async () => {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: id,
        title: "Fixture: files",
        create_time: 1,
        update_time: 2,
        current_node: "answer",
        mapping: {
          root: node("root", null, ["ask"], null),
          ask: node("ask", "root", ["answer"], say("ask", "user", { content_type: "text", parts: ["Make the fixture files."] })),
          answer: node("answer", "ask", [], say("answer", "assistant", { content_type: "text", parts: ["Fixture files are ready."] })),
        },
      },
      "files fixture",
      {},
    ),
  );
  fake.chat = (body) => {
    if (body.id !== id) return body;
    const { messages, ...rest } = body as { id: string; messages: { role: string }[] };
    return {
      ...rest,
      messages: messages.map((message) =>
        message.role === "user"
          ? { ...message, attachments: [attachment("seen", "seen.png", "image/png", png.length)] }
          : {
              ...message,
              attachments: [
                attachment("later", "later.png", "image/png", png.length),
                attachment("archive", "archive.zip", "application/zip", archive.length),
                attachment("gone", "gone.txt", "text/plain", null),
              ],
              steps: [
                { kind: "call", id: "call", name: "fixture_tool", arguments: "{}" },
                { kind: "result", id: "result", call: "call", name: "fixture_tool", text: "done", error: false,
                  attachments: [attachment("tool", "tool.png", "image/png", png.length)] },
              ],
            },
      ),
    };
  };
  fake.attachment = (method, key) => {
    calls.push(`${method} ${key.slice(id.length + 1)}`);
    if (method === "GET") return held.has(key) ? [200, held.get(key)!] : [404, { error: "The file is not stored." }];
    const bytes = remote.get(key);
    if (!bytes) return [404, { error: "ChatGPT answered 404: Fixture file expired." }];
    held.set(key, bytes);
    return [200, { stored: true }];
  };
  await openPage("files-", resetView);
  for (const control of base.prepare) await click(control);
  await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: download });
});

test("opening a chat shows stored images inline and absent files as chips, with no file request to ChatGPT", async () => {
  await openChat(id, "Fixture files are ready.");
  await until("stored image of the question", shown("seen.png"));
  await until("stored image of the tool result", shown("tool.png"));
  assert.equal(await evaluate(`Boolean(${picture("later.png")})`), false);
  for (const [name, type] of [["later.png", "image/png"], ["archive.zip", "application/zip"], ["gone.txt", "text/plain"]])
    assert.match(String(await evaluate(`${chip(name!)}.textContent.toLowerCase()`)), new RegExp(`${name}.*${type}`, "s"));
  assert.deepEqual(calls.toSorted(), ["GET seen", "GET tool"]);
  await screenshots("files");
});

test("one click fetches an absent image once and shows it", async () => {
  calls.length = 0;
  await click(chip("later.png"));
  await until("fetched image", shown("later.png"));
  assert.deepEqual(calls, ["POST later", "GET later"]);
});

test("a click on a file downloads its exact bytes, and the second click does not fetch it again", async () => {
  calls.length = 0;
  await click(chip("archive.zip"));
  for (const deadline = Date.now() + 5000; calls.length < 2 && Date.now() < deadline; ) await pause(50);
  await pause(300);
  assert.deepEqual(readFileSync(path.join(download, "archive.zip")), archive);
  await click(chip("archive.zip"));
  await pause(300);
  assert.deepEqual(calls, ["POST archive", "GET archive", "GET archive"]);
});

const refused = { index: -1 };
test("a refused fetch names the reason and keeps the chip", async () => {
  await click(chip("gone.txt"));
  await until("reason", `${toasts}.includes('gone.txt: ChatGPT answered 404: Fixture file expired.')`);
  assert.equal(await evaluate(`Boolean(${chip("gone.txt")})`), true);
  refused.index = requests.findLastIndex((request) => new URL(request.url).pathname === "/api/attachment");
  await screenshots("files-refused");
});

test("the page made requests to the private origin only, apart from the refused fetch", () =>
  onlyPrivateOrigin([[refused.index, refused.index + 1]]));

after(() => {
  fake.chat = null;
  fake.attachment = null;
  resetView();
  return closePage();
});
