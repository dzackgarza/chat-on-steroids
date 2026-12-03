import { openReplica } from "../src/main/browser-chat/replica.js";
import { accountOf, replicaPath, sessionPath } from "../src/main/browser-chat/transport.js";

const [by, id] = process.argv.slice(2);
if ((by !== "chat" && by !== "operation" && by !== "sync") || !id) {
  console.error("Usage: chat-log.ts chat|operation|sync ID");
  process.exit(2);
}
const account = accountOf(sessionPath());
const replica = openReplica(replicaPath(account), account);
for (let offset = 0; ; offset += 100) {
  const records = replica.readLog(by, id, offset);
  for (const record of records) console.log(`${record.at} ${record.kind} ${JSON.stringify(record.facts)}`);
  if (records.length < 100) break;
}
replica.close();
