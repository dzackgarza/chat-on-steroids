import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import MiniSearch from "minisearch";
import { z } from "zod";
import { searchText } from "../scheduled/citations.js";
import { browserChatBodyFrom } from "../scheduled/records.js";
import { chatStats } from "./stats.js";
import type { RequestIds } from "./transport.js";

export type ChatState =
  | "absent"
  | "partial"
  | "verified"
  | "stale"
  | "inaccessible"
  | "confirmedRemoved";
export type LogIds = RequestIds;
const sendRow = z.object({
  operation: z.string(),
  kind: z.enum(["next", "regenerate", "retry"]),
  chat: z.string().nullable(),
  message: z.string(),
  parent: z.string().nullable(),
  text: z.string(),
  state: z.enum([
    "prepared",
    "notSent",
    "dispatching",
    "refused",
    "accepted",
    "streaming",
    "uncertain",
    "recoveryEnded",
    "unknownAnswer",
    "terminalConfirmed",
  ]),
  reason: z.string().nullable(),
  at: z.string(),
  temporary: z.enum(["personalized", "unpersonalized"]).nullable(),
});
export type Choice = "personalized" | "unpersonalized";
type SendState = z.infer<typeof sendRow>["state"];
export type LogKind = "request" | "transition" | "list read" | "reconciliation";

const listItem = z.object({
  id: z.uuid(),
  title: z.string().nullish(),
  create_time: z.union([z.number(), z.string()]),
  update_time: z.union([z.number(), z.string()]),
  is_archived: z.boolean().nullish(),
  is_starred: z.boolean().nullish(),
  gizmo_id: z.string().nullish(),
  is_temporary_chat: z.boolean().nullish(),
});
const detail = z.object({
  conversation_id: z.uuid(),
  title: z.string().nullish(),
  create_time: z.number(),
  update_time: z.number(),
  is_archived: z.boolean().nullish(),
  is_starred: z.boolean().nullish(),
  gizmo_id: z.string().nullish(),
  is_temporary_chat: z.boolean().nullish(),
});
const manifest = z.object({
  entries: z.record(
    z.string(),
    z.object({
      conversation_id: z.uuid(),
      index_hash: z.string(),
      json_path: z.string(),
    }),
  ),
});
const row = z.object({
  id: z.string(),
  title: z.string(),
  create_time: z.number(),
  update_time: z.number(),
  list_time: z.number().nullable(),
  project_id: z.string().nullable(),
  archived: z.number(),
  pinned: z.number(),
  index_hash: z.string(),
  list_hash: z.string().nullable(),
  state: z.enum([
    "absent",
    "partial",
    "verified",
    "stale",
    "inaccessible",
    "confirmedRemoved",
  ]),
  read_at: z.string().nullable(),
  held: z.number(),
  temporary: z.number(),
});
const statistics = z.object({
  turns: z.number(),
  tokens: z.number(),
  lastMessage: z.number().nullable(),
});
export const localPinSchema = z.object({
  kind: z.enum(["chat", "project"]),
  id: z.string().min(1).max(100),
  at: z.number().int().nonnegative(),
});
export type LocalPin = z.infer<typeof localPinSchema>;
const logRow = z.object({
  seq: z.number(),
  at: z.string(),
  kind: z.string(),
  chat: z.string().nullable(),
  operation: z.string().nullable(),
  sync: z.string().nullable(),
  facts: z.string(),
});
const projectFolder = /^projects\/(.+)--(g-p-[A-Za-z0-9]+)\//;
const pageSize = 100;

export type ListItem = ReturnType<typeof listItemFrom>;
export type LocalProjectAction =
  | { kind: "project.new"; name: string; parent: string | null }
  | { kind: "project.rename"; id: string; name: string }
  | {
      kind: "project.move";
      id: string;
      parent: string | null;
      position: number;
    }
  | { kind: "project.delete"; id: string }
  | {
      kind: "chat.place";
      chats: string[];
      project: string | null;
      position: number | null;
    };
export class LocalOrganizationError extends Error {}
export type Replica = ReturnType<typeof openReplica>;

export function timestamp(value: number | string): number {
  if (typeof value === "number") return value;
  const parts =
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(
      value,
    );
  if (!parts) throw new Error(`Unexpected conversation time: ${value}`);
  return (
    (Date.parse(parts[1]! + parts[3]!) * 1000 +
      Number((parts[2] ?? "").padEnd(6, "0"))) /
    1e6
  );
}

const float = (value: number) =>
  Number.isInteger(value) ? `${value}.0` : String(value);

export function indexHash(
  id: string,
  title: string,
  createTime: number,
  updateTime: number,
) {
  return createHash("sha256")
    .update(
      `{"create_time":${float(createTime)},"id":${JSON.stringify(id)},"title":${JSON.stringify(title)},"update_time":${float(updateTime)}}`,
    )
    .digest("hex");
}

export function listItemFrom(value: unknown) {
  const item = listItem.parse(value);
  const title = item.title ?? "";
  const createTime = timestamp(item.create_time);
  const updateTime = timestamp(item.update_time);
  return {
    id: item.id,
    title,
    createTime,
    updateTime,
    hash: indexHash(item.id, title, createTime, updateTime),
    archived: item.is_archived ?? null,
    pinned: item.is_starred ?? null,
    gizmoId: item.gizmo_id ?? null,
    temporary: item.is_temporary_chat === true,
  };
}

const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

type ShownChat = ReturnType<typeof browserChatBodyFrom>;

export function currentBranch(body: ShownChat) {
  const byId = new Map(body.messages.map((message) => [message.id, message]));
  const branch: ShownChat["messages"] = [];
  let message = body.currentId ? byId.get(body.currentId) : undefined;
  while (message) {
    branch.push(message);
    message = message.parentId ? byId.get(message.parentId) : undefined;
  }
  return branch.reverse();
}

export function firstMessageWith(
  body: ShownChat,
  phrase: string,
) {
  const wanted = words(phrase);
  if (wanted.length === 0) return null;
  const holds = (text: string) => {
    const have = words(text);
    return have.some((_, start) =>
      wanted.every((word, offset) => have[start + offset] === word),
    );
  };
  return (
    [...currentBranch(body), ...body.messages].find((message) =>
      holds(searchText(message)),
    )?.id ?? null
  );
}

export function openReplica(file: string, account: string, purpose: "service" | "import" = "service") {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") chmodSync(file, 0o600);
  db.exec(
    "pragma journal_mode = wal; pragma busy_timeout = 5000; pragma secure_delete = on",
  );
  const version = z
    .object({ user_version: z.number() })
    .parse(db.prepare("pragma user_version").get()).user_version;
  if (version > 6)
    throw new Error(
      `${file} has schema version ${version}. This service reads version 6.`,
    );
  if (version === 0)
    db.exec(`
    begin;
    create table chat(
      id text primary key, title text not null, create_time real not null, update_time real not null, list_time real,
      project_id text, archived integer not null, pinned integer not null, index_hash text not null, list_hash text,
      state text not null, body blob, read_at text);
    create table project(id text primary key, name text not null);
    create virtual table chat_text using fts5(id unindexed, title, text);
    create table log(seq integer primary key autoincrement, at text not null, kind text not null, chat text, operation text, sync text, facts text not null);
    create index log_chat on log(chat, seq);
    create index log_sync on log(sync, seq);
    create index log_operation on log(operation, seq);
    create table meta(key text primary key, value text not null);
    pragma user_version = 1;
    commit;`);
  if (version < 2)
    db.exec(`
    begin;
    create table draft(chat text primary key, text text not null, at text not null);
    pragma user_version = 2;
    commit;`);
  if (version < 3)
    db.exec(`
    begin;
    create table send(operation text primary key, chat text, message text not null, parent text, text text not null, state text not null,
      reason text, at text not null);
    pragma user_version = 3;
    commit;`);
  if (version < 4)
    db.exec(`
    begin;
    alter table send add column kind text not null default 'next';
    pragma user_version = 4;
    commit;`);
  if (version < 5)
    db.exec(`
    begin;
    alter table chat add column temporary integer not null default 0;
    alter table send add column temporary text;
    pragma user_version = 5;
    commit;`);
  if (version < 6)
    db.exec(`
    begin;
    create table local_project(id text primary key, name text not null, parent_id text, position integer not null, observed_id text unique);
    create index local_project_sibling on local_project(parent_id, position);
    create table local_place(chat text primary key, project text not null, position integer not null);
    create index local_place_project on local_place(project, position);
    pragma user_version = 6;
    commit;`);
  const metaGet = db.prepare("select value from meta where key = ?");
  const metaSet = db.prepare(
    "insert into meta(key, value) values(?, ?) on conflict(key) do update set value = excluded.value",
  );
  const meta = (key: string) =>
    z.object({ value: z.string() }).optional().parse(metaGet.get(key))?.value ??
    null;
  const owner = meta("account");
  if (owner === null) metaSet.run("account", account);
  else if (owner !== account)
    throw new Error(`${file} holds the replica of another account.`);
  if (purpose === "service") db.exec(`
    begin;
    delete from draft where chat in (select id from chat where temporary = 1);
    delete from send where temporary is not null or chat in (select id from chat where temporary = 1);
    delete from chat where temporary = 1;
    commit;
    pragma wal_checkpoint(truncate);`);
  db.exec(`create table if not exists chat_stats(
    chat text primary key, read_at text not null,
    turns integer not null, tokens integer not null, last_message_time real)`);

  const columns =
    "id, title, create_time, update_time, list_time, project_id, archived, pinned, index_hash, list_hash, state, read_at, body is not null as held, temporary";
  const one = db.prepare(`select ${columns} from chat where id = ?`);
  const bodyOf = db.prepare("select body from chat where id = ?");
  const rawBody = (id: string): unknown => {
    const stored =
      z
        .object({ body: z.instanceof(Uint8Array).nullable() })
        .optional()
        .parse(bodyOf.get(id))?.body ?? null;
    return stored === null
      ? null
      : JSON.parse(gunzipSync(stored).toString("utf8"));
  };
  const insertLog = db.prepare(
    "insert into log(at, kind, chat, operation, sync, facts) values(?, ?, ?, ?, ?, ?)",
  );
  const setState = db.prepare("update chat set state = ? where id = ?");
  const textDelete = db.prepare("delete from chat_text where id = ?");
  const textInsert = db.prepare(
    "insert into chat_text(id, title, text) values(?, ?, ?)",
  );
  const upsertBody = db.prepare(`
    insert into chat(id, title, create_time, update_time, project_id, archived, pinned, index_hash, state, body, read_at, temporary)
    values(:id, :title, :create_time, :update_time, :project_id, :archived, :pinned, :index_hash, :state, :body, :read_at, :temporary)
    on conflict(id) do update set title = excluded.title, create_time = excluded.create_time, update_time = excluded.update_time, temporary = excluded.temporary,
      archived = excluded.archived, pinned = excluded.pinned, index_hash = excluded.index_hash, state = excluded.state,
      body = excluded.body, read_at = excluded.read_at, project_id = coalesce(excluded.project_id, chat.project_id)`);
  const order = "order by coalesce(list_time, update_time) desc";
  const forgetChat = db.prepare("delete from chat where id = ?");
  let index: MiniSearch | undefined;
  const indexed = new Map<string, string[]>();

  function indexMessages(id: string, messages: ShownChat["messages"]) {
    if (!index) return;
    for (const key of indexed.get(id) ?? []) index.discard(key);
    const keys: string[] = [];
    for (const message of messages) {
      const text = searchText(message);
      if (!text.trim()) continue;
      const key = id + "/" + message.id;
      index.add({
        id: key,
        chat: id,
        messageId: message.id,
        text,
        [message.role]: text,
      });
      keys.push(key);
    }
    if (keys.length) indexed.set(id, keys);
    else indexed.delete(id);
  }
  const statsOf = db.prepare(
    "select turns, tokens, last_message_time as lastMessage from chat_stats where chat = ? and read_at = ?",
  );
  const statsSave = db.prepare(
    "insert or replace into chat_stats(chat, read_at, turns, tokens, last_message_time) select id, read_at, ?, ?, ? from chat where id = ? and read_at = ?",
  );
  const statsDelete = db.prepare("delete from chat_stats where chat = ?");
  const statsMissing = db.prepare(
    "select id, read_at from chat where body is not null and temporary = 0 and not exists (select 1 from chat_stats where chat = chat.id and chat_stats.read_at = chat.read_at)",
  );
  const statsLeft = db.prepare(
    "select chat from chat_stats where chat not in (select id from chat where body is not null and temporary = 0)",
  );
  const saveStats = (id: string, readAt: string, raw: unknown) => {
    try {
      const { turns, tokens, lastMessage } = chatStats(raw, id);
      statsSave.run(turns, tokens, lastMessage, id, readAt);
    } catch (error) {
      throw new Error(
        `The count of chat ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
  const updateStats = () => {
    for (const { chat } of z
      .array(z.object({ chat: z.string() }))
      .parse(statsLeft.all()))
      statsDelete.run(chat);
    for (const { id, read_at } of z
      .array(z.object({ id: z.string(), read_at: z.string() }))
      .parse(statsMissing.all())) {
      const raw = rawBody(id);
      if (raw !== null) saveStats(id, read_at, raw);
    }
  };
  const forgetSends = db.prepare("delete from send where chat = ?");
  const forgetDraft = db.prepare("delete from draft where chat = ?");

  const chatRow = (id: string) => row.optional().parse(one.get(id)) ?? null;
  const localPins = () =>
    z.array(localPinSchema).parse(JSON.parse(meta("view") ?? "{}").pins ?? []);
  const summary = (value: unknown, pins: LocalPin[] = localPins()) => {
    const chat = row.parse(value);
    const location = place(chat.id);
    const pin = pins.find(
      (candidate) => candidate.kind === "chat" && candidate.id === chat.id,
    );
    return {
      id: chat.id,
      title: chat.title,
      updatedAt: new Date(
        (chat.list_time ?? chat.update_time) * 1000,
      ).toISOString(),
      createdAt: new Date(chat.create_time * 1000).toISOString(),
      projectId: location?.project ?? null,
      position: location?.position ?? null,
      observedProjectId: chat.project_id,
      archived: chat.archived === 1,
      pinned: pin !== undefined,
      pinAt: pin?.at ?? null,
      serverPinned: chat.pinned === 1,
      state: chat.state,
      readAt: chat.read_at,
      ...(statistics
        .optional()
        .parse(statsOf.get(chat.id, chat.read_at)) ?? {
        turns: null,
        tokens: null,
        lastMessage: null,
      }),
    };
  };

  function log(
    kind: LogKind,
    ids: LogIds,
    facts: Record<string, string | number | boolean | null>,
  ) {
    insertLog.run(
      new Date().toISOString(),
      kind,
      ids.chat ?? null,
      ids.operation ?? null,
      ids.sync ?? null,
      JSON.stringify(facts),
    );
  }

  function transition(
    id: string,
    to: ChatState,
    evidence: string,
    ids: LogIds = {},
  ) {
    const from = chatRow(id)?.state ?? "absent";
    setState.run(to, id);
    log(
      "transition",
      { ...ids, chat: id },
      { machine: "CachedRecord", from, to, evidence },
    );
  }

  function storeBody(
    raw: unknown,
    readAt: string,
    given: { indexHash?: string; projectId?: string } = {},
  ) {
    const body = detail.parse(raw);
    const title = body.title ?? "";
    const shown = browserChatBodyFrom(raw, body.conversation_id);
    const before = chatRow(body.conversation_id);
    const projectId =
      given.projectId ??
      (body.gizmo_id?.startsWith("g-p-") ? body.gizmo_id : null);
    upsertBody.run({
      id: body.conversation_id,
      title,
      create_time: body.create_time,
      update_time: body.update_time,
      project_id: projectId,
      archived: body.is_archived === true ? 1 : 0,
      pinned: body.is_starred === true ? 1 : 0,
      index_hash:
        given.indexHash ??
        before?.list_hash ??
        indexHash(
          body.conversation_id,
          title,
          body.create_time,
          body.update_time,
        ),
      body: gzipSync(JSON.stringify(raw)),
      read_at: readAt,
      state: shown.messages.some((message) => message.afterGap)
        ? "partial"
        : "verified",
      temporary: body.is_temporary_chat === true ? 1 : 0,
    });
    textDelete.run(body.conversation_id);
    indexMessages(body.conversation_id, shown.temporary ? [] : shown.messages);
    if (body.is_temporary_chat !== true)
      textInsert.run(
        body.conversation_id,
        title,
        shown.messages.map(searchText).join("\n"),
      );
    if (body.is_temporary_chat !== true)
      saveStats(body.conversation_id, readAt, raw);
    if (!before && body.is_temporary_chat !== true) placeNew(body.conversation_id, projectId);
    return before;
  }

  const localProjectRow = z.object({
    id: z.string(),
    name: z.string(),
    parent_id: z.string().nullable(),
    position: z.number(),
    observed_id: z.string().nullable(),
  });
  const projectStatsRow = z.object({
    project: z.string(),
    chats: z.number(),
    read: z.number(),
    partial: z.number(),
    turns: z.number(),
    tokens: z.number(),
    first_chat: z.number().nullable(),
    last_message: z.number().nullable(),
  });
  const localProject = (id: string) =>
    localProjectRow
      .optional()
      .parse(db.prepare("select * from local_project where id = ?").get(id)) ??
    null;
  const requireProject = (id: string) => {
    const project = localProject(id);
    if (!project)
      throw new LocalOrganizationError("The local tree has no such project.");
    return project;
  };
  const nextPosition = (parent: string | null) =>
    z
      .object({ n: z.number() })
      .parse(
        db
          .prepare(
            `select coalesce(max(position) + 1, 0) as n from local_project where ${parent === null ? "parent_id is null" : "parent_id = ?"}`,
          )
          .get(...(parent === null ? [] : [parent])),
      ).n;
  const placeNew = (chat: string, observed: string | null) => {
    if (observed === null) return;
    const project = z
      .object({ id: z.string() })
      .optional()
      .parse(
        db
          .prepare("select id from local_project where observed_id = ?")
          .get(observed),
      );
    if (!project) return;
    db.prepare(
      "insert or ignore into local_place(chat, project, position) select ?, ?, coalesce(max(position) + 1, 0) from local_place where project = ?",
    ).run(chat, project.id, project.id);
  };
  const normalizeProjects = (
    parent: string | null,
    excluded: string | null = null,
  ) => {
    const siblings = z
      .array(z.object({ id: z.string() }))
      .parse(
        db
          .prepare(
            `select id from local_project where ${parent === null ? "parent_id is null" : "parent_id = ?"}${excluded === null ? "" : " and id != ?"} order by position, name, id`,
          )
          .all(
            ...(parent === null ? [] : [parent]),
            ...(excluded === null ? [] : [excluded]),
          ),
      );
    for (const [position, sibling] of siblings.entries())
      db.prepare("update local_project set position = ? where id = ?").run(
        position,
        sibling.id,
      );
  };
  const normalizePlaces = (project: string, excluded: string[] = []) => {
    const marks = excluded.map(() => "?").join(",");
    const chats = z
      .array(z.object({ chat: z.string() }))
      .parse(
        db
          .prepare(
            `select chat from local_place where project = ?${excluded.length === 0 ? "" : ` and chat not in (${marks})`} order by position, chat`,
          )
          .all(project, ...excluded),
      );
    for (const [position, chat] of chats.entries())
      db.prepare("update local_place set position = ? where chat = ?").run(
        position,
        chat.chat,
      );
  };
  const linkProjects = () => {
    const observed = z
      .array(z.object({ id: z.string(), name: z.string() }))
      .parse(
        db
          .prepare(
            "select id, name from project where id not in (select id from local_project) and not exists (select 1 from meta where key = 'project_deleted:' || project.id) order by name, id",
          )
          .all(),
      );
    for (const project of observed)
      db.prepare(
        "insert into local_project(id, name, parent_id, position, observed_id) values(?, ?, null, ?, ?)",
      ).run(project.id, project.name, nextPosition(null), project.id);
  };
  function ensureLocalProjects() {
    const seeded = meta("projects_seeded") === "1";
    db.exec("begin immediate");
    try {
      linkProjects();
      if (!seeded) {
        const chats = z
          .array(z.object({ id: z.string(), project_id: z.string() }))
          .parse(
            db
              .prepare(
                "select id, project_id from chat where project_id is not null order by project_id, coalesce(list_time, update_time) desc, id",
              )
              .all(),
          );
        let position = 0;
        for (const chat of chats) {
          if (!localProject(chat.project_id)) continue;
          db.prepare(
            "insert or ignore into local_place(chat, project, position) values(?, ?, ?)",
          ).run(chat.id, chat.project_id, position++);
        }
        metaSet.run("projects_seeded", "1");
      }
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  }
  const place = (id: string) =>
    z
      .object({ project: z.string(), position: z.number() })
      .optional()
      .parse(db.prepare("select * from local_place where chat = ?").get(id)) ??
    null;
  const localProjectStats = db.prepare(`
    with recursive below(root, project) as (
      select id, id from local_project
      union all
      select below.root, local_project.id from below join local_project on local_project.parent_id = below.project
    )
    select below.root as project, count(chat.id) as chats, count(chat_stats.chat) as read,
      count(case when chat.state = 'partial' then chat_stats.chat end) as partial,
      coalesce(sum(chat_stats.turns), 0) as turns, coalesce(sum(chat_stats.tokens), 0) as tokens,
      min(chat.create_time) as first_chat, max(chat_stats.last_message_time) as last_message
    from below
    left join local_place on local_place.project = below.project
    left join chat on chat.id = local_place.chat and chat.state != 'confirmedRemoved' and chat.temporary = 0
    left join chat_stats on chat_stats.chat = chat.id and chat_stats.read_at = chat.read_at
    group by below.root`);
  function localProjects() {
    ensureLocalProjects();
    updateStats();
    const pins = localPins();
    const stats = new Map(
      z
        .array(projectStatsRow)
        .parse(localProjectStats.all())
        .map(({ project, first_chat, last_message, ...counts }) => [
          project,
          {
            ...counts,
            firstChat:
              first_chat === null
                ? null
                : new Date(first_chat * 1000).toISOString(),
            lastMessage: last_message,
          },
        ]),
    );
    return z
      .array(localProjectRow)
      .parse(
        db
          .prepare(
            "select * from local_project order by parent_id, position, name, id",
          )
          .all(),
      )
      .map((project) => ({
        id: project.id,
        name: project.name,
        parent: project.parent_id,
        position: project.position,
        observedId: project.observed_id,
        count: z
          .object({ n: z.number() })
          .parse(
            db
              .prepare(
                "select count(*) as n from local_place where project = ?",
              )
              .get(project.id),
          ).n,
        pinned: pins.some(
          (pin) => pin.kind === "project" && pin.id === project.id,
        ),
        stats: stats.get(project.id)!,
      }));
  }
  function organize(action: LocalProjectAction) {
    ensureLocalProjects();
    db.exec("begin immediate");
    try {
      if (action.kind === "project.new") {
        if (action.parent !== null) requireProject(action.parent);
        const name = action.name.trim();
        if (!name) throw new LocalOrganizationError("Name the local project.");
        db.prepare(
          "insert into local_project(id, name, parent_id, position, observed_id) values(?, ?, ?, ?, null)",
        ).run(randomUUID(), name, action.parent, nextPosition(action.parent));
      } else if (action.kind === "project.rename") {
        requireProject(action.id);
        const name = action.name.trim();
        if (!name) throw new LocalOrganizationError("Name the local project.");
        db.prepare("update local_project set name = ? where id = ?").run(
          name,
          action.id,
        );
      } else if (action.kind === "project.move") {
        requireProject(action.id);
        if (action.parent !== null) {
          requireProject(action.parent);
          if (action.parent === action.id)
            throw new LocalOrganizationError(
              "A project cannot be moved into itself.",
            );
          const descendant = db
            .prepare(
              `with recursive descendants(id) as (
                select id from local_project where parent_id = ?
                union all
                select project.id from local_project project join descendants parent on project.parent_id = parent.id
              ) select id from descendants where id = ?`,
            )
            .get(action.id, action.parent);
          if (descendant)
            throw new LocalOrganizationError(
              "A project cannot be moved into its own sub-project.",
            );
        }
        const old = requireProject(action.id);
        normalizeProjects(action.parent, action.id);
        db.prepare(
          "update local_project set parent_id = ?, position = ? where id = ?",
        ).run(action.parent, action.position, action.id);
        normalizeProjects(action.parent);
        if (old.parent_id !== action.parent) normalizeProjects(old.parent_id);
      } else if (action.kind === "project.delete") {
        const old = requireProject(action.id);
        normalizeProjects(old.parent_id, old.id);
        db.prepare(
          "update local_project set parent_id = ? where parent_id = ?",
        ).run(old.parent_id, old.id);
        if (old.parent_id === null)
          db.prepare("delete from local_place where project = ?").run(old.id);
        else {
          db.prepare("update local_place set project = ? where project = ?").run(
            old.parent_id,
            old.id,
          );
          normalizePlaces(old.parent_id);
        }
        if (old.observed_id !== null)
          metaSet.run(`project_deleted:${old.observed_id}`, "1");
        db.prepare("delete from local_project where id = ?").run(old.id);
        normalizeProjects(old.parent_id);
      } else {
        for (const id of action.chats)
          if (!chatRow(id))
            throw new LocalOrganizationError("The replica has no such chat.");
        if (action.project !== null) requireProject(action.project);
        const marks = action.chats.map(() => "?").join(",");
        if (action.chats.length > 0)
          db.prepare(`delete from local_place where chat in (${marks})`).run(
            ...action.chats,
          );
        if (action.project !== null) {
          normalizePlaces(action.project, action.chats);
          const start =
            action.position ??
            (action.chats.length > 0
              ? z
                  .object({ n: z.number() })
                  .parse(
                    db
                      .prepare(
                        "select coalesce(max(position) + 1, 0) as n from local_place where project = ?",
                      )
                      .get(action.project),
                  ).n
              : 0);
          for (const [offset, id] of action.chats.entries())
            db.prepare(
              "insert into local_place(chat, project, position) values(?, ?, ?)",
            ).run(id, action.project, start + offset);
          normalizePlaces(action.project);
        }
      }
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
    return localProjects();
  }

  if (purpose === "service") updateStats();

  return {
    account,
    log,
    transition,
    meta,
    setMeta: (key: string, value: string) => {
      metaSet.run(key, value);
    },
    row: chatRow,
    close: () => db.close(),

    readLog(by: "chat" | "operation" | "sync", id: string, offset: number) {
      return db
        .prepare(
          `select seq, at, kind, chat, operation, sync, facts from log where ${by} = ? order by seq limit ? offset ?`,
        )
        .all(id, pageSize, offset)
        .map((value) => {
          const record = logRow.parse(value);
          return {
            ...record,
            facts: z
              .record(
                z.string(),
                z.union([z.string(), z.number(), z.boolean(), z.null()]),
              )
              .parse(JSON.parse(record.facts)),
          };
        });
    },

    summaries(
      filter: {
        archived: boolean;
        pinned: boolean | null;
        project: string | null | undefined;
      },
      offset: number,
    ) {
      ensureLocalProjects();
      updateStats();
      const where = [
        "state != 'confirmedRemoved'",
        "temporary = 0",
        "archived = ?",
      ];
      const values: (string | number)[] = [filter.archived ? 1 : 0];
      if (filter.project === null)
        where.push("id not in (select chat from local_place)");
      if (typeof filter.project === "string") {
        where.push("id in (select chat from local_place where project = ?)");
        values.push(filter.project);
      }
      const pins = localPins();
      const matching = db
        .prepare(
          `select ${columns} from chat where ${where.join(" and ")} ${typeof filter.project === "string" ? "order by (select position from local_place where chat = chat.id), id" : order}`,
        )
        .all(...values)
        .map((value) => summary(value, pins))
        .filter(
          (item) => filter.pinned === null || item.pinned === filter.pinned,
        );
      if (filter.pinned === true)
        matching.sort(
          (a, b) => (b.pinAt ?? 0) - (a.pinAt ?? 0) || a.id.localeCompare(b.id),
        );
      return {
        items: matching.slice(offset, offset + pageSize),
        nextOffset:
          offset + pageSize < matching.length ? offset + pageSize : null,
        total: matching.length,
      };
    },

    pins: localPins,

    summaryOf(id: string) {
      updateStats();
      const chat = one.get(id);
      return chat ? summary(chat) : null;
    },

    projects: localProjects,
    organize,
    place,
    seedProjects: ensureLocalProjects,

    organizeSearch(query: string, scope: "user" | "assistant" | "both") {
      const rows = db.prepare(
        "select id from chat where temporary = 0 and state != 'confirmedRemoved'",
      ).all();
      const chats = new Set(rows.map((row) => z.string().parse(row.id)));
      if (!index) {
        index = new MiniSearch({
          fields: ["user", "assistant"],
          storeFields: ["chat", "messageId", "text"],
        });
        for (const id of chats) {
          const raw = this.rawBody(id);
          if (raw) indexMessages(id, browserChatBodyFrom(raw, id).messages);
        }
      }
      const missingIds = [...chats].filter((id) => !indexed.has(id));
      const items = [];
      for (const hit of index.search(query, {
        fields: scope === "both" ? ["user", "assistant"] : [scope],
        fuzzy: 0.2,
        prefix: true,
        combineWith: "AND",
      })) {
        const id = z.string().parse(hit.chat);
        if (!chats.delete(id)) continue;
        const text = z.string().parse(hit.text);
        const lower = text.toLowerCase();
        const start = Math.max(0, lower.indexOf(hit.terms[0]!) - 60);
        items.push({
          id,
          messageId: z.string().parse(hit.messageId),
          score: hit.score,
          fragment: text.slice(start, start + 180),
        });
      }
      return { items, missing: missingIds.length, missingIds };
    },

    search(query: string, limit: number) {
      updateStats();
      const phrase = `"${query.replaceAll('"', '""')}"`;
      const found = db
        .prepare(
          `
        select chat.id as id, snippet(chat_text, 2, '', '', ' … ', 24) as fragment from chat_text join chat on chat.id = chat_text.id
        where chat_text match ? and chat.state != 'confirmedRemoved' order by rank limit ?`,
        )
        .all(phrase, limit);
      return z
        .array(z.object({ id: z.string(), fragment: z.string() }))
        .parse(found)
        .map((hit) => ({
          ...summary(one.get(hit.id)),
          fragment: hit.fragment === "" ? null : hit.fragment,
        }));
    },

    rawBody,

    chat(id: string) {
      const chat = chatRow(id);
      if (!chat) return null;
      const stored = z
        .object({ body: z.instanceof(Uint8Array).nullable() })
        .parse(bodyOf.get(id)).body;
      const stateAt = z
        .object({ at: z.string().nullable() })
        .parse(
          db
            .prepare(
              "select max(at) as at from log where chat = ? and kind = 'transition' and json_extract(facts, '$.machine') = 'CachedRecord'",
            )
            .get(id),
        ).at;
      return {
        state: chat.state,
        readAt: chat.read_at,
        stateAt,
        body:
          stored === null
            ? null
            : browserChatBodyFrom(
                JSON.parse(gunzipSync(stored).toString("utf8")),
                id,
              ),
      };
    },

    applyListItem(
      item: ListItem,
      options: { checkUpdateTime: boolean; archived: boolean | null },
      ids: LogIds,
    ): "absent" | "changed" | "same" {
      if (item.temporary) return "same";
      const before = chatRow(item.id);
      const archived = item.archived ?? options.archived;
      if (!before) {
        const project =
          item.gizmoId !== null &&
          db.prepare("select 1 from project where id = ?").get(item.gizmoId)
            ? item.gizmoId
            : null;
        db.prepare(
          `insert into chat(id, title, create_time, update_time, list_time, archived, pinned, index_hash, list_hash, project_id, state)
          values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'absent')`,
        ).run(
          item.id,
          item.title,
          item.createTime,
          item.updateTime,
          item.updateTime,
          archived ? 1 : 0,
          item.pinned ? 1 : 0,
          item.hash,
          item.hash,
          project,
        );
        placeNew(item.id, project);
        return "absent";
      }
      const detailHash = indexHash(
        before.id,
        before.title,
        before.create_time,
        before.update_time,
      );
      const changed =
        before.held === 1 &&
        item.hash !== before.index_hash &&
        (item.title !== before.title ||
          item.createTime !== before.create_time ||
          (item.updateTime > before.update_time &&
            (options.checkUpdateTime || before.index_hash !== detailHash)));
      db.prepare(
        "update chat set title = ?, list_time = ?, list_hash = ?, archived = ?, pinned = ?, index_hash = ? where id = ?",
      ).run(
        item.title,
        item.updateTime,
        item.hash,
        archived === null ? before.archived : archived ? 1 : 0,
        item.pinned === null ? before.pinned : item.pinned ? 1 : 0,
        changed || before.held === 0 ? before.index_hash : item.hash,
        item.id,
      );
      if (archived !== null && (archived ? 1 : 0) !== before.archived)
        log(
          "reconciliation",
          { ...ids, chat: item.id },
          {
            differed: "archived",
            local: before.archived === 1,
            server: archived,
          },
        );
      if (before.held === 0)
        return before.state === "absent" ? "absent" : "same";
      if (!changed) return before.state === "stale" ? "changed" : "same";
      if (before.state === "verified")
        transition(
          item.id,
          "stale",
          "A list entry has a different title or create time, or a newer update time, than the stored body.",
          ids,
        );
      return "changed";
    },

    setProjects(projects: Map<string, string>) {
      db.exec("begin");
      db.exec("delete from project");
      const insert = db.prepare("insert into project(id, name) values(?, ?)");
      for (const [id, name] of projects) insert.run(id, name);
      db.exec("commit");
      ensureLocalProjects();
    },

    setProject(id: string, projectId: string | null, ids: LogIds) {
      const before = chatRow(id);
      if (!before || before.project_id === projectId) return;
      db.prepare("update chat set project_id = ? where id = ?").run(
        projectId,
        id,
      );
      log(
        "reconciliation",
        { ...ids, chat: id },
        { differed: "project", local: before.project_id, server: projectId },
      );
    },

    stale(limit: number) {
      return z
        .array(z.object({ id: z.string(), state: z.literal("stale") }))
        .parse(
          db
            .prepare(
              `select id, state from chat where state = 'stale' and temporary = 0 ${order} limit ?`,
            )
            .all(limit),
        );
    },

    pending(limit: number, project: string | null) {
      const scope = project === null ? "" : "and project_id = ?";
      return z
        .array(
          z.object({
            id: z.string(),
            state: z.enum(["absent", "partial", "stale"]),
          }),
        )
        .parse(
          db
            .prepare(
              `select id, state from chat where state in ('absent', 'partial', 'stale') and temporary = 0 ${scope} ${order} limit ?`,
            )
            .all(...(project === null ? [] : [project]), limit),
        );
    },

    bytes: () => statSync(file).size,

    counts() {
      return z
        .array(z.object({ state: z.string(), n: z.number() }))
        .parse(
          db
            .prepare(
              "select state, count(*) as n from chat where temporary = 0 group by state",
            )
            .all(),
        );
    },

    storeBody(raw: unknown, evidence: string, ids: LogIds) {
      const readAt = new Date().toISOString();
      db.exec("begin");
      try {
        const before = storeBody(raw, readAt);
        const id = detail.parse(raw).conversation_id;
        log(
          "transition",
          { ...ids, chat: id },
          {
            machine: "CachedRecord",
            from: before?.state ?? "absent",
            to: chatRow(id)!.state,
            evidence,
          },
        );
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
    },

    setTitle(id: string, title: string) {
      db.prepare("update chat set title = ? where id = ?").run(title, id);
      db.prepare("update chat_text set title = ? where id = ?").run(title, id);
    },

    setPinned(id: string, pinned: boolean) {
      db.prepare("update chat set pinned = ? where id = ?").run(
        pinned ? 1 : 0,
        id,
      );
    },

    setArchived(id: string, archived: boolean) {
      db.prepare("update chat set archived = ? where id = ?").run(
        archived ? 1 : 0,
        id,
      );
    },

    saveSend(send: {
      operation: string;
      kind: "next" | "regenerate" | "retry";
      chat: string | null;
      message: string;
      parent: string | null;
      text: string;
      temporary: Choice | null;
    }) {
      db.prepare(
        "insert into send(operation, kind, chat, message, parent, text, state, at, temporary) values(?, ?, ?, ?, ?, ?, 'prepared', ?, ?)",
      ).run(
        send.operation,
        send.kind,
        send.chat,
        send.message,
        send.parent,
        send.text,
        new Date().toISOString(),
        send.temporary,
      );
    },

    temporaryChoice(chat: string): Choice | null {
      const current = chatRow(chat);
      if (current?.temporary === 0) return null;
      const sent = z
        .object({ temporary: z.enum(["personalized", "unpersonalized"]) })
        .optional()
        .parse(
          db
            .prepare(
              "select temporary from send where chat = ? and temporary is not null limit 1",
            )
            .get(chat),
        )?.temporary;
      return sent ?? (current?.temporary === 1 ? "personalized" : null);
    },

    forget(chat: string | null, operation: string | null) {
      db.exec("begin");
      if (chat !== null) {
        forgetChat.run(chat);
        statsDelete.run(chat);
        indexMessages(chat, []);
        textDelete.run(chat);
        forgetSends.run(chat);
        forgetDraft.run(chat);
      }
      if (operation !== null) {
        db.prepare("delete from send where operation = ?").run(operation);
        if (chat === null)
          db.prepare("delete from draft where chat = 'new'").run();
      }
      db.exec("commit");
      db.exec("pragma wal_checkpoint(truncate)");
    },

    setSend(
      operation: string,
      state: SendState,
      chat: string | null,
      reason: string | null,
    ) {
      db.prepare(
        "update send set state = ?, chat = ?, reason = ? where operation = ?",
      ).run(state, chat, reason, operation);
    },

    send(operation: string) {
      return (
        sendRow
          .optional()
          .parse(
            db.prepare("select * from send where operation = ?").get(operation),
          ) ?? null
      );
    },

    sends() {
      return z
        .array(sendRow)
        .parse(db.prepare("select * from send order by at").all());
    },

    draft(chat: string) {
      return (
        z
          .object({ text: z.string(), at: z.string() })
          .optional()
          .parse(
            db.prepare("select text, at from draft where chat = ?").get(chat),
          ) ?? null
      );
    },

    saveDraft(chat: string, text: string) {
      if (text === "") db.prepare("delete from draft where chat = ?").run(chat);
      else
        db.prepare(
          "insert into draft(chat, text, at) values(?, ?, ?) on conflict(chat) do update set text = excluded.text, at = excluded.at",
        ).run(chat, text, new Date().toISOString());
    },

    clear(scope: "chat" | "all chats" | "activity log", id: string | null) {
      if (scope === "activity log") {
        db.exec("delete from log");
        return;
      }
      const chats =
        scope === "chat"
          ? [z.string().parse(id)]
          : z
              .array(z.object({ id: z.string() }))
              .parse(
                db.prepare("select id from chat where body is not null").all(),
              )
              .map((chat) => chat.id);
      db.exec("begin");
      for (const chat of chats) {
        db.prepare(
          "update chat set body = null, read_at = null where id = ?",
        ).run(chat);
        statsDelete.run(chat);
        textDelete.run(chat);
        transition(chat, "absent", "The owner cleared the local copy.");
        indexMessages(chat, []);
      }
      db.exec("commit");
    },

    reconcileLibrary(root: string) {
      const manifestFile = path.join(root, "manifest.json");
      const report = {
        at: new Date().toISOString(),
        sha256: createHash("sha256").update(readFileSync(manifestFile)).digest("hex"),
        files: 0, taken: 0, kept: 0, temporary: 0, failed: 0,
      };
      const addProject = db.prepare("insert or ignore into project(id, name) values(?, ?)");
      const setProject = db.prepare("update chat set project_id = ? where id = ? and project_id is null");
      const files = globSync([
        "conversations/*/*/*/conversation.json",
        "projects/*/conversations/*/*/*/conversation.json",
      ], { cwd: root });
      if (!files.length) throw new Error("No conversation files found in the library.");
      for (const relative of files) {
        report.files++;
        try {
          const source = path.join(root, relative);
          const raw = JSON.parse(readFileSync(source, "utf8"));
          const body = detail.parse(raw);
          const id = body.conversation_id;
          if (!path.basename(path.dirname(relative)).endsWith("--" + id))
            throw new Error("Conversation ID differs from the directory name.");
          if (body.is_temporary_chat) {
            report.temporary++;
            continue;
          }
          const folder = projectFolder.exec(relative);
          db.exec("begin immediate");
          const previous = chatRow(id);
          const keep = previous?.held === 1 && previous.update_time >= body.update_time;
          if (folder) {
            addProject.run(folder[2]!, folder[1]!);
            if (meta("projects_seeded") === "1") linkProjects();
            setProject.run(folder[2]!, id);
          }
          if (!keep) {
            storeBody(raw, statSync(source).mtime.toISOString(), {
              projectId: previous?.project_id ?? folder?.[2],
            });
          }
          db.exec("commit");
          if (keep) report.kept++;
          else report.taken++;
        } catch (error) {
          if (db.isTransaction) db.exec("rollback");
          report.failed++;
          console.error(relative, error instanceof Error ? error.message : String(error));
        }
      }
      db.exec("begin immediate");
      log("reconciliation", {}, report);
      metaSet.run("imported", JSON.stringify(report));
      db.exec("commit");
      return report;
    },

    importLibrary(root: string) {
      const manifestFile = path.join(root, "manifest.json");
      const entries = Object.values(
        manifest.parse(JSON.parse(readFileSync(manifestFile, "utf8"))).entries,
      );
      const exportedAt = statSync(manifestFile).mtime.toISOString();
      db.exec("begin");
      try {
        const insertProject = db.prepare(
          "insert or replace into project(id, name) values(?, ?)",
        );
        for (const name of readdirSync(path.join(root, "projects"))) {
          const folder = projectFolder.exec(`projects/${name}/`);
          if (folder) insertProject.run(folder[2]!, folder[1]!);
        }
        for (const entry of entries) {
          const folder = projectFolder.exec(entry.json_path);
          const raw = JSON.parse(
            readFileSync(path.join(root, entry.json_path), "utf8"),
          );
          if (detail.parse(raw).is_temporary_chat === true) continue;
          storeBody(raw, exportedAt, {
            indexHash: entry.index_hash,
            projectId: folder?.[2],
          });
        }
        log(
          "reconciliation",
          {},
          {
            differed: "replica had no chats",
            took: "export library",
            chats: entries.length,
          },
        );
        metaSet.run("imported", exportedAt);
        db.exec("commit");
        db.exec("pragma wal_checkpoint(truncate)");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      return entries.length;
    },
  };
}
