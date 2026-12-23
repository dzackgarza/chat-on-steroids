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
  openChat,
  openPage,
  onlyPrivateOrigin,
  pause,
  resetView,
  screenshots,
  withReplica,
  until,
  origin,
  node,
  say,
} from "./browser-chat-spike-page.js";

const id = "c0de0000-0000-4000-8000-000000000e43";
const title = "Fixture: export";
const safeTitle = title.replace(/[\\/:*?"<>|]/g, "-");
const expected = [
  `# ${title}`,
  "",
  `- id: ${id}`,
  "- created: 1970-01-01T00:00:01+00:00",
  "- updated: 1970-01-01T00:00:02+00:00",
  "",
  "## user",
  "",
  "Give the stored formula \\(x\\).",
  "",
  "## assistant",
  "",
  "Math answer\nNext \\(y\\).\n([Example](https://example.invalid/source))",
  "",
].join("\n");
const marker = "\ue200cite\ue202turn0search0\ue201";
const download = mkdtempSync(path.join(os.tmpdir(), "cos-export-download-"));
const labels = [
  "Copy as Markdown",
  "Save as Markdown",
  "Copy ChatGPT link",
  "Copy app link",
];

const askMessage = say("ask", "user", {
  content_type: "text",
  parts: ["Give the stored formula \\(x\\)."],
});
const answerMessage = say(
  "answer",
  "assistant",
  {
    content_type: "text",
    parts: [
      `<box><title>Math answer</title><text>Next \\(y\\).</text></box>${marker}`,
    ],
  },
  {
    metadata: {
      content_references: [
        {
          matched_text: marker,
          type: "grouped_webpages",
          alt: "([Example](https://example.invalid/source))",
          items: [
            {
              title: "Example",
              url: "https://example.invalid/source",
              attribution: "Example",
            },
          ],
        },
      ],
    },
  },
);

before(async () => {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: id,
        title,
        create_time: 1,
        update_time: 2,
        current_node: "answer",
        mapping: {
          root: node("root", null, ["ask"], null),
          ask: node("ask", "root", ["alternate", "answer"], askMessage),
          alternate: node(
            "alternate",
            "ask",
            [],
            say("alternate", "assistant", {
              content_type: "text",
              parts: ["This reply belongs to the other branch."],
            }),
          ),
          answer: node("answer", "ask", [], answerMessage),
        },
      },
      "export fixture",
      {},
    ),
  );
  await openPage("export-", resetView);
  for (const control of base.prepare) await click(control);
  await command("Browser.grantPermissions", {
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
});

test("Export and links copies and downloads the exact Markdown and both links with no backend request", async () => {
  await openChat(id, "Math answer");
  assert.equal(
    await evaluate("Boolean(document.querySelector('#chat-export-button'))"),
    true,
  );
  await click(`document.querySelector('#chat-export-button')`);
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('[role=menuitem]')].map(el => el.textContent.trim())`,
    ),
    labels,
  );
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Copy as Markdown')`,
  );
  await pause(200);
  assert.equal(await evaluate("navigator.clipboard.readText()"), expected);
  await screenshots("export-copy");
  await command("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: download,
  });
  await click(`document.querySelector('#chat-export-button')`);
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Save as Markdown')`,
  );
  await pause(300);
  assert.equal(
    readFileSync(path.join(download, `${safeTitle}.md`), "utf8"),
    expected,
  );
  await click(`document.querySelector('#chat-export-button')`);
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Copy ChatGPT link')`,
  );
  await pause(200);
  assert.equal(
    await evaluate("navigator.clipboard.readText()"),
    `https://chatgpt.com/c/${id}`,
  );
  await click(`document.querySelector('#chat-export-button')`);
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Copy app link')`,
  );
  await pause(200);
  assert.equal(
    await evaluate("navigator.clipboard.readText()"),
    `${origin}/c/${id}`,
  );
  await screenshots("export-links");
});

test("all four entries are disabled with Not saved yet in a new chat", async () => {
  await evaluate("localStorage.removeItem('cosLastChat')");
  const load = await evaluate("performance.timeOrigin");
  await command("Page.navigate", { url: `${origin}/` });
  await until(
    "new chat loaded",
    `performance.timeOrigin !== ${load} && location.pathname === '/' && Boolean(document.querySelector('#chat-export-button'))`,
  );
  await click(`document.querySelector('#chat-export-button')`);
  const values = await evaluate(
    `[...document.querySelectorAll('[role=menuitem]')].map(el => ({ text: el.textContent.trim(), disabled: el.disabled, title: el.getAttribute('aria-label') }))`,
  );
  assert.deepEqual(
    values,
    labels.map((text) => ({
      text,
      disabled: true,
      title: `${text}: Not saved yet`,
    })),
  );
  await screenshots("export-new-chat");
});

test("the page made requests to the private origin only and the service opened no network socket", () =>
  onlyPrivateOrigin([]));

after(() => {
  resetView();
  closePage();
});
