import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { z } from "zod";
import { openReplica } from "../src/main/browser-chat/replica.js";
import { accountOf, openTransport, type Answer } from "../src/main/browser-chat/transport.js";

const input = z.object({
  trigger: z.string().min(1), parallel: z.number().int().min(1).max(16), stopAt429: z.boolean(),
  requests: z.array(z.object({ method: z.enum(["GET", "POST"]), path: z.string().startsWith("/backend-api/"), body: z.unknown().optional() })),
}).strict();

void (async () => {
  const { trigger, parallel, stopAt429, requests } = input.parse(JSON.parse(await text(process.stdin)));
  const sessionFile = path.join(os.homedir(), ".config/chat-on-steroids/chatgpt-session.json");
  const account = accountOf(sessionFile);
  const replica = openReplica(path.join(os.homedir(), ".local/share/chat-on-steroids/browser-chat", `${account}.sqlite`), account);
  const backend = openTransport(sessionFile, ({ chat, sync, operation, ...facts }) => replica.log("request", { chat, sync, operation }, facts));
  const answers: (Answer | { status: null; error: string })[] = [];
  let limited = false;
  for (let start = 0; start < requests.length; start += parallel) {
    answers.push(...await Promise.all(requests.slice(start, start + parallel).map(async request => {
      if (limited) return { status: null, error: "not sent after a 429" };
      try {
        const answer = await backend(trigger, request.method, request.path, {}, request.body);
        if (stopAt429 && answer.status === 429) limited = true;
        return answer;
      } catch (error) {
        return { status: null, error: error instanceof Error ? error.message : String(error) };
      }
    })));
  }
  replica.close();
  process.stdout.write(JSON.stringify(answers));
})();
