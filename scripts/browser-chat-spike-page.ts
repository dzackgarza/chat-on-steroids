import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  CdpConnection,
  CdpPage,
  type Json,
} from "../src/main/scheduled/cdp.js";
import { openReplica, type Replica } from "../src/main/browser-chat/replica.js";

export const env = (name: string) => {
  const value = process.env[name];
  if (!value) {
    console.error(
      `Set ${name}. Use: COS_SPIKE_PORT=FREE_LOOPBACK_PORT COS_SPIKE_INTERFACE=BUILT_DIRECTORY COS_SPIKE_LIBRARY=EXPORT_LIBRARY_ROOT COS_SPIKE_DATA=REPLICA_DIRECTORY COS_SPIKE_CHAT=CONVERSATION_ID COS_SPIKE_SHOTS=SCREENSHOT_DIRECTORY COS_BROWSER_CHAT_CHROME=CHROME just test-script ${process.argv[1] ? path.relative(process.cwd(), process.argv[1]) : "scripts/test-browser-chat-spike.ts"}`,
    );
    console.error(
      "The service imports the export library into an empty REPLICA_DIRECTORY, which takes about 90 seconds; keep the directory between runs. The conversation must have two shown versions of one message, and mathematics with no dollar sign outside code on its current branch. The screenshots show real chat text: keep the directory out of the repository.",
    );
    process.exit(2);
  }
  return value;
};
const browser = env("COS_BROWSER_CHAT_CHROME");
export const port = Number(env("COS_SPIKE_PORT"));
export const origin = `http://127.0.0.1:${port}`;
const serviceOrigin = "http://127.0.0.1:8780";
export const library = path.resolve(env("COS_SPIKE_LIBRARY"));
export const shots = path.resolve(env("COS_SPIKE_SHOTS"));
export const chatId = env("COS_SPIKE_CHAT");

type Step = string | { select: string; value: string };
type Base = {
  prepare: string[];
  rows: (section: string) => string;
  projects: string;
  openSearch: string;
  searchInput: string;
  searchRow: (title: string) => string;
  openResult: string[];
  openSettings: string[];
  closeSettings: string;
  archived: string[];
  archivedRows: string;
  dark: Step[];
  ctrlEnter: string[];
  seeVersions: (run: string) => string;
  versionLabel: string;
  versionContent: string;
  previousVersion: string;
  nextVersion: string;
  currentVersion: string;
  closeVersions: string;
  thread: string;
  composer: string;
  composerText: string;
  banner: string;
  send: string;
  sendReason: string;
};
const owMessage = (run: string) =>
  `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(run)}))`;
export const settingsTab = (name: string) =>
  `[...document.querySelectorAll('#settings-tabs-container button')].find(el => el.textContent.trim() === ${JSON.stringify(name)})`;
export const base: Base = {
  prepare: [
    `document.querySelector('#sidebar-open-button')`,
    `document.querySelector('#sidebar-folders-button')`,
  ],
  rows: (
    section,
  ) => `[...document.querySelectorAll('#sidebar-${section === "Pinned" ? "pinned" : "chats"}-content a[href^="/c/"]')]
    .map(el => el.getAttribute('aria-label').replace(/\\s+/g, ' ').trim())`,
  projects: `[...document.querySelectorAll('#sidebar-folders-content [id^="folder-"][id$="-button"]:not([id$="-expand-button"])')].map(el => el.textContent.trim())`,
  openSearch: `document.querySelector('#sidebar-search-button')`,
  searchInput: `document.querySelector('[aria-label="Search your workspace"]')`,
  searchRow: (title) =>
    `[...document.querySelectorAll('#workspace-search-results [role=option]')].find(el => el.querySelector('span').textContent.trim() === ${JSON.stringify(title)})`,
  openResult: [
    `[...document.querySelectorAll('[aria-label="Search workspace"] button')].find(el => el.textContent.trim().startsWith('Open'))`,
  ],
  openSettings: [`document.querySelector('#sidebar-settings-button')`],
  closeSettings: `[...document.querySelectorAll('#settings-tabs-container button')].find(el => el.textContent.trim() === 'Back')`,
  archived: [settingsTab("Archived Chats")],
  archivedRows: `[...document.querySelectorAll('[aria-modal=true] a[href^="/c/"]')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`,
  dark: [
    settingsTab("General"),
    {
      select: `document.querySelector('[aria-modal=true] select[aria-label=Theme]')`,
      value: "dark",
    },
  ],
  ctrlEnter: [
    `document.querySelector('#ctrl-enter-to-send-state')?.closest('button')`,
  ],
  seeVersions: (run) =>
    `${owMessage(run)}.querySelector('[aria-label="See versions"]')`,
  versionLabel: `document.querySelector('#cos-version-label').textContent.trim()`,
  versionContent: `document.querySelector('#cos-version-content')`,
  previousVersion: `document.querySelector('#cos-versions [aria-label="Previous version"]')`,
  nextVersion: `document.querySelector('#cos-versions [aria-label="Next version"]')`,
  currentVersion: `[...document.querySelectorAll('#cos-versions button')].find(el => el.textContent.trim() === 'Return to current version')`,
  closeVersions: `[...document.querySelectorAll('#cos-versions button')].find(el => el.textContent.trim() === 'Close')`,
  thread: `document.querySelector('#messages-container')`,
  composer: `document.querySelector('#chat-input')`,
  composerText: `document.querySelector('#chat-input').textContent`,
  banner: `document.querySelector('nav [role=alert]')`,
  send: `document.querySelector('#send-message-button')`,
  sendReason: `document.querySelector('#send-reason')`,
};

const runtime = mkdtempSync(path.join(os.tmpdir(), "cos-spike-"));
mkdirSync(path.join(runtime, "config/chat-on-steroids"), { recursive: true });
writeFileSync(
  path.join(runtime, "config/chat-on-steroids/chatgpt-session.json"),
  JSON.stringify({
    accessToken: "ended",
    accountId: "spike-account",
    cookies: {},
    expires: "2020-01-01T00:00:00Z",
  }),
);
const socketPath = path.join(runtime, "cos-browser-chat", "http.sock");
export const service = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "src/main/browser-chat/server.ts",
    path.resolve(env("COS_SPIKE_INTERFACE")),
    library,
  ],
  {
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: runtime,
      XDG_DATA_HOME: path.resolve(env("COS_SPIKE_DATA")),
      XDG_CONFIG_HOME: path.join(runtime, "config"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
export const log = { service: "" };
service.stdout.on("data", (chunk) => {
  log.service += chunk;
});

export type Item = {
  operation: string;
  kind: "next" | "regenerate";
  message: string;
  chat: string | null;
  state: string;
  reason: string | null;
  text: string;
  sent: string;
  parent: string | null;
  at: string;
  temporary?: boolean;
};
export const fake = {
  signedIn: false,
  send: null as null | ((input: Input) => object),
  operation: null as null | ((input: Action) => object),
  sends: null as null | Item[],
  upload: null as
    | null
    | ((
        name: string,
        type: string,
        bytes: Buffer,
      ) => Promise<[number, object]>),
  chat: null as null | ((body: { id: string }) => object),
  settings: null as null | object,
  attachment: null as
    null | ((method: string, id: string) => [number, object | Buffer]),
};
const presets = ["instant", "medium", "high", "extra-high", "pro"].map(
  (power) => ({ power, model: `fixture-${power}`, effort: null }),
);
export const account: Record<string, object[]> = {
  models: [
    { id: "latest", name: "Latest", powers: presets },
    { id: "6", name: "6", powers: presets.slice(0, 4) },
  ],
  links: [
    {
      id: "share-1",
      title: "Fixture shared chat",
      chat: "c0de0000-0000-4000-8000-00000000000b",
      createdAt: "2026-12-02T10:00:00.000Z",
    },
  ],
};
const streams = new Set<http.ServerResponse>();
export const inject = (event: object) => {
  for (const stream of streams)
    stream.write(`data: ${JSON.stringify(event)}\n\n`);
};
const answer = (res: http.ServerResponse, status: number, value: object) => {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
};
export const relay = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", origin);
  if (fake.send && req.method === "POST" && url.pathname === "/api/send") {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () =>
      answer(
        res,
        202,
        fake.send!(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
      ),
    );
    return;
  }
  if (
    fake.operation &&
    req.method === "POST" &&
    url.pathname === "/api/operation"
  ) {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () =>
      answer(
        res,
        200,
        fake.operation!(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
      ),
    );
    return;
  }
  if (fake.upload && req.method === "POST" && url.pathname === "/api/upload") {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () =>
      answer(
        res,
        ...(await fake.upload!(
          url.searchParams.get("name") ?? "",
          req.headers["content-type"] ?? "",
          Buffer.concat(chunks),
        )),
      ),
    );
    return;
  }
  if (fake.attachment && url.pathname === "/api/attachment") {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const id =
        url.searchParams.get("id") ??
        JSON.parse(Buffer.concat(chunks).toString("utf8")).id;
      const [status, value] = fake.attachment!(req.method!, id);
      if (!Buffer.isBuffer(value)) return answer(res, status, value);
      res.writeHead(status, {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(value);
    });
    return;
  }
  if (fake.settings && url.pathname === "/api/project/settings")
    return answer(res, 200, fake.settings);
  const list = url.searchParams.get("list");
  if (url.pathname === "/api/account" && list !== null) {
    answer(res, 200, {
      items: account[list],
      cursor: null,
      at: null,
      error: null,
    });
    return;
  }
  if (fake.sends && req.method === "GET" && url.pathname === "/api/sends") {
    const chat = url.searchParams.get("chat");
    answer(res, 200, {
      items: fake.sends.filter((item) => chat === null || item.chat === chat),
    });
    return;
  }
  const forwarded = {
    ...req.headers,
    host: new URL(serviceOrigin).host,
    ...(req.headers.origin === undefined ? {} : { origin: serviceOrigin }),
  };
  const upstream = http.request(
    { socketPath, path: req.url, method: req.method, headers: forwarded },
    (response) => {
      if (
        fake.signedIn &&
        url.pathname === "/api/account" &&
        response.statusCode === 200
      ) {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const account = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          answer(res, 200, {
            ...account,
            upstream: { ...account.upstream, session: "signed in" },
          });
        });
        return;
      }
      if (
        fake.chat &&
        url.pathname === "/api/chat" &&
        response.statusCode === 200
      ) {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          answer(
            res,
            200,
            fake.chat!(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
          ),
        );
        return;
      }
      res.writeHead(response.statusCode ?? 502, response.headers);
      if (url.pathname === "/api/events") {
        streams.add(res);
        res.on("close", () => streams.delete(res));
      }
      response.pipe(res);
    },
  );
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
const chrome = spawn(
  browser,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${path.join(runtime, "profile")}`,
    "--no-first-run",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--disable-background-networking",
    "--disable-component-update",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "about:blank",
  ],
  { stdio: "ignore" },
);
process.once("SIGTERM", () => process.exit(143));
process.once("exit", () => {
  chrome.kill("SIGTERM");
  service.kill("SIGTERM");
  rmSync(runtime, { recursive: true, force: true });
});

export const pause = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
export const requests: {
  id: string;
  document: string;
  url: string;
  method: string;
  postData: string | null;
  status: number | null;
  error: string | null;
}[] = [];
export const pageErrors: string[] = [];
let page: CdpPage;
let connection = null as CdpConnection | null;
let shot = 0;
let prefix = "";

export async function evaluate(expression: string): Promise<Json> {
  const result = await page.evaluate(expression);
  assert(
    result.ok,
    `The page could not evaluate ${expression.slice(0, 120)}: ${result.ok ? "" : result.message}`,
  );
  return result.value;
}
export async function until(label: string, expression: string) {
  let last = await page.evaluate(expression);
  for (
    const deadline = Date.now() + 20_000;
    Date.now() < deadline && !(last.ok && last.value);
    last = await page.evaluate(expression)
  )
    await pause(200);
  if (last.ok && last.value) return;
  assert(last.ok, `${label}: ${last.ok ? "" : last.message}`);
  assert.deepEqual(
    pageErrors,
    [],
    `${label}: not reached, and the page threw.`,
  );
  await screenshot(`timeout-${label.replace(/\W+/g, "-").slice(0, 40)}`);
  assert.fail(`${label}: not reached in 20 seconds.`);
}
export async function command(method: string, params: { [key: string]: Json }) {
  const reply = await page.send(method, params);
  assert(reply.ok, `${method}: ${reply.ok ? "" : reply.message}`);
  return reply.result;
}
export async function screenshot(name: string) {
  const { data } = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(
    path.join(shots, `${prefix}${String(++shot).padStart(2, "0")}-${name}.png`),
    Buffer.from(String(data), "base64"),
  );
}
export async function screenshots(name: string, close?: () => Promise<void>) {
  const sidebar = `!document.querySelector('#sidebar-open-button')`;
  const open = await evaluate(sidebar);
  for (const width of [1440, 500]) {
    await command("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width < 768,
    });
    await pause(300);
    await screenshot(`${name}-${width}`);
  }
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await pause(300);
  if (close) await close();
  if (open && !(await evaluate(sidebar)))
    await click(`document.querySelector('#sidebar-open-button')`);
  await until("sidebar after the screenshots", open ? sidebar : "true");
}
export async function hover(element: string) {
  await until(`control ${element.slice(0, 80)}`, `Boolean(${element})`);
  const centre = `(() => { const el = ${element}; el.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = el.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; })()`;
  let at = await evaluate(centre);
  for (
    let next = (await pause(100), await evaluate(centre));
    !isDeepStrictEqual(at, next);
    next = (await pause(100), await evaluate(centre))
  )
    at = next;
  assert(Array.isArray(at));
  await command("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: at[0]!,
    y: at[1]!,
    button: "none",
  });
}
export async function click(element: string) {
  await until(`control ${element.slice(0, 80)}`, `Boolean(${element})`);
  const centre = `(() => { const el = ${element}; el.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = el.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; })()`;
  let at = await evaluate(centre);
  for (let still = 0; still < 2;) {
    assert(Array.isArray(at));
    await command("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: at[0]!,
      y: at[1]!,
      button: "none",
    });
    await pause(100);
    const next = await evaluate(centre);
    still = isDeepStrictEqual(at, next) ? still + 1 : 0;
    at = next;
  }
  assert(Array.isArray(at));
  for (const type of ["mousePressed", "mouseReleased"])
    await command("Input.dispatchMouseEvent", {
      type,
      x: at[0]!,
      y: at[1]!,
      button: "left",
      clickCount: 1,
    });
}
export async function press(key: "Enter", modifiers = 0) {
  const windowsVirtualKeyCode = 13;
  await command("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code: key,
    windowsVirtualKeyCode,
    modifiers,
    text: "\r",
  });
  await command("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code: key,
    windowsVirtualKeyCode,
    modifiers,
  });
}
export async function chord(
  key: string,
  code: string,
  windowsVirtualKeyCode: number,
  modifiers: number,
) {
  await command("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key,
    code,
    windowsVirtualKeyCode,
    modifiers,
  });
  await command("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode,
    modifiers,
  });
}
export const text = (element: string) =>
  `${element}.textContent.replace(/\\s+/g, ' ')`;
export const thread = (id: string) =>
  `document.querySelector('#messages-container')?.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(id)})`;
export async function openChat(id: string, shown: string) {
  const viewRead = () =>
    requests.some(
      (request) =>
        request.method === "GET" &&
        new URL(request.url).pathname === "/api/view" &&
        request.status === null,
    );
  for (const deadline = Date.now() + 20_000; viewRead(); await pause(50))
    assert(
      Date.now() < deadline,
      "The page did not get the view state in 20 seconds, so it has no keyboard shortcuts yet.",
    );
  await chord("k", "KeyK", 75, 2);
  await click(base.searchInput);
  await chord("a", "KeyA", 65, 2);
  await command("Input.insertText", { text: id });
  await until(
    "result of the id",
    `${text(base.searchRow("Open the chat with this id"))}.includes(${JSON.stringify(id)})`,
  );
  for (const control of [
    base.searchRow("Open the chat with this id"),
    ...base.openResult,
  ])
    await click(control);
  await until(`chat ${id}`, thread(shown));
}

export const withReplica = <T>(work: (replica: Replica) => T): T => {
  const replica = openReplica(
    path.join(
      path.resolve(env("COS_SPIKE_DATA")),
      "chat-on-steroids/browser-chat/spike-account.sqlite",
    ),
    "spike-account",
  );
  try {
    return work(replica);
  } finally {
    replica.close();
  }
};
export const node = (
  id: string,
  parent: string | null,
  children: string[],
  message: object | null,
) => ({ id, parent, children, message });
export const say = (
  id: string,
  role: string,
  content: object,
  extra: object = {},
) => ({ id, author: { role }, recipient: "all", content, ...extra });

export async function openPage(name: string, store: () => void) {
  prefix = name;
  await mkdir(shots, { recursive: true });
  for (
    const deadline = Date.now() + 120_000;
    !log.service.includes("listening");
    await pause(200)
  ) {
    assert.equal(
      service.exitCode,
      null,
      "The service ended before it opened its socket.",
    );
    assert(
      Date.now() < deadline,
      "The service did not open its socket in 120 seconds.",
    );
  }
  store();
  relay.listen(port, "127.0.0.1");
  await once(relay, "listening");
  let devtools = 0;
  for (
    const deadline = Date.now() + 20_000;
    !devtools && Date.now() < deadline;
    await pause(200)
  )
    devtools = Number(
      (
        await readFile(
          path.join(runtime, "profile", "DevToolsActivePort"),
          "utf8",
        ).catch(() => "")
      ).split("\n")[0],
    );
  const opened = await CdpConnection.open(devtools);
  assert(
    opened.ok,
    `The isolated browser gave no DevTools connection: ${opened.ok ? "" : opened.message}`,
  );
  connection = opened.connection;
  const made = await CdpPage.open(connection);
  assert(made.ok, "The isolated browser opened no page.");
  page = made.page;
  page.subscribe((event) => {
    if (event.method === "Network.requestWillBeSent") {
      const request = event.params["request"] as {
        url: string;
        method: string;
        postData?: string;
      };
      if (!request.url.startsWith("data:"))
        requests.push({
          id: String(event.params["requestId"]),
          document: String(event.params["loaderId"]),
          url: request.url,
          method: request.method,
          postData: request.postData ?? null,
          status: null,
          error: null,
        });
    }
    if (event.method === "Network.responseReceived") {
      const request = requests.findLast(
        (request) => request.id === event.params["requestId"],
      );
      if (request)
        request.status = (
          event.params["response"] as { status: number }
        ).status;
    }
    if (event.method === "Network.loadingFailed") {
      const request = requests.findLast(
        (request) => request.id === event.params["requestId"],
      );
      if (request) request.error = String(event.params["errorText"]);
    }
    if (event.method === "Runtime.exceptionThrown")
      pageErrors.push(
        String(
          (
            event.params["exceptionDetails"] as {
              exception?: { description?: string };
            }
          ).exception?.description,
        ),
      );
  });
  await command("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await command("Page.navigate", { url: origin });
}

export async function onlyPrivateOrigin(outages: [number, number][]) {
  const open = (request: (typeof requests)[number]) =>
    request.status === null && request.error === null;
  const current = (request: (typeof requests)[number]) =>
    request.document === requests.at(-1)!.document;
  for (
    const deadline = Date.now() + 10_000;
    Date.now() < deadline &&
    requests.some((request) => open(request) && current(request));
    await pause(100)
  );
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(
    [...new Set(requests.map((request) => new URL(request.url).origin))],
    [origin],
  );
  assert.deepEqual(
    requests
      .filter(
        (request, index) =>
          !outages.some(([from, to]) => index >= from && index < to) &&
          request.error !== "net::ERR_ABORTED" &&
          (current(request) || !open(request)) &&
          (request.status === null || request.status >= 400),
      )
      .map(({ url, status, error }) => ({ url, status, error })),
    [],
  );
  assert.equal(
    execFileSync(
      "ss",
      ["--no-header", "--tcp", "--udp", "--all", "--processes"],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((line) => line.includes(`pid=${service.pid},`))
      .join("\n"),
    "",
  );
  console.log(
    `${requests.length} requests, all to ${origin}. Screenshots: ${shots}`,
  );
}

export function closePage() {
  relay.closeAllConnections();
  relay.close();
  connection?.close();
  chrome.kill("SIGTERM");
  service.kill("SIGTERM");
}

export const sendFixture = {
  followUp: "c0de0000-0000-4000-8000-0000000000d1",
  sent: "c0de0000-0000-4000-8000-0000000000d2",
  sentMessage: "c0de0000-0000-4000-8000-0000000000e1",
};
export const later = "Not available yet";

export function storeFollowUp(updated: number) {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: sendFixture.followUp,
        title: "Fixture: follow-up chat",
        create_time: 1_000_000_000,
        update_time: updated,
        current_node: "g-answer",
        mapping: {
          root: node("root", null, ["g-ask"], null),
          "g-ask": node(
            "g-ask",
            "root",
            ["g-answer"],
            say("g-ask", "user", {
              content_type: "text",
              parts: ["Fixture question before the follow-up."],
            }),
          ),
          "g-answer": node(
            "g-answer",
            "g-ask",
            [],
            say("g-answer", "assistant", {
              content_type: "text",
              parts: ["Fixture answer before the follow-up."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
}
export function storeSent(updated: number) {
  withReplica((replica) =>
    replica.storeBody(
      {
        conversation_id: sendFixture.sent,
        title: "Fixture: sent chat",
        create_time: 1_000_000_000,
        update_time: updated,
        current_node: "f-reply",
        mapping: {
          root: node("root", null, [sendFixture.sentMessage], null),
          [sendFixture.sentMessage]: node(
            sendFixture.sentMessage,
            "root",
            ["f-reply"],
            say(sendFixture.sentMessage, "user", {
              content_type: "text",
              parts: ["Fixture new chat question."],
            }),
          ),
          "f-reply": node(
            "f-reply",
            sendFixture.sentMessage,
            [],
            say("f-reply", "assistant", {
              content_type: "text",
              parts: ["Fixture stored reply."],
            }),
          ),
        },
      },
      "test fixture",
      {},
    ),
  );
}

export const setView = (value: object) =>
  withReplica((replica) =>
    replica.setMeta(
      "view",
      JSON.stringify({ ...JSON.parse(replica.meta("view") ?? "{}"), ...value }),
    ),
  );
export const resetView = () =>
  setView({
    theme: "system",
    ctrlEnterToSend: false,
    power: null,
    unread: [],
    pins: [],
    organisation: "project",
    chat: null,
  });
export const storedView = () =>
  withReplica(
    (replica) =>
      JSON.parse(replica.meta("view") ?? "{}") as {
        sidebar?: boolean;
        organisation?: string;
        chat?: string | null;
      },
  );
export const viewPosts = () =>
  requests
    .filter(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname === "/api/view",
    )
    .map(
      (request) =>
        JSON.parse(request.postData ?? "null") as {
          power?: string;
          unread?: { id: string }[];
        },
    )
    .filter((value) => !("chat" in value) && !("sidebar" in value));

export type Input = {
  kind: "next" | "regenerate" | "retry";
  operation: string;
  conversationId: string | null;
  parentId: string | null;
  text?: string;
  replaces?: string;
  power?: string | null;
  branchFrom?: { conversation: string; message: string };
  attachments?: object[];
  temporary?: "personalized" | "unpersonalized" | null;
};
export type Action = {
  kind: string;
  id?: string;
  operation?: string;
  project?: string | null;
  deleteFiles?: boolean;
  node?: string;
};
export const posted: Input[] = [];
export const sendPosts = () =>
  requests.filter(
    (request) =>
      request.method === "POST" &&
      new URL(request.url).pathname === "/api/send",
  );
export const operationPosts = () =>
  requests
    .filter(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname === "/api/operation",
    )
    .map((request) => JSON.parse(request.postData ?? "null") as Action);
export const toasts = `[...document.querySelectorAll('[data-sonner-toast]')].map(el => el.textContent.replace(/\\s+/g, ' ')).join(' | ')`;
export const reply = (operation: string) =>
  `document.querySelector('#message-cos-${operation}')`;
export const status = (operation: string) =>
  `${reply(operation)}?.querySelector('.status-description')?.textContent.trim()`;
export const progress = (operation: string) =>
  `${reply(operation)}?.querySelector('[role=status][aria-label="Reply in progress"]')`;
export const progressWords = (operation: string) =>
  `Number(${progress(operation)}?.querySelector('.cos-progress-words')?.textContent.match(/^(\\d+) words?$/)?.[1] ?? -1)`;
export const progressSeconds = (operation: string) =>
  `(([minutes, seconds]) => Number(minutes) * 60 + Number(seconds))((${progress(operation)}?.querySelector('.cos-progress-time')?.textContent.trim() ?? '').split(':'))`;
export const onlyProgress = (operation: string) =>
  `(() => { const box = ${reply(operation)}?.querySelector('#response-content-container'); const row = ${progress(operation)}; return Boolean(box && row) && box.children.length === 1 && box.children[0] === row; })()`;
export const retry = (operation: string) =>
  `${reply(operation)}?.querySelector('button[aria-label="Retry: ${later}"]')?.disabled === true`;
export const retryButton = (operation: string) =>
  `${reply(operation)}?.querySelector('.cos-retry-button[aria-label="Retry"]')`;
export const row = (id: string, mark: string) =>
  `Boolean(document.querySelector(':is(#sidebar-pinned-content, #sidebar-chats-content) a[href="/c/${id}"] [aria-label="${mark}"]'))`;
export const messageOf = (operation: string) =>
  `${operation.slice(0, 8)}-0000-4000-8000-000000000000`;
export const operation = (
  event: Omit<Item, "sent" | "parent" | "kind" | "at">,
) => inject({ kind: "operation", ...event });

export async function typeAndSend(words: string) {
  await click(base.composer);
  await chord("a", "KeyA", 65, 2);
  await chord("Backspace", "Backspace", 8, 0);
  await until("empty composer", `${base.composerText}.trim() === ''`);
  await command("Input.insertText", { text: words });
  await until("send enabled", `${base.send} && !${base.send}.disabled`);
  await press("Enter");
}
export async function fakeSend(words: string) {
  const count = posted.length;
  await typeAndSend(words);
  for (
    const deadline = Date.now() + 5000;
    posted.length === count && Date.now() < deadline;
  )
    await pause(50);
  const input = posted.at(-1)!;
  assert.equal(posted.length, count + 1, "The page sent no send request.");
  assert.equal(input.kind, "next");
  assert.equal(input.text, words);
  await until("pending mark", `${status(input.operation)} === 'Pending'`);
  await until(
    "composer cleared on the receipt",
    `${base.composerText}.trim() === ''`,
  );
  return input;
}
