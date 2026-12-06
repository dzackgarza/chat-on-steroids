import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { startBrowserChat } from "../src/main/browser-chat/service.js";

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
type Projects = { items: { pinned: boolean }[] };

function request<T = unknown>(
  method: string,
  route: string,
  payload?: object,
): Promise<{ status: number; value: T }> {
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
  const page = await request("GET", "/");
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
    (await request<Projects>("GET", "/api/projects")).value.items[0].pinned,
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
    (await request("GET", "/api/list?pinned=true")).value.items.map(
      (item: { id: string }) => item.id,
    ),
    chatIds.slice(0, 11).reverse(),
  );
  assert.equal(
    (await request<Projects>("GET", "/api/projects")).value.items[0].pinned,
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
    (await request("GET", "/api/list?pinned=true")).value.items.map(
      (item: { id: string }) => item.id,
    ),
    chatIds.slice(0, 10).reverse(),
  );
});
