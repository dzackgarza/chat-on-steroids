import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import {
  chord,
  click,
  closePage,
  command,
  evaluate,
  onlyPrivateOrigin,
  openPage,
  origin,
  pause,
  requests,
  resetView,
  setView,
  screenshots,
  say,
  node,
  text,
  until,
  withReplica,
} from "./browser-chat-spike-page.js";

const chats = {
  reply: "c0de0000-0000-4000-8000-0000000000f1",
  user: "c0de0000-0000-4000-8000-0000000000f2",
  other: "c0de0000-0000-4000-8000-0000000000f3",
};
const titles = {
  reply: "Fixture organize atlas",
  user: "Fixture organize birch",
  other: "Fixture organize cedar",
};
const parentName = "Fixture organize parent";
const childName = "Fixture organize child";

const button = (label: string) =>
  `[...document.querySelectorAll('main button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const folderButton = (label: string) =>
  `[...document.querySelectorAll('main aside button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const rows = `[...document.querySelectorAll('tbody tr')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`;
const projects = `[...document.querySelectorAll('#sidebar-folders-content [id^="folder-"][id$="-button"]:not([id$="-expand-button"])')].map(el => el.textContent.trim())`;
const rowFor = (title: string) =>
  `[...document.querySelectorAll('tbody tr')].find(el => el.textContent.includes(${JSON.stringify(title)}))`;
const setInput = (value: string) =>
  `(() => { const el = document.querySelector('input[aria-label="Search chats"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const setSelect = (label: string, value: string) =>
  `(() => { const el = document.querySelector('select[aria-label=${JSON.stringify(label)}]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`;

function storeFixtures() {
  withReplica((replica) => {
    for (const project of replica.projects()) {
      if (project.name.startsWith("Fixture organize "))
        replica.organize({ kind: "project.delete", id: project.id });
    }
    const now = Math.floor(Date.now() / 1000);
    replica.storeBody(
      {
        conversation_id: chats.reply,
        title: titles.reply,
        create_time: now - 300,
        update_time: now,
        current_node: "a-reply",
        mapping: {
          root: node("root", null, ["a-ask"], null),
          "a-ask": node(
            "a-ask",
            "root",
            ["a-reply"],
            say("a-ask", "user", {
              content_type: "text",
              parts: ["Fixture question alpha."],
            }),
          ),
          "a-reply": node(
            "a-reply",
            "a-ask",
            [],
            say("a-reply", "assistant", {
              content_type: "text",
              parts: ["The quasar token belongs only to this reply."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.storeBody(
      {
        conversation_id: chats.user,
        title: titles.user,
        create_time: now - 400,
        update_time: now - 1,
        current_node: "b-reply",
        mapping: {
          root: node("root", null, ["b-ask"], null),
          "b-ask": node(
            "b-ask",
            "root",
            ["b-reply"],
            say("b-ask", "user", {
              content_type: "text",
              parts: ["The walnut token belongs only to this message."],
            }),
          ),
          "b-reply": node(
            "b-reply",
            "b-ask",
            [],
            say("b-reply", "assistant", {
              content_type: "text",
              parts: ["Fixture answer beta."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.storeBody(
      {
        conversation_id: chats.other,
        title: titles.other,
        create_time: now - 500,
        update_time: now - 2,
        current_node: "c-reply",
        mapping: {
          root: node("root", null, ["c-ask"], null),
          "c-ask": node(
            "c-ask",
            "root",
            ["c-reply"],
            say("c-ask", "user", {
              content_type: "text",
              parts: ["Fixture question gamma."],
            }),
          ),
          "c-reply": node(
            "c-reply",
            "c-ask",
            [],
            say("c-reply", "assistant", {
              content_type: "text",
              parts: ["Fixture answer gamma."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    );
    replica.organize({
      kind: "chat.place",
      chats: Object.values(chats),
      project: null,
      position: null,
    });
  });
}

async function showSidebar() {
  if (await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`)) {
    await click(`document.querySelector('#sidebar-open-button')`);
    await until("sidebar open", `Boolean(document.querySelector('[data-state="true"]'))`);
  }
}

async function hideSidebar() {
  if (
    !(await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`))
  ) {
    await evaluate(
      `[...document.querySelectorAll('button[aria-label="Close Sidebar"]')].find(el => el.getClientRects().length)?.click()`,
    );
    await until("sidebar closed", `Boolean(document.querySelector('#sidebar-open-button'))`);
  }
}

async function openOrganize() {
  await waitFor("answers to the requests of the page", () =>
    requests.every((request) => request.status !== null || request.error !== null),
  );
  await command("Page.navigate", {
    url: `${origin}/c/${chats.reply}?fresh=${Date.now()}`,
  });
  await until(
    "chat before Organize",
    `location.pathname === '/c/${chats.reply}' && Boolean(document.querySelector('#messages-container'))`,
  );
  await showSidebar();
  await click(
    `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Organize')`,
  );
  await until("Organize view", `${text("document.querySelector('main h1')")} === 'Organize'`);
  await until("Organize rows", `${rows}.length >= 3`);
  await hideSidebar();
}

async function waitFor(label: string, check: () => boolean) {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await pause(200))
    if (check()) return;
  assert.fail(`${label}: not reached in 20 seconds.`);
}

before(async () => {
  resetView();
  await openPage("organize-", storeFixtures);
  await until(
    "initial page",
    "location.pathname === '/' && document.readyState === 'complete' && Boolean(document.querySelector('#chat-input'))",
  );
});

beforeEach(async () => {
  resetView();
  setView({ chat: null });
});

test("making, dragging and moving projects in Organize updates the sidebar tree and places with no backend request", async () => {
  await openOrganize();
  await evaluate(`window.prompt = () => ${JSON.stringify(parentName)}`);
  await click(button("New project"));
  await until(
    "parent project in the tree",
    `${folderButton(parentName)}?.textContent.trim() === ${JSON.stringify(parentName)}`,
  );
  await click(folderButton(parentName));
  await evaluate(`window.prompt = () => ${JSON.stringify(childName)}`);
  await click(button("New sub-project"));
  await until(
    "child project in the tree",
    `${folderButton(childName)}?.textContent.trim() === ${JSON.stringify(childName)}`,
  );
  await click(button("All chats"));
  await until("rows after the project tree", `${rows}.length >= 3`);
  const parentId = withReplica(
    (replica) => replica.projects().find((item) => item.name === parentName)!.id,
  );
  const childId = withReplica(
    (replica) => replica.projects().find((item) => item.name === childName)!.id,
  );
  assert.equal(
    withReplica((replica) => replica.projects().find((item) => item.id === childId)?.parent),
    parentId,
  );

  await click(rowFor(titles.reply));
  await evaluate(
    `(() => { const el = ${rowFor(titles.user)}; el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); })()`,
  );
  assert.equal(
    await evaluate(`document.querySelectorAll('tbody tr[aria-selected=true]').length`),
    2,
  );
  await evaluate(
    `(() => {
      const transfer = new DataTransfer();
      const source = ${rowFor(titles.reply)};
      const target = ${folderButton(childName)};
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientY: target.getBoundingClientRect().y + target.getBoundingClientRect().height / 2, dataTransfer: transfer }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, clientY: target.getBoundingClientRect().y + target.getBoundingClientRect().height / 2, dataTransfer: transfer }));
    })()`,
  );
  await until(
    "both chats placed in the Organize table",
    `${rows}.filter(text => text.includes(${JSON.stringify(childName)})).length === 2`,
  );
  assert.ok(
    withReplica((replica) =>
      [chats.reply, chats.user].every((id) => replica.place(id)?.project === childId),
    ),
  );
  const organizeRequests = requests.length;
  await evaluate(
    `(() => {
      const transfer = new DataTransfer();
      const source = ${folderButton(childName)};
      const target = ${button("All chats")};
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
    })()`,
  );
  await waitFor("child project moved request", () =>
    requests
      .slice(organizeRequests)
      .some((request) => request.url.endsWith("/api/organize") && request.status === 200),
  );
  await pause(500);
  assert.equal(
    withReplica((replica) => replica.projects().find((item) => item.id === childId)?.parent),
    null,
  );
  await screenshots("organize-tree");
  await click(button("Close"));
  await until(
    "chat after the Organize view",
    `location.pathname === '/c/${chats.reply}' && Boolean(document.querySelector('#chat-input'))`,
  );
  await showSidebar();
  if (!(await evaluate(`Boolean(document.querySelector('#sidebar-folders-content'))`)))
    await click(`document.querySelector('#sidebar-folders-button')`);
  await until(
    "folders in the sidebar",
    `Boolean(document.querySelector('#sidebar-folders-content'))`,
  );
  await until(
    "sidebar after the Organize view",
    `${projects}.includes(${JSON.stringify(parentName)}) && ${projects}.includes(${JSON.stringify(childName)})`,
  );
  await click(`document.querySelector('#folder-${childId}-expand-button')`);
  await until(
    "chats in the sidebar child project",
    `[...document.querySelectorAll('#sidebar-folders-content a[href^="/c/"]')].some(el => el.getAttribute('aria-label').includes(${JSON.stringify(titles.reply)})) && [...document.querySelectorAll('#sidebar-folders-content a[href^="/c/"]')].some(el => el.getAttribute('aria-label').includes(${JSON.stringify(titles.user)}))`,
  );
  await pause(300);
  await screenshots("organize-sidebar");
  const folderRequests = requests.length;
  await command("Page.navigate", { url: `${origin}/folders/${childId}` });
  await until(
    "project view with its chats",
    `location.pathname === '/folders/${childId}' && [${JSON.stringify(childName)}, ${JSON.stringify(titles.reply)}, ${JSON.stringify(titles.user)}].every(name => document.querySelector('main').textContent.includes(name))`,
  );
  await waitFor("answers of the project view", () =>
    requests.slice(folderRequests).every((request) => request.status !== null),
  );
  await pause(500);
  await screenshots("organize-project");
  assert.deepEqual(
    requests
      .slice(folderRequests)
      .filter((request) => request.status !== 200)
      .map((request) => `${request.method} ${new URL(request.url).pathname} ${request.status}`),
    [],
  );
  assert.doesNotMatch(
    String(await evaluate("document.body.innerText")),
    /TypeError|request failed|Could not load/,
  );
});

test("Titles finds a chat by its title with one letter left out", async () => {
  await openOrganize();
  await evaluate(setSelect("Search scope", "title"));
  await evaluate(setInput("Fixture orgnize atlas"));
  await until(
    "fuzzy title result",
    `${rows}.some(text => text.includes(${JSON.stringify(titles.reply)}))`,
  );
  assert.equal(
    await evaluate(`${rows}.some(text => text.includes('Trace Cas DSL History'))`),
    false,
  );
  assert.equal(
    await evaluate(`${rows}[0]?.includes(${JSON.stringify(titles.reply)})`),
    true,
  );
  await screenshots("organize-title-search");
});

test("content search finds a reply and a user message by scope, including one changed letter", async () => {
  await openOrganize();
  const search = async (scope: string, query: string, expected: string[], absent: string[]) => {
    await evaluate(setSelect("Search scope", scope));
    const before = requests.length;
    await evaluate(setInput(query));
    const url = `/api/organize/search?scope=${scope}&q=${encodeURIComponent(query)}`;
    await waitFor(`${scope} ${query} request`, () =>
      requests.slice(before).some((request) => request.url.endsWith(url) && request.status === 200),
    );
    await pause(300);
    const shown = (await evaluate(rows)) as string[];
    for (const title of expected)
      assert.ok(shown.some((text) => text.includes(title)), `${scope} ${query} shows ${title}`);
    for (const title of absent)
      assert.ok(!shown.some((text) => text.includes(title)), `${scope} ${query} hides ${title}`);
    return shown;
  };
  const reply = await search("assistant", "quasor", [titles.reply], [titles.user]);
  assert.ok(reply.some((text) => text.includes("quasar")));
  await search("user", "quasor", [], [titles.reply, titles.user]);
  const user = await search("user", "walnut", [titles.user], [titles.reply]);
  assert.ok(user.some((text) => text.includes("walnut")));
  await search("assistant", "walnxt", [], [titles.reply, titles.user]);
  await search("both", "quasor", [titles.reply], [titles.user]);
  const both = await search("both", "walnxt", [titles.user], [titles.reply]);
  assert.ok(both.some((text) => text.includes("walnut")));
  await screenshots("organize-content-search");
});

test("Organize, its searches and its changes work with the account disconnected and make no backend request", async () => {
  await openOrganize();
  const account = (await evaluate(
    `(async () => (await (await fetch('/api/account', { headers: { 'x-cos-chat': document.querySelector('meta[name=cos-chat-nonce]').content } })).json()).upstream)()`,
  )) as { session?: string; connection?: string };
  assert.notEqual(account.session, "signed in");
  await evaluate(`window.prompt = () => 'Fixture organize offline'`);
  await click(button("New project"));
  await until(
    "offline project in the tree",
    `${folderButton("Fixture organize offline")}?.textContent.trim() === 'Fixture organize offline'`,
  );
  for (const title of [titles.reply, titles.user])
    assert.ok(
      ((await evaluate(rows)) as string[]).some((text) => text.includes(title)),
      `title search shows ${title}`,
    );
  await evaluate(setSelect("Search scope", "title"));
  await evaluate(setInput("Fixture orgnize birch"));
  await until(
    "offline title search",
    `${rows}.some(text => text.includes(${JSON.stringify(titles.user)}))`,
  );
  const before = requests.length;
  await evaluate(setSelect("Search scope", "assistant"));
  await evaluate(setInput("quasar"));
  await waitFor("offline content search request", () =>
    requests.slice(before).some((request) => request.url.endsWith("/api/organize/search?scope=assistant&q=quasar") && request.status === 200),
  );
  await pause(300);
  assert.ok(
    ((await evaluate(rows)) as string[]).some((text) => text.includes(titles.reply)),
  );
  await screenshots("organize-offline");
});

test("the rows of Pinned, Recents, an open project, Activity, the search results and Organize have the chat icon", async () => {
  const iconProject = "Fixture organize icons";
  const icon = 'svg path[d^="M8.625 12a.375"]';
  const at = Date.now();
  const projectId = withReplica((replica) => {
    replica.organize({ kind: "project.new", name: iconProject, parent: null });
    const { id } = replica.projects().find((item) => item.name === iconProject)!;
    replica.organize({ kind: "chat.place", chats: [chats.user], project: id, position: null });
    replica.organize({ kind: "chat.place", chats: [chats.reply, chats.other], project: null, position: null });
    return id;
  });
  setView({
    unread: [{ id: chats.other, at }],
    pins: [{ kind: "chat", id: chats.reply, at }],
  });
  await openOrganize();
  assert.equal(await evaluate(`Boolean(${rowFor(titles.other)}.querySelector('${icon}'))`), true);
  await screenshots("icons-organize");
  await click(button("Close"));
  await until("chat after Organize", `Boolean(document.querySelector('#chat-input'))`);
  await showSidebar();
  if (!(await evaluate(`Boolean(document.querySelector('#sidebar-folders-content'))`)))
    await click(`document.querySelector('#sidebar-folders-button')`);
  const folder = `document.querySelector('#folder-${projectId}-button')`;
  await until("project in the sidebar", `Boolean(${folder})`);
  const chatRow = (scope: string, id: string) =>
    `document.querySelector('${scope} a[href="/c/${id}"]')`;
  const places = {
    pinned: chatRow("#sidebar-pinned-content", chats.reply),
    recents: chatRow("#sidebar-chats-content", chats.other),
    project: chatRow("#sidebar-folders-content", chats.user),
  };
  for (const [name, row] of Object.entries(places)) {
    if (name === "project")
      await click(`document.querySelector('#folder-${projectId}-expand-button')`);
    await until(`icon of the ${name} row`, `Boolean(${row}?.querySelector('${icon}'))`);
  }
  await evaluate("document.activeElement?.blur()");
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 450 });
  const place = (row: string, svg: string) =>
    `(() => { const row = ${row}; const icon = ${svg}.getBoundingClientRect(); const box = row.getBoundingClientRect(); return [icon.width, icon.height, icon.x - box.x]; })()`;
  const expected = await evaluate(place(folder, `row.querySelector('button svg')`));
  for (const row of Object.values(places))
    assert.deepEqual(
      await evaluate(
        place(`${row}.closest('#sidebar-chat-item')`, `row.querySelector('${icon}').closest('svg')`),
      ),
      expected,
    );
  await screenshots("icons-sidebar");

  await click(`document.querySelector('#sidebar-activity-button')`);
  await until(
    "icon of the Activity row",
    `Boolean(document.querySelector('#cos-activity-${chats.other}')?.querySelector('${icon}'))`,
  );
  await screenshots("icons-activity", async () => {
    await click(`document.querySelector('#cos-activity [aria-label="Close"]')`);
    await until("Activity closed", `!document.querySelector('#cos-activity')`);
  });

  await click(`document.querySelector('#sidebar-search-button')`);
  await click(`document.querySelector('[aria-label="Search your workspace"]')`);
  await command("Input.insertText", { text: titles.user });
  const result = `[...document.querySelectorAll('#workspace-search-results [role=option]')].find(el => el.textContent.includes(${JSON.stringify(titles.user)}))`;
  await until("icon of the search result", `Boolean(${result}?.querySelector('${icon}'))`);
  await screenshots("icons-search", async () => {
    await chord("Escape", "Escape", 27, 0);
    await until("search closed", `!document.querySelector('#workspace-search-results')`);
  });

  await command("Page.navigate", { url: `${origin}/folders/${projectId}` });
  await until(
    "icon of the row on the project page",
    `Boolean(document.querySelector('main a[href="/c/${chats.user}"]')?.parentElement.querySelector('${icon}'))`,
  );
  await pause(500);
  await screenshots("icons-project");
});

test("Ctrl+Shift+Up and Ctrl+Shift+Down go to the start and the end of a chat in a project tab", async () => {
  const project = "Fixture organize scroll";
  const long = "c0de0000-0000-4000-8000-0000000000f4";
  withReplica((replica) => {
    const now = Math.floor(Date.now() / 1000);
    replica.storeBody(
      {
        conversation_id: long,
        title: "Fixture organize scroll chat",
        create_time: now - 300,
        update_time: now,
        current_node: "last-reply",
        mapping: {
          root: node("root", null, ["long-ask"], null),
          "long-ask": node(
            "long-ask",
            "root",
            ["long-reply"],
            say("long-ask", "user", { content_type: "text", parts: ["Fixture long question."] }),
          ),
          "long-reply": node(
            "long-reply",
            "long-ask",
            ["last-ask"],
            say("long-reply", "assistant", {
              content_type: "text",
              parts: [Array.from({ length: 80 }, (_, line) => `Fixture line ${line + 1}.`).join("\n\n")],
            }),
          ),
          "last-ask": node(
            "last-ask",
            "long-reply",
            ["last-reply"],
            say("last-ask", "user", { content_type: "text", parts: ["Fixture last question."] }),
          ),
          "last-reply": node(
            "last-reply",
            "last-ask",
            [],
            say("last-reply", "assistant", { content_type: "text", parts: ["Fixture last answer."] }),
          ),
        },
      },
      new Date().toISOString(),
      {},
    );
    replica.organize({ kind: "project.new", name: project, parent: null });
    const { id } = replica.projects().find((item) => item.name === project)!;
    replica.organize({ kind: "chat.place", chats: [long], project: id, position: null });
  });
  await command("Page.navigate", { url: `${origin}/c/${long}` });
  const message = `document.querySelector('[id="message-long-reply"]')`;
  const shown = (line: number) =>
    `(row => { const box = row?.getBoundingClientRect(); return Boolean(box) && box.top >= 0 && box.bottom <= innerHeight; })([...(${message}?.querySelectorAll('p') ?? [])].find(el => el.textContent.trim() === 'Fixture line ${line}.'))`;
  await until("end of the chat", shown(80));
  await evaluate("document.querySelector('[data-chat]:not([data-chat=main]) #chat-input, #chat-input')?.focus()");
  await chord("ArrowUp", "ArrowUp", 38, 2 | 8);
  await until("start of the chat", shown(1));
  await chord("ArrowDown", "ArrowDown", 40, 2 | 8);
  await until("end of the chat again", shown(80));
  await screenshots("project-tab-end");
});

test("the page made requests to the private origin only and the service opened no network socket", async () => {
  await onlyPrivateOrigin([]);
});

after(() => {
  resetView();
  closePage();
});
