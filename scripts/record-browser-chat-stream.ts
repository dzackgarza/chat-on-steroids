import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";

const output = process.argv[2] ?? "";
const prompt = process.argv[3] ?? "";
const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!output || !prompt || !browser) {
  console.error("Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/record-browser-chat-stream.ts OUTPUT_DIRECTORY PROMPT");
  console.error("Sends PROMPT as a new chat through the page of the running browser chat at http://127.0.0.1:8780/ in an isolated headless Chromium, and writes the event stream, DOM dumps and screenshots of the reply. Prints the id of the new chat; delete that chat afterwards.");
  process.exit(2);
}
const origin = "http://127.0.0.1:8780";
const atRest = ["notSent", "refused", "recoveryEnded", "unknownAnswer", "terminalConfirmed"];
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const profile = mkdtempSync(path.join(os.tmpdir(), "cos-record-"));
const chrome = spawn(browser, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
  "--disable-gpu", "--disable-background-networking", "--disable-component-update", "about:blank"], { stdio: "ignore" });
process.once("exit", () => { chrome.kill("SIGTERM"); rmSync(profile, { recursive: true, force: true }); });

async function main() {
  let devtools = 0;
  for (const deadline = Date.now() + 20_000; !devtools && Date.now() < deadline; await pause(200))
    devtools = Number((() => { try { return readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { return ""; } })());
  const opened = await CdpConnection.open(devtools);
  if (!opened.ok) throw new Error(`The headless Chromium gave no DevTools connection: ${opened.message}`);
  const made = await CdpPage.open(opened.connection);
  if (!made.ok) throw new Error("The headless Chromium opened no page.");
  const page = made.page;
  const evaluate = async (expression: string) => {
    const result = await page.evaluate(expression);
    if (!result.ok) throw new Error(`${expression.slice(0, 80)}: ${result.message}`);
    return result.value;
  };
  const until = async (label: string, expression: string, ms: number) => {
    for (const deadline = Date.now() + ms; !(await evaluate(expression)); await pause(200))
      if (Date.now() > deadline) throw new Error(`${label}: not reached in ${ms / 1000} s.`);
  };

  await page.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.send("Page.navigate", { url: `${origin}/` });
  await until("the page", `Boolean(document.querySelector('#chat-input')) && Boolean(document.querySelector('meta[name=cos-chat-nonce]'))`, 30_000);
  const nonce = String(await evaluate(`document.querySelector('meta[name=cos-chat-nonce]').content`));
  const { draft } = await (await fetch(`${origin}/api/draft?chat=new`, { headers: { "x-cos-chat": nonce } })).json() as { draft: { text: string } | null };
  if (draft?.text) throw new Error("The new chat of the running app has a draft; the recording would replace it. Nothing was sent.");

  type Event = { kind: string; operation?: string; chat?: string | null; message?: string; state?: string; text?: string; reason?: string | null };
  const events: { at: number; event: Event }[] = [];
  let start = 0;
  const subscription = new AbortController();
  const stream = await fetch(`${origin}/api/events?key=${nonce}`, { signal: subscription.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of stream.body!) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block.split("\n").filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
          if (data && start) events.push({ at: Date.now() - start, event: JSON.parse(data) });
        }
      }
    } catch (error) {
      if (!subscription.signal.aborted) throw error;
    }
  })();

  await page.send("Runtime.evaluate", { expression: `document.querySelector('#chat-input').focus()` });
  await page.send("Input.insertText", { text: prompt });
  start = Date.now();
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });

  const dumps: { at: number; html: string }[] = [];
  const shots: { at: number; data: Buffer }[] = [];
  const reply = `[...document.querySelectorAll('#messages-container div[id^="message-"]')].at(-1)`;
  const capture = async () => {
    const at = Date.now() - start;
    const html = await evaluate(`${reply}?.outerHTML ?? ''`);
    dumps.push({ at, html: String(html) });
    await evaluate(`${reply}?.scrollIntoView({ block: 'end' }) ?? null`);
    const image = await page.send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
    if (!image.ok) throw new Error(`The screenshot at ${at} ms failed: ${image.message}`);
    shots.push({ at, data: Buffer.from(String(image.result["data"]), "base64") });
  };
  const ended = () => events.some(({ event }) => event.kind === "operation" && atRest.includes(event.state ?? ""));
  while (!ended() && Date.now() - start < 15 * 60_000) {
    await capture();
    await pause(5000);
  }
  if (!ended()) throw new Error("The reply did not come to rest in 15 minutes. No fixture was written; delete the chat of the send.");
  await pause(3000);
  await capture();
  subscription.abort();

  const operation = events.find(({ event }) => event.kind === "operation")?.event;
  const chat = events.map(({ event }) => event.chat).find(Boolean) ?? null;
  const shown = await (await fetch(`${origin}/api/chat?id=${chat}`, { headers: { "x-cos-chat": nonce } })).json() as { currentId: string; messages: { id: string; text: string }[] };
  const stored = shown.messages.find(message => message.id === shown.currentId)?.text;
  if (stored === undefined) throw new Error(`The service gives no current message for chat ${chat}. No fixture was written; delete the chat.`);
  const ids = [...new Set([chat, operation?.operation, ...events.map(({ event }) => event.message)].filter((id): id is string => Boolean(id)))];
  const names = new Map(ids.map((id, index) => [id, ["CHAT", "OPERATION"][index] ?? `MESSAGE-${index - 1}`]));
  const anonymous = (text: string) => ids.reduce((value, id) => value.replaceAll(id, names.get(id)!), text)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID");
  const compact = (html: string) => anonymous(html.replace(/<!---->/g, "").replace(/(<mjx-container[^>]*>)[\s\S]*?(<\/mjx-container>)/g, "$1$2"));
  let before = "";
  const recorded = events.map(({ at, event }) => {
    if (event.kind !== "operation") return { at, kind: event.kind };
    const { text, ...fields } = event;
    const named = JSON.parse(anonymous(JSON.stringify(fields))) as Event;
    if (text === undefined) return { at, ...named };
    const entry = text.startsWith(before) ? { at, ...named, append: text.slice(before.length) } : { at, ...named, text };
    before = text;
    return entry;
  });

  const about = "Events of GET /api/events of the browser chat service for one reply, in order, with the arrival time in milliseconds after the send; dom/ and shots/ hold the DOM and screenshots of the reply at those times; stored is the text of the reply that the service gives for the chat at the end. Made by scripts/record-browser-chat-stream.ts: it sends the prompt through the composer of the running app in a headless Chromium. The ids are replaced by names; an event other than an operation keeps only its kind; a text holds only what it adds to the text before it.";
  mkdirSync(path.join(output, "dom"), { recursive: true });
  mkdirSync(path.join(output, "shots"), { recursive: true });
  writeFileSync(path.join(output, "events.json"), `${JSON.stringify({ about, prompt, stored, events: recorded }, null, 1)}\n`);
  for (const { at, html } of dumps) writeFileSync(path.join(output, "dom", `${String(at).padStart(6, "0")}.html`), `${compact(html)}\n`);
  for (const { at, data } of shots) writeFileSync(path.join(output, "shots", `${String(at).padStart(6, "0")}.jpg`), data);
  console.log(JSON.stringify({ chat, events: recorded.length, dumps: dumps.length, shots: shots.length, state: recorded.at(-1) }));
  opened.connection.close();
  process.exit(0);
}
void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
