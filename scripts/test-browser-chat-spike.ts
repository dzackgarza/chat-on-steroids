import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CdpConnection, CdpPage, type Json } from "../src/main/scheduled/cdp.js";
import { openReplica } from "../src/main/browser-chat/replica.js";

const env = (name: string) => {
  const value = process.env[name];
  if (!value) {
    console.error(`Set ${name}. Use: COS_SPIKE_INTERFACE=BUILT_DIRECTORY COS_SPIKE_LIBRARY=EXPORT_LIBRARY_ROOT COS_SPIKE_DATA=REPLICA_DIRECTORY COS_SPIKE_CHAT=CONVERSATION_ID COS_SPIKE_SHOTS=SCREENSHOT_DIRECTORY COS_BROWSER_CHAT_CHROME=CHROME just test-script scripts/test-browser-chat-spike.ts`);
    console.error("The service imports the export library into an empty REPLICA_DIRECTORY, which takes about 90 seconds; keep the directory between runs. The conversation must have two shown versions of one message, and mathematics with no dollar sign outside code on its current branch. The screenshots show real chat text: keep the directory out of the repository.");
    process.exit(2);
  }
  return value;
};
const browser = env("COS_BROWSER_CHAT_CHROME");
const origin = "http://127.0.0.1:8780";
const library = path.resolve(env("COS_SPIKE_LIBRARY"));
const shots = path.resolve(env("COS_SPIKE_SHOTS"));
const chatId = env("COS_SPIKE_CHAT");

type Node = { parent?: string | null; children: string[]; message?: {
  author?: { role?: string }; recipient?: string; metadata?: { is_visually_hidden_from_conversation?: boolean };
  content?: { content_type?: string; parts?: (string | object)[] };
} | null };
type Entry = { conversation_id: string; title: string; update_time: number; json_path: string };

const entries: Entry[] = Object.values(JSON.parse(readFileSync(path.join(library, "manifest.json"), "utf8")).entries);
const byFile = new Map(entries.map(entry => [path.join(library, entry.json_path), entry]));
const flagged = (flag: string) => new Set(execFileSync("rg", ["--files-with-matches", "--fixed-strings", `"${flag}": true`, "--glob", "conversation.json", library], { encoding: "utf8" })
  .split("\n").filter(Boolean).map(file => byFile.get(file)!.conversation_id));
const archived = flagged("is_archived");
const starred = flagged("is_starred");
const newestFirst = (list: Entry[]) => list.sort((a, b) => b.update_time - a.update_time).map(entry => entry.title.replace(/\s+/g, " ").trim());
const expected = {
  pinned: newestFirst(entries.filter(entry => starred.has(entry.conversation_id) && !archived.has(entry.conversation_id))),
  archived: newestFirst(entries.filter(entry => archived.has(entry.conversation_id))),
  recents: newestFirst(entries.filter(entry => !starred.has(entry.conversation_id) && !archived.has(entry.conversation_id) && !entry.json_path.startsWith("projects/"))),
  projects: readdirSync(path.join(library, "projects")).map(name => name.replace(/--g-p-[A-Za-z0-9]+$/, "")).sort(),
};
const chat = entries.find(entry => entry.conversation_id === chatId);
assert(chat, "The manifest of the library has no entry for COS_SPIKE_CHAT.");
const body: { current_node: string; mapping: Record<string, Node> } = JSON.parse(readFileSync(path.join(library, chat.json_path), "utf8"));
const shownText = (id: string) => {
  const message = body.mapping[id]!.message;
  const role = message?.author?.role;
  if (!message || (role !== "user" && role !== "assistant") || message.content?.content_type !== "text" ||
      (role === "assistant" && message.recipient !== "all") || message.metadata?.is_visually_hidden_from_conversation) return "";
  return (message.content.parts ?? []).filter(part => typeof part === "string").join("\n");
};
const words = (text: string) => /[A-Za-z][A-Za-z ,']{24,}[A-Za-z]/.exec(text)?.[0] ?? "";
const currentPath: string[] = [];
for (let id: string | null | undefined = body.current_node; id; id = body.mapping[id]!.parent) currentPath.unshift(id);
const shownPath = currentPath.filter(id => shownText(id));
const forkChild = shownPath.find(id => body.mapping[body.mapping[id]!.parent!]!.children.filter(shownText).length > 1);
assert(forkChild, "The COS_SPIKE_CHAT conversation has no message with two shown versions on its current branch.");
const versions = body.mapping[body.mapping[forkChild]!.parent!]!.children;
const otherVersion = versions.find(id => id !== forkChild)!;
const count = (pattern: RegExp) => shownPath.reduce((sum, id) => sum + (shownText(id).replace(/```[\s\S]*?```|`[^`\n]*`/g, "").match(pattern)?.length ?? 0), 0);
const mathematics = { display: count(/\\\[[\s\S]+?\\\]/g), inline: count(/\\\([\s\S]+?\\\)/g) };
assert(mathematics.display > 0 && mathematics.inline > 0, "The COS_SPIKE_CHAT conversation has no display and inline mathematics outside code on its current branch.");
assert.equal(count(/\$/g), 0, "The COS_SPIKE_CHAT conversation has a dollar sign outside code on its current branch: the count of the \\( and \\[ delimiters is then not the count of the formulas.");
const marker = `Spike send ${process.pid} ${Date.now()}`;

type Step = string | { select: string; value: string };
type Base = { prepare: string[]; rows: (section: string) => string; projects: string; openSearch: string; searchInput: string; searchRow: (title: string) => string; openResult: string[];
  openSettings: string[]; closeSettings: string; archived: string[]; archivedRows: string; dark: Step[]; ctrlEnter: string[]; seeVersions: (run: string) => string; versionLabel: string;
  versionContent: string; previousVersion: string; nextVersion: string; currentVersion: string; closeVersions: string; thread: string; composer: string; composerText: string; banner: string; send: string; sendReason: string };
const owMessage = (run: string) => `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(run)}))`;
const settingsTab = (name: string) => `[...document.querySelectorAll('#settings-tabs-container button')].find(el => el.textContent.trim() === ${JSON.stringify(name)})`;
const base: Base = {
  prepare: [`document.querySelector('#sidebar-open-button')`, `document.querySelector('#sidebar-folders-button')`],
  rows: section => `[...document.querySelectorAll('#sidebar-chats-content a[href^="/c/"]')]
    .filter(el => Boolean(el.closest('#sidebar-chats-content > * > *:has(#sidebar-pinned-chats-button)')) === ${section === "Pinned"})
    .map(el => el.getAttribute('aria-label').replace(/\\s+/g, ' ').trim())`,
  projects: `[...document.querySelectorAll('#sidebar-folders-content [id^="folder-"][id$="-button"]:not([id$="-expand-button"])')].map(el => el.textContent.trim())`,
  openSearch: `document.querySelector('#sidebar-search-button')`,
  searchInput: `document.querySelector('[aria-label="Search your workspace"]')`,
  searchRow: title => `[...document.querySelectorAll('#workspace-search-results [role=option]')].find(el => el.querySelector('span').textContent.trim() === ${JSON.stringify(title)})`,
  openResult: [`[...document.querySelectorAll('[aria-label="Search workspace"] button')].find(el => el.textContent.trim().startsWith('Open'))`],
  openSettings: [`document.querySelector('#sidebar [aria-label="Open User Profile Menu"]')`, `[...document.querySelectorAll('[role=menu] button')].find(el => el.textContent.trim().startsWith('Settings'))`],
  closeSettings: `[...document.querySelectorAll('#settings-tabs-container button')].find(el => el.textContent.trim() === 'Back')`,
  archived: [settingsTab("Archived Chats")],
  archivedRows: `[...document.querySelectorAll('[aria-modal=true] a[href^="/c/"]')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`,
  dark: [settingsTab("General"), { select: `document.querySelector('[aria-modal=true] select[aria-label=Theme]')`, value: "dark" }],
  ctrlEnter: [`document.querySelector('#ctrl-enter-to-send-state')?.closest('button')`],
  seeVersions: run => `${owMessage(run)}.querySelector('[aria-label="See versions"]')`,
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
writeFileSync(path.join(runtime, "config/chat-on-steroids/chatgpt-session.json"),
  JSON.stringify({ accessToken: "ended", accountId: "spike-account", cookies: {}, expires: "2020-01-01T00:00:00Z" }));
const socketPath = path.join(runtime, "cos-browser-chat", "http.sock");
const service = spawn(process.execPath, ["--import", "tsx", "src/main/browser-chat/server.ts", path.resolve(env("COS_SPIKE_INTERFACE")), library],
  { env: { ...process.env, XDG_RUNTIME_DIR: runtime, XDG_DATA_HOME: path.resolve(env("COS_SPIKE_DATA")), XDG_CONFIG_HOME: path.join(runtime, "config") },
    stdio: ["ignore", "pipe", "inherit"] });
let serviceLog = "";
service.stdout.on("data", chunk => { serviceLog += chunk; });
const relay = http.createServer((req, res) => {
  const upstream = http.request({ socketPath, path: req.url, method: req.method, headers: req.headers }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
  });
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
const chrome = spawn(browser, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${path.join(runtime, "profile")}`, "--no-first-run",
  "--disable-dev-shm-usage", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "about:blank"], { stdio: "ignore" });
process.once("SIGTERM", () => process.exit(143));
process.once("exit", () => {
  chrome.kill("SIGTERM");
  service.kill("SIGTERM");
  rmSync(runtime, { recursive: true, force: true });
});

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const requests: { id: string; url: string; method: string; postData: string | null; status: number | null }[] = [];
const pageErrors: string[] = [];
let page: CdpPage;
let connection = null as CdpConnection | null;
let shot = 0;

async function evaluate(expression: string): Promise<Json> {
  const result = await page.evaluate(expression);
  assert(result.ok, `The page could not evaluate ${expression.slice(0, 120)}: ${result.ok ? "" : result.message}`);
  return result.value;
}
async function until(label: string, expression: string) {
  let last = await page.evaluate(expression);
  for (const deadline = Date.now() + 20_000; Date.now() < deadline && !(last.ok && last.value); last = await page.evaluate(expression)) await pause(200);
  if (last.ok && last.value) return;
  assert(last.ok, `${label}: ${last.ok ? "" : last.message}`);
  assert.deepEqual(pageErrors, [], `${label}: not reached, and the page threw.`);
  await screenshot(`timeout-${label.replace(/\W+/g, "-").slice(0, 40)}`);
  assert.fail(`${label}: not reached in 20 seconds.`);
}
async function command(method: string, params: { [key: string]: Json }) {
  const reply = await page.send(method, params);
  assert(reply.ok, `${method}: ${reply.ok ? "" : reply.message}`);
  return reply.result;
}
async function screenshot(name: string) {
  const { data } = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(shots, `${String(++shot).padStart(2, "0")}-${name}.png`), Buffer.from(String(data), "base64"));
}
async function screenshots(name: string) {
  const sidebar = `!document.querySelector('#sidebar-open-button')`;
  const open = await evaluate(sidebar);
  for (const width of [1440, 500]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await pause(300);
    await screenshot(`${name}-${width}`);
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await pause(300);
  if (open && !(await evaluate(sidebar))) await click(`document.querySelector('#sidebar-open-button')`);
  await until("sidebar after the screenshots", open ? sidebar : "true");
}
async function click(element: string) {
  await until(`control ${element.slice(0, 80)}`, `Boolean(${element})`);
  const centre = `(() => { const el = ${element}; el.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = el.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; })()`;
  let at = await evaluate(centre);
  for (let next = (await pause(100), await evaluate(centre)); !isDeepStrictEqual(at, next); next = (await pause(100), await evaluate(centre))) at = next;
  assert(Array.isArray(at));
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0]!, y: at[1]!, button: "none" });
  await pause(100);
  for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { type, x: at[0]!, y: at[1]!, button: "left", clickCount: 1 });
}
async function press(key: "Enter", modifiers = 0) {
  const windowsVirtualKeyCode = 13;
  await command("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode, modifiers, text: "\r" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode, modifiers });
}
async function chord(key: string, code: string, windowsVirtualKeyCode: number, modifiers: number) {
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode, modifiers });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers });
}
const text = (element: string) => `${element}.textContent.replace(/\\s+/g, ' ')`;
const sends = () => requests.filter(request => request.method === "POST" && new URL(request.url).pathname !== "/api/draft");

const fixture = { untrusted: "c0de0000-0000-4000-8000-00000000000a", partial: "c0de0000-0000-4000-8000-00000000000b", operation: "c0de0000-0000-4000-8000-0000000000c0" };
const hostile = [
  "Fixture answer start.",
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
const unknownContent = { content_type: "tether_quote", domain: "example.invalid", title: "Quoted page", text: "fixture quote", url: "https://example.invalid/quote", tether_id: null };
function storeFixtures() {
  const replica = openReplica(path.join(path.resolve(env("COS_SPIKE_DATA")), "chat-on-steroids/browser-chat/spike-account.sqlite"), "spike-account");
  const node = (id: string, parent: string | null, children: string[], message: object | null) => ({ id, parent, children, message });
  const say = (id: string, role: string, content: object, extra: object = {}) => ({ id, author: { role }, recipient: "all", content, ...extra });
  replica.storeBody({
    conversation_id: fixture.untrusted, title: "Fixture: untrusted content", create_time: 1_000_000_000, update_time: 1_000_000_001, current_node: "answer",
    mapping: {
      root: node("root", null, ["ask"], null),
      ask: node("ask", "root", ["quote"], say("ask", "user", { content_type: "text", parts: ["Show the fixture."] })),
      quote: node("quote", "ask", ["answer"], say("quote", "assistant", unknownContent)),
      answer: node("answer", "quote", [], say("answer", "assistant", { content_type: "text", parts: [hostile] }, { metadata: { content_references: [
        { type: "grouped_webpages", items: [{ title: "Fixture source one", url: "https://example.invalid/one", snippet: "first fixture snippet" }] },
        { type: "sources_footnote", sources: [{ title: "Fixture source two", url: "https://example.invalid/two", attribution: "example" }] },
      ] } })),
    },
  }, "test fixture", {});
  replica.storeBody({
    conversation_id: fixture.partial, title: "Fixture: partly loaded", create_time: 1_000_000_000, update_time: 1_000_000_000, current_node: "later",
    mapping: {
      kept: node("kept", "not-stored", ["later"], say("kept", "user", { content_type: "text", parts: ["Fixture question after the missing part."] })),
      later: node("later", "kept", [], say("later", "assistant", { content_type: "text", parts: ["Fixture reply after the missing part."] })),
    },
  }, "test fixture", {});
  replica.log("transition", { chat: fixture.partial, operation: fixture.operation }, { machine: "Mutation", kind: "rename", from: "pending", to: "accepted", evidence: "fixture: the request answered 200" });
  replica.log("reconciliation", { operation: fixture.operation }, { differed: "fixture: a record of the operation with no chat" });
  replica.close();
}

test("the service serves the built interface on its private socket and the page opens", async () => {
  await mkdir(shots, { recursive: true });
  for (const deadline = Date.now() + 120_000; !serviceLog.includes("listening"); await pause(200)) {
    assert.equal(service.exitCode, null, "The service ended before it opened its socket.");
    assert(Date.now() < deadline, "The service did not open its socket in 120 seconds.");
  }
  storeFixtures();
  relay.listen(8780, "127.0.0.1");
  await once(relay, "listening");
  let port = 0;
  for (const deadline = Date.now() + 20_000; !port && Date.now() < deadline; await pause(200))
    port = Number((await readFile(path.join(runtime, "profile", "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
  const opened = await CdpConnection.open(port);
  assert(opened.ok, "The isolated browser gave no DevTools connection.");
  connection = opened.connection;
  const made = await CdpPage.open(connection);
  assert(made.ok, "The isolated browser opened no page.");
  page = made.page;
  page.subscribe(event => {
    if (event.method === "Network.requestWillBeSent") {
      const request = event.params["request"] as { url: string; method: string; postData?: string };
      if (!request.url.startsWith("data:")) requests.push({ id: String(event.params["requestId"]), url: request.url, method: request.method, postData: request.postData ?? null, status: null });
    }
    if (event.method === "Network.responseReceived") {
      const request = requests.findLast(request => request.id === event.params["requestId"]);
      if (request) request.status = (event.params["response"] as { status: number }).status;
    }
    if (event.method === "Runtime.exceptionThrown")
      pageErrors.push(String((event.params["exceptionDetails"] as { exception?: { description?: string } }).exception?.description));
  });
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url: origin });
});

test("the sidebar shows the pinned chats, the projects and the recent chats of the library", async () => {
  for (const control of base.prepare) await click(control);
  await until("sidebar lists", `(${base.rows("Recents")} ?? []).length >= 100 && (${base.rows("Pinned")} ?? []).length > 0 && ${base.projects}.length > 0`);
  await screenshot("sidebar");
  assert.deepEqual(await evaluate(base.rows("Pinned")), expected.pinned);
  assert.deepEqual((await evaluate(base.projects) as string[]).toSorted(), expected.projects);
  assert.deepEqual((await evaluate(base.rows("Recents")) as string[]).slice(0, 100), expected.recents.slice(0, 100));
});

test("the ended session shows the one banner Sign-in necessary, and Send is disabled with its reason", async () => {
  await until("banner", `${text(base.banner)}.includes('Sign-in necessary')`);
  assert.equal(await evaluate(`document.querySelectorAll('nav [role=alert]').length`), 1);
  assert.equal(await evaluate(`${text(base.banner)}.trim()`),
    "Sign-in necessary The session ended; cached chats are readable; sign in to ChatGPT in Chromium. No request was sent.");
  await screenshots("banner-sign-in");
});

test("search finds the conversation by text of a message and opens it at the first message that holds the text", async () => {
  const phrase = words(shownText(shownPath.findLast(id => words(shownText(id)))!));
  const tokens = (value: string) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ");
  const matched = shownPath.find(id => ` ${tokens(shownText(id))} `.includes(` ${tokens(phrase)} `))!;
  await click(base.openSearch);
  await click(base.searchInput);
  await command("Input.insertText", { text: phrase });
  await until("search result", `Boolean(${base.searchRow(chat.title)})`);
  await screenshot("search");
  assert.equal(await evaluate(`${text(base.searchRow(chat.title))}.toLowerCase().includes(${JSON.stringify(phrase.toLowerCase())})`), true,
    "The result row of the conversation does not show the text fragment that has the phrase.");
  for (const control of [base.searchRow(chat.title), ...base.openResult]) await click(control);
  await until("conversation at the matched message", `location.search === ${JSON.stringify(`?message=${matched}`)} &&
    (box => box !== undefined && box.top < innerHeight && box.bottom > 0)(document.getElementById(${JSON.stringify(`message-${matched}`)})?.getBoundingClientRect())`);
  await screenshots("search-opened");
});

test("the conversation shows its current branch with MathJax mathematics", async () => {
  await screenshot("conversation");
  await until("first message", `(thread => { thread.scrollTo(0, 0); return thread.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(words(shownText(shownPath.find(id => words(shownText(id)))!)))}); })(${base.thread})`);
  for (const id of shownPath.filter(id => words(shownText(id))))
    assert.equal(await evaluate(`${text(base.thread)}.includes(${JSON.stringify(words(shownText(id)))})`), true, `Message ${shownPath.indexOf(id) + 1} of the current branch is not shown.`);
  assert.equal(await evaluate(`${base.thread}.querySelectorAll('mjx-container[display="true"]').length`), mathematics.display);
  assert.equal(await evaluate(`${base.thread}.querySelectorAll('mjx-container:not([display])').length`), mathematics.inline);
  assert.equal(await evaluate(`${base.thread}.querySelectorAll('mjx-container [data-mjx-error]').length`), 0);
  await evaluate(`${base.thread}.querySelector('mjx-container[display="true"]').scrollIntoView({ block: 'center' })`);
  await pause(500);
  await screenshot("mathematics");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await pause(500);
  await screenshot("mathematics-narrow");
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await pause(500);
});

test("See versions opens the other version of a message in the Versions dialog with no request and no change of the thread", async () => {
  const [shown, other] = [words(shownText(forkChild)), words(shownText(otherVersion))];
  const before = requests.length;
  await click(base.seeVersions(shown));
  await until("versions dialog", `${text(base.versionContent)}.includes(${JSON.stringify(shown)})`);
  assert.equal(await evaluate(base.versionLabel), "Current version");
  await click(versions.indexOf(otherVersion) < versions.indexOf(forkChild) ? base.previousVersion : base.nextVersion);
  await until("other version", `${text(base.versionContent)}.includes(${JSON.stringify(other)})`);
  assert.equal(await evaluate(base.versionLabel), `Version ${versions.indexOf(otherVersion) + 1}`);
  await screenshots("other-version");
  await click(base.currentVersion);
  await until("current version again", `${base.versionLabel} === "Current version"`);
  await click(base.closeVersions);
  await until("versions dialog closed", `!document.querySelector('#cos-versions')`);
  assert.equal(await evaluate(`${text(base.thread)}.includes(${JSON.stringify(shown)})`), true);
  assert.equal(await evaluate(`${text(base.thread)}.includes(${JSON.stringify(other)})`), false);
  assert.deepEqual(requests.slice(before).map(({ method, url }) => `${method} ${url}`).filter(line => line.includes(`${origin}/api/`)), []);
});

test("the settings view changes the theme and lists the archived chats", async () => {
  for (const control of [...base.openSettings, ...base.archived]) await click(control);
  await until("archived list", `${base.archivedRows}.length > 0`);
  await screenshot("settings");
  assert.deepEqual(await evaluate(base.archivedRows), expected.archived.slice(0, 100));
  assert.equal(await evaluate(`document.documentElement.classList.contains('dark')`), false);
  for (const step of base.dark) {
    if (typeof step === "string") await click(step);
    else {
      await until(`control ${step.select.slice(0, 80)}`, `Boolean(${step.select})`);
      await evaluate(`(select => { select.value = ${JSON.stringify(step.value)}; select.dispatchEvent(new Event('change', { bubbles: true })); })(${step.select})`);
    }
  }
  await until("dark theme", `document.documentElement.classList.contains('dark')`);
  for (const control of base.ctrlEnter) await click(control);
  await screenshot("settings-dark");
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("Send is disabled with its reason in both send keys, and the composer keeps the text", async () => {
  await click(base.composer);
  await chord("a", "KeyA", 65, 2);
  await chord("Backspace", "Backspace", 8, 0);
  await until("empty composer", `${base.composerText}.trim() === ''`);
  await command("Input.insertText", { text: marker });
  await press("Enter");
  await press("Enter", 2);
  await pause(500);
  assert.deepEqual(sends(), [], "A key sent the message while Send is disabled.");
  assert.equal(await evaluate(`${base.send}.disabled`), true);
  const reason = "Send is disabled. Sign-in necessary: The session ended; cached chats are readable; sign in to ChatGPT in Chromium. No request was sent. The draft is kept.";
  assert.equal(await evaluate(`${base.send}.getAttribute('aria-label')`), `Send message: ${reason}`);
  assert.equal(await evaluate(`${text(base.sendReason)}.trim()`), reason);
  assert.equal(await evaluate(`${base.composerText}.trim()`), marker);
  await screenshots("send-disabled");
});

test("Ctrl+Alt+U opens the empty Activity view, and Ctrl+Shift+L gives the reason in place of an archive", async () => {
  const before = requests.length;
  await chord("u", "KeyU", 85, 1 | 2);
  await until("activity view", `${text(`document.querySelector('#cos-activity')`)}.includes('No chat is running, waits for input or is unread.')`);
  await screenshots("activity");
  await chord("Escape", "Escape", 27, 0);
  await until("activity view closed", `!document.querySelector('#cos-activity')`);
  await chord("L", "KeyL", 76, 2 | 8);
  await until("archive reason", `[...document.querySelectorAll('[data-sonner-toast]')].some(el => el.textContent.includes('Archive: Sign-in necessary'))`);
  assert.deepEqual(requests.slice(before).filter(request => request.method === "POST").map(({ url }) => url), []);
});

let outage = [0, 0];
test("a lost event subscription shows Local connection lost until it connects again", async () => {
  outage = [requests.length, 0];
  relay.close();
  relay.closeAllConnections();
  await until("lost banner", `${text(base.banner)}.includes('Local connection lost')`);
  assert.equal(await evaluate(`${text(base.banner)}.trim()`),
    "Local connection lost The interface lost the service; it connects again; sends are disabled until then.");
  assert.equal(await evaluate(`${base.send}.getAttribute('aria-label').includes('Local connection lost')`), true);
  await screenshots("banner-lost");
  relay.listen(8780, "127.0.0.1");
  await once(relay, "listening");
  await until("banner after the return", `${text(base.banner)}.includes('Sign-in necessary')`);
  outage[1] = requests.length;
  assert.deepEqual(serviceLog.split("\n").filter(line => line.startsWith("{")), [], "The service received a send.");
});

const thread = (id: string) => `document.querySelector('#messages-container')?.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(id)})`;
async function openChat(id: string, shown: string) {
  await chord("k", "KeyK", 75, 2);
  await click(base.searchInput);
  await chord("a", "KeyA", 65, 2);
  await command("Input.insertText", { text: id });
  await until("result of the id", `${text(base.searchRow("Open the chat with this id"))}.includes(${JSON.stringify(id)})`);
  for (const control of [base.searchRow("Open the chat with this id"), ...base.openResult]) await click(control);
  await until(`chat ${id}`, thread(shown));
}

test("chat content with script, remote images, frames, fonts and media renders as text, and its sources and unknown content show", async () => {
  await openChat(fixture.untrusted, "Fixture answer end.");
  assert.equal(await evaluate(`window.__cosInjected === undefined`), true);
  assert.equal(await evaluate(`document.querySelectorAll('#messages-container script, #messages-container iframe, #messages-container video, #messages-container audio, #messages-container style, #messages-container img[src^="http"], #messages-container a[href^="javascript"]').length`), 0);
  assert.equal(await evaluate(`${text(base.thread)}.includes('<img src="https://example.invalid/pixel.png"')`), true, "the HTML of the chat shows as its text");
  await click(`document.querySelector('#messages-container [aria-label="Toggle 2 sources"]')`);
  await until("source list", `Boolean(document.querySelector('[id$="-answer-1"][id^="source-"]'))`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[id^="source-"][id*="-answer-"]')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`),
    ["1 Fixture source one", "2 Fixture source two"]);
  assert.equal(await evaluate(`document.querySelectorAll('#messages-container img:not([src^="/"]):not([src^="data:"])').length`), 0, "the source list loads no favicon");
  assert.equal(await evaluate(`${text(`document.querySelector('#cos-unknown-quote')`)}.trim()`), "Unknown content: tether_quote");
  await click(`document.querySelector('#cos-unknown-quote button, #cos-unknown-quote [class*=cursor-pointer]')`);
  await until("unknown content opened", `${text(`document.querySelector('#cos-unknown-quote')`)}.includes('"domain": "example.invalid"')`);
  await screenshots("untrusted-content");
});

test("a partly loaded chat shows its known messages and a line where content is missing", async () => {
  await openChat(fixture.partial, "Fixture reply after the missing part.");
  assert.equal(await evaluate(`${text(`document.querySelector('#cos-gap-kept')`)}.trim()`),
    "Messages before this point are not in the local copy. Refresh reads the whole chat from ChatGPT.");
  await until("freshness line", `[...document.querySelectorAll('[role=status]')].some(el => el.textContent.includes('Partly loaded'))`);
  await screenshot("partly-loaded");
});

test("Settings has the groups of ui.md section 9 with read times, disabled reads, project Synchronize and the log of one operation", async () => {
  const before = requests.length;
  if (await evaluate(`Boolean(document.querySelector('#sidebar-open-button'))`)) await click(`document.querySelector('#sidebar-open-button')`);
  for (const control of base.openSettings) await click(control);
  await until("settings tabs", `document.querySelectorAll('#settings-tabs-container [role=tab]').length > 0`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#settings-tabs-container [role=tab]')].map(el => el.textContent.trim())`),
    ["General", "Keyboard", "Personalization", "Data Controls", "Usage", "Archived Chats", "Shared links", "Cache", "Synchronize", "Activity log", "Account"]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#tab-general label')].map(el => el.textContent.trim())`), ["Theme", "Enter Key Behavior"]);
  await click(settingsTab("Shared links"));
  await until("shared links group", `document.querySelector('#tab-cos_shared button')?.textContent.trim() === 'Not yet available (T013)'`);
  await click(settingsTab("Account"));
  await until("account group", `document.querySelector('#cos-session-state')?.textContent.trim() === 'sign-in necessary'`);
  assert.equal(await evaluate(`Boolean(document.querySelector('#cos-sign-in-step'))`), true);
  assert.match(await evaluate(`${text(`document.querySelector('#cos-account-error')`)}.trim()`) as string,
    /^The last read from ChatGPT failed: \/backend-api\/conversation\/init failed: The ChatGPT session in .* ended at .*\. The values below are from the last read that succeeded\.$/);
  assert.equal(await evaluate(`[...document.querySelectorAll('#tab-cos_account button')].find(el => el.textContent.trim() === 'Refresh').disabled`), true);
  await screenshot("settings-account");
  await click(settingsTab("Usage"));
  await until("usage group", `${text(`document.querySelector('#tab-cos_usage')`)}.includes('The service has not read the usage of the account from ChatGPT.')`);
  await click(settingsTab("Personalization"));
  await until("personalization group", `[...document.querySelectorAll('#tab-cos_personalization button')].length === 2`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#tab-cos_personalization button')].every(el => el.disabled && el.textContent.trim() === 'Not yet available (T013)')`), true);
  await click(settingsTab("Synchronize"));
  await until("project choice", `document.querySelectorAll('#cos-sync-project option').length === ${expected.projects.length}`);
  assert.equal(await evaluate(`[...document.querySelectorAll('#tab-cos_sync button')].every(el => el.disabled)`), true);
  assert.equal(await evaluate(`${text(`document.querySelector('#tab-cos_sync')`)}.includes('Synchronize is disabled. Sign-in necessary: sign in to ChatGPT in Chromium.')`), true);
  await screenshot("settings-synchronize");
  await click(settingsTab("Activity log"));
  await click(`document.querySelector('#tab-cos_log button[aria-label="Records of the operation ${fixture.operation}"]')`);
  await until("operation records", `${text(`document.querySelector('#cos-log-scope')`)}.trim() === ${JSON.stringify(`Records of the operation ${fixture.operation}`)}`);
  await until("both records", `${text(`document.querySelector('#tab-cos_log')`)}.includes('fixture: a record of the operation with no chat')`);
  assert.equal(await evaluate(`${text(`document.querySelector('#tab-cos_log')`)}.includes('fixture: the request answered 200')`), true);
  await screenshot("settings-operation-log");
  assert(requests.slice(before).some(request => request.url === `${origin}/api/log?operation=${fixture.operation}&offset=0`));
  assert.deepEqual(requests.slice(before).filter(request => request.method === "POST").map(({ url }) => url), []);
  await click(base.closeSettings);
  await until("settings closed", `!${base.closeSettings}`);
});

test("the page made requests to the private origin only and the service opened no network socket", async () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual([...new Set(requests.map(request => new URL(request.url).origin))], [origin]);
  assert.deepEqual(requests.filter((request, index) => (index < outage[0]! || index >= outage[1]!) && (request.status === null || request.status >= 400))
    .map(({ url, status }) => ({ url, status })), []);  assert.equal(execFileSync("ss", ["--no-header", "--tcp", "--udp", "--all", "--processes"], { encoding: "utf8" })
    .split("\n").filter(line => line.includes(`pid=${service.pid},`)).join("\n"), "");
  console.log(`${requests.length} requests, all to ${origin}. Screenshots: ${shots}`);
});
after(() => {
  relay.closeAllConnections();
  relay.close();
  connection?.close();
  chrome.kill("SIGTERM");
  service.kill("SIGTERM");
});
