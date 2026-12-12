import { openReplica } from "../src/main/browser-chat/replica.js";
import { accountOf, replicaPath, sessionPath } from "../src/main/browser-chat/transport.js";

const root = process.argv[2];
if (!root || process.argv.length !== 3)
  throw new Error("Usage: just chat-import-library ROOT");
const account = accountOf(sessionPath());
const replica = openReplica(replicaPath(account), account, "import");
try {
  const report = replica.reconcileLibrary(root);
  console.log(JSON.stringify(report));
  if (report.failed) process.exitCode = 1;
} finally {
  replica.close();
}
