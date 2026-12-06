import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { pageChallenge } from "../src/main/browser-chat/challenge.js";
import { mutate } from "../src/main/browser-chat/mutation.js";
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
  type Backend,
} from "../src/main/browser-chat/transport.js";

const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!browser) {
  console.error(
    "Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/live-browser-chat-save.ts",
  );
  console.error(
    "Sends one disposable temporary chat, saves it through the real mutation path, and asserts that the replica, search results and refreshed sidebar list contain an ordinary chat.",
  );
  process.exit(2);
}

const sentFields = z.object({
  history_and_training_disabled: z.boolean(),
  temporary_chat_requests_personalization: z.boolean(),
});
const savedFields = z.object({ selected_leaf_id: z.string() });
const listPage = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string().nullish() })),
});
const regularBody = z.object({ is_temporary_chat: z.boolean().nullish() });

async function main() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "cos-live-save-"));
  const replicaFile = path.join(directory, "live.sqlite");
  const replica = openReplica(replicaFile, "live");
  replica.setMeta("complete_list_at", new Date().toISOString());
  const marker = `Saved temporary ${crypto.randomUUID()}`;
  const rawBackend = openTransport(sessionPath(), () => {});
  const saves: string[] = [];
  let savedBodyAnswer: Awaited<ReturnType<Backend>> | null = null;
  const backend: Backend = async (trigger, method, route, ids, body) => {
    if (route.endsWith("/save"))
      saves.push(savedFields.parse(body).selected_leaf_id);
    const answer = await rawBackend(trigger, method, route, ids, body);
    if (
      trigger === "confirmation of Save" &&
      method === "GET" &&
      route.includes("/conversation/")
    )
      savedBodyAnswer = answer;
    return answer;
  };
  const sync = startSync(replica, backend, () => {}, pagePauses);
  await sync.idle();
  const upstream = openStream(() => {});
  const posted: z.infer<typeof sentFields>[] = [];
  const post: Post = async (route, headers, body, ids) => {
    if (route === "/backend-api/f/conversation")
      posted.push(sentFields.parse(body));
    return upstream(route, headers, body, ids);
  };
  const sends = startSends(
    replica,
    sync,
    pageChallenge(sessionPath(), browser, []),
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
  if (receipt?.state !== "terminalConfirmed" || chat === null)
    throw new Error(`The temporary send did not confirm: ${receipt?.state}`);
  const selectedLeaf = replica.chat(chat)?.body?.currentId ?? null;
  if (selectedLeaf === null)
    throw new Error("The temporary chat has no current leaf to save.");
  const saved = await mutate(replica, backend, sync.refresh, {
    kind: "save",
    id: chat,
  });
  if (saved.state !== "confirmed")
    throw new Error(`Save did not confirm: ${saved.reason}`);
  const savedChat = saved.chat;
  if (savedChat === undefined)
    throw new Error("Save returned no conversation id.");
  if (saves.length !== 1 || saves[0] !== selectedLeaf)
    throw new Error("Save did not carry the stored current leaf exactly once.");
  const row = replica.row(savedChat);
  if (row?.temporary !== 0)
    throw new Error("The saved chat is still temporary in the replica.");
  if (
    !replica
      .summaries({ archived: false, pinned: null, project: undefined }, 0)
      .items.some((item) => item.id === savedChat)
  )
    throw new Error("The saved chat is not an ordinary replica summary.");
  if (!replica.search(marker, 10).some((item) => item.id === savedChat))
    throw new Error("The saved chat is not in local search results.");
  const refreshed = await backend(
    "owner Refresh after Save",
    "GET",
    "/backend-api/conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived=false&is_starred=false&limit=20&order=updated&offset=0",
  );
  const item =
    refreshed.status === 200
      ? listPage
          .parse(refreshed.body)
          .items.find((entry) => entry.id === savedChat)
      : undefined;
  if (!item)
    throw new Error(`Refresh did not list the saved chat: ${refreshed.status}`);
  if (item.title !== row.title)
    throw new Error(
      "The refreshed sidebar title differs from the saved title.",
    );
  if (savedBodyAnswer === null)
    throw new Error("Save made no confirmation body read.");
  const confirmedBody: Awaited<ReturnType<Backend>> = savedBodyAnswer;
  const remoteTemporary =
    confirmedBody.status === 200
      ? (regularBody.parse(confirmedBody.body).is_temporary_chat ?? null)
      : null;
  if (remoteTemporary !== false)
    throw new Error(
      `The saved server body is not regular: ${confirmedBody.status}`,
    );
  sync.stop();
  replica.close();
  const held = [replicaFile, `${replicaFile}-wal`].filter(
    (name) => existsSync(name) && readFileSync(name).includes(marker),
  );
  const removed = await backend(
    "cleanup of the saved disposable chat",
    "DELETE",
    `/backend-api/conversation/id/${savedChat}?delete_generated_artifacts=true&delete_uploaded_artifacts=true`,
  );
  console.log(
    JSON.stringify({
      state: receipt.state,
      sent: posted[0],
      selectedLeaf,
      save: saved.state,
      replicaTemporary: row.temporary,
      sidebar: { status: refreshed.status, title: item.title },
      serverBody: {
        status: confirmedBody.status,
        is_temporary_chat: remoteTemporary,
      },
      markerFilesBeforeDelete: held,
      delete: removed.status,
    }),
  );
  if (posted[0]?.history_and_training_disabled !== true)
    throw new Error("The initial send was not temporary.");
  if (posted[0]?.temporary_chat_requests_personalization !== false)
    throw new Error("The initial send was not Unpersonalized.");
  if (removed.status !== 200)
    throw new Error(`Cleanup of the saved chat answered ${removed.status}.`);
}

void main();
