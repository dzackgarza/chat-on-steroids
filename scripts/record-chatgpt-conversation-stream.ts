import { writeFileSync } from "node:fs";
import { z } from "zod";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { openStream, openTransport, sessionPath } from "../src/main/browser-chat/transport.js";
import { browserChatBodyFrom } from "../src/main/scheduled/records.js";

const output = process.argv[2] ?? "";
const prompt = process.argv[3] ?? "";
const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!output || !prompt || !browser) {
  console.error("Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/record-chatgpt-conversation-stream.ts OUTPUT_FILE PROMPT");
  console.error("Sends PROMPT as a new ChatGPT chat with the session of the app, as the browser chat service sends it, and writes each data line of the f/conversation stream with its arrival time and the stored reply. Then it deletes the chat. Ids and tokens are replaced by names.");
  process.exit(2);
}

const storedBody = z.object({ mapping: z.record(z.string(), z.object({ message: z.object({ content: z.object({ parts: z.array(z.json()).optional() }) }).nullish() })) });
const step = z.object({ p: z.string(), o: z.string(), v: z.json().optional() });
const line = z.object({
  type: z.string().optional(), conversation_id: z.string().optional(), title: z.string().optional(), c: z.number().optional(),
  p: z.string().optional(), o: z.string().optional(), v: z.json().optional(),
});
const started = z.object({ message: z.object({
  id: z.string(), author: z.object({ role: z.string() }), recipient: z.string().nullish(), channel: z.string().nullish(),
  content: z.object({ content_type: z.string(), parts: z.array(z.json()).optional() }),
  metadata: z.object({ is_visually_hidden_from_conversation: z.boolean().nullish() }).nullish(),
}) });

async function main() {
  const file = sessionPath();
  const prepared = await pageChallenge(file, browser, [])(false);
  const message = crypto.randomUUID();
  const body = {
    ...prepared.body, parent_message_id: "client-created-root",
    messages: [{ ...prepared.body.messages[0], id: message, content: { content_type: "text", parts: [prompt] }, create_time: Date.now() / 1000 }],
  };
  const start = Date.now();
  const answer = await openStream(() => {})("/backend-api/f/conversation", prepared.headers, body, {});
  if (answer.status !== 200 || answer.events === null) throw new Error(`f/conversation answered ${answer.status}: ${answer.refusal}`);
  const payloads: { at: number; data: string }[] = [];
  for await (const data of answer.events) payloads.push({ at: Date.now() - start, data });
  const chat = payloads.map(({ data }) => /"conversation_id":\s*"([0-9a-f-]{36})"/.exec(data)?.[1]).find(Boolean);
  if (!chat) throw new Error("The stream named no conversation.");
  const backend = openTransport(file, () => {});
  const read = await backend("record of a stream", "GET", `/backend-api/conversation/${chat}`);
  if (read.status !== 200) throw new Error(`The read of chat ${chat} answered ${read.status}.`);
  const shown = browserChatBodyFrom(read.body, chat).currentId;
  const stored = storedBody.parse(read.body);
  const parts = shown === null ? undefined : stored.mapping[shown]?.message?.content.parts;
  if (!parts || typeof parts[0] !== "string") throw new Error(`Chat ${chat} shows no text reply as its current message.`);
  const removed = await backend("record of a stream", "DELETE", `/backend-api/conversation/id/${chat}`);
  if (removed.status !== 200) throw new Error(`The delete of chat ${chat} answered ${removed.status}; delete it by hand.`);

  const kept = (data: string): string => {
    if (!data.startsWith("{")) return data;
    const value = line.parse(JSON.parse(data));
    if (value.type !== undefined) return JSON.stringify({ type: value.type, ...(value.conversation_id === undefined ? {} : { conversation_id: value.conversation_id }), ...(value.type === "title_generation" ? { title: value.title } : {}) });
    const begun = started.safeParse(value.v);
    if (begun.success) {
      const { message } = begun.data;
      return JSON.stringify({ ...value, v: { message: {
        id: message.id, author: { role: message.author.role }, recipient: message.recipient, channel: message.channel,
        content: { content_type: message.content.content_type, ...(message.content.content_type === "text" ? { parts: message.content.parts } : {}) },
        metadata: message.metadata?.is_visually_hidden_from_conversation === undefined ? {} : { is_visually_hidden_from_conversation: message.metadata.is_visually_hidden_from_conversation },
      } } });
    }
    const shown = (operation: z.infer<typeof step>) => operation.p.startsWith("/message/content") || operation.p === "/message/status" || operation.p === "/message/end_turn" ? operation : { p: operation.p, o: operation.o, ...(operation.v === undefined ? {} : { v: null }) };
    if (Array.isArray(value.v)) return JSON.stringify({ ...value, v: z.array(step).parse(value.v).map(shown) });
    return JSON.stringify(value.p === undefined ? value : { ...value, ...shown(step.parse(value)) });
  };
  const names = new Map<string, string>();
  const anonymous = (text: string) => text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => names.get(id) ?? (names.set(id, `ID-${names.size + 1}`), names.get(id)!))
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "TOKEN")
    .replace(/"(request_id|turn_exchange_id|message_stream_id|token|user_id|account_user_id)":\s*"[^"]*"/g, '"$1":"REDACTED"');
  const about = "The data lines of one POST /backend-api/f/conversation stream of ChatGPT, in order, with the arrival time in milliseconds after the request; stored is the text of the message that the browser chat service shows as the current reply of the chat after the stream, as GET /backend-api/conversation gives it. Made by scripts/record-chatgpt-conversation-stream.ts, which sends the prompt as the browser chat service does and then deletes the chat. Ids are replaced by names. Each event keeps only what the stream reducer reads: a typed event keeps its type, chat and title; a started message keeps its id, role, recipient, channel, content type, text and hidden flag; an operation outside the content, status and end of a message keeps its path and kind, and the value null when it has a value.";
  writeFileSync(output, `${JSON.stringify({ about, prompt, stored: anonymous(parts[0]), payloads: payloads.map(({ at, data }) => ({ at, data: anonymous(kept(data)) })) }, null, 1)}\n`);
  console.log(JSON.stringify({ payloads: payloads.length, stored: parts[0].length, seconds: (Date.now() - start) / 1000 }));
}
void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
