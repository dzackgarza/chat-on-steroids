import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const schema = readFileSync(path.join(root, "service/src/chat/replica.sql"), "utf8");
const owner = "00000000-0000-4000-8000-000000000000";
const start = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const chat = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const sidebar = (archived, offset) =>
  `conversations?exclude_conversation_origin=tpp&expand=false&hide_snorlax=false&is_archived=${archived}&is_starred=false&limit=100&order=updated&offset=${offset}`;
const projects = "gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0&";
const project = (id) => `gizmos/${id}/conversations?`;

function history() {
  const pages = () => [
    { path: sidebar(false, 0), entries: 100, cursor: null },
    { path: sidebar(false, 100), entries: 3, cursor: null },
    { path: sidebar(true, 0), entries: 2, cursor: null },
    { path: projects, entries: 1, cursor: "a+b/c=" },
    { path: `${projects}cursor=a%2Bb%2Fc%3D`, entries: 1, cursor: null },
    { path: `${project("g-p-one")}cursor=0`, entries: 20, cursor: "next" },
    { path: `${project("g-p-one")}cursor=next`, entries: 4, cursor: "" },
    { path: `${project("g-p-two")}cursor=0`, entries: 0, cursor: null },
  ];
  return {
    runs: [
      { id: "22222222-2222-4222-8222-000000000001", pages: pages(), bodies: 100, remaining: 5, error: null },
      { id: "22222222-2222-4222-8222-000000000002", pages: pages(), bodies: 5, remaining: 0, error: null },
    ],
    projects: ["g-p-one", "g-p-two"],
    pause: 5000,
    reconcile: 1000,
    unread: 0,
    account: {},
  };
}

function records(facts) {
  const directory = mkdtempSync(path.join(tmpdir(), "sync-queue-"));
  const replica = new DatabaseSync(path.join(directory, "replica.sqlite"));
  const ledger = new DatabaseSync(path.join(directory, "core.sqlite"));
  replica.exec(schema);
  ledger.exec(
    "create table chat_requests(id integer primary key, account text not null, operation text not null, class text not null, started integer not null, finished integer, status integer)",
  );
  replica.exec("begin");
  ledger.exec("begin");
  const meta = (key, value) =>
    replica.prepare("insert or replace into meta(key, value) values(?, ?)").run(key, value);
  const log = (at, kind, id, sync, value) =>
    replica
      .prepare("insert into log(at, kind, chat, sync, facts) values(?, ?, ?, ?, ?)")
      .run(iso(at), kind, id, sync, JSON.stringify(value));
  const request = (run, type, id, route, begin, status) => {
    ledger
      .prepare(
        "insert into chat_requests(account, operation, class, started, finished, status) values(?, ?, ?, ?, ?, ?)",
      )
      .run(owner, run, type, begin, begin + 200, status);
    log(begin + 201, "request", id, run, { method: "GET", path: `/backend-api/${route}`, class: type, status });
  };
  meta("account", owner);
  for (const id of facts.projects)
    replica.prepare("insert into project(id, name) values(?, ?)").run(id, id);
  let clock = start;
  let reads = 0;
  let last = null;
  const lines = [];
  for (const run of facts.runs) {
    const begun = clock;
    for (const page of run.pages) {
      const { status = 200, ...read } = page;
      if (!page.resumedFrom) request(run.id, "list", null, page.path, clock, status);
      log(clock + 202, "list read", null, run.id, read);
      clock += 1000;
    }
    if (run.pages.length > 0) meta("complete_list_at", iso(clock - 1000 + facts.reconcile));
    clock += 100;
    for (let n = 0; n < run.bodies; n++) {
      const id = chat(++reads);
      request(run.id, "detail", id, `conversation/${id}`, clock, 200);
      clock += 200 + facts.pause;
    }
    const line = { id: run.id, listed: 105, read: run.bodies, remaining: run.remaining, error: run.error };
    if (run.error === null) {
      last = { kind: "sync", phase: "ended", ...line, queued: run.bodies, at: iso(clock) };
      meta("last_sync", JSON.stringify(last));
      meta("sync_check", JSON.stringify({ okAt: iso(clock), failedAt: null, error: null }));
    }
    lines.push(JSON.stringify({ ...line, elapsedMs: clock - begun }));
    clock += 60_000;
  }
  const insert = replica.prepare(
    "insert into chat(id, title, create_time, update_time, archived, pinned, index_hash, state) values(?, 'chat', 1, 1, 0, 0, 'hash', ?)",
  );
  for (let n = 1; n <= 105; n++) insert.run(chat(n), n <= facts.unread ? "stale" : "verified");
  const value = (key) => replica.prepare("select value from meta where key = ?").get(key).value;
  const account = {
    account: owner,
    chats: replica.prepare("select state, count(*) as n from chat group by state").all(),
    completeListAt: value("complete_list_at"),
    lastSync: last,
    upstream: { sync: JSON.parse(value("sync_check")), syncEvery: 300_000 },
    ...facts.account,
  };
  writeFileSync(path.join(directory, "runs.jsonl"), `${lines.join("\n")}\n`);
  writeFileSync(path.join(directory, "account.json"), JSON.stringify(account));
  replica.exec("commit");
  ledger.exec("commit");
  replica.close();
  ledger.close();
  return directory;
}

function accepted(t, facts) {
  const directory = records(facts);
  t.after(() => rmSync(directory, { recursive: true }));
  const result = spawnSync("just", ["_accept-sync-queue", directory], { cwd: root, encoding: "utf8" });
  t.diagnostic(`exit ${result.status} ${/AssertionError \[.*|error: .*/.exec(result.stderr)?.[0] ?? ""}`);
  return result.status === 0;
}

const final = (facts) => facts.runs.at(-1);

test("two complete bounded runs that end with no unread chat are accepted", (t) => {
  assert.equal(accepted(t, history()), true);
});

test("pages kept from an interrupted run count when that run received them", (t) => {
  const facts = history();
  const interrupted = {
    id: "22222222-2222-4222-8222-000000000003",
    pages: final(facts).pages.slice(0, 2),
    bodies: 0,
    remaining: 5,
    error: "Connection lost",
  };
  facts.runs.splice(1, 0, interrupted);
  final(facts).pages = final(facts).pages.map((page, n) =>
    n < 2 ? { ...page, resumedFrom: interrupted.id } : page,
  );
  assert.equal(accepted(t, facts), true);
});

const refusals = {
  "a sidebar list without its last page": (facts) => final(facts).pages.splice(1, 1),
  "a gap between two sidebar pages by their real lengths": (facts) => {
    final(facts).pages[0].entries = 100;
    final(facts).pages[1].path = sidebar(false, 200);
  },
  "a page without its length": (facts) => delete final(facts).pages[2].entries,
  "no archived list": (facts) => final(facts).pages.splice(2, 1),
  "a project list without its last cursor": (facts) => final(facts).pages.splice(4, 1),
  "a project whose chats were not listed": (facts) => final(facts).pages.pop(),
  "a project cursor that was not followed": (facts) => final(facts).pages.splice(6, 1),
  "a page that ChatGPT refused": (facts) => {
    final(facts).pages[1].status = 500;
  },
  "a kept page that no run received": (facts) => {
    final(facts).pages[0].resumedFrom = "22222222-2222-4222-8222-000000000009";
  },
  "a final run that scanned no list": (facts) => {
    final(facts).pages = [];
  },
  "a failed final run": (facts) => {
    final(facts).error = "ChatGPT returned HTTP 500";
  },
  "a list completed before the pages of the final run": (facts) => {
    facts.reconcile = -5000;
  },
  "a body read before the reconciliation": (facts) => {
    facts.reconcile = 1500;
  },
  "a run of 101 bodies": (facts) => {
    facts.runs[0].bodies = 101;
  },
  "less than five seconds between bodies": (facts) => {
    facts.pause = 4999;
  },
  "unread work lost between two runs": (facts) => {
    facts.runs[0].remaining = 6;
  },
  "a terminal count above zero": (facts) => {
    final(facts).remaining = 1;
  },
  "an unread row in the replica": (facts) => {
    facts.unread = 1;
  },
  "an account answer with a synchronization error": (facts) => {
    facts.account.upstream = {
      sync: { okAt: iso(start), failedAt: iso(start), error: "1 changed chat is not read" },
    };
  },
  "an account answer from before the final run": (facts) => {
    facts.account.lastSync = { id: facts.runs[0].id, remaining: 0 };
  },
};

for (const [name, change] of Object.entries(refusals))
  test(`${name} is refused`, (t) => {
    const facts = history();
    assert.equal(accepted(t, facts), true);
    change(facts);
    assert.equal(accepted(t, facts), false);
  });
