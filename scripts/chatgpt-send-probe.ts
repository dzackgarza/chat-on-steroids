import { z } from "zod";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { openStream, sessionPath } from "../src/main/browser-chat/transport.js";

const [text, dropAfter] = process.argv.slice(2);
if (!text || (dropAfter !== undefined && !/^[0-9]+$/.test(dropAfter))) {
  console.error("Usage: chatgpt-send-probe.ts TEXT [DROP_AFTER_EVENTS]");
  process.exit(2);
}
const shape = (value: z.core.util.JSONType): z.core.util.JSONType => Array.isArray(value) ? value.map(shape)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, typeof entry === "string" && key !== "type" && key !== "o" && key !== "p" ? `<${entry.length}>` : shape(entry)]))
  : value;
const tokenEvent = z.object({ type: z.literal("resume_conversation_token"), conversation_id: z.string(), token: z.string() });

async function main() {
  const prepared = await pageChallenge(sessionPath(), process.env.COS_BROWSER_CHAT_CHROME ?? "chromium",
    (process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? "").split(" ").filter(Boolean))(false);
  const message = crypto.randomUUID();
  const body = { ...prepared.body, parent_message_id: "client-created-root",
    messages: [{ ...prepared.body.messages[0], id: message, content: { content_type: "text", parts: [text] }, create_time: Date.now() / 1000 }] };
  const post = openStream(() => {});
  const started = Date.now();
  let offset = 0;
  const seen: { token: z.infer<typeof tokenEvent> | null } = { token: null };
  const read = async (events: AsyncIterable<string>, limit: number) => {
    for await (const payload of events) {
      const parsed = payload === "[DONE]" ? payload : z.json().parse(JSON.parse(payload));
      seen.token = tokenEvent.safeParse(parsed).data ?? seen.token;
      offset += 1;
      console.log(JSON.stringify({ ms: Date.now() - started, offset, event: typeof parsed === "string" ? parsed : shape(parsed) }));
      if (offset >= limit) return;
    }
  };
  const answer = await post("/backend-api/f/conversation", prepared.headers, body, { operation: message });
  console.log(JSON.stringify({ status: answer.status, refusal: answer.refusal }));
  if (answer.events === null) return;
  await read(answer.events, dropAfter === undefined ? Infinity : Number(dropAfter));
  if (dropAfter === undefined) return;
  const token = seen.token;
  if (token === null) throw new Error("The stream gave no resume token before the drop.");
  console.log(JSON.stringify({ dropped: offset }));
  const resumed = await post("/backend-api/f/conversation/resume", { ...prepared.headers, "x-conduit-token": token.token },
    { conversation_id: token.conversation_id, offset }, { operation: message });
  console.log(JSON.stringify({ resume: resumed.status, refusal: resumed.refusal }));
  if (resumed.events !== null) await read(resumed.events, Infinity);
}

void main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
