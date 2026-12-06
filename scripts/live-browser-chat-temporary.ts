import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { recorderEvidence } from "../src/main/browser-chat/evidence.js";
import { listItemFrom, openReplica } from "../src/main/browser-chat/replica.js";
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
  type Backend,
} from "../src/main/browser-chat/transport.js";
import { azurePut, uploadFile } from "../src/main/browser-chat/upload.js";
import { initConfigPath } from "../src/main/config.js";
import { initDurableStore } from "../src/main/durable.js";
import { initSessionStore } from "../src/main/session/store.js";
import { restoreWorkstreams } from "../src/main/workstreams.js";

const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
const libraryRoot = process.env["COS_BROWSER_CHAT_LIBRARY"] ?? "";
if (!browser || !libraryRoot) {
  console.error(
    "Use: COS_BROWSER_CHAT_CHROME=CHROME COS_BROWSER_CHAT_LIBRARY=EXPORT_LIBRARY_ROOT node --import tsx scripts/live-browser-chat-temporary.ts",
  );
  console.error(
    "Sends one disposable temporary chat with a unique marker and one attachment through the real service. Asserts the temporary fields, sidebar absence, plural-route flag, no reads after leave, no marker in the replica/WAL, recorder, export library or headless profile, and one background list check.",
  );
  process.exit(2);
}

const listPage = z.object({ items: z.array(z.unknown()) });
const listedItem = z.object({ id: z.string() });
const holdsChat = (items: unknown[], id: string) =>
  items.some((item) => listedItem.safeParse(item).data?.id === id);
const sentFields = z.object({
  history_and_training_disabled: z.boolean(),
  temporary_chat_requests_personalization: z.boolean(),
  is_do_not_remember: z.boolean().optional(),
});
type SentFields = z.infer<typeof sentFields>;
type RequestFact = { method: string; path: string; mentionsChat: boolean };

function markerFiles(
  root: string,
  marker: string,
  modifiedSince: number | null = null,
) {
  const files =
    modifiedSince === null
      ? [root]
      : spawnSync(
          "find",
          [root, "-type", "f", "-newermt", `@${modifiedSince}`],
          { encoding: "utf8" },
        )
          .stdout.split("\n")
          .filter((file) => file !== "");
  if (files.length === 0) return [];
  const result = spawnSync(
    "rg",
    [
      "--fixed-strings",
      "--files-with-matches",
      "--no-ignore",
      "--hidden",
      marker,
      ...files,
    ],
    { encoding: "utf8" },
  );
  if (result.status === 1) return [];
  if (result.status !== 0)
    throw new Error(`Marker scan failed for ${root}: ${result.stderr}`);
  return result.stdout.split("\n").filter((file) => file !== "");
}

async function main() {
  const started = Math.floor(Date.now() / 1000);
  const file = sessionPath();
  const directory = mkdtempSync(path.join(os.tmpdir(), "cos-live-temporary-"));
  initConfigPath(directory);
  initDurableStore(directory);
  initSessionStore(directory);
  await restoreWorkstreams();
  const replicaFile = path.join(directory, "live.sqlite");
  const replica = openReplica(replicaFile, "live");
  replica.setMeta("complete_list_at", new Date().toISOString());
  const marker = `Marker ${crypto.randomUUID()}`;
  const attachmentName = `${marker}.txt`;
  let chat: string | null = null;
  const calls: RequestFact[] = [];
  const backgroundPages: {
    status: number;
    retryAfter: number | null;
    holdsChat: boolean | null;
  }[] = [];
  const backgroundTrigger = "live temporary leave list check";
  const rawBackend = openTransport(file, () => {});
  const backend: Backend = async (trigger, method, route, ids, body) => {
    const activeChat = chat;
    if (activeChat !== null)
      calls.push({
        method,
        path: route,
        mentionsChat:
          route.includes(activeChat) ||
          JSON.stringify(body ?? null).includes(activeChat),
      });
    const answer = await rawBackend(trigger, method, route, ids, body);
    if (
      activeChat !== null &&
      trigger === backgroundTrigger &&
      method === "GET" &&
      route.startsWith("/backend-api/conversations?") &&
      new URLSearchParams(route.split("?")[1]).get("offset") === "0"
    )
      backgroundPages.push({
        status: answer.status,
        retryAfter: answer.retryAfter,
        holdsChat:
          answer.status === 200
            ? holdsChat(listPage.parse(answer.body).items, activeChat)
            : null,
      });
    return answer;
  };
  const sidebarPath =
    "/backend-api/conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived=false&is_starred=false&limit=20&order=updated&offset=0";
  const startupList = await backend(
    "live temporary startup cache",
    "GET",
    sidebarPath,
  );
  if (startupList.status !== 200)
    throw new Error(
      `The startup list answer was ${startupList.status}: ${JSON.stringify(startupList.body)}`,
    );
  const seedIds = { sync: randomUUID() };
  for (const raw of listPage.parse(startupList.body).items) {
    const item = listItemFrom(raw);
    if (item.temporary) continue;
    replica.applyListItem(
      item,
      { checkUpdateTime: true, archived: false },
      seedIds,
    );
    replica.storeBody(
      {
        conversation_id: item.id,
        title: item.title,
        create_time: item.createTime,
        update_time: item.updateTime,
        current_node: null,
        mapping: {},
      },
      "live temporary startup cache",
      { indexHash: item.hash },
    );
  }
  console.log(`${new Date().toISOString()} stage: startup cache`);
  const sync = startSync(replica, backend, () => {}, pagePauses);
  const uploaded = await uploadFile(
    backend,
    azurePut,
    {
      name: attachmentName,
      mime: "text/plain",
      bytes: Buffer.from(`Temporary evidence ${marker}\n`),
    },
    { operation: "live-temporary-attachment" },
  );
  if (!uploaded.ok) throw new Error(uploaded.reason);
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
    recorderEvidence(replica),
    sendPauses,
  );
  const operation = crypto.randomUUID();
  const profilesAtStart = new Set(
    readdirSync(os.tmpdir()).filter((name) =>
      name.startsWith("cos-challenge-"),
    ),
  );
  sends.submit({
    kind: "next",
    operation,
    conversationId: null,
    parentId: null,
    text: `Reply with the single word ok. ${marker}`,
    power: null,
    branchFrom: null,
    attachments: [uploaded.attachment],
    temporary: "unpersonalized",
  });
  await sends.idle();
  await sync.idle();
  const receipt = sends.receipt(operation);
  chat = receipt?.chat ?? null;
  if (chat === null)
    throw new Error(`The send ended with no chat: ${JSON.stringify(receipt)}`);
  console.log(`${new Date().toISOString()} stage: confirmed`);
  const list = await backend("live temporary acceptance", "GET", sidebarPath);
  const firstPage = list.status === 200 ? listPage.parse(list.body).items : [];
  const listed = list.status === 200 ? holdsChat(firstPage, chat) : null;
  if (list.status === 200) {
    const ids = { sync: randomUUID() };
    for (const item of firstPage)
      replica.applyListItem(
        listItemFrom(item),
        { checkUpdateTime: true, archived: false },
        ids,
      );
  }
  console.log(`${new Date().toISOString()} stage: read`);
  const left = sends.leave({ chat, operation: null });
  const firstPostLeaveCall = calls.length;
  console.log(`${new Date().toISOString()} stage: leave ${left}`);
  await sync.listCheck(backgroundTrigger);
  const background = sync.upstream().sync;
  const checkedList = backgroundPages[0];
  const afterLeaveListed = checkedList?.holdsChat ?? null;
  sync.stop();
  const postLeaveCalls = calls
    .slice(firstPostLeaveCall)
    .filter((call) => call.mentionsChat);
  replica.close();
  console.log(`${new Date().toISOString()} stage: replica closed`);
  const held = [replicaFile, `${replicaFile}-wal`].map((name) =>
    existsSync(name)
      ? readFileSync(name).toString("latin1").split(marker).length - 1
      : 0,
  );
  const recorderHolds = markerFiles(directory, marker).filter(
    (file) =>
      file !== replicaFile && !file.endsWith("-wal") && !file.endsWith("-shm"),
  );
  console.log(`${new Date().toISOString()} stage: recorder scanned`);
  const exportHolds = markerFiles(libraryRoot, marker, started);
  console.log(`${new Date().toISOString()} stage: export scanned`);
  const profilesLeft = readdirSync(os.tmpdir()).filter(
    (name) => name.startsWith("cos-challenge-") && !profilesAtStart.has(name),
  );
  const removed = await backend(
    "live temporary acceptance",
    "DELETE",
    `/backend-api/conversation/id/${chat}`,
  );
  const body = sent[0];
  if (!body)
    throw new Error("The temporary send made no f/conversation request.");
  if (receipt?.state !== "terminalConfirmed")
    throw new Error(`The temporary send did not confirm: ${receipt?.state}`);
  if (listed !== false)
    throw new Error(
      `The first sidebar page holds the temporary chat: ${JSON.stringify(listed)}`,
    );
  if (
    body.history_and_training_disabled !== true ||
    body.temporary_chat_requests_personalization !== false
  )
    throw new Error("The temporary send did not carry the required fields.");
  if (!left) throw new Error("The temporary leave returned false.");
  if (
    held.some((count) => count !== 0) ||
    recorderHolds.length > 0 ||
    exportHolds.length > 0 ||
    postLeaveCalls.length > 0 ||
    profilesLeft.length > 0
  ) {
    throw new Error(
      JSON.stringify({
        held,
        recorderHolds,
        exportHolds,
        postLeaveCalls,
        profilesLeft,
      }),
    );
  }
  if (
    backgroundPages.length !== 1 ||
    afterLeaveListed !== false ||
    background.error !== null
  )
    throw new Error(
      `The real background check did not establish absence: ${JSON.stringify({ backgroundPages, background })}`,
    );
  console.log(
    JSON.stringify({
      state: receipt.state,
      sent: {
        history_and_training_disabled: body.history_and_training_disabled,
        temporary_chat_requests_personalization:
          body.temporary_chat_requests_personalization,
        is_do_not_remember: body.is_do_not_remember,
      },
      attachment: {
        id: uploaded.attachment.id,
        libraryFileId: uploaded.attachment.libraryFileId,
      },
      firstListPage: { status: list.status, holdsChat: listed },
      afterLeaveList: {
        status: checkedList?.status ?? null,
        holdsChat: afterLeaveListed,
        sync: background,
      },
      left,
      postLeaveCalls,
      markerInReplicaFileAndWal: held,
      recorderHolds,
      exportHolds,
      exportModifiedSince: started,
      profilesLeft,
      delete: removed.status,
      streamEventTypes: [...types].sort(),
      streamTemporary: reported,
    }),
  );
}
void main();
