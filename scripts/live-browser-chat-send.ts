import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { openReplica } from "../src/main/browser-chat/replica.js";
import { sendPauses, startSends, type Post } from "../src/main/browser-chat/send.js";
import { pagePauses, startSync } from "../src/main/browser-chat/sync.js";
import { z } from "zod";
import { openStream, openTransport, sessionPath } from "../src/main/browser-chat/transport.js";

const output = process.argv[2] ?? "";
const prompt = process.argv[3] ?? "";
const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!output || !prompt || !browser) {
  console.error("Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/live-browser-chat-send.ts EVENTS_FILE PROMPT");
  console.error("Sends PROMPT as a new ChatGPT chat through the send operation of the browser chat service, with the session of the app and a new replica in a temporary directory. Checks that the text of each streaming event extends the text before it and is a prefix of the text part of the message that the chat shows after the send, then deletes the chat. EVENTS_FILE gets each request path of the send, each data line of its streams and each operation event, unredacted, for a failure to be read.");
  process.exit(2);
}

const storedBody = z.object({ mapping: z.record(z.string(), z.object({ message: z.object({ content: z.object({ parts: z.array(z.json()).optional() }) }).nullish() })) });

async function main() {
  const file = sessionPath();
  const replica = openReplica(path.join(mkdtempSync(path.join(os.tmpdir(), "cos-live-send-")), "live.sqlite"), "live");
  replica.setMeta("complete_list_at", new Date().toISOString());
  const backend = openTransport(file, () => {});
  const sync = startSync(replica, backend, () => {}, pagePauses);
  await sync.idle();
  const texts: string[] = [];
  const states: string[] = [];
  const log: { at: number; kind: string; data: string }[] = [];
  const start = Date.now();
  const upstream = openStream(() => {});
  const post: Post = async (route, headers, body, ids) => {
    log.push({ at: Date.now() - start, kind: "request", data: route });
    const answer = await upstream(route, headers, body, ids);
    const events = answer.events;
    if (events === null) return answer;
    return { ...answer, events: (async function* () { for await (const data of events) { log.push({ at: Date.now() - start, kind: "line", data }); yield data; } })() };
  };
  const sends = startSends(replica, sync, pageChallenge(file, browser, []), post, event => {
    if (event.kind !== "operation") return;
    log.push({ at: Date.now() - start, kind: "operation", data: JSON.stringify({ state: event.state, length: event.text.length }) });
    states.push(event.state);
    if (event.state === "streaming") texts.push(event.text);
  }, sendPauses);
  const operation = crypto.randomUUID();
  sends.submit({ kind: "next", operation, conversationId: null, parentId: null, text: prompt, power: null, branchFrom: null, attachments: [], temporary: null });
  await sends.idle();
  sync.stop();
  const receipt = sends.receipt(operation);
  if (receipt?.chat === null || receipt === null) throw new Error(`The send ended with no chat: ${JSON.stringify({ receipt, states })}`);
  const shown = replica.chat(receipt.chat)?.body?.currentId ?? null;
  const read = await backend("live send acceptance", "GET", `/backend-api/conversation/${receipt.chat}`);
  const parts = shown === null || read.status !== 200 ? undefined : storedBody.parse(read.body).mapping[shown]?.message?.content.parts;
  const reply = typeof parts?.[0] === "string" ? parts[0] : null;
  const removed = await backend("live send acceptance", "DELETE", `/backend-api/conversation/id/${receipt.chat}`);
  writeFileSync(output, `${JSON.stringify({ prompt, reply, log }, null, 1)}\n`);
  const failures = [
    ...(receipt.state === "terminalConfirmed" ? [] : [`the send ended in ${receipt.state}: ${receipt.reason}`]),
    ...(reply === null ? [`the chat shows no text reply after the send (read ${read.status})`] : []),
    ...texts.flatMap((text, index) => reply !== null && reply.startsWith(text) && text.startsWith(texts[index - 1] ?? "") ? [] : [`streaming event ${index} does not extend event ${index - 1} as a prefix of the text part of the shown reply: ${JSON.stringify(text.slice(0, 160))}`]),
    ...(removed.status === 200 ? [] : [`the delete of chat ${receipt.chat} answered ${removed.status}; delete it by hand`]),
  ];
  console.log(JSON.stringify({ state: receipt.state, streamingEvents: texts.length, lastStreamed: texts.at(-1)?.length ?? 0, reply: reply?.length ?? null, deleted: removed.status === 200 }));
  if (failures.length > 0) throw new Error(`${failures.length} failures; the first: ${failures.slice(0, 3).join("\n")}`);
}
void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
