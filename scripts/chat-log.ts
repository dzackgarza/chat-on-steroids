import os from "node:os";
import path from "node:path";
import { openReplica } from "../src/main/browser-chat/replica.js";
import { accountOf } from "../src/main/browser-chat/transport.js";

const [by, id] = process.argv.slice(2);
if ((by !== "chat" && by !== "operation" && by !== "sync") || !id) {
  console.error("Usage: chat-log.ts chat|operation|sync ID");
  process.exit(2);
}
const account = accountOf(path.join(os.homedir(), ".config/chat-on-steroids/chatgpt-session.json"));
const replica = openReplica(path.join(os.homedir(), ".local/share/chat-on-steroids/browser-chat", `${account}.sqlite`), account);
for (let offset = 0; ; offset += 100) {
  const records = replica.readLog(by, id, offset);
  for (const record of records) console.log(`${record.at} ${record.kind} ${JSON.stringify(record.facts)}`);
  if (records.length < 100) break;
}
replica.close();
