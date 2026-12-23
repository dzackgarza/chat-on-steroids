import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  base,
  hover,
  chatId,
  chord,
  click,
  closePage,
  command,
  evaluate,
  fake,
  later,
  library,
  node,
  onlyPrivateOrigin,
  openChat,
  openPage,
  origin,
  pause,
  port,
  relay,
  requests,
  resetView,
  say,
  screenshot,
  screenshots,
  settingsTab,
  text,
  until,
  viewPosts,
  withReplica,
} from "./browser-chat-spike-page.js";

type Node = {
  parent?: string | null;
  children: string[];
  message?: {
    author?: { role?: string };
    recipient?: string;
    metadata?: { is_visually_hidden_from_conversation?: boolean };
    content?: { content_type?: string; parts?: (string | object)[] };
  } | null;
};
type Entry = {
  conversation_id: string;
  title: string;
  update_time: number;
  json_path: string;
};

const entries: Entry[] = Object.values(
  JSON.parse(readFileSync(path.join(library, "manifest.json"), "utf8")).entries,
);
const byFile = new Map(
  entries.map((entry) => [path.join(library, entry.json_path), entry]),
);
const flagged = (flag: string) =>
  new Set(
    execFileSync(
      "rg",
      [
        "--files-with-matches",
        "--fixed-strings",
        `"${flag}": true`,
        "--glob",
        "conversation.json",
        library,
      ],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean)
      .map((file) => byFile.get(file)!.conversation_id),
  );
const archived = flagged("is_archived");
const starred = flagged("is_starred");
const newestFirst = (list: Entry[]) =>
  list
    .sort((a, b) => b.update_time - a.update_time)
    .map((entry) => entry.title.replace(/\s+/g, " ").trim());
const expected = {
  pinned: newestFirst(
    entries.filter(
      (entry) =>
        starred.has(entry.conversation_id) &&
        !archived.has(entry.conversation_id),
    ),
  ),
  archived: newestFirst(
    entries.filter((entry) => archived.has(entry.conversation_id)),
  ),
  recents: newestFirst(
    entries.filter(
      (entry) =>
        !starred.has(entry.conversation_id) &&
        !archived.has(entry.conversation_id) &&
        !entry.json_path.startsWith("projects/"),
    ),
  ),
  projects: readdirSync(path.join(library, "projects"))
    .map((name) => name.replace(/--g-p-[A-Za-z0-9]+$/, ""))
    .sort(),
};
const chat = entries.find((entry) => entry.conversation_id === chatId);
assert(chat, "The manifest of the library has no entry for COS_SPIKE_CHAT.");
const body: { current_node: string; mapping: Record<string, Node> } =
  JSON.parse(readFileSync(path.join(library, chat.json_path), "utf8"));
const shownText = (id: string) => {
  const message = body.mapping[id]!.message;
  const role = message?.author?.role;
  if (
    !message ||
    (role !== "user" && role !== "assistant") ||
    message.content?.content_type !== "text" ||
    (role === "assistant" && message.recipient !== "all") ||
    message.metadata?.is_visually_hidden_from_conversation
  )
    return "";
  return (message.content.parts ?? [])
    .filter((part) => typeof part === "string")
    .join("\n");
};
const words = (text: string) =>
  /[A-Za-z][A-Za-z ,']{24,}[A-Za-z]/.exec(text)?.[0] ?? "";
const wordsNotIn = (text: string, others: string[]) =>
  [...text.matchAll(/[A-Za-z][A-Za-z ,']{24,}[A-Za-z]/g)]
    .map(([run]) => run)
    .find((run) => !others.some((other) => other.includes(run))) ?? "";
const currentPath: string[] = [];
for (
  let id: string | null | undefined = body.current_node;
  id;
  id = body.mapping[id]!.parent
)
  currentPath.unshift(id);
const shownPath = currentPath.filter((id) => shownText(id));
const siblings = (id: string) =>
  body.mapping[body.mapping[id]!.parent!]!.children;
const distinctOther = (id: string) =>
  siblings(id).find(
    (other) =>
      other !== id && wordsNotIn(shownText(other), shownPath.map(shownText)),
  );
const forkChild = shownPath.find(
  (id) => siblings(id).filter(shownText).length > 1 && distinctOther(id),
);
assert(
  forkChild,
  "The COS_SPIKE_CHAT conversation has no message on its current branch with a second shown version whose text the branch lacks.",
);
const versions = siblings(forkChild);
const otherVersion = distinctOther(forkChild)!;
const count = (pattern: RegExp) =>
  shownPath.reduce(
    (sum, id) =>
      sum +
      (shownText(id)
        .replace(/```[\s\S]*?```|`[^`\n]*`/g, "")
        .match(pattern)?.length ?? 0),
    0,
  );
const mathematics = {
  display: count(/\\\[[\s\S]+?\\\]/g),
  inline: count(/\\\([\s\S]+?\\\)/g),
};
assert(
  mathematics.display > 0 && mathematics.inline > 0,
  "The COS_SPIKE_CHAT conversation has no display and inline mathematics outside code on its current branch.",
);
assert.equal(
  count(/\$/g),
  0,
  "The COS_SPIKE_CHAT conversation has a dollar sign outside code on its current branch: the count of the \\( and \\[ delimiters is then not the count of the formulas.",
);

const fixture = {
  untrusted: "c0de0000-0000-4000-8000-00000000000a",
  partial: "c0de0000-0000-4000-8000-00000000000b",
  operation: "c0de0000-0000-4000-8000-0000000000c0",
};
const citations = ["\ue200cite\ue202turn0search0\ue201", "\ue200cite\ue202turn0search1\ue201"];
const hostile = [
  `Fixture answer start. ${citations.join(" ")}`,
  "<script>window.__cosInjected = 'script'</script>",
  `<img src="https://example.invalid/pixel.png" onerror="window.__cosInjected = 'img'">`,
  "![remote image](https://example.invalid/image.png)",
  `<iframe src="https://example.invalid/frame"></iframe>`,
  `<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>`,
  "<style>@font-face { font-family: Remote; src: url(https://example.invalid/font.woff2); } body { font-family: Remote; }</style>",
  `<video src="https://example.invalid/clip.mp4"></video>`,
  `<a href="javascript:window.__cosInjected = 'link'">fixture link</a>`,
  "Fixture answer end.",
].join("\n\n");
const unknownContent = {
  content_type: "tether_quote",
  domain: "example.invalid",
  title: "Quoted page",
  text: "fixture quote",
  url: "https://example.invalid/quote",
  tether_id: null,
};
function storeFixtures() {
  withReplica((replica) => {
    replica.storeBody(
      {
        conversation_id: fixture.untrusted,
        title: "Fixture: untrusted content",
        create_time: 1_000_000_000,
        update_time: 1_000_000_001,
        current_node: "answer",
        mapping: {
          root: node("root", null, ["ask"], null),
          ask: node(
            "ask",
            "root",
            ["quote"],
            say("ask", "user", {
              content_type: "text",
              parts: ["Show the fixture."],
            }),
          ),
          quote: node(
            "quote",
            "ask",
            ["answer"],
            say("quote", "assistant", unknownContent),
          ),
          answer: node(
            "answer",
            "quote",
            [],
            say(
              "answer",
              "assistant",
              { content_type: "text", parts: [hostile] },
              {
                metadata: {
                  content_references: [
                    {
                      type: "grouped_webpages",
                      matched_text: citations[0],
                      items: [
                        {
                          title: "Fixture source one",
                          url: "https://example.invalid/one",
                          snippet: "first fixture snippet",
                        },
                      ],
                    },
                    {
                      type: "webpage_extended",
                      matched_text: citations[1],
                      title: "Fixture source two",
                      url: "https://example.invalid/two",
                      attribution: "example",
                    },
                  ],
                },
              },
            ),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.storeBody(
      {
        conversation_id: fixture.partial,
        title: "Fixture: partly loaded",
        create_time: 1_000_000_000,
        update_time: 1_000_000_000,
        current_node: "later",
        mapping: {
          kept: node(
            "kept",
            "not-stored",
            ["later"],
            say("kept", "user", {
              content_type: "text",
              parts: ["Fixture question after the missing part."],
            }),
          ),
          later: node(
            "later",
            "kept",
            [],
            say("later", "assistant", {
              content_type: "text",
              parts: ["Fixture reply after the missing part."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.log(
      "transition",
      { chat: fixture.partial, operation: fixture.operation },
      {
        machine: "Mutation",
        kind: "rename",
        from: "pending",
        to: "accepted",
        evidence: "fixture: the request answered 200",
      },
    );
    replica.log(
      "reconciliation",
      { operation: fixture.operation },
      { differed: "fixture: a record of the operation with no chat" },
    );
  });
}


before(() =>
  openPage("", () => {
    resetView();
    storeFixtures();
  }),
);

test("the sidebar shows the pinned chats, the projects and the recent chats of the library", async () => {
  for (const control of base.prepare) await click(control);
  await until(
    "sidebar lists",
    `(${base.rows("Recents")} ?? []).length >= 100 && (${base.rows("Pinned")} ?? []).length > 0 && ${base.projects}.length > 0`,
  );
  await screenshot("sidebar");
  assert.deepEqual(await evaluate(base.rows("Pinned")), expected.pinned);
  assert.deepEqual(
    ((await evaluate(base.projects)) as string[]).toSorted(),
    expected.projects,
  );
  assert.deepEqual(
    ((await evaluate(base.rows("Recents"))) as string[]).slice(0, 100),
    expected.recents.slice(0, 100),
  );
});

test("the ended session shows the one banner Sign-in necessary, and Send is disabled with its reason", async () => {
  await until("banner", `${text(base.banner)}.includes('Sign-in necessary')`);
  assert.equal(
    await evaluate(`document.querySelectorAll('nav [role=alert]').length`),
    1,
  );
  assert.equal(
    await evaluate(`${text(base.banner)}.trim()`),
    "Sign-in necessary The session ended; cached chats are readable; sign in to ChatGPT in Chromium. No request was sent.",
  );
  await screenshots("banner-sign-in");
});

test("search finds the conversation by text of a message and opens it at the first message that holds the text", async () => {
  const phrase = words(
    shownText(shownPath.findLast((id) => words(shownText(id)))!),
  );
  const tokens = (value: string) =>
    value
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .join(" ");
  const matched = shownPath.find((id) =>
    ` ${tokens(shownText(id))} `.includes(` ${tokens(phrase)} `),
  )!;
  await click(base.openSearch);
  await click(base.searchInput);
  await command("Input.insertText", { text: phrase });
  await until("search result", `Boolean(${base.searchRow(chat.title)})`);
  await screenshot("search");
  assert.equal(
    await evaluate(
      `${text(base.searchRow(chat.title))}.toLowerCase().includes(${JSON.stringify(phrase.toLowerCase())})`,
    ),
    true,
    "The result row of the conversation does not show the text fragment that has the phrase.",
  );
  for (const control of [base.searchRow(chat.title), ...base.openResult])
    await click(control);
  await until(
    "conversation at the matched message",
    `location.search === ${JSON.stringify(`?message=${matched}`)} &&
    (box => box !== undefined && box.top < innerHeight && box.bottom > 0)(document.getElementById(${JSON.stringify(`message-${matched}`)})?.getBoundingClientRect())`,
  );
  await screenshots("search-opened");
});

test("the conversation shows its current branch with MathJax mathematics", async () => {
  await screenshot("conversation");
  await until(
    "first message",
    `(thread => { thread.scrollTo(0, 0); return thread.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(words(shownText(shownPath.find((id) => words(shownText(id)))!)))}); })(${base.thread})`,
  );
  for (const id of shownPath.filter((id) => words(shownText(id))))
    assert.equal(
      await evaluate(
        `${text(base.thread)}.includes(${JSON.stringify(words(shownText(id)))})`,
      ),
      true,
      `Message ${shownPath.indexOf(id) + 1} of the current branch is not shown.`,
    );
  assert.equal(
    await evaluate(
      `${base.thread}.querySelectorAll('mjx-container[display="true"]').length`,
    ),
    mathematics.display,
  );
  assert.equal(
    await evaluate(
      `${base.thread}.querySelectorAll('mjx-container:not([display])').length`,
    ),
    mathematics.inline,
  );
  assert.equal(
    await evaluate(
      `${base.thread}.querySelectorAll('mjx-container [data-mjx-error]').length`,
    ),
    0,
  );
  await evaluate(
    `${base.thread}.querySelector('mjx-container[display="true"]').scrollIntoView({ block: 'center' })`,
  );
  await pause(500);
  await screenshot("mathematics");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await pause(500);
  await screenshot("mathematics-narrow");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await pause(500);
});

test("See versions opens the other version of a message in the Versions dialog with no request and no change of the thread", async () => {
  const [shown, other] = [
    words(shownText(forkChild)),
    wordsNotIn(shownText(otherVersion), shownPath.map(shownText)),
  ];
  const before = requests.length;
  await click(
    `document.querySelector('[id="message-${forkChild}"] [aria-label="See versions"]')`,
  );
  await until(
    "versions dialog",
    `${text(base.versionContent)}.includes(${JSON.stringify(shown)})`,
  );
  assert.equal(await evaluate(base.versionLabel), "Current version");
  await click(
    versions.indexOf(otherVersion) < versions.indexOf(forkChild)
      ? base.previousVersion
      : base.nextVersion,
  );
  await until(
    "other version",
    `${text(base.versionContent)}.includes(${JSON.stringify(other)})`,
  );
  assert.equal(
    await evaluate(base.versionLabel),
    `Version ${versions.indexOf(otherVersion) + 1}`,
  );
  await screenshots("other-version");
  await click(base.currentVersion);
  await until(
    "current version again",
    `${base.versionLabel} === "Current version"`,
  );
  await click(base.closeVersions);
  await until(
    "versions dialog closed",
    `!document.querySelector('#cos-versions')`,
  );
  assert.equal(
    await evaluate(`${text(base.thread)}.includes(${JSON.stringify(shown)})`),
    true,
  );
  assert.equal(
    await evaluate(`${text(base.thread)}.includes(${JSON.stringify(other)})`),
    false,
  );
  assert.deepEqual(
    requests
      .slice(before)
      .map(({ method, url }) => `${method} ${url}`)
      .filter((line) => line.includes(`${origin}/api/`)),
    [],
  );
});

test("the settings view changes the theme and lists the archived chats", async () => {
  for (const control of [...base.openSettings, ...base.archived])
    await click(control);
  await until("archived list", `${base.archivedRows}.length > 0`);
  await screenshot("settings");
  assert.deepEqual(
    await evaluate(base.archivedRows),
    expected.archived.slice(0, 100),
  );
  assert.equal(
    await evaluate(`document.documentElement.classList.contains('dark')`),
    false,
  );
  for (const step of base.dark) {
    if (typeof step === "string") await click(step);
    else {
      await until(
        `control ${step.select.slice(0, 80)}`,
        `Boolean(${step.select})`,
      );
      await evaluate(
        `(select => { select.value = ${JSON.stringify(step.value)}; select.dispatchEvent(new Event('change', { bubbles: true })); })(${step.select})`,
      );
    }
  }
  await until(
    "dark theme",
    `document.documentElement.classList.contains('dark')`,
  );
  for (const control of base.ctrlEnter) await click(control);
  for (
    const deadline = Date.now() + 5000;
    viewPosts().length < 2 && Date.now() < deadline;
  )
    await pause(50);
  assert.deepEqual(viewPosts(), [{ theme: "dark" }, { ctrlEnterToSend: true }]);
  await screenshot("settings-dark");
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("Ctrl+Alt+U opens the empty Activity view, and Ctrl+Shift+L gives the reason in place of an archive", async () => {
  const before = requests.length;
  await chord("u", "KeyU", 85, 1 | 2);
  await until(
    "activity view",
    `${text(`document.querySelector('#cos-activity')`)}.includes('No chat is running, waits for input or is unread.')`,
  );
  await screenshots("activity");
  await chord("Escape", "Escape", 27, 0);
  await until(
    "activity view closed",
    `!document.querySelector('#cos-activity')`,
  );
  await chord("L", "KeyL", 76, 2 | 8);
  await until(
    "archive reason",
    `[...document.querySelectorAll('[data-sonner-toast]')].some(el => el.textContent.includes('Archive: Sign-in necessary'))`,
  );
  assert.deepEqual(
    requests
      .slice(before)
      .filter((request) => request.method === "POST")
      .map(({ url }) => url),
    [],
  );
});

let outage: [number, number] = [0, 0];
test("a lost event subscription shows Local connection lost until it connects again", async () => {
  outage = [requests.length, 0];
  relay.close();
  relay.closeAllConnections();
  await until(
    "lost banner",
    `${text(base.banner)}.includes('Local connection lost')`,
  );
  assert.equal(
    await evaluate(`${text(base.banner)}.trim()`),
    "Local connection lost The interface lost the service; it connects again; sends are disabled until then.",
  );
  assert.equal(
    await evaluate(
      `${text(base.sendReason)}.includes('Local connection lost')`,
    ),
    true,
  );
  await screenshots("banner-lost");
  relay.listen(port, "127.0.0.1");
  await once(relay, "listening");
  await until(
    "banner after the return",
    `${text(base.banner)}.includes('Sign-in necessary')`,
  );
  outage[1] = requests.length;
});

test("chat content with script, remote images, frames, fonts and media renders as text, and its sources and unknown content show", async () => {
  await openChat(fixture.untrusted, "Fixture answer end.");
  assert.equal(await evaluate(`window.__cosInjected === undefined`), true);
  assert.equal(
    await evaluate(
      `document.querySelectorAll('#messages-container script, #messages-container iframe, #messages-container video, #messages-container audio, #messages-container style, #messages-container img[src^="http"], #messages-container a[href^="javascript"]').length`,
    ),
    0,
  );
  assert.equal(
    await evaluate(
      `${text(base.thread)}.includes('<img src="https://example.invalid/pixel.png"')`,
    ),
    true,
    "the HTML of the chat shows as its text",
  );
  await click(
    `document.querySelector('#messages-container [aria-label="Toggle 2 sources"]')`,
  );
  await until(
    "source list",
    `Boolean(document.querySelector('[id$="-answer-1"][id^="source-"]'))`,
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('[id^="source-"][id*="-answer-"]')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`,
    ),
    ["1 Fixture source one", "2 Fixture source two"],
  );
  assert.equal(
    await evaluate(
      `document.querySelectorAll('#messages-container img:not([src^="/"]):not([src^="data:"])').length`,
    ),
    0,
    "the source list loads no favicon",
  );
  assert.equal(
    await evaluate(
      `${text(`document.querySelector('#cos-unknown-quote')`)}.trim()`,
    ),
    "Unknown content: tether_quote",
  );
  await click(
    `document.querySelector('#cos-unknown-quote button, #cos-unknown-quote [class*=cursor-pointer]')`,
  );
  await until(
    "unknown content opened",
    `${text(`document.querySelector('#cos-unknown-quote')`)}.includes('"domain": "example.invalid"')`,
  );
  await screenshots("untrusted-content");
});

test("a partly loaded chat shows its known messages and a line where content is missing", async () => {
  await openChat(fixture.partial, "Fixture reply after the missing part.");
  assert.equal(
    await evaluate(`${text(`document.querySelector('#cos-gap-kept')`)}.trim()`),
    "Messages before this point are not in the local copy. Refresh reads the whole chat from ChatGPT.",
  );
  await until(
    "freshness line",
    `[...document.querySelectorAll('[role=status]')].some(el => el.textContent.includes('Partly loaded'))`,
  );
  await screenshot("partly-loaded");
});

test("Settings has the groups of ui.md section 9 with read times, disabled reads, project Synchronize and the log of one operation", async () => {
  await until(
    "interface loaded",
    `Boolean(document.querySelector('#sidebar'))`,
  );
  await openChat(fixture.partial, "Fixture reply after the missing part.");
  const before = requests.length;
  if (await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`))
    await click(`document.querySelector('#sidebar-open-button')`);
  const dot = `[...document.querySelectorAll('#sidebar button')].find(el => el.disabled && el.textContent.trim() === 'Dot')`;
  await until(
    "Dot entry greyed out with its own label only",
    `Boolean(${dot})`,
  );
  assert.equal(
    await evaluate(
      `${text(`document.querySelector('#sidebar')`)}.includes('Not available yet')`,
    ),
    false,
    "no reason text shows in the sidebar",
  );
  await hover(dot);
  await until(
    "tooltip of the Dot entry",
    `[...document.querySelectorAll('[data-tippy-root]')].some(el => el.textContent.includes('Not available yet'))`,
  );
  await screenshot("unavailable-tooltip");
  for (const control of base.openSettings) await click(control);
  await until(
    "settings tabs",
    `document.querySelectorAll('#settings-tabs-container [role=tab]').length > 0`,
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('#settings-tabs-container [role=tab]')].map(el => el.textContent.trim())`,
    ),
    [
      "General",
      "Keyboard",
      "Data Controls",
      "Archived Chats",
      "Shared links",
      "Cache",
      "Synchronize",
      "Activity log",
    ],
  );
  await screenshot("settings-groups");
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('#tab-general label')].map(el => el.textContent.trim())`,
    ),
    ["Theme", "Enter Key Behavior"],
  );
  for (const [name, panel] of [
    ["Keyboard", "tab-shortcuts"],
    ["Data Controls", "tab-data-controls"],
    ["Cache", "tab-cos_cache"],
  ] as const) {
    await click(settingsTab(name));
    await until(`${name} group`, `document.querySelector('#${panel}')`);
  }
  await click(settingsTab("Shared links"));
  await until(
    "shared links group",
    `document.querySelector('#tab-cos_shared button')?.textContent.trim() === 'Manage'`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('#tab-cos_shared button').disabled && !${text(`document.querySelector('#tab-cos_shared')`)}.includes('Not available yet')`,
    ),
    true,
  );
  await hover(`document.querySelector('#tab-cos_shared button')`);
  await until(
    "tooltip of Manage",
    `[...document.querySelectorAll('[data-tippy-root]')].some(el => el.textContent.includes('Not available yet'))`,
  );
  await screenshot("settings-unavailable-tooltip");
  await click(settingsTab("Synchronize"));
  await until(
    "project choice",
    `document.querySelectorAll('#cos-sync-project option').length === ${expected.projects.length}`,
  );
  assert.equal(
    await evaluate(
      `[...document.querySelectorAll('#tab-cos_sync button')].every(el => el.disabled)`,
    ),
    true,
  );
  assert.equal(
    await evaluate(
      `${text(`document.querySelector('#tab-cos_sync')`)}.includes('Synchronize is disabled. Sign-in necessary: sign in to ChatGPT in Chromium.')`,
    ),
    true,
  );
  await screenshot("settings-synchronize");
  await click(settingsTab("Activity log"));
  await click(
    `document.querySelector('#tab-cos_log button[aria-label="Records of the operation ${fixture.operation}"]')`,
  );
  await until(
    "operation records",
    `${text(`document.querySelector('#cos-log-scope')`)}.trim() === ${JSON.stringify(`Records of the operation ${fixture.operation}`)}`,
  );
  await until(
    "both records",
    `${text(`document.querySelector('#tab-cos_log')`)}.includes('fixture: a record of the operation with no chat')`,
  );
  assert.equal(
    await evaluate(
      `${text(`document.querySelector('#tab-cos_log')`)}.includes('fixture: the request answered 200')`,
    ),
    true,
  );
  await screenshot("settings-operation-log");
  assert(
    requests
      .slice(before)
      .some(
        (request) =>
          request.url ===
          `${origin}/api/log?operation=${fixture.operation}&offset=0`,
      ),
  );
  assert.deepEqual(
    requests
      .slice(before)
      .filter((request) => request.method === "POST")
      .map(({ url }) => url),
    [],
  );
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("the foot of the rail has the Settings button only, and it opens the Settings dialog", async () => {
  await until(
    "interface loaded",
    `Boolean(document.querySelector('#sidebar'))`,
  );
  const rail = `[...document.querySelectorAll('#sidebar')].find(el => el.querySelector('#sidebar-open-button'))`;
  if (!(await evaluate(`Boolean(${rail})`)))
    await click(
      `[...document.querySelectorAll('button[aria-label="Close Sidebar"]')].find(el => el.getClientRects().length > 0)`,
    );
  await until("collapsed icon rail", `Boolean(${rail})`);
  const railFoot = `${rail}.lastElementChild`;
  assert.deepEqual(
    await evaluate(
      `[...${railFoot}.querySelectorAll('a, button, input, [role=button]')].filter(el => el.getClientRects().length > 0).map(el => el.getAttribute('aria-label') || el.textContent.trim())`,
    ),
    ["Settings"],
  );
  await screenshots("rail-foot");
  await click(`${railFoot}.querySelector('button[aria-label="Settings"]')`);
  await until(
    "Settings from the rail",
    `document.querySelector('#settings-tabs-container')`,
  );
  await screenshots("rail-settings");
  await click(base.closeSettings);
  await until("rail Settings closed", `!${base.closeSettings}`);
});

test("the composer and project dialog contain only the kept controls, and Screenshot attaches a real image", async () => {
  await until("composer inventory", `Boolean(${base.composer})`);
  const composerRow = `${base.send}.closest('.self-end').parentElement`;
  assert.deepEqual(
    await evaluate(
      `[...${composerRow}.querySelectorAll('button')].filter(el => el.getClientRects().length > 0).map(el => el.id || el.getAttribute('aria-label'))`,
    ),
    [
      "input-menu-button",
      "model-selector-model-button",
      "voice-input-button",
      "send-message-button",
    ],
  );
  await command("Page.setInterceptFileChooserDialog", { enabled: true });
  await click(`document.querySelector('#input-menu-button')`);
  const menuItems = `[...document.querySelectorAll('[role=menu] [role=menuitem], [role=menuitem]')].filter(el => el.getClientRects().length > 0).map(el => el.textContent.trim())`;
  await until("plus menu", `(${menuItems}).length > 0`);
  assert.deepEqual(await evaluate(menuItems), [
    "Upload Files",
    "Screenshot",
    "Tools",
  ]);
  const tools = `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Tools')`;
  assert.equal(
    await evaluate(
      `${tools}.disabled && ${tools}.getAttribute('aria-label') === 'Tools: ${later}'`,
    ),
    true,
  );
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Upload Files')`,
  );
  await until(
    "plus menu closed by Upload Files",
    `!document.querySelector('[role=menuitem]')`,
  );

  const uploaded: { name: string; type: string; bytes: Buffer }[] = [];
  fake.upload = async (name, type, bytes) => {
    uploaded.push({ name, type, bytes });
    return [
      200,
      {
        id: "file_screen_capture",
        libraryFileId: "lib-screen-capture",
        name,
        mime: type,
        size: bytes.length,
      },
    ];
  };
  await click(`document.querySelector('#input-menu-button')`);
  await click(
    `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === 'Screenshot')`,
  );
  await until(
    "completed screenshot chip",
    `document.querySelector('.cos-attachment-state')?.textContent.startsWith('Complete')`,
  );
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0]!.type, "image/png");
  assert.match(uploaded[0]!.name, /^screen-capture-\d+\.png$/);
  assert.equal(
    uploaded[0]!.bytes.subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
  );
  assert(uploaded[0]!.bytes.length > 100);
  await screenshots("screenshot-attachment");

  await click(`document.querySelector('#model-selector-model-button')`);
  await until(
    "power control open",
    `Boolean(document.querySelector('#cos-power-slider'))`,
  );
  await chord("Escape", "Escape", 27, 0);
  assert.equal(
    await evaluate(
      `document.querySelector('#voice-input-button').disabled && document.querySelector('#voice-input-button').getAttribute('aria-label') === 'Dictate: ${later}'`,
    ),
    true,
  );
  assert.equal(await evaluate(`${base.send}.disabled`), true);

  const project = withReplica((replica) => replica.projects()[0]!);
  await command("Page.navigate", { url: `${origin}/folders/${project.id}` });
  const projectActions = `document.querySelector('button[aria-label="Project actions"]')`;
  await until("project home", `Boolean(${projectActions})`);
  await click(projectActions);
  await click(
    `[...document.querySelectorAll('[role=menuitem], button')].find(el => el.textContent.trim() === 'Edit')`,
  );
  await until(
    "project dialog",
    `Boolean(document.querySelector('#folder-name'))`,
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('[aria-modal=true] form label')].map(el => el.textContent.trim()).filter(Boolean)`,
    ),
    ["Folder Name", "Description"],
  );
  assert.equal(
    await evaluate(
      `Boolean(document.querySelector('[aria-modal=true] [aria-label="Change folder icon"]'))`,
    ),
    true,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('#folder-background-image-label').textContent.trim()`,
    ),
    "Folder Background Image",
  );
  await click(
    `document.querySelector('[aria-modal=true] [aria-label="Change folder icon"]')`,
  );
  await until(
    "project icon picker",
    `document.querySelector('[aria-label="Search all emojis"]')`,
  );
  await chord("Escape", "Escape", 27, 0);
  await click(
    `document.querySelector('[aria-labelledby="folder-background-image-label folder-background-image-state"]')`,
  );
  await evaluate(`(() => {
    const input = document.querySelector('#folder-background-image-input');
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], 'project-background.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until(
    "project background attached",
    `document.querySelector('#folder-background-image-state').textContent.trim() === 'Reset'`,
  );
  await screenshots("project-dialog");
});

test("removed controls and request reads have no source references", () => {
  const searches = [
    [
      "cos_personalization|cos_account|Personalization.svelte|Settings/Audio.svelte",
      ["/home/dzack/gitclones/open-webui/src"],
    ],
    [
      "IntegrationsMenu|MachineMenu|AdvancedParams|chat-variables-button|model-valves-button",
      ["/home/dzack/gitclones/open-webui/src"],
    ],
    [
      "profiles/me/stats/streak|user_segments|pageConfigs/usage_limits|wham/accounts/check|memories\\?include_memory_entries=true|memories/about_you/summary/stream",
      [
        "/home/dzack/gitclones/open-webui/src",
        "/home/dzack/gitclones/chat-on-steroids/src/main",
      ],
    ],
  ] as const;
  for (const [pattern, paths] of searches) {
    const result = spawnSync("rg", ["-n", pattern, ...paths], {
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      1,
      `${pattern}: ${result.stdout}${result.stderr}`,
    );
    assert.equal(result.stderr, "");
  }
});

test("the page made requests to the private origin only and the service opened no network socket", () =>
  onlyPrivateOrigin([outage]));
after(() => {
  resetView();
  closePage();
});
