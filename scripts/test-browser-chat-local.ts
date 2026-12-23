import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { startBrowserChat } from "../src/main/browser-chat/service.js";
import { listItemFrom, openReplica } from "../src/main/browser-chat/replica.js";
import {
  componentProgram,
  componentText,
} from "./browser-chat-components-fixture.js";

const root = mkdtempSync(path.join(os.tmpdir(), "cos-local-"));
const socketPath = path.join(root, "cos-browser-chat", "http.sock");
const chatIds = Array.from(
  { length: 12 },
  (_, n) => `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
);
const observedProject = "g-p-abc123";
let service: Awaited<ReturnType<typeof startBrowserChat>> | null = null;
let nonce = "";

function conversation(id: string, n: number) {
  return {
    conversation_id: id,
    title: `Local chat ${n}`,
    create_time: 100 + n,
    update_time: 200 + n,
    current_node: "answer",
    is_starred: n === 11,
    gizmo_id: n === 0 ? observedProject : null,
    mapping: {
      root: { id: "root", parent: null, children: ["question"], message: null },
      question: {
        id: "question",
        parent: "root",
        children: ["answer"],
        message: {
          id: "question",
          author: { role: "user" },
          content: { content_type: "text", parts: [`question ${n}`] },
        },
      },
      answer: {
        id: "answer",
        parent: "question",
        children: [],
        message: {
          id: "answer",
          author: { role: "assistant" },
          recipient: "all",
          content: { content_type: "text", parts: [`answer ${n}`] },
        },
      },
    },
  };
}

type View = { pins: { kind: "chat" | "project"; id: string; at: number }[] };
type List = { items: { id: string }[] };
type Status = { pinned: boolean; serverPinned: boolean };
type Project = {
  id: string;
  name: string;
  parent: string | null;
  position: number;
  observedId: string | null;
  count: number;
  pinned: boolean;
};
type Projects = { items: Project[] };

function request<T = unknown>(
  method: string,
  route: string,
  payload?: object,
): Promise<{ status: number; value: T; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: route,
        method,
        headers: {
          host: "127.0.0.1:8780",
          ...(payload === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...(route === "/" ? {} : { "x-cos-chat": nonce }),
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            value: res.headers["content-type"]?.includes("json")
              ? JSON.parse(text)
              : text,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload === undefined ? undefined : JSON.stringify(payload));
  });
}

async function start() {
  service = await startBrowserChat({
    interfaceDir: path.join(root, "interface"),
    libraryRoot: path.join(root, "library"),
    chrome: "/does-not-run",
    chromeFlags: [],
    loopback: false,
    evidence: null,
  });
  const page = await request<string>("GET", "/");
  nonce = /content="([0-9a-f]{64})"/.exec(page.value)![1]!;
}

async function stop() {
  await service?.stop();
  service = null;
}

before(async () => {
  process.env.XDG_RUNTIME_DIR = root;
  process.env.XDG_DATA_HOME = path.join(root, "data");
  process.env.XDG_CONFIG_HOME = path.join(root, "config");
  for (const dir of [
    "interface",
    "library/projects/Algebra--g-p-abc123",
    "library/conversations",
    "config/chat-on-steroids",
    "data",
  ])
    mkdirSync(path.join(root, dir), { recursive: true });
  writeFileSync(
    path.join(root, "interface/index.html"),
    '<meta name="cos-chat-nonce" content="__COS_NONCE__">',
  );
  writeFileSync(
    path.join(root, "config/chat-on-steroids/chatgpt-session.json"),
    JSON.stringify({
      accessToken: "ended",
      accountId: "local-account",
      cookies: {},
      expires: "2020-01-01T00:00:00Z",
    }),
  );
  const entries: Record<string, object> = {};
  for (const [n, id] of chatIds.entries()) {
    const relative = `conversations/${n}.json`;
    entries[id] = {
      conversation_id: id,
      index_hash: `fixture-${n}`,
      json_path: relative,
    };
    writeFileSync(
      path.join(root, "library", relative),
      JSON.stringify(conversation(id, n)),
    );
  }
  writeFileSync(
    path.join(root, "library/manifest.json"),
    JSON.stringify({ entries }),
  );
  await start();
});

after(async () => {
  await stop();
  rmSync(root, { recursive: true, force: true });
});

test("local pins have no backend effect or limit and survive a restart", async () => {
  const initial = await request<View>("GET", "/api/view");
  assert.deepEqual(initial.value.pins, []);
  const localPins: View["pins"] = [];
  for (const [n, id] of chatIds.slice(0, 11).entries()) {
    localPins.push({ kind: "chat", id, at: 1000 + n });
    const answer = await request("POST", "/api/view", { pins: localPins });
    assert.equal(answer.status, 200);
  }
  const projectPin = await request("POST", "/api/view", {
    pins: [...localPins, { kind: "project", id: observedProject, at: 2000 }],
  });
  assert.equal(projectPin.status, 200);
  const pinned = await request<List>("GET", "/api/list?pinned=true");
  assert.deepEqual(
    pinned.value.items.map((item: { id: string }) => item.id),
    chatIds.slice(0, 11).reverse(),
  );
  const recents = await request<List>(
    "GET",
    "/api/list?pinned=false&archived=false",
  );
  assert.deepEqual(
    recents.value.items.map((item: { id: string }) => item.id),
    [chatIds[11]],
  );
  assert.equal(
    (await request<Status>("GET", `/api/status?id=${chatIds[11]}`)).value
      .pinned,
    false,
  );
  assert.equal(
    (await request<Status>("GET", `/api/status?id=${chatIds[11]}`)).value
      .serverPinned,
    true,
  );
  assert.equal(
    (await request<Projects>("GET", "/api/projects")).value.items.at(0)?.pinned,
    true,
  );
  assert.deepEqual(
    (await request("POST", "/api/operation", { kind: "pin", id: chatIds[0] }))
      .status,
    400,
  );
  await stop();
  await start();
  assert.deepEqual(
    (await request<List>("GET", "/api/list?pinned=true")).value.items.map(
      (item: { id: string }) => item.id,
    ),
    chatIds.slice(0, 11).reverse(),
  );
  assert.equal(
    (await request<Projects>("GET", "/api/projects")).value.items.at(0)?.pinned,
    true,
  );
  const removals = await request<View>("POST", "/api/view", {
    pins: [
      ...chatIds
        .slice(0, 10)
        .map((id, n) => ({ kind: "chat", id, at: 1000 + n })),
      { kind: "project", id: observedProject, at: 2000 },
    ],
  });
  assert.equal(removals.value.pins.length, 11);
  assert.deepEqual(
    (await request<List>("GET", "/api/list?pinned=true")).value.items.map(
      (item: { id: string }) => item.id,
    ),
    chatIds.slice(0, 10).reverse(),
  );
  await request<View>("POST", "/api/view", {
    pins: chatIds
      .slice(0, 10)
      .map((id, n) => ({ kind: "chat", id, at: 1000 + n })),
  });
  assert.equal(
    (await request<Projects>("GET", "/api/projects")).value.items.at(0)?.pinned,
    false,
  );
});

test("local projects seed once, organize chats without backend writes and survive restart", async () => {
  const seeded = await request<Projects>("GET", "/api/projects");
  assert.deepEqual(seeded.value.items, [
    {
      id: observedProject,
      name: "Algebra",
      parent: null,
      position: 0,
      observedId: observedProject,
      count: 1,
      pinned: false,
    },
  ]);
  const created = await request<Projects>("POST", "/api/organize", {
    kind: "project.new",
    name: "Research",
    parent: null,
  });
  assert.equal(created.status, 200);
  const parent = created.value.items.find((item) => item.name === "Research")!;
  assert.equal(parent.observedId, null);
  const withSub = await request<Projects>("POST", "/api/organize", {
    kind: "project.new",
    name: "Geometry",
    parent: parent.id,
  });
  const sub = withSub.value.items.find((item) => item.name === "Geometry")!;
  assert.equal(sub.parent, parent.id);
  const placed = await request<Projects>("POST", "/api/organize", {
    kind: "chat.place",
    chats: chatIds.slice(0, 3),
    project: sub.id,
    position: null,
  });
  assert.equal(placed.status, 200);
  assert.deepEqual(
    (await request<List>("GET", `/api/project?id=${sub.id}`)).value.items.map(
      (item) => item.id,
    ),
    chatIds.slice(0, 3),
  );
  const cycle = await request("POST", "/api/organize", {
    kind: "project.move",
    id: parent.id,
    parent: sub.id,
    position: 0,
  });
  assert.equal(cycle.status, 409);
  const moved = await request<Projects>("POST", "/api/organize", {
    kind: "project.move",
    id: sub.id,
    parent: null,
    position: 0,
  });
  assert.equal(moved.status, 200);
  assert.equal(
    moved.value.items.find((item) => item.id === sub.id)?.parent,
    null,
  );
  const renamed = await request<Projects>("POST", "/api/organize", {
    kind: "project.rename",
    id: parent.id,
    name: "Archive",
  });
  assert.equal(
    renamed.value.items.find((item) => item.id === parent.id)?.name,
    "Archive",
  );
  const deleted = await request<Projects>("POST", "/api/organize", {
    kind: "project.delete",
    id: parent.id,
  });
  assert.equal(deleted.status, 200);
  assert.equal(
    deleted.value.items.some((item) => item.id === parent.id),
    false,
  );
  assert.equal(
    (
      await request("POST", "/api/operation", {
        kind: "move",
        id: chatIds[0],
        project: observedProject,
      })
    ).status,
    400,
  );

  const database = openReplica(
    path.join(root, "data/chat-on-steroids/browser-chat/local-account.sqlite"),
    "local-account",
  );
  database.setProject(chatIds[0]!, null, {});
  const newObserved = "g-p-def456";
  database.setProjects(
    new Map([
      [observedProject, "Algebra"],
      [newObserved, "Topology"],
    ]),
  );
  const newChat = "00000000-0000-4000-8000-0000000000ff";
  database.applyListItem(
    listItemFrom({
      id: newChat,
      title: "New observed chat",
      create_time: 500,
      update_time: 600,
      gizmo_id: observedProject,
    }),
    { checkUpdateTime: true, archived: false },
    {},
  );
  database.close();

  const reopenedTree = await request<Projects>("GET", "/api/projects");
  assert.equal(
    reopenedTree.value.items.find((item) => item.name === "Topology")?.parent,
    null,
  );
  assert.equal(
    reopenedTree.value.items.find((item) => item.id === observedProject)
      ?.observedId,
    observedProject,
  );
  assert.deepEqual(
    (await request<List>("GET", `/api/project?id=${sub.id}`)).value.items.map(
      (item) => item.id,
    ),
    chatIds.slice(0, 3),
  );
  await stop();
  await start();
  const restarted = await request<Projects>("GET", "/api/projects");
  assert.equal(
    restarted.value.items.find((item) => item.id === sub.id)?.parent,
    null,
  );
  assert.equal(
    restarted.value.items.some((item) => item.name === "Archive"),
    false,
  );
  assert.deepEqual(
    (await request<List>("GET", `/api/project?id=${sub.id}`)).value.items.map(
      (item) => item.id,
    ),
    chatIds.slice(0, 3),
  );
});

const topology = "g-p-def456";
const lateChat = "00000000-0000-4000-8000-0000000000ff";
const recents = async () =>
  (await request<List>("GET", "/api/list?project=none")).value.items.map(
    (item) => item.id,
  );
const projectIds = async () =>
  (await request<Projects>("GET", "/api/projects")).value.items.map(
    (item) => item.id,
  );

test("deleting a top-level local project moves its chats to Recents", async () => {
  const tree = await request<Projects>("GET", "/api/projects");
  const sub = tree.value.items.find((item) => item.name === "Geometry")!;
  assert.equal(sub.parent, null);
  assert.equal(sub.count, 3);
  const deleted = await request("POST", "/api/organize", {
    kind: "project.delete",
    id: sub.id,
  });
  assert.equal(deleted.status, 200);
  const shown = await recents();
  assert.ok(chatIds.slice(0, 3).every((id) => shown.includes(id)));
});

test("a chat removed from the project of its ChatGPT project stays in Recents after a restart", async () => {
  assert.deepEqual(
    (await request<List>("GET", `/api/project?id=${observedProject}`)).value.items.map(
      (item) => item.id,
    ),
    [lateChat],
  );
  const removed = await request("POST", "/api/organize", {
    kind: "chat.place",
    chats: [lateChat],
    project: null,
    position: null,
  });
  assert.equal(removed.status, 200);
  assert.ok((await recents()).includes(lateChat));
  await stop();
  await start();
  assert.ok((await recents()).includes(lateChat));
});

test("a deleted local project of a ChatGPT project does not come back after a restart", async () => {
  assert.ok((await projectIds()).includes(topology));
  const deleted = await request("POST", "/api/organize", {
    kind: "project.delete",
    id: topology,
  });
  assert.equal(deleted.status, 200);
  assert.equal((await projectIds()).includes(topology), false);
  await stop();
  await start();
  assert.equal((await projectIds()).includes(topology), false);
});

test("a local project change waits for the write of another process", async () => {
  const file = path.join(
    root,
    "data/chat-on-steroids/browser-chat/local-account.sqlite",
  );
  const writer = spawn(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(process.argv[1]);
       db.exec("pragma busy_timeout = 5000; begin immediate; insert into meta(key, value) values('other_process', '1')");
       process.stdout.write("writing");
       setTimeout(() => { db.exec("commit"); db.close(); }, 500);`,
      file,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const ended = once(writer, "exit");
  await once(writer.stdout, "data");
  const answer = await request("POST", "/api/organize", {
    kind: "project.new",
    name: "Made during another write",
    parent: null,
  });
  assert.deepEqual(await ended, [0, null]);
  assert.equal(answer.status, 200);
});

test("export returns the current branch as exporter Markdown with citations, components and the gap", async () => {
  const id = "00000000-0000-4000-8000-00000000e043";
  const marker = "\ue200cite\ue202turn0search0\ue201";
  const database = openReplica(
    path.join(root, "data/chat-on-steroids/browser-chat/local-account.sqlite"),
    "local-account",
  );
  database.storeBody(
    {
      conversation_id: id,
      title: "Fixture: export",
      create_time: 1,
      update_time: 2,
      current_node: "answer",
      mapping: {
        first: {
          id: "first",
          parent: "missing",
          children: ["alternate", "answer"],
          message: {
            id: "first",
            author: { role: "user" },
            content: {
              content_type: "text",
              parts: ["Keep the stored TeX \\(x\\)."],
            },
          },
        },
        alternate: {
          id: "alternate",
          parent: "first",
          children: [],
          message: {
            id: "alternate",
            author: { role: "assistant" },
            recipient: "all",
            content: {
              content_type: "text",
              parts: ["This reply belongs to the other branch."],
            },
          },
        },
        answer: {
          id: "answer",
          parent: "first",
          children: [],
          message: {
            id: "answer",
            author: { role: "assistant" },
            recipient: "all",
            content: {
              content_type: "text",
              parts: [
                `<box><title>Math answer</title><text>Next \\(y\\).</text></box>${marker}`,
              ],
            },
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
        },
      },
    },
    "export fixture",
    {},
  );
  database.close();

  const answer = await request<string>("GET", `/api/export?id=${id}`);
  assert.equal(answer.status, 200);
  assert.match(answer.headers["content-type"]!, /^text\/markdown/);
  assert.match(answer.headers["content-disposition"]!, /Fixture-%20export\.md/);
  assert.equal(
    answer.value,
    [
      "# Fixture: export",
      "",
      `- id: ${id}`,
      "- created: 1970-01-01T00:00:01+00:00",
      "- updated: 1970-01-01T00:00:02+00:00",
      "",
      "Messages before this point are not in the local copy. Refresh reads the whole chat from ChatGPT.",
      "",
      "## user",
      "",
      "Keep the stored TeX \\(x\\).",
      "",
      "## assistant",
      "",
      "Math answer\nNext \\(y\\).\n([Example](https://example.invalid/source))",
      "",
    ].join("\n"),
  );
  assert.equal(
    (
      await request(
        "GET",
        "/api/export?id=00000000-0000-4000-8000-00000000ffff",
      )
    ).status,
    404,
  );
});

test("Organize searches local messages by author and drops cleared text", async () => {
  const search = async (scope: string, query: string) => {
    const result = await request<{
      items: { id: string; messageId: string; fragment: string; score: number }[];
      missing: number;
    }>("GET", `/api/organize/search?scope=${scope}&q=${query}`);
    assert.equal(result.status, 200);
    return result.value;
  };
  const id = chatIds[0]!;
  const replies = await search("assistant", "ansxer");
  const hit = replies.items.find((item) => item.id === id);
  assert.equal(hit?.messageId, "answer");
  assert.equal(hit.fragment, "answer 0");
  assert.ok(hit.score > 0);
  assert.deepEqual((await search("user", "ansxer")).items, []);
  assert.deepEqual((await search("assistant", "quextion")).items, []);
  assert.equal((await search("user", "quextion")).items.find((item) => item.id === id)?.messageId, "question");
  assert.equal((await request("POST", "/api/cache", { scope: "chat", id })).status, 200);
  const cleared = await search("both", "ans");
  assert.equal(cleared.missing, replies.missing + 1);
  assert.ok(!cleared.items.some((item) => item.id === id));
});

test("a click on a component button runs its handler and gives the new shown text", async () => {
  const id = "00000000-0000-4000-8000-0000000000c0";
  const stored = conversation(id, 99);
  const replica = openReplica(
    path.join(root, "data/chat-on-steroids/browser-chat/local-account.sqlite"),
    "local-account",
  );
  replica.storeBody(
    {
      ...stored,
      mapping: {
        ...stored.mapping,
        answer: {
          ...stored.mapping.answer,
          message: {
            ...stored.mapping.answer.message,
            metadata: { model_dil_v2: componentProgram },
            content: { content_type: "text", parts: [componentText] },
          },
        },
      },
    },
    "test fixture",
    {},
  );
  replica.close();
  const details = "Fixture details are visible.";
  const opened = async () => {
    const { value } = await request<{
      messages: { id: string; text: string }[];
    }>("GET", `/api/chat?id=${id}`);
    return value.messages.find((message) => message.id === "answer")!.text;
  };
  const click = (handler: string) =>
    request<{ text: string; sources: { url: string }[] }>(
      "POST",
      "/api/component",
      { message: "answer", handler },
    );
  const first = await opened();
  assert.ok(first.includes('onClick={"h1"}>Show fixture details</button>'));
  assert.ok(!first.includes(details));
  const shown = await click("h1");
  assert.equal(shown.status, 200);
  assert.ok(
    shown.value.text.includes('onClick={"h1"}>Hide fixture details</button>'),
  );
  assert.ok(shown.value.text.includes(details));
  assert.deepEqual(
    shown.value.sources.map((source) => source.url),
    ["https://example.invalid/first", "https://example.invalid/second"],
  );
  assert.equal((await click("h1")).value.text, first);
  assert.equal((await click("h2")).status, 409);
  await click("h1");
  assert.equal(await opened(), first);
  assert.ok((await click("h1")).value.text.includes(details));
});
