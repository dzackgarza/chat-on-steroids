import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { openReplica } from "../src/main/browser-chat/replica.js";
import {
  sendPauses,
  startSends,
  type Post,
} from "../src/main/browser-chat/send.js";
import { pagePauses, startSync } from "../src/main/browser-chat/sync.js";
import {
  openStream,
  openTransport,
  sessionPath,
} from "../src/main/browser-chat/transport.js";

const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!browser) {
  console.error(
    "Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/live-browser-chat-temporary.ts",
  );
  console.error(
    "Sends one disposable temporary chat with a unique marker and the choice Unpersonalized through the send operation of the browser chat service, with the session of the app and a new replica in a temporary directory. Prints the temporary fields of the sent body, is_temporary_chat of the server body, whether the first page of the sidebar list holds the chat, the count of the marker in the replica file and its WAL file after the leave, and the answer of the delete of the chat.",
  );
  process.exit(2);
}

const flags = z.object({ is_temporary_chat: z.boolean().nullish() });
const listPage = z.object({ items: z.array(z.object({ id: z.string() })) });
const sentFields = z.object({
  history_and_training_disabled: z.boolean(),
  temporary_chat_requests_personalization: z.boolean(),
  is_do_not_remember: z.boolean().optional(),
});
type SentFields = z.infer<typeof sentFields>;

async function main() {
  const file = sessionPath();
  const replicaFile = path.join(
    mkdtempSync(path.join(os.tmpdir(), "cos-live-temporary-")),
    "live.sqlite",
  );
  const replica = openReplica(replicaFile, "live");
  replica.setMeta("complete_list_at", new Date().toISOString());
  const backend = openTransport(file, () => {});
  const sync = startSync(replica, backend, () => {}, pagePauses);
  await sync.idle();
  const marker = `Marker ${crypto.randomUUID()}`;
  const sent: SentFields[] = [];
  const types = new Set<string>();
  const reported: string[] = [];
  const upstream = openStream(() => {});
  const post: Post = async (route, headers, body, ids) => {
    if (route === "/backend-api/f/conversation")
      sent.push(sentFields.parse(body));
    const answer = await upstream(route, headers, body, ids);
    const events = answer.events;
    if (events === null) return answer;
    return {
      ...answer,
      events: (async function* () {
        for await (const data of events) {
          const type = /^\{"type":"([a-z_]+)"/.exec(data)?.[1];
          if (type) types.add(type);
          const at = data.indexOf("temporary");
          if (at !== -1)
            reported.push(data.slice(Math.max(0, at - 80), at + 80));
          yield data;
        }
      })(),
    };
  };
  const sends = startSends(
    replica,
    sync,
    pageChallenge(file, browser, []),
    post,
    () => {},
    sendPauses,
  );
  const operation = crypto.randomUUID();
  sends.submit({
    kind: "next",
    operation,
    conversationId: null,
    parentId: null,
    text: `Reply with the single word ok. ${marker}`,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "unpersonalized",
  });
  await sends.idle();
  const receipt = sends.receipt(operation);
  const chat = receipt?.chat ?? null;
  if (chat === null)
    throw new Error(`The send ended with no chat: ${JSON.stringify(receipt)}`);
  const read = await backend(
    "live temporary acceptance",
    "GET",
    `/backend-api/conversation/${chat}`,
  );
  const list = await backend(
    "live temporary acceptance",
    "GET",
    "/backend-api/conversations?offset=0&limit=28&order=updated&is_archived=false",
  );
  const listed =
    list.status === 200
      ? listPage.parse(list.body).items.some((item) => item.id === chat)
      : null;
  const left = sends.leave({ chat, operation: null });
  sync.stop();
  replica.close();
  const held = [replicaFile, `${replicaFile}-wal`].map((name) =>
    existsSync(name)
      ? readFileSync(name).toString("latin1").split(marker).length - 1
      : 0,
  );
  const removed = await backend(
    "live temporary acceptance",
    "DELETE",
    `/backend-api/conversation/id/${chat}`,
  );
  const body = sent[0];
  if (!body)
    throw new Error("The temporary send made no f/conversation request.");
  console.log(
    JSON.stringify({
      state: receipt?.state,
      sent: {
        history_and_training_disabled: body["history_and_training_disabled"],
        temporary_chat_requests_personalization:
          body["temporary_chat_requests_personalization"],
        is_do_not_remember: body["is_do_not_remember"],
      },
      serverBody: {
        status: read.status,
        is_temporary_chat:
          read.status === 200
            ? (flags.parse(read.body).is_temporary_chat ?? null)
            : null,
      },
      firstListPage: { status: list.status, holdsChat: listed },
      left,
      markerInReplicaFileAndWal: held,
      delete: removed.status,
      streamEventTypes: [...types].sort(),
      streamTemporary: reported,
    }),
  );
}
void main();
