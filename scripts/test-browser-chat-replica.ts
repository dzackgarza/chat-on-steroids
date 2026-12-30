import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import {
  firstMessageWith,
  indexHash,
  listItemFrom,
  openReplica,
  timestamp,
} from "../src/main/browser-chat/replica.js";
import { renderMarkdown } from "../src/main/browser-chat/export.js";
import { chatStats } from "../src/main/browser-chat/stats.js";
import { mutate } from "../src/main/browser-chat/mutation.js";
import { createTemporaryReplyReader } from "../src/main/scheduled/reply.js";
import {
  chartTag,
  componentProgram,
  componentText,
  imageUrl,
  textPart,
} from "./browser-chat-components-fixture.js";
import { startSync, type SyncEvent } from "../src/main/browser-chat/sync.js";
import type { Answer, Backend } from "../src/main/browser-chat/transport.js";
import {
  startSends,
  type Post,
  type SendEvent,
} from "../src/main/browser-chat/send.js";
import { uploadFile, type Put } from "../src/main/browser-chat/upload.js";

const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
] as const;
const project = "g-p-abc123";

type Chat = {
  title: string;
  create: number;
  update: number;
  text: string;
  archived?: boolean;
  project?: string;
  listUpdate?: number;
  asyncStatus?: number;
  userId?: string;
  pinned?: boolean;
  variant?: string;
  current?: string;
  temporary?: boolean;
};

function body(id: string, chat: Chat) {
  return {
    conversation_id: id,
    title: chat.title,
    create_time: chat.create,
    update_time: chat.update,
    current_node: chat.current ?? "a",
    is_archived: chat.archived ?? false,
    is_temporary_chat: chat.temporary ?? false,
    gizmo_id: chat.project ?? null,
    mapping: {
      root: {
        id: "root",
        parent: null,
        children: [chat.userId ?? "u"],
        message: null,
      },
      [chat.userId ?? "u"]: {
        id: chat.userId ?? "u",
        parent: "root",
        children: chat.variant === undefined ? ["a"] : ["a", "b"],
        message: {
          id: chat.userId ?? "u",
          author: { role: "user" },
          content: { content_type: "text", parts: ["question"] },
        },
      },
      a: {
        id: "a",
        parent: chat.userId ?? "u",
        children: [],
        message: {
          id: "a",
          author: { role: "assistant" },
          recipient: "all",
          content: { content_type: "text", parts: [chat.text] },
        },
      },
      ...(chat.variant === undefined
        ? {}
        : {
            b: {
              id: "b",
              parent: chat.userId ?? "u",
              children: [],
              message: {
                id: "b",
                author: { role: "assistant" },
                recipient: "all",
                content: { content_type: "text", parts: [chat.variant] },
              },
            },
          }),
    },
  };
}

function account(chats: Map<string, Chat>) {
  const requests: string[] = [];
  const refusals = new Map<string, Answer>();
  const item = (id: string, chat: Chat) => ({
    id,
    title: chat.title,
    create_time: chat.create,
    update_time: chat.listUpdate ?? chat.update,
    gizmo_id: chat.project ?? null,
  });
  const limits = {
    sendBlockedUntil: null as string | null,
    quotaResetAt: null as number | null,
  };
  const backend: Backend = async (_trigger, method, route, _ids, sent) => {
    requests.push(method === "GET" ? route : `${method} ${route}`);
    const url = new URL(route, "https://chatgpt.com");
    const refusal = refusals.get(url.pathname);
    if (refusal) return refusal;
    const answer = (value: object): Answer => ({
      status: 200,
      retryAfter: null,
      body: value,
    });
    const change = z
      .object({
        title: z.string().optional(),
        is_archived: z.boolean().optional(),
        is_starred: z.boolean().optional(),
        gizmo_id: z.string().nullish(),
        current_node_id: z.string().optional(),
        conversation_ids: z.array(z.string()).optional(),
      })
      .parse(sent ?? {});
    if (
      method === "POST" &&
      url.pathname === "/backend-api/conversations/batch"
    )
      return answer(
        change.conversation_ids!.flatMap((id) =>
          chats.has(id) && !chats.get(id)!.temporary
            ? [
                {
                  id,
                  title: chats.get(id)!.title,
                  create_time: chats.get(id)!.create,
                  update_time:
                    chats.get(id)!.listUpdate ?? chats.get(id)!.update,
                  is_archived: chats.get(id)!.archived ?? false,
                  is_starred: chats.get(id)!.pinned ?? false,
                  is_temporary_chat: chats.get(id)!.temporary ?? false,
                  async_status: chats.get(id)!.asyncStatus ?? null,
                },
              ]
            : [],
        ),
      );
    if (url.pathname === "/backend-api/conversation/init")
      return answer({
        blocked_features: limits.sendBlockedUntil
          ? [{ name: "send", resets_after: limits.sendBlockedUntil }]
          : [],
      });
    if (url.pathname === "/backend-api/wham/usage")
      return answer({
        rate_limit: {
          limit_reached: limits.quotaResetAt !== null,
          primary_window: {
            used_percent: limits.quotaResetAt === null ? 40 : 100,
            reset_at: limits.quotaResetAt ?? 1,
            limit_window_seconds: 18000,
          },
          secondary_window: null,
        },
      });
    if (url.pathname === "/backend-api/accounts/check/v4-2023-04-27")
      return answer({
        accounts: {
          "account-a": {
            account: {
              plan_type: "pro",
              plan_display_name: "Pro",
              structure: "personal",
            },
          },
          other: { account: { plan_type: "team", structure: "workspace" } },
        },
        account_ordering: [],
      });
    if (method === "POST" && url.pathname.endsWith("/save")) {
      const current = chats.get(temporaryChat)!;
      const id = "ffffffff-0000-4000-8000-000000000004";
      chats.set(id, { ...current, temporary: false });
      return answer({ conversation_id: id });
    }
    if (method !== "GET") {
      const id = /[0-9a-f-]{36}/.exec(url.pathname)![0];
      const chat = chats.get(id);
      if (!chat)
        return {
          status: 404,
          retryAfter: null,
          body: { detail: "Conversation not found" },
        };
      if (method === "DELETE") chats.delete(id);
      else
        chats.set(id, {
          ...chat,
          title: change.title ?? chat.title,
          archived: change.is_archived ?? chat.archived,
          pinned: change.is_starred ?? chat.pinned,
          ...(change.gizmo_id === undefined || change.gizmo_id === null
            ? {}
            : {
                project: change.gizmo_id === "" ? undefined : change.gizmo_id,
              }),
          ...(change.current_node_id === undefined
            ? {}
            : { current: change.current_node_id }),
        });
      return answer({ success: true });
    }
    if (url.pathname === "/backend-api/conversations") {
      const archived = url.searchParams.get("is_archived") === "true";
      const offset = Number(url.searchParams.get("offset"));
      return answer({
        items: [...chats]
          .filter(
            ([, chat]) =>
              (chat.archived ?? false) === archived &&
              !chat.project &&
              !chat.temporary,
          )
          .toSorted(
            ([, a], [, b]) =>
              (b.listUpdate ?? b.update) - (a.listUpdate ?? a.update),
          )
          .slice(offset, offset + Number(url.searchParams.get("limit")))
          .map(([id, chat]) => item(id, chat)),
      });
    }
    if (url.pathname === "/backend-api/gizmos/snorlax/sidebar")
      return answer({
        items: [
          { gizmo: { gizmo: { id: project, display: { name: "Algebra" } } } },
        ],
        cursor: null,
      });
    if (url.pathname === `/backend-api/gizmos/${project}/conversations`)
      return answer({
        items: [...chats]
          .filter(([, chat]) => chat.project === project)
          .map(([id, chat]) => item(id, chat)),
        cursor: null,
      });
    const id = url.pathname.replace("/backend-api/conversation/", "");
    const chat = chats.get(id);
    if (chat?.temporary)
      return {
        status: 404,
        retryAfter: null,
        body: {
          detail: { code: "conversation_inaccessible", can_retry: false },
        },
      };
    return chat
      ? answer(body(id, chat))
      : { status: 404, retryAfter: null, body: { detail: "not found" } };
  };
  return { backend, requests, refusals, limits };
}

function replicaFile() {
  return path.join(
    mkdtempSync(path.join(os.tmpdir(), "cos-replica-")),
    "account.sqlite",
  );
}

const pauses = { page: 0, body: 0, check: 3_600_000 };
const bodyReads = (requests: string[]) =>
  requests.filter((route) => route.startsWith("/backend-api/conversation/"))
    .length;

test("the index hash and the time of a list entry equal those of the export tool", () => {
  assert.equal(
    listItemFrom({
      id: ids[0],
      title: 'Café "x"\n',
      create_time: "2026-11-30T10:20:30.123456Z",
      update_time: 1764830000,
    }).hash,
    "f22fe2bca2e5e48b2ccb9b87b0d4d14aa58079f90ad10baa0e78532f85be0e60",
  );
  assert.equal(timestamp("2026-11-30T10:20:30.123456Z"), 1796034030.123456);
  assert.equal(
    indexHash(
      ids[0],
      "t",
      1764500000.5,
      timestamp("2026-12-01T00:00:00+00:00"),
    ),
    "410f6b79c9abcd4e90996cad34aa687824a93c921763b3bdb33e0a04ff736cd6",
  );
});

test("a first synchronization stores each chat once, and later reads follow the change evidence", async () => {
  const chats = new Map<string, Chat>([
    [
      ids[0],
      {
        title: "Lattices",
        create: 100,
        update: 200,
        text: "unimodular answer",
      },
    ],
    [
      ids[1],
      {
        title: "Old",
        create: 110,
        update: 210,
        text: "archived answer",
        archived: true,
      },
    ],
    [
      ids[2],
      {
        title: "In project",
        create: 120,
        update: 220,
        text: "project answer",
        project,
      },
    ],
  ]);
  const { backend, requests } = account(chats);
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const events: SyncEvent[] = [];
  const sync = startSync(
    replica,
    backend,
    (event) => events.push(event),
    pauses,
  );
  await sync.idle();
  assert.equal(bodyReads(requests), 3);
  assert.deepEqual(replica.counts(), [{ state: "verified", n: 3 }]);
  assert.deepEqual(
    replica
      .summaries({ archived: false, pinned: null, project: null }, 0)
      .items.map((chat) => chat.title),
    ["Lattices"],
  );
  assert.deepEqual(
    replica
      .summaries({ archived: true, pinned: null, project: undefined }, 0)
      .items.map((chat) => chat.title),
    ["Old"],
  );
  assert.deepEqual(
    replica
      .summaries({ archived: false, pinned: null, project }, 0)
      .items.map((chat) => chat.title),
    ["In project"],
  );
  assert.deepEqual(replica.projects(), [
    {
      id: project,
      name: "Algebra",
      parent: null,
      position: 0,
      observedId: project,
      count: 1,
      pinned: false,
      stats: {
        chats: 1,
        read: 1,
        partial: 0,
        turns: 1,
        tokens: 3,
        firstChat: "1970-01-01T00:02:00.000Z",
        lastMessage: null,
      },
    },
  ]);
  assert.deepEqual(
    replica.search("unimodular", 10).map((chat) => chat.id),
    [ids[0]],
  );
  assert.deepEqual(
    replica.chat(ids[0])?.body?.messages.map((message) => message.text),
    ["question", "unimodular answer"],
  );
  assert(
    events.some(
      (event) =>
        event.kind === "sync" &&
        event.phase === "ended" &&
        event.read === 3 &&
        event.error === null,
    ),
  );

  requests.length = 0;
  await sync.synchronize("owner Synchronize", null);
  assert.equal(
    bodyReads(requests),
    0,
    "an unchanged account needs no body read",
  );

  chats.set(ids[0], { ...chats.get(ids[0])!, update: 300, text: "new answer" });
  chats.set(ids[2], { ...chats.get(ids[2])!, listUpdate: 999 });
  chats.set(ids[3], { title: "New", create: 130, update: 230, text: "fresh" });
  chats.delete(ids[1]);
  requests.length = 0;
  await sync.listCheck("timed list check");
  assert.equal(replica.row(ids[0])?.state, "verified");
  assert.deepEqual(
    requests.filter((route) => route.startsWith("/backend-api/conversation/")),
    [`/backend-api/conversation/${ids[0]}`],
    "the list check reads the body of the changed chat only",
  );
  assert.equal(replica.row(ids[3])?.state, "absent");
  assert.equal(
    replica.row(ids[1])?.state,
    "verified",
    "page 1 of the live list is no evidence about an archived chat",
  );

  requests.length = 0;
  await sync.synchronize("owner Synchronize", null);
  assert.equal(
    replica.row(ids[1])?.state,
    "verified",
    "a chat that no list page holds keeps its state",
  );
  assert.equal(
    await sync.hydrate(ids[1], "ownerRefresh", "owner Refresh"),
    "confirmedRemoved",
  );
  assert.equal(replica.row(ids[3])?.state, "verified");
  assert.equal(replica.row(ids[2])?.state, "verified");
  assert(
    !requests.includes(`/backend-api/conversation/${ids[2]}`),
    "a newer time in a project list alone starts no body read",
  );
  assert.deepEqual(
    replica.summaries({ archived: true, pinned: null, project: undefined }, 0)
      .items,
    [],
  );
  const removal = replica
    .readLog("chat", ids[1], 0)
    .filter((record) => record.kind === "transition")
    .map((record) => `${record.facts.from}>${record.facts.to}`);
  assert.deepEqual(removal, ["absent>verified", "verified>confirmedRemoved"]);
  replica.saveDraft(ids[0], "half a question");
  replica.saveDraft("new", "a first message");
  replica.saveDraft("new", "");
  sync.stop();
  replica.close();

  const reopened = openReplica(file, "account-a");
  assert.deepEqual(
    reopened.chat(ids[0])?.body?.messages.at(-1)?.text,
    "new answer",
  );
  assert.equal(reopened.draft(ids[0])?.text, "half a question");
  assert.equal(reopened.draft("new"), null);
  assert(
    !JSON.stringify(reopened.readLog("chat", ids[0], 0)).includes(
      "half a question",
    ),
    "the activity log holds no draft text",
  );
  reopened.close();
  assert.throws(() => openReplica(file, "account-b"), /another account/);
});

test("a background list check uses the current page request, and stop ends further list reads", async () => {
  const chats = new Map(
    Array.from({ length: 100 }, (_, index) => [
      crypto.randomUUID(),
      {
        title: `Chat ${index}`,
        create: 100,
        update: 200,
        text: `answer ${index}`,
      },
    ]),
  );
  const { backend, requests } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  sync.stop();
  await sync.idle();
  assert.equal(
    requests
      .filter((route) => route.startsWith("/backend-api/conversations?"))
      .every((route) =>
        route.startsWith(
          "/backend-api/conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived=false&is_starred=false&limit=20&order=updated&offset=",
        ),
      ),
    true,
  );
  assert.equal(
    requests.filter((route) => route.startsWith("/backend-api/conversations?"))
      .length < 11,
    true,
  );
  replica.close();
});

test("a replica file of schema version 3 opens at version 6 and keeps its sends", () => {
  const file = replicaFile();
  openReplica(file, "account-a").close();
  const old = new DatabaseSync(file);
  old.exec(`alter table send drop column kind; alter table send drop column temporary; alter table chat drop column temporary; drop table local_project; drop table local_place; pragma user_version = 3;
    insert into send(operation, chat, message, parent, text, state, reason, at) values('op', null, 'm', null, 'sent before', 'uncertain', null, '2026-12-01T00:00:00Z');`);
  old.close();
  const replica = openReplica(file, "account-a");
  assert.deepEqual(
    [
      replica.send("op")?.kind,
      replica.send("op")?.text,
      replica.send("op")?.state,
    ],
    ["next", "sent before", "uncertain"],
  );
  replica.close();
  const upgraded = new DatabaseSync(file, { readOnly: true });
  assert.equal(
    upgraded.prepare("pragma user_version").get()!["user_version"],
    6,
  );
  upgraded.close();
});

test("a 429 of a body read ends the reads until its time, and Clear keeps the remote chat", async () => {
  const chats = new Map<string, Chat>([
    [ids[0], { title: "One", create: 100, update: 200, text: "first" }],
    [ids[1], { title: "Two", create: 110, update: 190, text: "second" }],
  ]);
  const { backend, requests, refusals } = account(chats);
  refusals.set(`/backend-api/conversation/${ids[0]}`, {
    status: 429,
    retryAfter: 40,
    body: { detail: "Too many requests" },
  });
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  assert.equal(bodyReads(requests), 1, "no body read follows a 429");
  assert.deepEqual(replica.counts(), [{ state: "absent", n: 2 }]);
  const until = Date.parse(sync.upstream().historyLimitedUntil!);
  assert(until > Date.now() + 30_000 && until <= Date.now() + 40_000);
  assert.equal(
    await sync.hydrate(ids[1], "ownerRefresh", "owner Refresh"),
    "limited",
  );
  assert.equal(bodyReads(requests), 1);

  replica.setMeta("history_limited_until", String(Date.now() - 1));
  refusals.clear();
  assert.equal(
    await sync.hydrate(ids[1], "ownerRefresh", "owner Refresh"),
    "verified",
  );
  replica.clear("chat", ids[1]);
  assert.equal(replica.row(ids[1])?.state, "absent");
  assert.equal(replica.chat(ids[1])?.body, null);
  assert.deepEqual(replica.search("second", 10), []);
  assert(chats.has(ids[1]));
  sync.stop();
  replica.close();
});

test("the shown body carries the model, attachments, reasoning and tool calls, and a phrase finds its first message", async () => {
  const message = (
    id: string,
    role: string,
    content: object,
    extra: object = {},
  ) => ({
    id,
    author: { role, name: role === "tool" ? "web.run" : null },
    recipient: "all",
    content,
    ...extra,
  });
  const node = (
    id: string,
    parent: string | null,
    children: string[],
    value: object | null,
  ) => ({ id, parent, children, message: value });
  const raw = {
    conversation_id: ids[0],
    title: "Tools",
    create_time: 100,
    update_time: 200,
    current_node: "final",
    mapping: {
      root: node("root", null, ["ask"], null),
      ask: node(
        "ask",
        "root",
        ["think", "ask2"],
        message(
          "ask",
          "user",
          { content_type: "text", parts: ["Find the Leech lattice, please."] },
          {
            metadata: {
              attachments: [
                {
                  id: "file-1",
                  name: "notes.pdf",
                  mime_type: "application/pdf",
                  size: 10,
                },
              ],
            },
          },
        ),
      ),
      think: node(
        "think",
        "ask",
        ["recap"],
        message("think", "assistant", {
          content_type: "thoughts",
          thoughts: [{ summary: "Plan", content: "Search first." }],
        }),
      ),
      recap: node(
        "recap",
        "think",
        ["call"],
        message(
          "recap",
          "assistant",
          { content_type: "reasoning_recap", content: "Thought for 4s" },
          { metadata: { finished_duration_sec: 4 } },
        ),
      ),
      call: node(
        "call",
        "recap",
        ["result"],
        message(
          "call",
          "assistant",
          { content_type: "code", text: '{"q":"Leech"}' },
          { recipient: "web.run" },
        ),
      ),
      result: node(
        "result",
        "call",
        ["final"],
        message("result", "tool", {
          content_type: "text",
          parts: ["24 dimensions"],
        }),
      ),
      final: node(
        "final",
        "result",
        [],
        message(
          "final",
          "assistant",
          {
            content_type: "text",
            parts: [
              "The Leech lattice is even and unimodular. \ue200cite\ue202turn0search0\ue201\ue200cite\ue202turn9view9\ue201",
            ],
          },
          {
            metadata: {
              model_slug: "gpt-5",
              content_references: [
                {
                  matched_text: "\ue200cite\ue202turn0search0\ue201",
                  alt: "([Source](https://example.org/leech))",
                },
              ],
            },
          },
        ),
      ),
      ask2: node(
        "ask2",
        "ask",
        ["call2"],
        message(
          "ask2",
          "assistant",
          { content_type: "code", text: "{}" },
          { recipient: "python" },
        ),
      ),
      call2: node(
        "call2",
        "ask2",
        [],
        message("call2", "tool", {
          content_type: "system_error",
          name: "ToolError",
          text: "failed",
        }),
      ),
    },
  };
  const replica = openReplica(replicaFile(), "account-a");
  replica.storeBody(raw, "test", {});
  const shown = replica.chat(ids[0])!.body!;
  assert.equal(shown.currentId, "final");
  assert.deepEqual(
    shown.messages.map((item) => [
      item.id,
      item.parentId,
      item.role,
      item.model,
      item.steps.map((step) => step.kind).join(","),
    ]),
    [
      ["ask", null, "user", null, ""],
      ["final", "ask", "assistant", "gpt-5", "reasoning,call,result"],
      ["call2", "ask", "assistant", null, "call,result"],
    ],
  );
  assert.deepEqual(shown.messages[0]!.attachments, [
    { name: "notes.pdf", mimeType: "application/pdf" },
  ]);
  assert.deepEqual(shown.messages[1]!.steps, [
    {
      kind: "reasoning",
      id: "think",
      text: "**Plan**\n\nSearch first.",
      seconds: 4,
    },
    { kind: "call", id: "call", name: "web.run", arguments: '{"q":"Leech"}' },
    {
      kind: "result",
      id: "result",
      call: "call",
      name: "web.run",
      text: "24 dimensions",
      error: false,
    },
  ]);
  assert.equal((shown.messages[2]!.steps[1] as { error: boolean }).error, true);
  assert.equal(
    shown.messages.find((item) => item.id === "final")!.text,
    "The Leech lattice is even and unimodular. ([Source](https://example.org/leech))\ue200cite\ue2021\ue201",
    "a marker of a reference with no source type shows its alt text, and a marker with no reference names a source that is not stored",
  );
  assert.equal(
    firstMessageWith(shown, "leech LATTICE"),
    "ask",
    "the user message holds the phrase before the reply on the current branch",
  );
  assert.equal(
    firstMessageWith(shown, "even unimodular"),
    null,
    "a phrase is a sequence of adjacent words",
  );
  assert.equal(firstMessageWith(shown, "even, and unimodular"), "final");
  assert.deepEqual(
    replica.search("unimodular", 10).map((chat) => chat.id),
    [ids[0]],
  );
  replica.close();
});

test("a reply shows each citation marker in one form with the positions of its sources, and its sources in the order of first citation", () => {
  const mark = (...parts: (string | number)[]) =>
    `\ue200${parts.join("\ue202")}\ue201`;
  const site = (name: string) => ({
    url: `https://${name}.example/page`,
    title: `Title ${name}`,
    snippet: `Snippet ${name}`,
  });
  const entry = (name: string, turn: number, type: string, index: number) => ({
    type: "search_result",
    ...site(name),
    attribution: `Site ${name}`,
    pub_date: 1_000_000_000,
    ref_id: { turn_index: turn, ref_type: type, ref_index: index },
  });
  const group = (...entries: object[]) => ({
    search_result_groups: [
      { type: "search_result_group", domain: "example", entries },
    ],
  });
  const reference = (matched_text: string, type: string, extra: object = {}) => ({
    matched_text,
    type,
    alt: "",
    ...extra,
  });
  const steps: [string, string, string, object][] = [
    ["u1", "user", "First question", {}],
    ["t1", "tool", "results", group(entry("other", 0, "search", 7))],
    ["a1", "assistant", "First answer.", {}],
    ["u2", "user", "Second question", {}],
    [
      "t2",
      "tool",
      "results",
      group(entry("tool", 1, "view", 0), {
        ...entry("empty", 1, "view", 1),
        ref_id: null,
      }),
    ],
    [
      "a2",
      "assistant",
      [
        'Two refs. <Cite refs={["turn1search0","turn1search1"]}/>',
        'A tool ref. <Cite ref="turn1view0" />',
        'A ref of another turn. <Cite ref="turn0search7"/>',
        `A private marker. ${mark("cite", "turn1search1", "turn1search4")}`,
        `A file. ${mark("filecite", "turn1file0")}`,
        `A hidden marker.${mark("cite", "turn1search9")}`,
        `An entity ${mark("entity", "x")}.`,
        "A lenticular marker. 【5†L1-L9】",
        "A lenticular marker with no entry. 【turn1view9†L2-L3】",
        `A private marker with no entry. ${mark("cite", "turn9view9")}`,
        "\ue203A span of text\ue204.\ue206 The interval [0,1].",
      ].join("\n"),
      {
        ...group(entry("one", 1, "search", 0), entry("two", 1, "search", 1)),
        content_references: [
          reference(mark("cite", "turn1search1", "turn1search4"), "grouped_webpages", {
            alt: "([Title two](https://two.example/page))",
            items: [
              { ...site("two"), attribution: "Site two", pub_date: null },
              { ...site("four"), pub_date: 1_000_000_000 },
            ],
          }),
          reference(mark("filecite", "turn1file0"), "file", {
            name: "notes.pdf",
            snippet: "File words",
            page_range_start: 2,
            page_range_end: 4,
          }),
          reference(mark("cite", "turn1search9"), "hidden"),
          reference(mark("entity", "x"), "entity", { alt: "**Leech**" }),
          reference("【5†L1-L9】", "webpage_extended", {
            ...site("five"),
            attribution: "Site five",
            pub_date: null,
          }),
          reference(" ", "sources_footnote", { sources: [site("uncited")] }),
        ],
      },
    ],
    ["u3", "user", "Third question", {}],
    [
      "a3",
      "assistant",
      'Component text. <Cite refs={["turn2view0","turn2view1"]}/>',
      {
        model_dil_v2: {
          code: 'DIL.render(__dil.jsx("text", null, DIL.useConstants()["0"], __dil.jsx("Cite", {"refs": ["turn2view0", "turn2view1"], "__resolutionId": "r1"})))',
          constants: { "0": "Component text. " },
          appData: {
            opGenui: {
              componentResults: {
                r1: {
                  componentName: "Cite",
                  state: {
                    items: ["six", "seven"].map((name, index) => ({
                      ...site(name),
                      ref_id: `turn2view${index}`,
                      source_label: `Label ${name}`,
                      metadata_label: index === 0 ? "Sep 9, 2001" : null,
                    })),
                  },
                },
              },
            },
          },
        },
      },
    ],
  ];
  const raw = {
    conversation_id: ids[0],
    title: "Citations",
    create_time: 100,
    update_time: 200,
    current_node: "a3",
    mapping: Object.fromEntries(
      steps.map(([id, role, text, metadata], index) => [
        id,
        {
          id,
          parent: steps[index - 1]?.[0] ?? null,
          children: steps.slice(index + 1, index + 2).map(([next]) => next),
          message: {
            id,
            author: { role, name: role === "tool" ? "web.run" : null },
            recipient: "all",
            content: { content_type: "text", parts: [text] },
            metadata,
          },
        },
      ]),
    ),
  };
  const replica = openReplica(replicaFile(), "account-a");
  replica.storeBody(raw, "test", {});
  const shown = replica.chat(ids[0])!.body!;
  const reply = (id: string) => shown.messages.find((item) => item.id === id)!;
  const web = (
    name: string,
    label: string,
    date: string | null,
  ) => ({ stored: true, ...site(name), site: label, date });
  const missing = (name: string) => ({
    stored: false,
    title: name,
    url: null,
    snippet: null,
    site: "Source not stored",
    date: null,
  });
  assert.deepEqual(reply("a2").text.split("\n"), [
    `Two refs. ${mark("cite", 1, 2)}`,
    `A tool ref. ${mark("cite", 3)}`,
    `A ref of another turn. ${mark("cite", 4)}`,
    `A private marker. ${mark("cite", 2, 5)}`,
    `A file. ${mark("cite", 6)}`,
    "A hidden marker.",
    "An entity **Leech**.",
    `A lenticular marker. ${mark("cite", 7)}`,
    `A lenticular marker with no entry. ${mark("cite", 8)}`,
    `A private marker with no entry. ${mark("cite", 9)}`,
    "A span of text. The interval [0,1].",
  ]);
  assert.deepEqual(reply("a2").sources, [
    web("one", "Site one", "2001-09-09"),
    web("two", "Site two", "2001-09-09"),
    web("tool", "Site tool", "2001-09-09"),
    missing("turn0search7"),
    web("four", "four.example", "2001-09-09"),
    {
      stored: true,
      title: "notes.pdf",
      url: null,
      snippet: "File words",
      site: "notes.pdf, p. 2–4",
      date: null,
    },
    web("five", "Site five", null),
    missing("turn1view9†L2-L3"),
    missing("turn9view9"),
  ]);
  assert.equal(reply("a3").text, `Component text. ${mark("cite", 1, 2)}\n`);
  assert.deepEqual(reply("a3").sources, [
    web("six", "Label six", "Sep 9, 2001"),
    web("seven", "Label seven", null),
  ]);
  const markdown = renderMarkdown(raw);
  assert(
    markdown.includes(
      "Two refs. ([Site one](https://one.example/page), [Site two](https://two.example/page))\n",
    ),
  );
  assert(markdown.includes("A file. (notes.pdf, p. 2–4)\n"));
  assert.doesNotMatch(markdown, /[\ue200-\ue206【]|<Cite/u);
  replica.close();
});

test("the shown text of a reply keeps its spaces and formulas when a content reference matches one space, as a sources footnote does", () => {
  const text =
    "Their \\(\\mathcal M\\) is the moduli space of \\(10\\)-tuples of points. ";
  const replica = openReplica(replicaFile(), "account-a");
  replica.storeBody(
    {
      conversation_id: ids[0],
      title: "Footnote",
      create_time: 100,
      update_time: 200,
      current_node: "a",
      mapping: {
        root: { id: "root", parent: null, children: ["u"], message: null },
        u: {
          id: "u",
          parent: "root",
          children: ["a"],
          message: {
            id: "u",
            author: { role: "user" },
            content: { content_type: "text", parts: ["question"] },
          },
        },
        a: {
          id: "a",
          parent: "u",
          children: [],
          message: {
            id: "a",
            author: { role: "assistant" },
            recipient: "all",
            content: { content_type: "text", parts: [text] },
            metadata: {
              content_references: [
                {
                  matched_text: " ",
                  start_idx: text.length - 1,
                  end_idx: text.length,
                  alt: "",
                  type: "sources_footnote",
                },
                { matched_text: "", alt: null, type: "hidden" },
              ],
            },
          },
        },
      },
    },
    "test",
    {},
  );
  assert.equal(
    replica.chat(ids[0])!.body!.messages.find((item) => item.id === "a")!.text,
    text,
  );
  replica.close();
});

test("the start reads the send block and the account once, and no Codex usage", async () => {
  const open = account(new Map());
  open.limits.quotaResetAt = 1_900_000_000;
  const first = openReplica(replicaFile(), "account-a");
  const unlimited = startSync(first, open.backend, () => {}, pauses);
  await unlimited.idle();
  assert.equal(unlimited.upstream().sendBlockedUntil, null);
  assert.deepEqual(
    open.requests.filter(
      (route) =>
        route === "POST /backend-api/conversation/init" ||
        route === "/backend-api/wham/usage" ||
        route === "/backend-api/accounts/check/v4-2023-04-27",
    ),
    [
      "POST /backend-api/conversation/init",
      "/backend-api/accounts/check/v4-2023-04-27",
    ],
    "wham/usage is the usage of Codex, not a limit of ChatGPT chat: the service does not read it",
  );
  const { plan, workspace } = unlimited.upstream();
  assert.deepEqual(
    { plan, workspace },
    { plan: "Pro", workspace: "personal" },
    "the Account group of Settings gets the plan and workspace of the account of the session",
  );
  assert.deepEqual(
    Object.keys(unlimited.upstream()).toSorted(),
    [
      "accountError",
      "accountReadAt",
      "at",
      "connection",
      "historyLimitedUntil",
      "last",
      "plan",
      "sendBlockedUntil",
      "session",
      "since",
      "sync",
      "syncEvery",
      "workspace",
    ],
    "the account state of GET /api/account holds the send block and no Codex usage",
  );
  open.requests.length = 0;
  await unlimited.accountRead("owner Refresh in Settings");
  assert.deepEqual(
    open.requests,
    ["/backend-api/accounts/check/v4-2023-04-27"],
    "Refresh in Settings reads the account once",
  );
  assert.equal(unlimited.upstream().accountError, null);
  open.refusals.set("/backend-api/accounts/check/v4-2023-04-27", {
    status: 500,
    retryAfter: null,
    body: null,
  });
  await unlimited.accountRead("owner Refresh in Settings");
  assert.equal(
    unlimited.upstream().accountError,
    "/backend-api/accounts/check/v4-2023-04-27 answered 500",
  );
  assert.equal(
    unlimited.upstream().plan,
    "Pro",
    "a failed read keeps the last values",
  );
  unlimited.stop();
  first.close();

  const limited = account(new Map());
  limited.limits.sendBlockedUntil = "2030-01-02T03:04:05.000Z";
  const second = openReplica(replicaFile(), "account-a");
  const events: string[] = [];
  const sync = startSync(
    second,
    limited.backend,
    (event) => events.push(event.kind),
    pauses,
  );
  await sync.idle();
  assert.equal(sync.upstream().sendBlockedUntil, "2030-01-02T03:04:05.000Z");
  assert.ok(events.includes("upstream"), "the interface gets the change");
  sync.stop();
  second.close();
});

test("Refresh reads the server flag of the chat with one batch call before its body read", async () => {
  const chats = new Map<string, Chat>([
    [
      ids[0],
      {
        title: "Running",
        create: 100,
        update: 200,
        text: "partial",
        asyncStatus: 3,
      },
    ],
    [
      ids[1],
      {
        title: "Done",
        create: 110,
        update: 210,
        text: "final",
        asyncStatus: 4,
      },
    ],
  ]);
  const { backend, requests } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  assert.equal(
    sync.serverRunning(ids[0]),
    false,
    "no flag before a read of it",
  );
  requests.length = 0;
  assert.equal(await sync.refresh(ids[0], "owner Refresh"), "verified");
  assert.equal(await sync.refresh(ids[1], "owner Refresh"), "verified");
  assert.deepEqual(requests, [
    "POST /backend-api/conversations/batch",
    `/backend-api/conversation/${ids[0]}`,
    "POST /backend-api/conversations/batch",
    `/backend-api/conversation/${ids[1]}`,
  ]);
  assert.deepEqual(
    [sync.serverRunning(ids[0]), sync.serverRunning(ids[1])],
    [true, false],
  );
  sync.stop();
  replica.close();
});

test("the timed check reads again an open project chat that changed on the server, is complete only when no chat is left stale, and its times survive a restart", async () => {
  const chats = new Map<string, Chat>([
    [
      ids[0],
      { title: "In project", create: 100, update: 200, text: "first", project },
    ],
    [ids[1], { title: "Plain", create: 110, update: 190, text: "second" }],
  ]);
  const { backend, requests, refusals } = account(chats);
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  const events: SyncEvent[] = [];
  const sync = startSync(
    replica,
    backend,
    (event) => events.push(event),
    pauses,
  );
  await sync.idle();
  assert.equal(sync.upstream().syncEvery, pauses.check);
  sync.open(ids[0]);

  chats.set(ids[0], {
    ...chats.get(ids[0])!,
    update: 300,
    text: "changed in the project",
  });
  requests.length = 0;
  await sync.listCheck("timed list check");
  assert(
    requests.includes("POST /backend-api/conversations/batch"),
    "the check asks the batch call about the open chat",
  );
  assert.equal(
    replica.chat(ids[0])?.body?.messages.at(-1)?.text,
    "changed in the project",
    "the sidebar list does not hold a project chat; the batch call finds its change",
  );
  const complete = sync.upstream().sync;
  assert(
    complete.okAt !== null &&
      complete.failedAt === null &&
      complete.error === null,
  );

  chats.set(ids[0], {
    ...chats.get(ids[0])!,
    update: 400,
    text: "changed again",
  });
  refusals.set(`/backend-api/conversation/${ids[0]}`, {
    status: 429,
    retryAfter: 40,
    body: { detail: "Too many requests" },
  });
  events.length = 0;
  await sync.listCheck("timed list check");
  const failed = sync.upstream().sync;
  assert.equal(replica.row(ids[0])?.state, "stale");
  assert.equal(
    failed.okAt,
    complete.okAt,
    "a check that is not complete keeps the time of the last complete one",
  );
  assert(failed.failedAt !== null && failed.failedAt >= complete.okAt!);
  assert.match(
    failed.error!,
    /^1 changed chat is not read: full reads are limited until /,
  );
  assert(
    events.some((event) => event.kind === "upstream"),
    "the outcome is an upstream event, so the interface reads it",
  );
  sync.stop();
  replica.close();

  const reopened = openReplica(file, "account-a");
  reopened.setMeta("history_limited_until", String(Date.now() - 1));
  refusals.clear();
  const restarted = startSync(reopened, backend, () => {}, pauses);
  assert.deepEqual(
    restarted.upstream().sync,
    failed,
    "a restart keeps the times",
  );
  await restarted.idle();
  const recovered = restarted.upstream().sync;
  assert.equal(
    reopened.chat(ids[0])?.body?.messages.at(-1)?.text,
    "changed again",
    "the check at client start reads the chat that is still stale",
  );
  assert(
    recovered.okAt! > complete.okAt! &&
      recovered.failedAt === null &&
      recovered.error === null,
  );
  restarted.stop();
  reopened.close();
});

test("a rename, an archive and a delete show in the replica after the server confirms them, and a refusal changes nothing", async () => {
  const chats = new Map<string, Chat>([
    [ids[0], { title: "Before", create: 100, update: 200, text: "answer" }],
  ]);
  const { backend, requests } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  requests.length = 0;

  assert.equal(
    (
      await mutate(replica, backend, sync.refresh, {
        kind: "rename",
        id: ids[0],
        title: "After",
      })
    ).state,
    "confirmed",
  );
  assert.equal(
    (
      await mutate(replica, backend, sync.refresh, {
        kind: "archive",
        id: ids[0],
      })
    ).state,
    "confirmed",
  );
  assert.equal(
    bodyReads(requests),
    0,
    "a metadata mutation makes no body read",
  );
  assert.deepEqual(
    replica
      .summaries({ archived: true, pinned: null, project: undefined }, 0)
      .items.map((chat) => chat.title),
    ["After"],
  );
  assert.deepEqual(
    replica.search("After", 10).map((chat) => chat.id),
    [ids[0]],
  );

  assert.equal(replica.row(ids[0])!.pinned, 0);
  assert.equal(bodyReads(requests), 0, "metadata changes make no body read");
  assert.equal(
    (
      await mutate(replica, backend, sync.refresh, {
        kind: "delete",
        id: ids[0],
        deleteFiles: false,
      })
    ).state,
    "confirmed",
  );
  assert(
    requests.includes(`DELETE /backend-api/conversation/id/${ids[0]}`),
    "Delete with the Delete files option off sends no query, as the page does",
  );
  assert.equal(replica.row(ids[0])!.state, "confirmedRemoved");
  assert.equal(chats.has(ids[0]), false);

  chats.set(ids[2], {
    title: "Two answers",
    create: 120,
    update: 220,
    text: "first answer",
    variant: "second answer",
  });
  assert.equal(
    (
      await mutate(replica, backend, sync.refresh, {
        kind: "select",
        id: ids[2],
        node: "b",
      })
    ).state,
    "confirmed",
  );
  assert.equal(
    replica.chat(ids[2])!.body!.messages.at(-1)!.text,
    "second answer",
    "the selected response is the shown branch after the confirming read",
  );

  const refused = await mutate(replica, backend, sync.refresh, {
    kind: "rename",
    id: ids[1],
    title: "Ghost",
  });
  assert.deepEqual(
    [refused.state, refused.reason],
    ["refused", "ChatGPT answered 404: Conversation not found"],
  );
  const steps = replica
    .readLog("operation", refused.operation, 0)
    .map((record) => `${record.facts.from}>${record.facts.to}`);
  assert.deepEqual(steps, ["pending>refused"]);
  sync.stop();
  replica.close();
});

test("Synchronize of a project reads only the chat list of that project, then the bodies of its chats", async () => {
  const chats = new Map<string, Chat>([
    [
      ids[0],
      { title: "Outside", create: 100, update: 200, text: "outside answer" },
    ],
    [
      ids[1],
      {
        title: "Inside",
        create: 110,
        update: 210,
        text: "inside answer",
        project,
      },
    ],
  ]);
  const { backend, requests } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  chats.set(ids[0], {
    ...chats.get(ids[0])!,
    update: 300,
    text: "outside changed",
  });
  chats.set(ids[2], {
    title: "New inside",
    create: 120,
    update: 220,
    text: "new inside answer",
    project,
  });
  replica.transition(ids[0], "stale", "test: a list read showed a change");
  requests.length = 0;
  await sync.synchronize("owner Synchronize of a project", project);
  assert.deepEqual(requests, [
    `/backend-api/gizmos/${project}/conversations?cursor=0`,
    `/backend-api/conversation/${ids[2]}`,
  ]);
  assert.deepEqual(
    replica
      .summaries({ archived: false, pinned: null, project }, 0)
      .items.map((chat) => chat.title),
    ["Inside", "New inside"],
  );
  assert.equal(
    replica.row(ids[0])?.state,
    "stale",
    "a chat outside the project is not read",
  );
  sync.stop();
  replica.close();
});

test("one synchronization run reads at most 100 bodies, and the next run reads the rest", async () => {
  const many = Array.from(
    { length: 101 },
    (_, n) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
  );
  const chats = new Map<string, Chat>(
    many.map((id, n) => [
      id,
      {
        title: `Chat ${n}`,
        create: 100 + n,
        update: 200 + n,
        text: `answer ${n}`,
      },
    ]),
  );
  const { backend, requests } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  assert.equal(bodyReads(requests), 100);
  assert.deepEqual(replica.counts(), [
    { state: "absent", n: 1 },
    { state: "verified", n: 100 },
  ]);
  assert.equal(
    replica.row(many[0]!)?.state,
    "absent",
    "the oldest chat waits for the next run",
  );
  requests.length = 0;
  await sync.synchronize("owner Synchronize", null);
  assert.equal(bodyReads(requests), 1);
  assert.deepEqual(replica.counts(), [{ state: "verified", n: 101 }]);
  sync.stop();
  replica.close();
});

test("a body without the parent of its first message is partly loaded, and sources and unknown content show", () => {
  const node = (
    id: string,
    parent: string | null,
    children: string[],
    value: object | null,
  ) => ({ id, parent, children, message: value });
  const raw = {
    conversation_id: ids[0],
    title: "Part",
    create_time: 100,
    update_time: 200,
    current_node: "answer",
    mapping: {
      ask: node("ask", "missing", ["quote"], {
        id: "ask",
        author: { role: "user" },
        content: { content_type: "text", parts: ["What is known?"] },
      }),
      quote: node("quote", "ask", ["answer"], {
        id: "quote",
        author: { role: "assistant" },
        recipient: "all",
        content: { content_type: "new_kind", value: 1 },
      }),
      answer: node("answer", "quote", [], {
        id: "answer",
        author: { role: "assistant" },
        recipient: "all",
        content: { content_type: "text", parts: ["Known. \ue200cite\ue202turn0search0\ue201【2†L1-L2】"] },
        metadata: {
          content_references: [
            {
              matched_text: "\ue200cite\ue202turn0search0\ue201",
              type: "grouped_webpages",
              items: [
                {
                  title: "First",
                  url: "https://example.org/a",
                  snippet: "first snippet",
                },
                { title: "Again", url: "https://example.org/a" },
              ],
            },
            {
              matched_text: "【2†L1-L2】",
              type: "webpage_extended",
              title: "Second",
              url: "https://example.org/b",
              attribution: "example",
            },
          ],
        },
      }),
    },
  };
  const replica = openReplica(replicaFile(), "account-a");
  replica.storeBody(raw, "test", {});
  assert.equal(replica.row(ids[0])?.state, "partial");
  const shown = replica.chat(ids[0])!.body!;
  assert.deepEqual(
    shown.messages.map((message) => [message.id, message.afterGap]),
    [
      ["ask", true],
      ["answer", false],
    ],
  );
  assert.deepEqual(shown.messages[1]!.steps, [
    {
      kind: "unknown",
      id: "quote",
      contentType: "new_kind",
      text: JSON.stringify({ content_type: "new_kind", value: 1 }, null, 2),
    },
  ]);
  assert.deepEqual(shown.messages[1]!.sources, [
    {
      stored: true,
      title: "First",
      url: "https://example.org/a",
      snippet: "first snippet",
      site: "example.org",
      date: null,
    },
    {
      stored: true,
      title: "Second",
      url: "https://example.org/b",
      snippet: null,
      site: "example",
      date: null,
    },
  ]);
  replica.close();
});

test("the shown body names the finish type of each reply, so a stopped reply shows as interrupted", () => {
  const node = (
    id: string,
    parent: string | null,
    children: string[],
    value: object | null,
  ) => ({ id, parent, children, message: value });
  const reply = (id: string, finish: object | null) => ({
    id,
    author: { role: "assistant" },
    recipient: "all",
    content: { content_type: "text", parts: [`Reply ${id}.`] },
    ...(finish ? { metadata: { finish_details: finish } } : {}),
  });
  const replica = openReplica(replicaFile(), "account-a");
  replica.storeBody(
    {
      conversation_id: ids[0],
      title: "Stopped",
      create_time: 100,
      update_time: 200,
      current_node: "stopped",
      mapping: {
        root: node("root", null, ["ask"], null),
        ask: node("ask", "root", ["done", "stopped", "bare"], {
          id: "ask",
          author: { role: "user" },
          content: { content_type: "text", parts: ["Ask."] },
        }),
        done: node(
          "done",
          "ask",
          [],
          reply("done", { type: "stop", stop_tokens: [200002] }),
        ),
        stopped: node(
          "stopped",
          "ask",
          [],
          reply("stopped", { type: "interrupted" }),
        ),
        bare: node("bare", "ask", [], reply("bare", null)),
      },
    },
    "test",
    {},
  );
  assert.deepEqual(
    replica
      .chat(ids[0])!
      .body!.messages.map((message) => [message.id, message.finish]),
    [
      ["ask", null],
      ["done", "stop"],
      ["stopped", "interrupted"],
      ["bare", null],
    ],
  );
  replica.close();
});

test("a synchronization run makes one request at a time, a second Synchronize joins it, and equal body reads join one request", async () => {
  const chats = new Map<string, Chat>(
    ids.map((id, n) => [
      id,
      {
        title: `Chat ${n}`,
        create: 100 + n,
        update: 200 + n,
        text: `answer ${n}`,
      },
    ]),
  );
  const { backend, requests } = account(chats);
  let inFlight = 0;
  let most = 0;
  const runs = new Set<string>();
  const measured: Backend = async (
    trigger,
    method,
    route,
    given = {},
    sent,
  ) => {
    if (!given.sync) return backend(trigger, method, route, given, sent);
    runs.add(given.sync);
    most = Math.max(most, ++inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return await backend(trigger, method, route, given, sent);
    } finally {
      inFlight--;
    }
  };
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, measured, () => {}, pauses);
  await sync.idle();
  for (const id of ids)
    replica.transition(id, "stale", "test: a list read showed a change");
  runs.clear();
  most = 0;
  requests.length = 0;
  await Promise.all([
    sync.synchronize("owner Synchronize", null),
    sync.synchronize("owner Synchronize", null),
  ]);
  assert.equal(
    runs.size,
    1,
    "the second Synchronize joins the run in progress",
  );
  assert.equal(
    most,
    1,
    "the run waits for each answer before its next request",
  );
  assert.equal(bodyReads(requests), ids.length);
  requests.length = 0;
  replica.transition(ids[0], "stale", "test: a list read showed a change");
  assert.deepEqual(
    await Promise.all([
      sync.hydrate(ids[0], "ownerRefresh", "owner Refresh"),
      sync.hydrate(ids[0], "ownerRefresh", "owner Refresh"),
    ]),
    ["verified", "verified"],
  );
  assert.equal(
    bodyReads(requests),
    1,
    "two reads of one body in flight make one request",
  );
  sync.stop();
  replica.close();
});

test("each read of a chat takes its body from the database, so a body is not kept in memory", () => {
  const file = replicaFile();
  const shown = openReplica(file, "account-a");
  const other = openReplica(file, "account-a");
  shown.storeBody(
    body(ids[0], {
      title: "Kept",
      create: 100,
      update: 200,
      text: "first text",
    }),
    "test",
    {},
  );
  assert.equal(shown.chat(ids[0])?.body?.messages.at(-1)?.text, "first text");
  other.storeBody(
    body(ids[0], {
      title: "Kept",
      create: 100,
      update: 300,
      text: "second text",
    }),
    "test",
    {},
  );
  assert.equal(
    shown.chat(ids[0])?.body?.messages.at(-1)?.text,
    "second text",
    "a body written by another connection shows at the next read",
  );
  other.close();
  shown.close();
});

const pageTemplate = async () => ({
  headers: { "OpenAI-Sentinel-Chat-Requirements-Token": "page token" },
  body: {
    action: "next",
    model: "page-model",
    messages: [
      {
        id: "page message",
        author: { role: "user" },
        content: { content_type: "text", parts: ["ok"] },
      },
    ],
  },
});

async function* lines(payloads: object[], drop: boolean) {
  yield JSON.stringify("v1");
  for (const payload of payloads) yield JSON.stringify(payload);
  if (drop) throw new Error("socket closed");
  yield "[DONE]";
}

const replyEvents = (chat: string, parts: string[]) => [
  {
    type: "resume_conversation_token",
    conversation_id: chat,
    token: "resume token",
  },
  {
    p: "",
    o: "add",
    v: {
      message: {
        id: "a",
        author: { role: "assistant" },
        recipient: "all",
        content: { content_type: "text", parts: [""] },
      },
    },
    c: 0,
  },
  {
    o: "patch",
    v: [{ p: "/message/content/parts/0", o: "append", v: parts[0] }],
  },
  ...parts.slice(1).map((v) => ({ v })),
  { type: "title_generation", conversation_id: chat, title: "Greeting" },
  { type: "message_stream_complete", conversation_id: chat },
];

test("a send stores its intent, streams the reply with page tokens, and ends when the stored chat shows the reply", async () => {
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const posted: {
    headers: Record<string, string>;
    body: z.infer<typeof sentBody>;
  }[] = [];
  const sentBody = z.object({
    model: z.string(),
    parent_message_id: z.string(),
    conversation_id: z.string().optional(),
    branching_from_conversation_id: z.string().optional(),
    branching_from_message_id: z.string().optional(),
    messages: z.array(
      z.object({
        id: z.string(),
        content: z.object({ parts: z.array(z.string()) }),
        metadata: z.object({
          attachments: z
            .array(z.record(z.string(), z.union([z.string(), z.number()])))
            .optional(),
        }),
      }),
    ),
  });
  const post: Post = async (_path, headers, sent) => {
    const parsed = sentBody.parse(sent);
    posted.push({ headers, body: parsed });
    chats.set(ids[0], {
      title: "New chat",
      create: 100,
      update: 200,
      text: "Hello there",
      userId: parsed.messages[0]!.id,
    });
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(ids[0], ["Hello", " there"]), false),
    };
  };
  const events: SendEvent[] = [];
  const sends = startSends(
    replica,
    sync,
    pageTemplate,
    post,
    (event) => {
      if (event.kind === "operation") events.push(event);
    },
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  const receipt = sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: "Say hello",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  assert.equal(
    receipt.state,
    "prepared",
    "the receipt is the stored intent, not an acceptance",
  );
  assert.deepEqual(
    sends.submit({
      kind: "next",
      operation: ids[3],
      conversationId: null,
      parentId: null,
      text: "Say hello",
      power: null,
      branchFrom: null,
      attachments: [],
      temporary: null,
    }),
    receipt,
    "the same operation id is one send",
  );
  await sends.idle();
  assert.equal(posted.length, 1);
  assert.equal(
    posted[0]!.headers["OpenAI-Sentinel-Chat-Requirements-Token"],
    "page token",
  );
  assert.deepEqual(
    [
      posted[0]!.body.model,
      posted[0]!.body.parent_message_id,
      posted[0]!.body.conversation_id,
      posted[0]!.body.messages[0]!.content.parts,
    ],
    ["page-model", "client-created-root", undefined, ["Say hello"]],
  );
  assert.equal(posted[0]!.body.messages[0]!.id, receipt.message);
  assert.deepEqual(
    [...new Set(events.map((event) => event.state))],
    ["dispatching", "accepted", "streaming", "terminalConfirmed"],
  );
  assert.deepEqual(
    [
      ...new Set(
        events
          .filter((event) => event.state === "streaming")
          .map((event) => event.text),
      ),
    ],
    ["", "Hello", "Hello there"],
  );
  assert.deepEqual(
    [
      sends.receipt(ids[3])!.state,
      sends.receipt(ids[3])!.chat,
      replica.chat(ids[0])!.state,
    ],
    ["terminalConfirmed", ids[0], "verified"],
  );
  assert.equal(
    replica.row(ids[0])!.title,
    "Greeting",
    "the title_generation event of the stream names the new chat, where the stored body still says New chat",
  );
  const steps = z
    .array(
      z.object({
        kind: z.string(),
        facts: z.object({
          machine: z.string().optional(),
          to: z.string().optional(),
        }),
      }),
    )
    .parse(replica.readLog("operation", ids[3], 0))
    .filter((row) => row.facts.machine === "SendOperation")
    .map((row) => row.facts.to);
  assert.deepEqual(steps, [
    "prepared",
    "dispatching",
    "accepted",
    "streaming",
    "terminalConfirmed",
  ]);

  sends.submit({
    kind: "next",
    operation: ids[2],
    conversationId: null,
    parentId: "a",
    text: "Go on",
    power: null,
    branchFrom: { conversation: ids[0], message: "a" },
    attachments: [
      {
        id: "file_00ab",
        libraryFileId: "libfile_00ab",
        name: "note.txt",
        mime: "text/plain",
        size: 5,
      },
    ],
    temporary: null,
  });
  await sends.idle();
  assert.deepEqual(
    posted[1]!.body.messages[0]!.metadata.attachments,
    [
      {
        id: "file_00ab",
        library_file_id: "libfile_00ab",
        mime_type: "text/plain",
        name: "note.txt",
        size: 5,
        source: "local",
      },
    ],
    "an attached file is named in the metadata of the user message, as the page does",
  );
  assert.deepEqual(
    [
      posted[1]!.body.conversation_id,
      posted[1]!.body.parent_message_id,
      posted[1]!.body.branching_from_conversation_id,
      posted[1]!.body.branching_from_message_id,
    ],
    [undefined, "a", ids[0], "a"],
    "the first send of Branch in new chat names the source chat and message, as the page does",
  );
  sync.stop();
  replica.close();
});

const temporaryChat = "77777777-7777-4777-8777-777777777777";
const marker = "Marker 7f3a temporary text";
const markerTitle = "Marker 7f3a temporary title";
const pageOf =
  (asked: boolean[], field: boolean) => async (temporary: boolean) => {
    asked.push(temporary);
    const template = await pageTemplate();
    return {
      ...template,
      body: {
        ...template.body,
        ...(temporary && field
          ? {
              history_and_training_disabled: true,
              temporary_chat_requests_personalization: true,
            }
          : {}),
      },
    };
  };
const held = (file: string, needle: Buffer) =>
  [file, `${file}-wal`].filter(
    (name) => existsSync(name) && readFileSync(name).includes(needle),
  );

test("a temporary send carries the field of the page at /?temporary-chat=true and the choice, keeps the chat out of the list, search and counts, and does not leave from a page without the field", async () => {
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const posted: Record<string, unknown>[] = [];
  const post: Post = async (_path, _headers, sent) => {
    const body = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .loose()
      .parse(sent);
    posted.push(body);
    chats.set(temporaryChat, {
      title: markerTitle,
      create: 100,
      update: 200,
      text: `Reply to ${marker}`,
      userId: body.messages[0]!.id,
      temporary: true,
    });
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(temporaryChat, ["Reply to ", marker]), false),
    };
  };
  const asked: boolean[] = [];
  const events: SendEvent[] = [];
  const sends = startSends(
    replica,
    sync,
    pageOf(asked, true),
    post,
    (event) => {
      if (event.kind === "operation") events.push(event);
    },
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "unpersonalized",
  });
  await sends.idle();
  assert.deepEqual(
    [sends.receipt(ids[3])!.state, sends.receipt(ids[3])!.chat],
    ["terminalConfirmed", temporaryChat],
  );
  assert.deepEqual(
    asked,
    [true],
    "the page template of a temporary send comes from the page at /?temporary-chat=true",
  );
  assert.deepEqual(
    [
      posted[0]!["history_and_training_disabled"],
      posted[0]!["temporary_chat_requests_personalization"],
    ],
    [true, false],
  );
  assert(
    events.length > 0 &&
      events.every((event) => event.kind === "operation" && event.temporary),
    "each operation event of the send says that it is temporary",
  );
  sends.submit({
    kind: "next",
    operation: ids[2],
    conversationId: temporaryChat,
    parentId: "a",
    text: "Go on",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  await sends.idle();
  assert.deepEqual(
    [
      asked,
      posted[1]!["history_and_training_disabled"],
      posted[1]!["temporary_chat_requests_personalization"],
    ],
    [[true, true], true, undefined],
    "a later send into the temporary chat is temporary and does not repeat the creation-only choice",
  );
  assert.equal(
    replica
      .chat(temporaryChat)
      ?.body?.messages.some((message) => message.text.includes(marker)),
    true,
    "the open temporary chat shows",
  );
  assert.deepEqual(
    replica.summaries({ archived: false, pinned: null, project: undefined }, 0)
      .items,
    [],
    "no sidebar row",
  );
  assert.deepEqual(replica.search("7f3a", 50), [], "no search hit");
  assert.deepEqual(replica.counts(), [], "no count of the account");

  const refused: Record<string, unknown>[] = [];
  const unmarked = startSends(
    replica,
    sync,
    pageOf([], false),
    async (...args) => {
      refused.push(args[2] as Record<string, unknown>);
      return post(...args);
    },
    () => {},
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  unmarked.submit({
    kind: "next",
    operation: ids[1],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  await unmarked.idle();
  assert.deepEqual(
    [unmarked.receipt(ids[1])!.state, refused.length],
    ["notSent", 0],
    "a page template without the field sends nothing",
  );
  sync.stop();
  replica.close();
});

test("the leave of a temporary chat deletes its rows, leaves no copy of its title, text or body in the replica file and its WAL file, and no read of it follows; a start deletes temporary rows", async () => {
  const chats = new Map<string, Chat>([
    [ids[0], { title: "Kept chat", create: 100, update: 200, text: "kept" }],
  ]);
  const { backend, requests } = account(chats);
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const post: Post = async (_path, _headers, sent) => {
    const body = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .loose()
      .parse(sent);
    chats.set(temporaryChat, {
      title: markerTitle,
      create: 100,
      update: 200,
      text: `Reply to ${marker}`,
      userId: body.messages[0]!.id,
      temporary: true,
    });
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(temporaryChat, ["Reply to ", marker]), false),
    };
  };
  const sends = startSends(replica, sync, pageOf([], true), post, () => {}, {
    poll: 10,
    pollLimit: 200,
    resume: 1,
  });
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  await sends.idle();
  sync.open(temporaryChat);
  replica.saveDraft(temporaryChat, `Draft of ${marker}`);
  const stored = z
    .object({ body: z.instanceof(Uint8Array) })
    .parse(
      new DatabaseSync(file, { readOnly: true })
        .prepare("select body from chat where id = ?")
        .get(temporaryChat),
    ).body;
  await sync.listCheck("timed list check");
  assert.deepEqual(
    replica
      .summaries({ archived: false, pinned: null, project: undefined }, 0)
      .items.map((item) => item.id),
    [ids[0]],
    "the batch item of the open temporary chat adds no row",
  );

  sends.leave({ chat: temporaryChat, operation: null });
  assert.deepEqual(
    [
      replica.row(temporaryChat),
      replica.chat(temporaryChat),
      replica.send(ids[3]),
      replica.draft(temporaryChat),
    ],
    [null, null, null, null],
  );
  for (const needle of [marker, markerTitle]
    .map((text) => Buffer.from(text))
    .concat(Buffer.from(stored.subarray(0, 64))))
    assert.deepEqual(
      held(file, needle),
      [],
      `the replica files hold ${needle.toString("utf8", 0, 24)}`,
    );
  const before = requests.length;
  await sync.listCheck("timed list check");
  assert.deepEqual(
    requests
      .slice(before)
      .filter(
        (route) =>
          route.includes(temporaryChat) ||
          route.startsWith("POST /backend-api/conversations/batch"),
      ),
    [],
    "no read of the left chat",
  );
  assert.equal(replica.row(temporaryChat), null);
  assert.equal(
    replica
      .readLog("chat", temporaryChat, 0)
      .every((record) => !JSON.stringify(record).includes("7f3a")),
    true,
    "the log records of the chat hold no title and no text",
  );

  replica.storeBody(
    {
      ...body(ids[2], {
        title: markerTitle,
        create: 100,
        update: 200,
        text: marker,
      }),
      is_temporary_chat: true,
    },
    "test body",
    {},
  );
  sync.stop();
  replica.close();
  const reopened = openReplica(file, "account-a");
  assert.equal(
    reopened.row(ids[2]),
    null,
    "a start of the service deletes a temporary chat that a page left open",
  );
  reopened.close();
  for (const needle of [marker, markerTitle].map((text) => Buffer.from(text)))
    assert.deepEqual(
      held(file, needle),
      [],
      `the replica files hold ${needle.toString()} after the start`,
    );
});

test("a leave after the terminal event but before stream completion stores no temporary body", async () => {
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  let terminalSeen: () => void = () => {};
  const terminal = new Promise<void>((resolve) => {
    terminalSeen = resolve;
  });
  let release: () => void = () => {};
  const completion = new Promise<void>((resolve) => {
    release = resolve;
  });
  const post: Post = async () => ({
    status: 200,
    refusal: null,
    events: (async function* () {
      yield JSON.stringify("v1");
      for (const payload of replyEvents(temporaryChat, [marker]))
        yield JSON.stringify(payload);
      terminalSeen();
      await completion;
    })(),
  });
  const sends = startSends(replica, sync, pageOf([], true), post, () => {}, {
    poll: 10,
    pollLimit: 200,
    resume: 1,
  });
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  await terminal;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sends.leave({ chat: null, operation: ids[3] }), true);
  release();
  await sends.idle();
  assert.equal(replica.row(temporaryChat), null);
  sync.stop();
  replica.close();
});

test("importing an export library never restores a temporary chat", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cos-library-import-"));
  mkdirSync(path.join(root, "projects"));
  mkdirSync(path.join(root, "chats"));
  const temporary = body(temporaryChat, {
    title: markerTitle,
    create: 100,
    update: 200,
    text: marker,
    temporary: true,
  });
  const kept = body(ids[0], {
    title: "Kept export",
    create: 110,
    update: 210,
    text: "ordinary reply",
  });
  writeFileSync(
    path.join(root, "chats/temporary.json"),
    JSON.stringify(temporary),
  );
  writeFileSync(path.join(root, "chats/kept.json"), JSON.stringify(kept));
  writeFileSync(
    path.join(root, "manifest.json"),
    JSON.stringify({
      entries: {
        [temporaryChat]: {
          conversation_id: temporaryChat,
          index_hash: "temporary-hash",
          json_path: "chats/temporary.json",
        },
        [ids[0]]: {
          conversation_id: ids[0],
          index_hash: "kept-hash",
          json_path: "chats/kept.json",
        },
      },
    }),
  );
  const replica = openReplica(replicaFile(), "account-a");
  assert.equal(replica.importLibrary(root), 2);
  assert.equal(replica.row(temporaryChat), null);
  assert.equal(
    replica.chat(ids[0])?.body?.messages.at(-1)?.text,
    "ordinary reply",
  );
  replica.close();
});

const listed = (replica: ReturnType<typeof openReplica>) =>
  Object.fromEntries(
    replica
      .summaries(
        { archived: false, pinned: null, project: undefined },
        0,
      )
      .items.map(({ id, turns, tokens, lastMessage }) => [
        id,
        { turns, tokens, lastMessage },
      ]),
  );
const noCounts = { turns: null, tokens: null, lastMessage: null };
const countsOf = (id: string, chat: Chat) => chatStats(body(id, chat), id);

test("a replica with no statistics table opens with the counts of each held body, at version 6", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cos-library-stats-"));
  mkdirSync(path.join(root, "projects"));
  const library = new Map<string, Chat>([
    [ids[0], { title: "One", create: 100, update: 200, text: "short" }],
    [
      ids[1],
      { title: "Two", create: 110, update: 210, text: "a longer stored reply" },
    ],
  ]);
  for (const [id, chat] of library)
    writeFileSync(path.join(root, `${id}.json`), JSON.stringify(body(id, chat)));
  writeFileSync(
    path.join(root, "manifest.json"),
    JSON.stringify({
      entries: Object.fromEntries(
        [...library.keys()].map((id) => [
          id,
          { conversation_id: id, index_hash: id, json_path: `${id}.json` },
        ]),
      ),
    }),
  );
  const source = replicaFile();
  const imported = openReplica(source, "account-a");
  imported.importLibrary(root);
  imported.applyListItem(
    listItemFrom({
      id: ids[2],
      title: "Not read",
      create_time: 120,
      update_time: 220,
    }),
    { checkUpdateTime: true, archived: false },
    {},
  );
  imported.close();
  const file = replicaFile();
  copyFileSync(source, file);
  const old = new DatabaseSync(file);
  old.exec("drop table if exists chat_stats");
  old.close();
  const replica = openReplica(file, "account-a");
  assert.deepEqual(listed(replica), {
    [ids[0]]: countsOf(ids[0], library.get(ids[0])!),
    [ids[1]]: countsOf(ids[1], library.get(ids[1])!),
    [ids[2]]: noCounts,
  });
  replica.close();
  const read = new DatabaseSync(file, { readOnly: true });
  assert.equal(read.prepare("pragma user_version").get()!["user_version"], 6);
  assert.deepEqual(
    read.prepare("select chat from chat_stats order by chat").all().map((row) => row["chat"]),
    [ids[0], ids[1]],
  );
  read.close();
});

test("a new body changes the counts of its chat, and the clear of the chat removes them", () => {
  const replica = openReplica(replicaFile(), "account-a");
  const before = { title: "One", create: 100, update: 200, text: "short" };
  const after = { ...before, update: 300, text: "a much longer second reply" };
  replica.storeBody(body(ids[0], before), "test", {});
  replica.storeBody(body(ids[1], before), "test", {});
  assert.deepEqual(listed(replica)[ids[0]], countsOf(ids[0], before));
  replica.storeBody(body(ids[0], after), "test", {});
  assert.deepEqual(listed(replica)[ids[0]], countsOf(ids[0], after));
  assert.notDeepEqual(countsOf(ids[0], after), countsOf(ids[0], before));
  replica.clear("chat", ids[0]);
  assert.deepEqual(listed(replica), {
    [ids[0]]: noCounts,
    [ids[1]]: countsOf(ids[1], before),
  });
  replica.close();
});

test("the counts follow a body that the Rust service stores or clears", () => {
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  const before = { title: "One", create: 100, update: 200, text: "short" };
  const after = { ...before, update: 300, text: "a reply of the Rust service" };
  replica.storeBody(body(ids[0], before), "test", {});
  const rust = new DatabaseSync(file);
  rust
    .prepare(
      `insert into chat(id,title,create_time,update_time,project_id,archived,pinned,index_hash,state,body,read_at)
        values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 second'))
        on conflict(id) do update set title=excluded.title,create_time=excluded.create_time,update_time=excluded.update_time,
        project_id=coalesce(excluded.project_id,chat.project_id),archived=excluded.archived,pinned=excluded.pinned,
        index_hash=coalesce(chat.list_hash,excluded.index_hash),state=excluded.state,body=excluded.body,read_at=excluded.read_at`,
    )
    .run(
      ids[0],
      after.title,
      after.create,
      after.update,
      null,
      0,
      0,
      "hash",
      "verified",
      gzipSync(JSON.stringify(body(ids[0], after))),
    );
  assert.deepEqual(listed(replica)[ids[0]], countsOf(ids[0], after));
  rust
    .prepare(
      "update chat set state='absent',body=null,read_at=null where id=?1 or (?1 is null and body is not null)",
    )
    .run(ids[0]);
  assert.deepEqual(listed(replica)[ids[0]], noCounts);
  assert.equal(
    rust.prepare("select count(*) as n from chat_stats").get()!["n"],
    0,
  );
  rust.close();
  replica.close();
});

test("a held body whose count fails stops the open with the chat and the error", () => {
  const file = replicaFile();
  const replica = openReplica(file, "account-a");
  replica.storeBody(
    body(ids[0], { title: "One", create: 100, update: 200, text: "short" }),
    "test",
    {},
  );
  replica.close();
  const damaged = new DatabaseSync(file);
  damaged
    .prepare("update chat set body = ?, read_at = ? where id = ?")
    .run(
      gzipSync(JSON.stringify({ conversation_id: ids[1], mapping: {} })),
      "2026-12-24T00:00:00.000Z",
      ids[0],
    );
  damaged.close();
  assert.throws(
    () => openReplica(file, "account-a"),
    (error: Error) =>
      error.message.includes(ids[0]) &&
      error.message.includes("Unexpected conversation identity"),
  );
});

test("a temporary send left during its resume backoff makes no resume request", async () => {
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const requests: string[] = [];
  const post: Post = async (route) => {
    requests.push(route);
    const payload = replyEvents(temporaryChat, ["partial reply"]).slice(0, -1);
    return { status: 200, refusal: null, events: lines(payload, true) };
  };
  const states: string[] = [];
  const sends = startSends(
    replica,
    sync,
    pageOf([], true),
    post,
    (event) => {
      if (event.kind === "operation") states.push(event.state);
    },
    { poll: 10, pollLimit: 200, resume: 20 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  for (
    const deadline = Date.now() + 5000;
    !states.includes("uncertain") && Date.now() < deadline;
  )
    await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(
    states.includes("uncertain"),
    true,
    "the dropped temporary send entered its resume backoff",
  );
  sends.leave({ chat: null, operation: ids[3] });
  await sends.idle();
  assert.deepEqual(
    requests.filter((route) => route.endsWith("/resume")),
    [],
  );
  sync.stop();
  replica.close();
});

test("Save turns a temporary chat into an ordinary chat and a later temporary leave cannot delete it", async () => {
  const savedChat = "ffffffff-0000-4000-8000-000000000004";
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const post: Post = async (_path, _headers, sent) => {
    const parsed = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .loose()
      .parse(sent);
    chats.set(temporaryChat, {
      title: markerTitle,
      create: 100,
      update: 200,
      text: `Reply to ${marker}`,
      userId: parsed.messages[0]!.id,
      temporary: true,
    });
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(temporaryChat, [`Reply to ${marker}`]), false),
    };
  };
  const sends = startSends(replica, sync, pageOf([], true), post, () => {}, {
    poll: 10,
    pollLimit: 200,
    resume: 1,
  });
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: marker,
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  await sends.idle();
  const result = await mutate(replica, sync.call, sync.refresh, {
    kind: "save",
    id: temporaryChat,
  });
  assert.equal(result.state, "confirmed");
  assert.equal(result.chat, savedChat);
  assert.equal(replica.row(temporaryChat), null);
  assert.equal(replica.row(savedChat)?.temporary, 0);
  assert.equal(replica.search("7f3a", 50).at(0)?.id, savedChat);
  assert.equal(
    replica
      .summaries({ archived: false, pinned: null, project: undefined }, 0)
      .items.some((item) => item.id === savedChat),
    true,
  );
  assert.equal(replica.temporaryChoice(savedChat), null);
  assert.equal(sends.leave({ chat: temporaryChat, operation: null }), false);
  assert.equal(
    replica
      .chat(savedChat)
      ?.body?.messages.some((message) => message.text.includes(marker)),
    true,
  );
  sync.stop();
  replica.close();
});

test("an upload makes a file entry, stores the bytes at its upload address, and processes the file before it can be attached", async () => {
  const requests: string[] = [];
  const stored: { url: string; mime: string; bytes: string }[] = [];
  const answers: Record<string, Answer> = {
    "/backend-api/files": {
      status: 200,
      retryAfter: null,
      body: {
        status: "success",
        file_id: "file_00ab",
        upload_url: "https://store.example/files/00ab/raw?sig=x",
      },
    },
    "/backend-api/files/process_upload_stream": {
      status: 200,
      retryAfter: null,
      body: [
        { file_id: "file_00ab", event: "file.processing.started", extra: null },
        {
          file_id: "file_00ab",
          event: "file.indexing.started",
          extra: {
            metadata_object_id: "libfile_00ab",
            mime_type: "text/plain",
          },
        },
        {
          file_id: "file_00ab",
          event: "file.processing.completed",
          extra: null,
        },
      ],
    },
  };
  const backend: Backend = async (_trigger, method, route, _ids, sent) => {
    requests.push(
      `${method} ${route} ${z.object({ file_name: z.string(), use_case: z.string() }).parse(sent).file_name}`,
    );
    return answers[route]!;
  };
  const put: Put = async (url, mime, bytes) => {
    stored.push({ url, mime, bytes: Buffer.from(bytes).toString("utf8") });
    return 201;
  };
  const result = await uploadFile(
    backend,
    put,
    { name: "note.txt", mime: "text/plain", bytes: Buffer.from("hello") },
    {},
  );
  assert.deepEqual(result, {
    ok: true,
    attachment: {
      id: "file_00ab",
      libraryFileId: "libfile_00ab",
      name: "note.txt",
      mime: "text/plain",
      size: 5,
    },
  });
  assert.deepEqual(requests, [
    "POST /backend-api/files note.txt",
    "POST /backend-api/files/process_upload_stream note.txt",
  ]);
  assert.deepEqual(stored, [
    {
      url: "https://store.example/files/00ab/raw?sig=x",
      mime: "text/plain",
      bytes: "hello",
    },
  ]);

  answers["/backend-api/files"] = {
    status: 400,
    retryAfter: null,
    body: { status: "error", error_code: "over_user_quota" },
  };
  assert.deepEqual(
    await uploadFile(
      backend,
      put,
      { name: "note.txt", mime: "text/plain", bytes: Buffer.from("hello") },
      {},
    ),
    { ok: false, reason: "ChatGPT answered 400: over_user_quota" },
    "a refused file entry keeps the words of the server and stores no bytes",
  );
  assert.equal(stored.length, 1);
});

test("a refused send keeps the words of the server, and a dropped stream ends by reads of the chat with no second send", async () => {
  const chats = new Map<string, Chat>([
    [ids[0], { title: "Chat", create: 100, update: 200, text: "old" }],
  ]);
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  let posts = 0;
  const chosen: unknown[] = [];
  const refuse: Post = async (_path, _headers, sent) => {
    posts += 1;
    chosen.push(
      z
        .object({ model: z.string(), thinking_effort: z.string().optional() })
        .parse(sent),
    );
    return {
      status: 429,
      refusal: "Too many requests in 1 hour. Try again later.",
      events: null,
    };
  };
  const refusedSends = startSends(
    replica,
    sync,
    pageTemplate,
    refuse,
    () => {},
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  refusedSends.submit({
    kind: "next",
    operation: ids[2],
    conversationId: ids[0],
    parentId: "a",
    text: "More",
    power: "extraHigh",
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  await refusedSends.idle();
  assert.deepEqual(
    chosen,
    [{ model: "gpt-6-2-thinking", thinking_effort: "max" }],
    "the power Extra High names the thinking model and the effort max",
  );
  assert.deepEqual(
    [refusedSends.receipt(ids[2])!.state, refusedSends.receipt(ids[2])!.reason],
    ["refused", "Too many requests in 1 hour. Try again later."],
  );

  replica.saveSend({
    operation: ids[1],
    kind: "next",
    chat: ids[0],
    message: "u",
    parent: "a",
    text: "sent before the service ended",
    temporary: null,
  });
  replica.setSend(ids[1], "streaming", ids[0], null);
  const afterRestart = startSends(
    replica,
    sync,
    pageTemplate,
    refuse,
    () => {},
    { poll: 10, pollLimit: 2000, resume: 1 },
  );
  await afterRestart.idle();
  assert.equal(
    afterRestart.receipt(ids[1])!.state,
    "terminalConfirmed",
    "a send not at rest at the start ends by a read of the chat",
  );
  assert.equal(posts, 1, "the start sends nothing");

  const variants: z.infer<typeof variantBody>[] = [];
  const variantBody = z.object({
    action: z.string(),
    regeneration_source: z.string(),
    parent_message_id: z.string(),
    conversation_id: z.string(),
    messages: z.array(z.object({})),
    model: z.string(),
    thinking_effort: z.string().optional(),
    variant_purpose: z.string().optional(),
  });
  const again: Post = async (_path, _headers, sent) => {
    variants.push(variantBody.parse(sent));
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(ids[0], ["again"]), false),
    };
  };
  const regenerated = startSends(replica, sync, pageTemplate, again, () => {}, {
    poll: 10,
    pollLimit: 200,
    resume: 1,
  });
  regenerated.submit({
    kind: "regenerate",
    operation: "55555555-5555-4555-8555-555555555555",
    conversationId: ids[0],
    parentId: "u",
    replaces: "old reply",
    power: "pro",
  });
  await regenerated.idle();
  assert.deepEqual(
    variants,
    [
      {
        action: "variant",
        regeneration_source: "try_again",
        parent_message_id: "u",
        conversation_id: ids[0],
        messages: [],
        model: "gpt-6-pro",
        variant_purpose: "comparison_implicit",
      },
    ],
    "a regenerate with the power Pro names the Pro model and no effort",
  );
  assert.equal(
    regenerated.receipt("55555555-5555-4555-8555-555555555555")!.state,
    "terminalConfirmed",
  );
  variants.length = 0;
  regenerated.submit({
    kind: "retry",
    operation: "66666666-6666-4666-8666-666666666666",
    conversationId: ids[0],
    parentId: "u",
    power: null,
  });
  await regenerated.idle();
  assert.deepEqual(
    variants,
    [
      {
        action: "variant",
        regeneration_source: "error_retry",
        parent_message_id: "u",
        conversation_id: ids[0],
        messages: [],
        model: "page-model",
      },
    ],
    "a Retry sends the variant of the failed message with the source error_retry, as the page does",
  );
  assert.equal(
    regenerated.receipt("66666666-6666-4666-8666-666666666666")!.state,
    "terminalConfirmed",
  );
  assert.equal(
    regenerated.receipt("55555555-5555-4555-8555-555555555555")!.state,
    "terminalConfirmed",
  );

  const resumes: object[] = [];
  const drop: Post = async (route, _headers, sent) => {
    if (route.endsWith("/resume")) {
      resumes.push(sent);
      return {
        status: 404,
        refusal: "tokenless_resume_unavailable",
        events: null,
      };
    }
    posts += 1;
    const message = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .parse(sent).messages[0]!.id;
    setTimeout(
      () =>
        chats.set(ids[0], {
          title: "Chat",
          create: 100,
          update: 300,
          text: "whole reply",
          userId: message,
        }),
      30,
    );
    return {
      status: 200,
      refusal: null,
      events: lines(replyEvents(ids[0], ["whole"]).slice(0, 3), true),
    };
  };
  const states: string[] = [];
  const sends = startSends(
    replica,
    sync,
    pageTemplate,
    drop,
    (event) => {
      if (event.kind === "operation") states.push(event.state);
    },
    { poll: 10, pollLimit: 2000, resume: 1 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: ids[0],
    parentId: "a",
    text: "More",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  await sends.idle();
  assert.deepEqual(
    [...new Set(states)],
    ["dispatching", "accepted", "streaming", "uncertain", "terminalConfirmed"],
  );
  assert.equal(
    posts,
    2,
    "one request for each send; the recovery sends nothing",
  );
  assert.deepEqual(
    resumes,
    [{ conversation_id: ids[0], offset: 4 }],
    "one resume with the count of events received, the encoding event included; its 404 starts polling",
  );
  sync.stop();
  replica.close();
});

test("a dropped stream continues through the resume from its offset, with no second send", async () => {
  const chats = new Map<string, Chat>([
    [ids[0], { title: "Chat", create: 100, update: 200, text: "old" }],
  ]);
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const events = replyEvents(ids[0], ["Hello", " there", " again"]);
  const requests: string[] = [];
  let tries = 0;
  const post: Post = async (route, headers, sent) => {
    requests.push(route);
    if (route.endsWith("/resume")) {
      assert.equal(
        headers["x-conduit-token"],
        "resume token",
        "the resume carries the token of the stream, as the page does",
      );
      tries += 1;
      if (tries < 3) return { status: 502, refusal: null, events: null };
      const { offset } = z
        .object({ conversation_id: z.string(), offset: z.number() })
        .parse(sent);
      return {
        status: 200,
        refusal: null,
        events: lines(events.slice(offset - 1), false),
      };
    }
    const message = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .parse(sent).messages[0]!.id;
    chats.set(ids[0], {
      title: "Chat",
      create: 100,
      update: 300,
      text: "Hello there again",
      userId: message,
    });
    return {
      status: 200,
      refusal: null,
      events: lines(events.slice(0, 4), true),
    };
  };
  const shown: string[] = [];
  const sends = startSends(
    replica,
    sync,
    pageTemplate,
    post,
    (event) => {
      if (event.kind === "operation")
        shown.push(`${event.state}:${event.text}`);
    },
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: ids[0],
    parentId: "a",
    text: "More",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  await sends.idle();
  assert.deepEqual(
    requests,
    [
      "/backend-api/f/conversation",
      ...Array(3).fill("/backend-api/f/conversation/resume"),
    ],
    "two failed tries, then the resume that answers",
  );
  assert.equal(sends.receipt(ids[3])!.state, "terminalConfirmed");
  assert.deepEqual(
    [...new Set(shown)].filter(
      (entry) => entry.startsWith("uncertain") || entry.endsWith("again"),
    ),
    [
      "uncertain:Hello there",
      "streaming:Hello there again",
      "terminalConfirmed:Hello there again",
    ],
  );
  sync.stop();
  replica.close();
});

test("the recorded temporary reply is unavailable until the terminal event and belongs to ID-16", () => {
  const { stored, payloads } = z.object({
    stored: z.string(),
    payloads: z.array(z.object({ data: z.string() })),
  }).parse(JSON.parse(readFileSync("scripts/fixtures/chatgpt-conversation-stream-coend.json", "utf8")));
  const reader = createTemporaryReplyReader(Date.now);
  for (const { data } of payloads) {
    reader.feed(Buffer.from(`data: ${data}\n\n`));
    const reply = reader.state();
    if (!reply.temporaryComplete) {
      assert.equal(reply.finalMessage, null);
      assert.equal(reply.finalText, "");
    }
  }
  const reply = reader.state();
  assert.equal(reply.finalMessage, "ID-16");
  assert.equal(reply.finalText, stored);
});

test("an owner stop of a temporary turn sends the body of the page, and the interrupted end of the stream is recorded", async () => {
  const { backend } = account(new Map<string, Chat>());
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  const [token, add, text, , complete] = replyEvents(temporaryChat, ["One, two"]);
  const interrupted = {
    v: [
      { p: "/message/status", o: "replace", v: "finished_successfully" },
      { p: "/message/end_turn", o: "replace", v: true },
      {
        p: "/message/metadata",
        o: "append",
        v: {
          is_complete: true,
          can_save: true,
          finish_details: { type: "interrupted", reason: "client_stopped" },
        },
      },
    ],
  };
  const stops: object[] = [];
  const answers: { stopped: boolean; reason: string | null }[] = [];
  async function* stoppedLines() {
    for (const payload of [token, add, text]) yield JSON.stringify(payload);
    answers.push(await sends.stop(ids[3]));
    for (const payload of [interrupted, complete]) yield JSON.stringify(payload);
    yield "[DONE]";
  }
  const post: Post = async (route, _headers, sent) => {
    if (route === "/backend-api/stop_conversation") {
      stops.push(sent);
      return { status: 200, refusal: null, events: null };
    }
    return { status: 200, refusal: null, events: stoppedLines() };
  };
  const ends: Pick<SendEvent, "earlyEnd" | "finalAnswer">[] = [];
  const sends = startSends(
    replica,
    sync,
    pageOf([], true),
    post,
    (event) => {
      if (event.kind === "operation" && event.state === "terminalConfirmed")
        ends.push({ earlyEnd: event.earlyEnd, finalAnswer: event.finalAnswer });
    },
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: "Count to one hundred.",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: "personalized",
  });
  await sends.idle();
  assert.deepEqual(
    { answers, stops, ends },
    {
      answers: [{ stopped: true, reason: null }],
      stops: [{ conversation_id: temporaryChat, exclude_async_types: [] }],
      ends: [{ earlyEnd: { id: "a", code: "interrupted" }, finalAnswer: null }],
    },
  );
  sync.stop();
  replica.close();
});

test("the reply text of a send of a recorded ChatGPT stream grows as prefixes of the shown stored reply, and equals it at the end", async () => {
  const recorded = z
    .object({
      stored: z.string(),
      payloads: z.array(z.object({ data: z.string() })),
    })
    .parse(
      JSON.parse(
        readFileSync(
          "scripts/fixtures/chatgpt-conversation-stream-coend.json",
          "utf8",
        ),
      ),
    );
  const chats = new Map<string, Chat>();
  const { backend } = account(chats);
  const replica = openReplica(replicaFile(), "account-a");
  const sync = startSync(replica, backend, () => {}, pauses);
  await sync.idle();
  async function* recordedLines() {
    for (const { data } of recorded.payloads)
      yield data.replaceAll('"ID-1"', JSON.stringify(ids[0]));
  }
  const post: Post = async (_route, _headers, sent) => {
    const message = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .parse(sent).messages[0]!.id;
    chats.set(ids[0], {
      title: "Chat",
      create: 100,
      update: 300,
      text: recorded.stored,
      userId: message,
    });
    return { status: 200, refusal: null, events: recordedLines() };
  };
  const texts: string[] = [];
  const sends = startSends(
    replica,
    sync,
    pageTemplate,
    post,
    (event) => {
      if (event.kind === "operation" && event.state === "streaming")
        texts.push(event.text);
    },
    { poll: 10, pollLimit: 200, resume: 1 },
  );
  sends.submit({
    kind: "next",
    operation: ids[3],
    conversationId: null,
    parentId: null,
    text: "What is a coend?",
    power: null,
    branchFrom: null,
    attachments: [],
    temporary: null,
  });
  await sends.idle();
  assert.equal(sends.receipt(ids[3])!.state, "terminalConfirmed");
  for (const [index, text] of texts.entries())
    assert(
      recorded.stored.startsWith(text) &&
        text.startsWith(texts[index - 1] ?? ""),
      `Streaming event ${index} shows a text that is not a prefix of the stored reply or drops text that event ${index - 1} showed: ${JSON.stringify(text.slice(0, 160))}`,
    );
  assert.equal(texts.at(-1), recorded.stored);
  sync.stop();
  replica.close();
});

test("a later cheap read confirms an accepted mutation after a restart", async () => {
  const file = replicaFile();
  const chats = new Map<string, Chat>([
    [ids[0], { title: "Before", create: 100, update: 200, text: "answer" }],
  ]);
  const live = account(chats);
  let stale = true;
  const backend: Backend = async (...args) => {
    const answer = await live.backend(...args);
    return stale &&
      args[1] === "POST" &&
      args[2] === "/backend-api/conversations/batch"
      ? { ...answer, body: [] }
      : answer;
  };
  for (const action of [
    { kind: "rename" as const, title: "After", archived: false },
    { kind: "archive" as const, archived: true },
    { kind: "unarchive" as const, archived: false },
  ]) {
    stale = true;
    let replica = openReplica(file, "account-a");
    let sync = startSync(replica, backend, () => {}, pauses);
    await sync.idle();
    const result = await mutate(replica, backend, sync.refresh, {
      id: ids[0],
      ...action,
    });
    assert.equal(result.state, "accepted");
    sync.stop();
    replica.close();

    stale = false;
    replica = openReplica(file, "account-a");
    sync = startSync(replica, backend, () => {}, pauses);
    await sync.idle();
    const confirmed = replica.readLog("chat", ids[0], 0).some((entry) => {
      const facts = entry.facts as Record<string, unknown>;
      return (
        facts.machine === "Mutation" &&
        facts.from === "accepted" &&
        facts.to === "confirmed" &&
        entry.operation === result.operation
      );
    });
    assert.equal(
      confirmed,
      true,
      `${action.kind} never leaves accepted after a later batch read and restart`,
    );
    assert.equal(replica.row(ids[0])!.title, "After");
    assert.equal(replica.row(ids[0])!.archived === 1, action.archived);
    sync.stop();
    replica.close();
  }
});

test("a component program gives its shown text as tags with the data of their results", () => {
  const replica = openReplica(":memory:", "account-a");
  const stored = body(ids[0], {
    title: "Components",
    create: 1,
    update: 2,
    text: componentText,
    variant: textPart,
  });
  replica.storeBody(
    {
      ...stored,
      mapping: {
        ...stored.mapping,
        a: {
          ...stored.mapping.a,
          message: {
            ...stored.mapping.a.message,
            metadata: { model_dil_v2: componentProgram },
          },
        },
      },
    },
    "test fixture",
    {},
  );
  const messages = replica.chat(ids[0])!.body!.messages;
  const reply = messages.find((message) => message.id === "a")!;
  const link =
    '<Link url="https://example.invalid/linked?a=1&b=2" title="Fixture linked page" state={{"title":"Fixture linked page","url":"https://example.invalid/linked?a=1&b=2","domain":"example.invalid"}}>Fixture linked page</Link>';
  assert.deepEqual(reply.text.trimEnd().split("\n\n"), [
    "Fixture component reply begins.",
    [
      "<card gap={2}>",
      "<grid columns={2}>",
      "<grid-item>",
      "<caption>Fixture caption</caption>",
    ].join("\n"),
    '<title size="2xl">Fixture value \\(\\chi=24\\)</title>\n</grid-item>',
    '<grid-item>\n<text color="secondary">Fixture remark: a\\*b\\*c and \\<card> is a word.</text>',
    "\\[\n\\int_0^1 x\\,dx=\\tfrac12\n\\]\n</grid-item>\n</grid>\n</card>",
    '<row align="center" gap={2}>\n<icon name="check-circle-2" color="success"/>',
    '<badge color="success">Fixture passed</badge>',
    "<spacer/>",
    '<text weight="medium">Fixture row end</text>\n</row>',
    '<box align="center">\n<svg viewBox="0 0 100 80" width="100%"><path d="M10 20 L90 20" stroke="currentColor" strokeWidth="1.5"></path><path d="M10 40 L90 40" stroke="currentColor" strokeWidth="1.5"></path><path d="M10 60 L90 60" stroke="currentColor" strokeWidth="1.5"></path></svg>\n</box>',
    link,
    chartTag,
    `<AsyncImage query="fixture query" aspectRatio="16/9" state={{"frame_aspect_ratio":"2/1","frame_max_width":"320px","images":[{"content_url":"${imageUrl}","title":"Fixture \\u003cimage\\u003e"}]}}/>`,
    "Fixture claim. \ue200cite\ue2021\ue2022\ue201",
    '<button variant="secondary" onClick={"h1"}>Show fixture details</button>',
  ]);
  assert.deepEqual(
    reply.sources.map(({ url, site, date }) => ({ url, site, date })),
    [
      {
        url: "https://example.invalid/first",
        site: "Fixture Journal",
        date: "Sep 9, 2001",
      },
      {
        url: "https://example.invalid/second",
        site: "Fixture Archive",
        date: null,
      },
    ],
  );
  assert.equal(
    messages.find((message) => message.id === "b")!.text,
    textPart,
  );
  assert.equal(replica.search("Fixture linked", 10).length, 1);
  assert.deepEqual(replica.search("secondary", 10), []);
  assert.match(
    renderMarkdown(replica.rawBody(ids[0])),
    /\[Fixture linked page\]\(https:\/\/example\.invalid\/linked\?a=1&b=2\)/,
  );
  replica.close();
});
