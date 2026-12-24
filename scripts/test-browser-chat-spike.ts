import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { indexHash } from "../src/main/browser-chat/replica.js";
import {
  base,
  hover,
  chatId,
  chord,
  click,
  closePage,
  command,
  env,
  evaluate,
  fake,
  later,
  library,
  messageOf,
  node,
  onlyPrivateOrigin,
  openChat,
  openPage,
  origin,
  pause,
  port,
  posted,
  relay,
  requests,
  resetView,
  setView,
  storedView,
  say,
  screenshot,
  screenshots,
  settingsTab,
  text,
  thread,
  toasts,
  typeAndSend,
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
const listed = (key: number, title: string): Entry => ({
  conversation_id: `c0de0000-0000-4000-8000-0000000${String(10_000 + key)}`,
  title,
  update_time: 1_700_000_000 + key,
  json_path: "",
});
const stored = {
  pinned: listed(1, "Fixture list: pinned chat"),
  archived: listed(2, "Fixture list: archived chat"),
  inProject: listed(3, "Fixture list: project chat"),
  recents: Array.from({ length: 100 }, (_, index) =>
    listed(100 + index, `Fixture list: recent chat ${index + 1}`),
  ),
  project: { id: "g-p-c0de0000000000000000000000000001", name: "Fixture list project" },
};
const libraryProjects = readdirSync(path.join(library, "projects")).map(
  (folder) => /^(.*)--(g-p-[A-Za-z0-9]+)$/.exec(folder)!,
);
const newestFirst = (list: Entry[]) =>
  list
    .sort((a, b) => b.update_time - a.update_time)
    .map((entry) => entry.title.replace(/\s+/g, " ").trim());
const expected = {
  pinned: [stored.pinned.title],
  archived: newestFirst([
    ...entries.filter((entry) => archived.has(entry.conversation_id)),
    stored.archived,
  ]),
  recents: newestFirst([
    ...entries.filter(
      (entry) =>
        !archived.has(entry.conversation_id) &&
        !entry.json_path.startsWith("projects/"),
    ),
    ...stored.recents,
  ]),
  projects: [
    ...libraryProjects.map(([, name]) => name!),
    stored.project.name,
  ].sort(),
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
const currentPath: string[] = [];
for (
  let id: string | null | undefined = body.current_node;
  id;
  id = body.mapping[id]!.parent
)
  currentPath.unshift(id);
const shownPath = currentPath.filter((id) => shownText(id));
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
  versions: "c0de0000-0000-4000-8000-00000000000d",
  operation: "c0de0000-0000-4000-8000-0000000000c0",
};
const versionTexts = [
  "Fixture question before its edit.",
  "Fixture question after its edit.",
] as const;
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
function listLibrary() {
  const root = path.join(path.resolve(env("COS_SPIKE_DATA")), "list-library");
  mkdirSync(path.join(root, "projects"), { recursive: true });
  const chats = [
    stored.pinned,
    stored.archived,
    stored.inProject,
    ...stored.recents,
  ].map(({ conversation_id, title, update_time }) => ({
    conversation_id,
    title,
    create_time: 1_000_000_000,
    update_time,
    is_archived: conversation_id === stored.archived.conversation_id,
    current_node: "ask",
    mapping: {
      ask: node(
        "ask",
        null,
        [],
        say("ask", "user", {
          content_type: "text",
          parts: ["Fixture message of a listed chat."],
        }),
      ),
    },
  }));
  for (const chat of chats)
    writeFileSync(
      path.join(root, `${chat.conversation_id}.json`),
      JSON.stringify(chat),
    );
  writeFileSync(
    path.join(root, "manifest.json"),
    JSON.stringify({
      entries: Object.fromEntries(
        chats.map(({ conversation_id, title, create_time, update_time }) => [
          conversation_id,
          {
            conversation_id,
            index_hash: indexHash(conversation_id, title, create_time, update_time),
            json_path: `${conversation_id}.json`,
          },
        ]),
      ),
    }),
  );
  return root;
}
function storeFixtures() {
  withReplica((replica) => {
    replica.importLibrary(listLibrary());
    replica.storeBody(
      {
        conversation_id: fixture.versions,
        title: "Fixture: versions of a question",
        create_time: 1_000_000_000,
        update_time: 1_000_000_000,
        current_node: "reply-2",
        mapping: {
          root: node("root", null, ["ask-1", "ask-2"], null),
          ...Object.fromEntries(
            versionTexts.flatMap((question, index) => {
              const [ask, reply] = [`ask-${index + 1}`, `reply-${index + 1}`];
              return [
                [
                  ask,
                  node(
                    ask,
                    "root",
                    [reply],
                    say(ask, "user", { content_type: "text", parts: [question] }),
                  ),
                ],
                [
                  reply,
                  node(
                    reply,
                    ask,
                    [],
                    say(reply, "assistant", {
                      content_type: "text",
                      parts: [`Fixture reply ${index + 1}.`],
                    }),
                  ),
                ],
              ];
            }),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.setProjects(
      new Map([
        ...libraryProjects.map(([, name, id]) => [id!, name!] as const),
        [stored.project.id, stored.project.name],
      ]),
    );
    replica.organize({
      kind: "chat.place",
      chats: [stored.inProject.conversation_id],
      project: stored.project.id,
      position: null,
    });
    replica.setMeta(
      "view",
      JSON.stringify({
        theme: "system",
        ctrlEnterToSend: false,
        power: null,
        unread: [],
        pins: [{ kind: "chat", id: stored.pinned.conversation_id, at: 1 }],
      }),
    );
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


const openSidebar = async () => {
  if (await evaluate(`Boolean(${base.prepare[0]})`)) await click(base.prepare[0]!);
  await until(
    "open sidebar",
    `(${base.openSearch}?.getBoundingClientRect().left ?? -1) >= 0 && !${base.prepare[0]}`,
  );
};

before(async () => {
  await openPage("", () => {
    resetView();
    storeFixtures();
  });
  await until("interface loaded", `Boolean(${base.composer})`);
});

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
  await openSidebar();
  await click(base.openSearch);
  await click(base.searchInput);
  await command("Input.insertText", { text: phrase });
  await until(
    "result row of the conversation with the text fragment that has the phrase",
    `Boolean(${base.searchRow(chat.title)}) && ${text(base.searchRow(chat.title))}.toLowerCase().includes(${JSON.stringify(phrase.toLowerCase())})`,
  );
  await screenshot("search");
  for (const control of [base.searchRow(chat.title), ...base.openResult])
    await click(control);
  await until(
    "conversation at the matched message",
    `location.search === ${JSON.stringify(`?message=${matched}`)} &&
    (box => box !== undefined && box.top < innerHeight && box.bottom > 0)(document.getElementById(${JSON.stringify(`message-${matched}`)})?.getBoundingClientRect())`,
  );
  await screenshots("search-opened");
});

const inConversation = async () => {
  const shown = words(shownText(shownPath.findLast((id) => words(shownText(id)))!));
  if (!(await evaluate(`Boolean(${thread(shown)})`))) await openChat(chatId, shown);
};

test("the conversation shows its current branch with MathJax mathematics", async () => {
  await inConversation();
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
  const [other, shown] = versionTexts;
  await openChat(fixture.versions, shown);
  const before = requests.length;
  await click(
    `document.querySelector('[id="message-ask-2"] [aria-label="See versions"]')`,
  );
  await until(
    "versions dialog",
    `${text(base.versionContent)}.includes(${JSON.stringify(shown)})`,
  );
  assert.equal(await evaluate(base.versionLabel), "Current version");
  await click(base.previousVersion);
  await until(
    "other version",
    `${text(base.versionContent)}.includes(${JSON.stringify(other)})`,
  );
  assert.equal(await evaluate(base.versionLabel), "Version 1");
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
  await openSidebar();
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
  for (const control of base.ctrlEnter) await click(control);
  for (
    const deadline = Date.now() + 5000;
    viewPosts().length < 3 && Date.now() < deadline;
  )
    await pause(50);
  assert.deepEqual(viewPosts().slice(2), [{ ctrlEnterToSend: false }]);
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("Ctrl+Alt+U opens the empty Activity view, and Ctrl+Shift+L gives the reason in place of an archive", async () => {
  await inConversation();
  await openSidebar();
  const before = requests.length;
  await chord("u", "KeyU", 85, 1 | 2);
  await until(
    "activity view",
    `${text(`document.querySelector('#cos-activity')`)}.includes('No chat is running, waits for input or is unread.')`,
  );
  await screenshots("activity", async () => {
    await chord("Escape", "Escape", 27, 0);
    await until(
      "activity view closed",
      `!document.querySelector('#cos-activity')`,
    );
  });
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
  await openSidebar();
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
    "shared links",
    `document.querySelector('#tab-cos_shared a')?.textContent.trim() === 'Fixture shared chat'`,
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('#tab-cos_shared button')].map(el => [el.getAttribute('aria-label') || el.textContent.trim(), el.disabled])`,
    ),
    ["Delete all shared links", "Delete shared link"].map((name) => [
      `${name}: ${later}`,
      true,
    ]),
  );
  await hover(`document.querySelector('#tab-cos_shared button')`);
  await until(
    "tooltip of Delete all shared links",
    `[...document.querySelectorAll('[data-tippy-root]')].some(el => el.textContent.includes('Not available yet'))`,
  );
  await screenshot("settings-shared-links");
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

const rail = `[...document.querySelectorAll('#sidebar')].find(el => el.querySelector('#sidebar-open-button'))`;
const showRail = async () => {
  if (!(await evaluate(`Boolean(${rail})`)))
    await click(
      `[...document.querySelectorAll('button[aria-label="Close Sidebar"]')].find(el => el.getClientRects().length > 0)`,
    );
  await until("collapsed icon rail", `Boolean(${rail})`);
};

test("the rail has the kept controls, its New Chat and Search open, and its other entries are not available yet", async () => {
  await openChat(fixture.partial, "Fixture reply after the missing part.");
  await showRail();
  assert.deepEqual(
    await evaluate(
      `[...${rail}.querySelectorAll('a, button, input, [role=button]')].filter(el => el.getClientRects().length > 0).map(el => [el.getAttribute('aria-label') || el.textContent.trim(), Boolean(el.disabled)])`,
    ),
    [
      ["Open Sidebar", false],
      ["New Chat", false],
      ["Search", false],
      ["Space", false],
      ["Scheduled", false],
      ["Plugins", false],
      ["Explore", false],
      [`Sites: ${later}`, true],
      ["Settings", false],
    ],
  );
  await click(`${rail}.querySelector('[aria-label="Search"]')`);
  await until("Search from the rail", `Boolean(${base.searchInput})`);
  await chord("Escape", "Escape", 27, 0);
  await until("Search closed", `!${base.searchInput}`);
  await click(`${rail}.querySelector('[aria-label="New Chat"]')`);
  await until(
    "New Chat from the rail",
    `location.pathname === '/' && Boolean(${base.composer}) && !${thread("Fixture reply after the missing part.")}`,
  );
  await screenshot("rail-new-chat");
});

test("the foot of the rail has the Settings button only, and it opens the Settings dialog", async () => {
  await showRail();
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

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const uploaded: { name: string; type: string; bytes: Buffer }[] = [];
const attachment = (name: string, type: string, size: number) => ({
  id: `file_${name.split(".")[0]}`,
  libraryFileId: `lib-${name}`,
  name,
  mime: type,
  size,
});
const chips = `[...document.querySelectorAll('.cos-attachment')].map(el => [el.firstElementChild.textContent, el.querySelector('.cos-attachment-state').textContent.split(' ')[0]])`;
const complete = (names: string[]) =>
  `JSON.stringify(${chips}) === ${JSON.stringify(JSON.stringify(names.map((name) => [name, "Complete"])))}`;
const menuItem = (name: string) =>
  `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === ${JSON.stringify(name)})`;
const transferOf = (name: string) =>
  `(transfer => { transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png.toString("base64"))}), c => c.charCodeAt(0))], ${JSON.stringify(name)}, { type: 'image/png' })); return transfer; })(new DataTransfer())`;
const uploadFile = (name: string) =>
  evaluate(`(() => {
    const input = document.querySelector('input[type=file][multiple]');
    input.files = ${transferOf(name)}.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
async function openNewChat(signedIn: boolean) {
  fake.signedIn = signedIn;
  uploaded.splice(0);
  posted.splice(0);
  fake.upload = async (name, type, bytes) => {
    uploaded.push({ name, type, bytes });
    return [200, attachment(name, type, bytes.length)];
  };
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
  fake.operation = (action) => {
    assert.equal(action.kind, "leave");
    return { operation: action.operation, state: "confirmed", reason: null };
  };
  await until("interface loaded", `Boolean(${base.composer})`);
  setView({ chat: null });
  await command("Page.navigate", { url: origin });
  await until(
    "new chat",
    `location.pathname === '/' && document.readyState === 'complete' && Boolean(${base.composer}) && Boolean(document.querySelector('#temporary-chat-button'))`,
  );
}
async function sentAttachments(words: string) {
  await typeAndSend(words);
  await until("sent", "!document.querySelector('.cos-attachment')");
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.text, words);
  return posted[0]!;
}

test("a page with an empty browser storage opens the last chat with the saved sidebar and list order", async () => {
  await openChat(fixture.partial, "Fixture reply after the missing part.");
  await openSidebar();
  const reload = async (path: string) => {
    await evaluate("localStorage.clear()");
    const load = await evaluate("performance.timeOrigin");
    await command("Page.navigate", { url: `${origin}${path}` });
    await until(
      "page loaded again",
      `performance.timeOrigin !== ${load} && Boolean(${base.composer})`,
    );
  };
  await reload("/");
  await until(
    "last chat with the open sidebar",
    `location.pathname === '/c/${fixture.partial}' && !${base.prepare[0]} && Boolean(${base.openSearch})`,
  );
  await showRail();
  for (
    const deadline = Date.now() + 5000;
    storedView().sidebar && Date.now() < deadline;
  )
    await pause(50);
  assert.equal(storedView().sidebar, false);
  assert.equal(storedView().chat, fixture.partial);
  setView({ organisation: "list" });
  const listed = requests.length;
  await reload("/");
  await until(
    "last chat with the collapsed sidebar",
    `location.pathname === '/c/${fixture.partial}' && Boolean(${rail})`,
  );
  assert(
    requests
      .slice(listed)
      .some(
        ({ url }) =>
          url.includes("/api/list?pinned=false") &&
          !url.includes("project=none"),
      ),
    "The list in one order did not load.",
  );
  await openSidebar();
  await click(
    `[...document.querySelectorAll('#sidebar-new-chat-button')].find(el => el.getClientRects().length > 0)`,
  );
  await until("new chat", "location.pathname === '/'");
  await reload("/");
  await pause(500);
  assert.equal(await evaluate("location.pathname"), "/");
  setView({ organisation: "project" });
});

test("the composer bar and its + menu contain only the kept controls", async () => {
  await until(
    "composer inventory",
    `[${base.send}, document.querySelector('#model-selector-model-button')].every(el => el?.getClientRects().length > 0)`,
  );
  const composerRow = `${base.send}.closest('.self-end').parentElement`;
  assert.deepEqual(
    await evaluate(
      `[...${composerRow}.querySelectorAll('a, button, input, [role=button]')].filter(el => el.getClientRects().length > 0).map(el => el.id || el.getAttribute('aria-label'))`,
    ),
    [
      "input-menu-button",
      "model-selector-model-button",
      "voice-input-button",
      "send-message-button",
    ],
  );
  await click("document.querySelector('#input-menu-button')");
  const menuItems =
    "[...document.querySelectorAll('[role=menuitem]')].filter(el => el.getClientRects().length > 0).map(el => el.textContent.trim())";
  await until("plus menu", `(${menuItems}).length > 0`);
  assert.deepEqual(await evaluate(menuItems), [
    "Upload Files",
    "Screenshot",
    "Tools",
  ]);
  await screenshot("plus-menu");
  assert.equal(
    await evaluate(
      `${menuItem("Tools")}.disabled && ${menuItem("Tools")}.getAttribute('aria-label') === 'Tools: ${later}'`,
    ),
    true,
  );
  await command("Page.setInterceptFileChooserDialog", { enabled: true });
  await click(menuItem("Upload Files"));
  await until(
    "plus menu closed by Upload Files",
    "!document.querySelector('[role=menuitem]')",
  );
  await click("document.querySelector('#model-selector-model-button')");
  await until(
    "power control open",
    "Boolean(document.querySelector('#cos-power-slider'))",
  );
  await chord("Escape", "Escape", 27, 0);
  assert.equal(
    await evaluate(
      `document.querySelector('#voice-input-button').disabled && document.querySelector('#voice-input-button').getAttribute('aria-label') === 'Dictate: ${later}'`,
    ),
    true,
  );
  assert.equal(await evaluate(`${base.send}.disabled`), true);
});

test("Screenshot attaches each capture as a PNG and keeps the text of the composer", async () => {
  await openNewChat(false);
  await click(base.composer);
  await command("Input.insertText", { text: "Fixture text beside a capture." });
  for (const count of [1, 2]) {
    await click("document.querySelector('#input-menu-button')");
    await click(menuItem("Screenshot"));
    await until(
      `${count} completed screenshot chips`,
      `(all => all.length === ${count} && all.every(([name, state]) => /^screen-capture-\\d+\\.png$/.test(name) && state === 'Complete'))(${chips})`,
    );
  }
  assert.equal(uploaded.length, 2);
  for (const { name, type, bytes } of uploaded) {
    assert.match(name, /^screen-capture-\d+\.png$/);
    assert.equal(type, "image/png");
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert(bytes.length > 100);
  }
  assert.equal(
    await evaluate(`${base.composerText}.trim()`),
    "Fixture text beside a capture.",
  );
  await screenshots("screenshot-attachment");
  for (const { name } of uploaded)
    await click(`document.querySelector('[aria-label="Remove ${name}"]')`);
  await click(base.composer);
  await chord("a", "KeyA", 65, 2);
  await chord("Backspace", "Backspace", 8, 0);
  await until(
    "empty draft of the new chat",
    "(draft => draft.prompt.trim() === '' && draft.files.length === 0)(JSON.parse(sessionStorage.getItem('chat-input')))",
  );
  assert.deepEqual(await evaluate(chips), []);
  assert.equal(
    (await fetch(origin)).headers.get("content-security-policy"),
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
});

test("a capture that the browser refuses changes nothing", async () => {
  const refuse = (_: unknown, res: ServerResponse) =>
    res.setHeader("Permissions-Policy", "display-capture=()");
  relay.prependListener("request", refuse);
  await openNewChat(false);
  relay.removeListener("request", refuse);
  assert.equal(
    await evaluate(
      "navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => null, error => error.name)",
    ),
    "NotAllowedError",
  );
  await click("document.querySelector('#input-menu-button')");
  await click(menuItem("Screenshot"));
  await until(
    "plus menu closed by Screenshot",
    "!document.querySelector('[role=menuitem]')",
  );
  await pause(500);
  assert.equal(await evaluate(toasts), "");
  assert.deepEqual(await evaluate(chips), []);
  assert.equal(uploaded.length, 0);
});

test("a PNG from Upload Files, paste and drop in a regular chat uploads with its bytes, and the send carries it", async () => {
  await openNewChat(true);
  await uploadFile("chosen.png");
  await until("chosen file complete", complete(["chosen.png"]));
  await evaluate(
    `${base.composer}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: ${transferOf("pasted.png")} }))`,
  );
  await until("pasted file complete", complete(["chosen.png", "pasted.png"]));
  await evaluate(
    `${base.composer}.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: ${transferOf("dropped.png")} }))`,
  );
  const names = ["chosen.png", "pasted.png", "dropped.png"];
  await until("dropped file complete", complete(names));
  await screenshots("png-attachments");
  assert.deepEqual(
    uploaded,
    names.map((name) => ({ name, type: "image/png", bytes: png })),
  );
  const sent = await sentAttachments("Fixture question with pictures.");
  assert.deepEqual(
    sent.attachments,
    names.map((name) => attachment(name, "image/png", png.length)),
  );
});

test("a PNG from Upload Files in a temporary chat uploads with its bytes, and the send carries it", async () => {
  await openNewChat(true);
  const control = "document.querySelector('#temporary-chat-button')";
  await click(control);
  await until(
    "temporary chat selected",
    `${control}?.getAttribute('aria-pressed') === 'true'`,
  );
  await uploadFile("private.png");
  await until("private file complete", complete(["private.png"]));
  await screenshots("png-temporary");
  assert.deepEqual(uploaded, [
    { name: "private.png", type: "image/png", bytes: png },
  ]);
  const sent = await sentAttachments("Fixture temporary question.");
  assert.equal(sent.temporary, "personalized");
  assert.deepEqual(sent.attachments, [
    attachment("private.png", "image/png", png.length),
  ]);
});

test("the project dialog has the name only; Save stores it, and Close and an empty name store nothing", async () => {
  fake.signedIn = false;
  fake.send = null;
  fake.operation = null;
  const project = withReplica((replica) => {
    const name = "Fixture project of the dialog";
    replica.organize({ kind: "project.new", name, parent: null });
    return replica.projects().find((item) => item.name === name)!;
  });
  const storedName = () =>
    withReplica(
      (replica) =>
        replica.projects().find((item) => item.id === project.id)!.name,
    );
  const dialog = "document.querySelector('[aria-modal=true]')";
  const nameInput = "document.querySelector('#folder-name')";
  const openDialog = async () => {
    await click(
      "[...document.querySelectorAll('button[aria-label=\"Project actions\"]')].find(el => !el.closest('#sidebar, [inert]'))",
    );
    await click(
      "[...document.querySelectorAll('[role=menuitem], button')].find(el => el.textContent.trim() === 'Edit')",
    );
    await until("project dialog", `Boolean(${nameInput}?.value)`);
  };
  const closed = () => until("project dialog closed", `!${dialog}`);
  const typeName = async (name: string) => {
    await click(nameInput);
    await chord("a", "KeyA", 65, 2);
    await chord("Backspace", "Backspace", 8, 0);
    if (name) await command("Input.insertText", { text: name });
  };
  const control = (name: string) =>
    `[...${dialog}.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') || el.textContent.trim()) === ${JSON.stringify(name)})`;

  await until("interface loaded", `Boolean(${base.composer})`);
  await command("Page.navigate", { url: `${origin}/folders/${project.id}` });
  await showRail();
  await openDialog();
  await screenshots("project-dialog");
  assert.deepEqual(
    await evaluate(
      `[...${dialog}.querySelectorAll('a, button, input, textarea, select, [role=button], [contenteditable]')].map(el => el.getAttribute('aria-label') || el.labels?.[0]?.textContent.trim() || el.textContent.trim() || el.id)`,
    ),
    ["Close", "Folder Name", "Save"],
  );
  assert.equal(
    await evaluate(`${dialog}.innerText.replace(/\\s+/g, ' ').trim()`),
    "Edit Folder Folder Name Save",
  );

  await typeName("Fixture name not saved");
  await click(control("Close"));
  await closed();
  assert.equal(storedName(), project.name);

  await openDialog();
  await typeName("");
  await click(control("Save"));
  await until(
    "message for the empty name",
    `${toasts}.includes('Folder name cannot be empty.')`,
  );
  await closed();
  assert.equal(storedName(), project.name);

  await openDialog();
  await typeName("Fixture project name");
  await click(control("Save"));
  await closed();
  await openSidebar();
  await until("sidebar projects", `Boolean(${base.prepare[1]})`);
  if (!(await evaluate(`Boolean(document.querySelector('#folder-${project.id}-button'))`)))
    await click(base.prepare[1]!);
  await until(
    "new name in the sidebar",
    `document.querySelector('#folder-${project.id}-button')?.textContent.trim() === 'Fixture project name'`,
  );
  assert.equal(storedName(), "Fixture project name");
  await openDialog();
  assert.equal(await evaluate(`${nameInput}.value`), "Fixture project name");
  await click(control("Close"));
  await closed();
  await screenshots("project-renamed");
  withReplica((replica) =>
    replica.organize({ kind: "project.delete", id: project.id }),
  );
});

test("removed controls and request reads have no source references", () => {
  const page = path.resolve(env("COS_SPIKE_INTERFACE"), "../src");
  const searches = [
    [
      "cos_personalization|cos_account|Personalization.svelte|Settings/Audio.svelte",
      [page],
    ],
    [
      "IntegrationsMenu|MachineMenu|AdvancedParams|chat-variables-button|model-valves-button",
      [page],
    ],
    [
      "profiles/me/stats/streak|user_segments|pageConfigs/usage_limits|wham/accounts/check|memories\\?include_memory_entries|memories/about_you/summary/stream",
      [
        page,
        "src/main",
        "service/src",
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
