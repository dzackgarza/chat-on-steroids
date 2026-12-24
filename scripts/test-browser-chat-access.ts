import { z } from "zod";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "cos-access-"));
const socketPath = path.join(root, "cos-browser-chat", "http.sock");
const token = "secret-access-token-of-the-test";
for (const dir of [
  "interface",
  "library/projects",
  "config/chat-on-steroids",
  "data",
])
  mkdirSync(path.join(root, dir), { recursive: true });
writeFileSync(
  path.join(root, "interface/index.html"),
  '<meta name="cos-chat-nonce" content="__COS_NONCE__">',
);
writeFileSync(
  path.join(root, "library/manifest.json"),
  JSON.stringify({ entries: {} }),
);
writeFileSync(
  path.join(root, "config/chat-on-steroids/chatgpt-session.json"),
  JSON.stringify({
    accessToken: token,
    accountId: "access-account",
    cookies: { session: token },
    expires: "2020-01-01T00:00:00Z",
  }),
);

const service = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "src/main/browser-chat/server.ts",
    path.join(root, "interface"),
    path.join(root, "library"),
  ],
  {
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: root,
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_CONFIG_HOME: path.join(root, "config"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
let nonce = "";

type Reply = { status: number; text: string; type: string };
function call(
  method: string,
  route: string,
  headers: Record<string, string> = {},
  payload?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath,
        path: route,
        method,
        headers: { host: "127.0.0.1:8780", ...headers },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
          if (response.headers["content-type"] === "text/event-stream") {
            request.destroy();
            resolve({
              status: response.statusCode!,
              text,
              type: "text/event-stream",
            });
          }
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode!,
            text,
            type: String(response.headers["content-type"]),
          }),
        );
      },
    );
    request.on("error", (error) => {
      if (!request.destroyed) reject(error);
    });
    request.end(payload);
  });
}
const api = (route: string, headers: Record<string, string> = {}) =>
  call("GET", route, { "x-cos-chat": nonce, ...headers });

before(async () => {
  await new Promise<void>((resolve, reject) => {
    service.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening")) resolve();
    });
    service.once("exit", (code) =>
      reject(new Error(`The service ended with status ${code}.`)),
    );
  });
  nonce = /content="([0-9a-f]{64})"/.exec((await call("GET", "/")).text)![1]!;
});
after(() => {
  service.kill("SIGTERM");
  rmSync(root, { recursive: true, force: true });
});

test("the socket, its directory and the replica file are for the owner only", () => {
  assert.equal(statSync(path.dirname(socketPath)).mode & 0o077, 0);
  assert.equal(statSync(socketPath).mode & 0o077, 0);
  const replica = path.join(
    root,
    "data/chat-on-steroids/browser-chat/access-account.sqlite",
  );
  assert.equal(statSync(replica).mode & 0o777, 0o600);
});

test("a request needs the documented host, the same origin and the nonce of the served page", async () => {
  assert.equal((await api("/api/account")).status, 200);
  assert.equal((await call("GET", "/api/account")).status, 403);
  assert.equal(
    (await api("/api/account", { "x-cos-chat": "0".repeat(64) })).status,
    403,
  );
  assert.equal(
    (await api("/api/account", { host: "evil.example:8780" })).status,
    403,
  );
  assert.equal(
    (await api("/api/account", { origin: "http://evil.example" })).status,
    403,
  );
  assert.equal(
    (await api("/api/account", { "sec-fetch-site": "cross-site" })).status,
    403,
  );
  assert.equal((await call("GET", "/api/events")).status, 403);
  assert.equal(
    (await call("GET", `/api/events?key=${"0".repeat(64)}`)).status,
    403,
  );
  const events = await call("GET", `/api/events?key=${nonce}`);
  assert.deepEqual(
    [events.status, events.text],
    [200, 'data: {"kind":"snapshot"}\n\n'],
  );
});

test("only the fixed routes answer, and no route forwards a path or reads a file", async () => {
  assert.equal((await api("/api/unknown")).status, 404);
  assert.equal((await api("/api/chat?id=../../etc/passwd")).status, 400);
  assert.equal(
    (await call("DELETE", "/api/account", { "x-cos-chat": nonce })).status,
    405,
  );
  assert.equal(
    (
      await call(
        "POST",
        "/api/sync",
        { "x-cos-chat": nonce, "content-type": "application/json" },
        JSON.stringify({ scope: "account" }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await call(
        "POST",
        "/api/sync",
        { "x-cos-chat": nonce, "content-type": "application/json" },
        JSON.stringify({ scope: "url", url: "https://example.com" }),
      )
    ).status,
    400,
  );
  const escaped = await call(
    "GET",
    "/../config/chat-on-steroids/chatgpt-session.json",
  );
  assert(!escaped.text.includes(token));
  const sent = await call(
    "POST",
    "/api/send",
    { "x-cos-chat": nonce, "content-type": "application/json" },
    JSON.stringify({
      kind: "next",
      conversationId: null,
      parentId: null,
      text: "hello",
    }),
  );
  assert.equal(sent.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const states = z
    .object({
      items: z.array(z.object({ state: z.string(), at: z.iso.datetime() })),
    })
    .parse(JSON.parse((await api("/api/sends")).text))
    .items.map((item) => item.state);
  assert.deepEqual(
    states,
    ["notSent"],
    "the ended session stops the send before a browser or a request starts",
  );
});

test("the view state starts at its defaults, a save changes only the given keys, and the replica holds it", async () => {
  const post = (value: object) =>
    call(
      "POST",
      "/api/view",
      { "x-cos-chat": nonce, "content-type": "application/json" },
      JSON.stringify(value),
    );
  assert.deepEqual(JSON.parse((await api("/api/view")).text), {
    theme: "system",
    ctrlEnterToSend: false,
    power: null,
    unread: [],
    pins: [],
    sidebar: false,
    organisation: "project",
    chat: null,
  });
  assert.equal((await post({ theme: "dark" })).status, 200);
  const unread = [
    { id: "11111111-1111-4111-8111-111111111111", at: 1_780_000_000_000 },
  ];
  assert.equal((await post({ ctrlEnterToSend: true, unread })).status, 200);
  assert.equal((await post({ power: "extraHigh" })).status, 200);
  assert.equal((await post({ theme: "purple" })).status, 400);
  assert.equal((await post({ power: "max" })).status, 400);
  assert.equal(
    (
      await post({
        sidebar: true,
        organisation: "list",
        chat: "11111111-1111-4111-8111-111111111111",
      })
    ).status,
    200,
  );
  assert.equal((await post({ chat: "new" })).status, 400);
  assert.equal((await post({ window: true })).status, 400);
  assert.equal(
    (await post({ unread: ["11111111-1111-4111-8111-111111111111"] })).status,
    400,
  );
  const expected = {
    theme: "dark",
    ctrlEnterToSend: true,
    power: "extraHigh",
    unread,
    pins: [],
    sidebar: true,
    organisation: "list",
    chat: "11111111-1111-4111-8111-111111111111",
  };
  assert.deepEqual(JSON.parse((await api("/api/view")).text), expected);
  const database = new DatabaseSync(
    path.join(root, "data/chat-on-steroids/browser-chat/access-account.sqlite"),
    { readOnly: true },
  );
  try {
    assert.deepEqual(
      JSON.parse(
        String(
          database.prepare("select value from meta where key = 'view'").get()![
            "value"
          ],
        ),
      ),
      expected,
    );
  } finally {
    database.close();
  }
});

test("no answer and no stored file holds a credential", async () => {
  const account = await api("/api/account");
  assert.equal(account.status, 200);
  assert.equal(JSON.parse(account.text).upstream.session, "sign-in necessary");
  for (const route of ["/api/account", "/api/list", "/api/projects", "/"])
    assert(!(await api(route)).text.includes(token), route);
  const stored = path.join(root, "data/chat-on-steroids/browser-chat");
  for (const file of readdirSync(stored))
    assert(!readFileSync(path.join(stored, file)).includes(token), file);
});

test("SIGTERM ends the service, removes its socket and closes the replica", async () => {
  const ended = new Promise<[number | null, string | null]>((resolve) =>
    service.once("exit", (code, signal) => resolve([code, signal])),
  );
  service.kill("SIGTERM");
  const timeout = new Promise<string>((resolve) =>
    setTimeout(() => resolve("still running after 10 seconds"), 10_000).unref(),
  );
  assert.deepEqual(await Promise.race([ended, timeout]), [0, null]);
  assert(!existsSync(socketPath), "the socket file is removed");
  const stored = path.join(root, "data/chat-on-steroids/browser-chat");
  assert.deepEqual(
    readdirSync(stored),
    ["access-account.sqlite"],
    "a closed SQLite database in WAL mode has no -wal and -shm files",
  );
});

async function restart() {
  const started = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/main/browser-chat/server.ts",
      path.join(root, "interface"),
      path.join(root, "library"),
    ],
    {
      env: {
        ...process.env,
        XDG_RUNTIME_DIR: root,
        XDG_DATA_HOME: path.join(root, "data"),
        XDG_CONFIG_HOME: path.join(root, "config"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  await new Promise<void>((resolve, reject) => {
    started.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening")) resolve();
    });
    started.once("exit", (code) =>
      reject(new Error(`The service ended with status ${code}.`)),
    );
  });
  return async () => {
    const ended = new Promise((resolve) => started.once("exit", resolve));
    started.kill("SIGTERM");
    await ended;
  };
}

test("a page served before a restart of the service keeps its event subscription and its requests after the restart", async () => {
  const stop = await restart();
  try {
    const events = await call("GET", `/api/events?key=${nonce}`);
    assert.deepEqual(
      [events.status, events.text],
      [200, 'data: {"kind":"snapshot"}\n\n'],
    );
    assert.equal((await api("/api/account")).status, 200);
  } finally {
    await stop();
  }
});

test("a session file of another account opens another partition and shows nothing of the first", async () => {
  writeFileSync(
    path.join(root, "config/chat-on-steroids/chatgpt-session.json"),
    JSON.stringify({
      accessToken: token,
      accountId: "other-account",
      cookies: { session: token },
      expires: "2020-01-01T00:00:00Z",
    }),
  );
  const first = readFileSync(
    path.join(root, "data/chat-on-steroids/browser-chat/access-account.sqlite"),
  );
  const stop = await restart();
  try {
    nonce = /content="([0-9a-f]{64})"/.exec((await call("GET", "/")).text)![1]!;
    assert.deepEqual(JSON.parse((await api("/api/view")).text), {
      theme: "system",
      ctrlEnterToSend: false,
      power: null,
      unread: [],
      pins: [],
      sidebar: false,
      organisation: "project",
      chat: null,
    });
    assert.deepEqual(
      z
        .object({ items: z.array(z.object({})) })
        .parse(JSON.parse((await api("/api/sends")).text)).items,
      [],
    );
    const stored = path.join(root, "data/chat-on-steroids/browser-chat");
    assert.deepEqual(
      readdirSync(stored)
        .filter((file) => file.endsWith(".sqlite"))
        .toSorted(),
      ["access-account.sqlite", "other-account.sqlite"],
    );
    assert.deepEqual(
      readFileSync(path.join(stored, "access-account.sqlite")),
      first,
      "the first partition is not written",
    );
  } finally {
    await stop();
  }
});
