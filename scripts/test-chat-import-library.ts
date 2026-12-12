import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { openReplica } from "../src/main/browser-chat/replica.js";

test("reconcile persistent bodies without moving locally organized chats", () => {
  const root = mkdtempSync(path.join(tmpdir(), "chat-import-"));
  const home = path.join(root, "chat-on-steroids");
  const file = path.join(home, "browser-chat", "account.sqlite");
  openReplica(file, "account").close();
  writeFileSync(path.join(home, "chatgpt-session.json"), JSON.stringify({
    accountId: "account", accessToken: "unused", expires: "", cookies: {},
  }));
  const db = new DatabaseSync(file);
  const manifest = '{"entries":{}}';
  writeFileSync(path.join(root, "manifest.json"), manifest);
  const older = randomUUID(), newer = randomUUID(), absent = randomUUID(), temporary = randomUUID();
  const source = (id: string, time: number, name = id) => {
    const dir = path.join(root, "projects/Math--g-p-abc/conversations/2026/12", "example--" + name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "conversation.json"), JSON.stringify({
      conversation_id: id, title: String(time), create_time: 1, update_time: time,
      is_temporary_chat: id === temporary, mapping: {},
    }));
  };
  const run = (expected: number) => {
    const result = spawnSync("just", ["chat-import-library", root], {
      encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: root, XDG_CONFIG_HOME: root },
    });
    assert.equal(result.status, expected, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.sha256, createHash("sha256").update(manifest).digest("hex"));
    assert.equal(db.prepare("select value from meta where key='imported'").get()?.value, result.stdout.trim());
    assert.equal(db.prepare("select facts from log where kind='reconciliation' order by seq desc").get()?.facts, result.stdout.trim());
    return [report.files, report.taken, report.kept, report.temporary, report.failed];
  };
  try {
    source(older, 2);
    source(newer, 4);
    source(absent, 5);
    source(temporary, 5);
    assert.deepEqual(run(0), [4, 3, 0, 1, 0]);
    db.prepare("update chat set project_id='g-p-other' where id=?").run(older);
    db.prepare("insert into local_place values(?, 'local', 7)").run(older);
    db.prepare("update chat set body=null, read_at=null, state='absent' where id=?").run(absent);
    source(older, 3);
    source(newer, 3);
    source(absent, 3);
    assert.deepEqual(run(0), [4, 2, 1, 1, 0]);
    assert.deepEqual(run(0), [4, 0, 3, 1, 0]);
    const body = (id: string) => {
      const bytes = db.prepare("select body from chat where id=?").get(id)?.body;
      assert.ok(bytes instanceof Uint8Array);
      return JSON.parse(gunzipSync(bytes).toString()).update_time;
    };
    assert.deepEqual([body(older), body(newer), body(absent)], [3, 4, 3]);
    assert.equal(db.prepare("select project_id from chat where id=?").get(older)?.project_id, "g-p-other");
    assert.equal(db.prepare("select project_id from chat where id=?").get(absent)?.project_id, "g-p-abc");
    assert.equal(db.prepare("select position from local_place where chat=?").get(older)?.position, 7);
    assert.equal(db.prepare("select * from chat where id=?").get(temporary), undefined);
    source(older, 9, randomUUID());
    const bad = path.join(root, "conversations/2026/12/broken");
    mkdirSync(bad, {recursive:true});
    writeFileSync(path.join(bad, "conversation.json"), "{");
    assert.deepEqual(run(1), [6, 0, 3, 1, 2]);
    assert.equal(body(older), 3);
  } finally {
    db.close();
  }
});
