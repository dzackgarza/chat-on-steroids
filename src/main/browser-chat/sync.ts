import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { listItemFrom, type ListItem, type Replica } from "./replica.js";
import { confirmMutations, pendingMutationIds } from "./mutation.js";
import {
  SessionEnded,
  type Answer,
  type Backend,
  type RequestIds,
} from "./transport.js";

const listPage = z.object({ items: z.array(z.unknown()) });
const cursorPage = z.object({
  items: z.array(z.unknown()),
  cursor: z.string().nullish(),
});
const projectEntry = z.object({
  gizmo: z.object({
    gizmo: z.object({
      id: z.string(),
      display: z.object({ name: z.string() }),
    }),
  }),
});
const batchFlag = z.object({
  id: z.string(),
  async_status: z.number().nullish(),
});
const runBodyReads = 100;
const batchLimit = 10;

export type Cause =
  | "absentOrNotComplete"
  | "changeEvidence"
  | "localOperationEnd"
  | "ownerRefresh";
export type SyncEvent =
  | { kind: "chat"; id: string; state: string }
  | { kind: "list" }
  | {
      kind: "sync";
      id: string;
      phase: "list" | "bodies";
      read: number;
      queued: number;
      error: null;
    }
  | {
      kind: "sync";
      id: string;
      phase: "ended";
      listed: number | null;
      remaining: number;
      read: number;
      queued: number;
      error: string | null;
    }
  | { kind: "upstream" };
export type Pauses = { page: number; body: number; check: number };
export type Sync = ReturnType<typeof startSync>;

export const pagePauses: Pauses = { page: 500, body: 5_000, check: 5 * 60_000 };

class Refused extends Error {
  constructor(
    readonly path: string,
    readonly answer: Answer,
  ) {
    super(`${path} answered ${answer.status}`);
  }
}

const accountCheck = z.object({
  accounts: z.record(
    z.string(),
    z.object({
      account: z.object({
        plan_type: z.string().nullish(),
        plan_display_name: z.string().nullish(),
        structure: z.string().nullish(),
      }),
    }),
  ),
});
const sendBlock = z.object({
  blocked_features: z.array(
    z.object({ name: z.string(), resets_after: z.string().optional() }),
  ),
});

const sidebarLimit = 20;
const sidebarRead = (archived: boolean, offset: number) =>
  `/backend-api/conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived=${archived}&is_starred=false&limit=${sidebarLimit}&order=updated&offset=${offset}`;

export function startSync(
  replica: Replica,
  backend: Backend,
  emit: (event: SyncEvent) => void,
  pauses: Pauses,
) {
  const upstream = {
    connection: "not known",
    session: "signed in",
    last: "none",
    at: null as string | null,
    since: null as string | null,
    sendBlockedUntil: null as string | null,
    plan: null as string | null,
    workspace: null as string | null,
    accountReadAt: null as string | null,
    accountError: null as string | null,
  };
  const hydrations = new Map<string, Promise<string>>();
  const serverRunning = new Map<string, boolean>();
  let running: Promise<void> | null = null;
  let stopped = false;

  const limitedUntil = () => Number(replica.meta("history_limited_until") ?? 0);
  const syncRecord = z.object({
    okAt: z.string().nullable(),
    failedAt: z.string().nullable(),
    error: z.string().nullable(),
  });
  const syncState = () =>
    syncRecord.parse(
      JSON.parse(
        replica.meta("sync_check") ??
          '{"okAt":null,"failedAt":null,"error":null}',
      ),
    );
  const opened: string[] = [];
  const left = new Set<string>();

  function checked(error: string | null) {
    const at = new Date().toISOString();
    replica.setMeta(
      "sync_check",
      JSON.stringify(
        error === null
          ? { okAt: at, failedAt: null, error }
          : { ...syncState(), failedAt: at, error },
      ),
    );
    emit({ kind: "upstream" });
  }

  function checkEnded() {
    const left = replica.stale(runBodyReads).length;
    const until = limitedUntil();
    checked(
      left === 0
        ? null
        : `${left} changed ${left === 1 ? "chat is" : "chats are"} not read: ${
            until > Date.now()
              ? `full reads are limited until ${new Date(until).toISOString()}`
              : "one check reads at most 100 bodies"
          }`,
    );
  }

  function open(id: string) {
    if (left.has(id)) return;
    const at = opened.indexOf(id);
    if (at !== -1) opened.splice(at, 1);
    opened.unshift(id);
    opened.length = Math.min(opened.length, batchLimit);
  }

  function observe(
    connection: string | null,
    session: string | null,
    last: string,
  ) {
    const changed =
      (connection !== null && connection !== upstream.connection) ||
      (session !== null && session !== upstream.session);
    if (connection) upstream.connection = connection;
    if (session) upstream.session = session;
    upstream.last = last;
    upstream.at = new Date().toISOString();
    if (!changed) return;
    upstream.since = upstream.at;
    emit({ kind: "upstream" });
  }

  const call: Backend = async (trigger, method, path, ids = {}, body) => {
    try {
      const answer = await backend(trigger, method, path, ids, body);
      if (answer.status === 401)
        observe("available", "sign-in necessary", "the session was refused");
      else observe("available", "signed in", "a request was answered");
      return answer;
    } catch (error) {
      if (error instanceof SessionEnded)
        observe(null, "sign-in necessary", "the session was refused");
      else if (error instanceof Error && error.name === "TimeoutError")
        observe("not known", null, "timeout");
      else
        observe(
          "offline",
          null,
          "connection error: name resolution, refused or reset connection, TLS failure",
        );
      throw error;
    }
  };

  async function read(trigger: string, path: string, ids: RequestIds) {
    const answer = await call(trigger, "GET", path, ids);
    if (answer.status !== 200) throw new Refused(path, answer);
    return answer.body;
  }

  async function limits(trigger: string) {
    try {
      const init = await call(
        trigger,
        "POST",
        "/backend-api/conversation/init",
        {},
        {
          gizmo_id: null,
          requested_default_model: null,
          conversation_id: null,
          timezone_offset_min: 0,
        },
      );
      if (init.status === 200) {
        const send = sendBlock
          .parse(init.body)
          .blocked_features.find((feature) => feature.name === "send");
        upstream.sendBlockedUntil = send?.resets_after
          ? new Date(send.resets_after).toISOString()
          : null;
      }
    } catch (error) {
      upstream.accountError = `/backend-api/conversation/init failed: ${error instanceof Error ? error.message : String(error)}`;
      emit({ kind: "upstream" });
      return;
    }
    await accountRead(trigger);
  }

  async function accountRead(trigger: string) {
    const path = "/backend-api/accounts/check/v4-2023-04-27";
    try {
      const answer = await call(trigger, "GET", path);
      if (answer.status === 200) {
        const account = accountCheck.parse(answer.body).accounts[
          replica.account
        ]?.account;
        upstream.plan =
          account?.plan_display_name ?? account?.plan_type ?? null;
        upstream.workspace = account?.structure ?? null;
        upstream.accountReadAt = new Date().toISOString();
        upstream.accountError = null;
      } else upstream.accountError = `${path} answered ${answer.status}`;
    } catch (error) {
      upstream.accountError = `${path} failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    emit({ kind: "upstream" });
  }

  function forget(id: string) {
    left.add(id);
    serverRunning.delete(id);
    const at = opened.indexOf(id);
    if (at !== -1) opened.splice(at, 1);
  }

  function hydrate(
    id: string,
    cause: Cause,
    trigger: string,
    ids: RequestIds = {},
  ): Promise<string> {
    if (left.has(id)) return Promise.resolve("left");
    const joined = hydrations.get(id);
    if (joined) return joined;
    const request = bodyRead(id, cause, trigger, ids)
      .then((state) => {
        emit({ kind: "chat", id, state });
        return state;
      })
      .finally(() => hydrations.delete(id));
    hydrations.set(id, request);
    return request;
  }

  async function bodyRead(
    id: string,
    cause: Cause,
    trigger: string,
    ids: RequestIds,
  ) {
    if (limitedUntil() > Date.now()) return "limited";
    const answer = await call(
      trigger,
      "GET",
      `/backend-api/conversation/${id}`,
      { ...ids, chat: id },
    );
    if (left.has(id)) return "left";
    const known = replica.row(id) !== null;
    if (answer.status === 200) {
      replica.storeBody(
        answer.body,
        `A body read answered 200 (cause ${cause}).`,
        ids,
      );
      if (limitedUntil() !== 0) replica.setMeta("history_limited_until", "0");
    } else if (answer.status === 429) {
      replica.setMeta(
        "history_limited_until",
        String(Date.now() + (answer.retryAfter ?? 60) * 1000),
      );
      replica.log(
        "transition",
        { ...ids, chat: id },
        {
          machine: "Upstream",
          to: "history limited",
          evidence: "a body read answered 429 with Retry-After",
          retryAfter: answer.retryAfter,
        },
      );
      emit({ kind: "upstream" });
      return "limited";
    } else if (answer.status === 413) return "too long";
    else if (!known) return "refused";
    else
      replica.transition(
        id,
        answer.status === 404 ? "confirmedRemoved" : "inaccessible",
        `A body read answered ${answer.status} (cause ${cause}).`,
        ids,
      );
    emit({ kind: "list" });
    return replica.row(id)!.state;
  }

  async function pages(trigger: string, ids: RequestIds, archived: boolean) {
    const items: ListItem[] = [];
    for (let offset = 0; ; offset += sidebarLimit) {
      if (stopped) return items;
      const page = listPage.parse(
        await read(trigger, sidebarRead(archived, offset), ids),
      );
      items.push(...page.items.map(listItemFrom));
      replica.log("list read", ids, {
        machine: "ListRead",
        mode: "firstSynchronization",
        list: archived ? "archived" : "live",
        offset,
        entries: page.items.length,
      });
      if (page.items.length < sidebarLimit) return items;
      await sleep(pauses.page);
    }
  }

  async function cursorPages(
    trigger: string,
    ids: RequestIds,
    path: (cursor: string | null) => string,
    first: string | null,
  ) {
    const items: unknown[] = [];
    for (let cursor = first; ;) {
      const page = cursorPage.parse(await read(trigger, path(cursor), ids));
      items.push(...page.items);
      if (!page.cursor) return items;
      cursor = page.cursor;
      await sleep(pauses.page);
    }
  }

  async function listRead(
    trigger: string,
    ids: RequestIds,
    project: string | null,
  ) {
    const live = project === null ? await pages(trigger, ids, false) : [];
    const archived = project === null ? await pages(trigger, ids, true) : [];
    const main = new Map<string, { item: ListItem; archived: boolean }>();
    for (const item of live) main.set(item.id, { item, archived: false });
    for (const item of archived) main.set(item.id, { item, archived: true });
    const projects =
      project === null
        ? new Map(
            (
              await cursorPages(
                trigger,
                ids,
                (cursor) =>
                  `/backend-api/gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
                null,
              )
            ).map((entry) => {
              const { id, display } = projectEntry.parse(entry).gizmo.gizmo;
              return [id, display.name] as const;
            }),
          )
        : null;
    const projectItems = new Map<string, ListItem>();
    for (const gizmo of projects?.keys() ?? [project!]) {
      const entries = await cursorPages(
        trigger,
        ids,
        (cursor) =>
          `/backend-api/gizmos/${encodeURIComponent(gizmo)}/conversations?cursor=${encodeURIComponent(cursor ?? "0")}`,
        "0",
      );
      replica.log("list read", ids, {
        machine: "ListRead",
        mode: "firstSynchronization",
        list: gizmo,
        entries: entries.length,
      });
      for (const item of entries.map(listItemFrom)) {
        if (item.gizmoId !== gizmo) continue;
        const previous = projectItems.get(item.id);
        if (!previous || item.updateTime > previous.updateTime)
          projectItems.set(item.id, item);
      }
    }
    const membership = new Map(
      [...projectItems].map(([id, item]) => [id, item.gizmoId!]),
    );
    for (const { item } of main.values()) {
      const projectItem = projectItems.get(item.id);
      if (projectItem && item.updateTime < projectItem.updateTime) continue;
      if (item.gizmoId !== null && projects!.has(item.gizmoId))
        membership.set(item.id, item.gizmoId);
      else membership.delete(item.id);
    }
    if (projects) replica.setProjects(projects);
    for (const { item, archived: inArchive } of main.values())
      replica.applyListItem(
        item,
        { checkUpdateTime: true, archived: inArchive },
        ids,
      );
    for (const [id, item] of projectItems)
      if (!main.has(id))
        replica.applyListItem(
          item,
          { checkUpdateTime: false, archived: null },
          ids,
        );
    const listed = new Set([...main.keys(), ...projectItems.keys()]);
    for (const id of listed)
      replica.setProject(id, membership.get(id) ?? null, ids);
    if (project === null)
      replica.setMeta("complete_list_at", new Date().toISOString());
    replica.log("reconciliation", ids, {
      differed: project === null ? "complete list read" : "project list read",
      listed: listed.size,
    });
    emit({ kind: "list" });
    return listed.size;
  }

  async function bodyReads(
    queue: { id: string; state: string }[],
    trigger: string,
    ids: RequestIds,
    progress: (read: number) => void,
  ) {
    let done = 0;
    for (const chat of queue) {
      if (stopped) return done;
      const state = await hydrate(
        chat.id,
        chat.state === "stale" ? "changeEvidence" : "absentOrNotComplete",
        trigger,
        ids,
      );
      if (state === "limited") {
        if (trigger === "scheduled synchronization")
          throw new Error("ChatGPT has limited history reads.");
        return done;
      }
      progress(++done);
      if (done < queue.length) await sleep(pauses.body);
    }
    return done;
  }

  async function refresh(id: string, trigger: string) {
    if (left.has(id)) return "left";
    const answer = await call(
      trigger,
      "POST",
      "/backend-api/conversations/batch",
      { chat: id },
      { conversation_ids: [id], include_full_history: false },
    );
    if (answer.status === 200) {
      if (confirmMutations(replica, answer.body)) emit({ kind: "list" });
      const item = z
        .array(batchFlag)
        .parse(answer.body)
        .find((entry) => entry.id === id);
      serverRunning.set(id, item?.async_status === 3);
      replica.log(
        "reconciliation",
        { chat: id },
        { read: "batch call", asyncStatus: item?.async_status ?? null },
      );
    }
    return hydrate(id, "ownerRefresh", trigger);
  }

  function once(work: () => Promise<void>) {
    if (running) return running;
    running = work().finally(() => {
      running = null;
    });
    return running;
  }

  async function synchronize(trigger: string, project: string | null, id = randomUUID()) {
    while (running && trigger === "scheduled synchronization") await running;
    return once(async () => {
      const ids = { sync: id };
      let read = 0;
      let queued = 0;
      let listed: number | null = null;
      const remaining = () => replica.counts().reduce((total, row) =>
        total + (["absent", "partial", "stale"].includes(row.state) ? row.n : 0), 0);
      try {
        emit({ kind: "sync", id, phase: "list", read, queued, error: null });
        listed = await listRead(trigger, ids, project);
        const accepted = pendingMutationIds(replica);
        if (accepted.length > 0) {
          const answer = await call(
            "confirmation of a mutation",
            "POST",
            "/backend-api/conversations/batch",
            ids,
            {
              conversation_ids: accepted.slice(0, 10),
              include_full_history: false,
            },
          );
          if (answer.status !== 200)
            throw new Refused("/backend-api/conversations/batch", answer);
          if (confirmMutations(replica, answer.body)) emit({ kind: "list" });
        }
        const queue = replica.pending(runBodyReads, project);
        queued = queue.length;
        emit({ kind: "sync", id, phase: "bodies", read, queued, error: null });
        read = await bodyReads(queue, trigger, ids, (count) => {
          read = count;
          emit({
            kind: "sync",
            id,
            phase: "bodies",
            read: count,
            queued,
            error: null,
          });
        });
        replica.setMeta(
          "last_sync",
          JSON.stringify({ id, at: new Date().toISOString(), read, queued }),
        );
        if (project === null) checkEnded();
        emit({ kind: "sync", id, phase: "ended", listed, remaining: remaining(), read, queued, error: null });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        replica.log("reconciliation", ids, {
          differed: "synchronization run stopped",
          error: message,
          read,
          queued,
        });
        if (project === null) checked(message);
        emit({
          kind: "sync",
          id,
          phase: "ended",
          listed,
          remaining: remaining(),
          read,
          queued,
          error: message,
        });
      }
    });
  }

  function listCheck(trigger: string) {
    return once(async () => {
      const ids = { sync: randomUUID() };
      try {
        for (let offset = 0; ; offset += sidebarLimit) {
          if (stopped) break;
          const page = listPage
            .parse(await read(trigger, sidebarRead(false, offset), ids))
            .items.map(listItemFrom);
          const results = page.map((item) => ({
            item,
            result: replica.applyListItem(
              item,
              { checkUpdateTime: true, archived: false },
              ids,
            ),
          }));
          const allChanged = results.every(
            ({ item, result }) => item.pinned === true || result !== "same",
          );
          replica.log("list read", ids, {
            machine: "ListRead",
            mode: "backgroundListCheck",
            offset,
            entries: page.length,
            allChanged,
          });
          if (page.length < sidebarLimit || !allChanged) break;
          await sleep(pauses.page);
        }
        const asked = [
          ...new Set([...opened, ...pendingMutationIds(replica)]),
        ].slice(0, batchLimit);
        if (asked.length > 0) {
          const answer = await call(
            trigger,
            "POST",
            "/backend-api/conversations/batch",
            ids,
            { conversation_ids: asked, include_full_history: false },
          );
          if (answer.status !== 200)
            throw new Refused("/backend-api/conversations/batch", answer);
          const raw = z.array(z.unknown()).parse(answer.body);
          if (confirmMutations(replica, raw)) emit({ kind: "list" });
          const items = raw.map(listItemFrom);
          for (const item of items)
            replica.applyListItem(
              item,
              { checkUpdateTime: true, archived: null },
              ids,
            );
          replica.log("list read", ids, {
            mode: "backgroundBatchCheck",
            asked: asked.length,
            entries: items.length,
          });
        }
        emit({ kind: "list" });
        await bodyReads(replica.stale(runBodyReads), trigger, ids, () => {});
        checkEnded();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        replica.log("reconciliation", ids, {
          differed: "list check stopped",
          error: message,
        });
        checked(message);
      }
    });
  }

  const timer = setInterval(() => {
    void listCheck("timed list check");
  }, pauses.check);
  timer.unref();
  const started = limits("client start");
  void (replica.meta("complete_list_at") === null
    ? synchronize("first synchronization", null)
    : listCheck("client start"));

  return {
    call,
    hydrate,
    refresh,
    serverRunning: (id: string) => serverRunning.get(id) ?? false,
    synchronize,
    listCheck,
    open,
    forget,
    accountRead,
    upstream: () => ({
      ...upstream,
      historyLimitedUntil:
        limitedUntil() !== 0 ? new Date(limitedUntil()).toISOString() : null,
      sync: syncState(),
      syncEvery: pauses.check,
    }),
    idle: async () => {
      await started;
      await running;
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
