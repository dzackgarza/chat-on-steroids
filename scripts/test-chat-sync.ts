import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { startBrowserChat } from "../src/main/browser-chat/service.js";
import { listItemFrom, openReplica } from "../src/main/browser-chat/replica.js";
import { replicaPath, sessionPath } from "../src/main/browser-chat/transport.js";

function failedRun() {
  return new Promise<string>((resolve, reject) => {
    execFile("just", ["chat-sync"], (error, stdout, stderr) => {
      if (error?.code !== 1 || !stdout.trim()) return reject(new Error(stderr + stdout));
      resolve(stdout.trim());
    });
  });
}

test("the scheduled command distinguishes offline and accepted failures by run ID", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "cos-sync-"));
  process.env.XDG_RUNTIME_DIR = root;
  process.env.XDG_CONFIG_HOME = root;
  process.env.XDG_DATA_HOME = root;
  const offline = JSON.parse(await failedRun());
  assert.equal(offline.id, null);
  assert.equal(offline.read, null);
  assert.match(offline.error, /did not start/);
  const file = replicaPath("local");
  const replica = openReplica(file, "local");
  replica.applyListItem(listItemFrom({
    id: randomUUID(), title: "Pending", create_time: 1, update_time: 2,
  }), { archived: false, checkUpdateTime: true }, {});
  replica.setMeta("complete_list_at", new Date().toISOString());
  replica.close();
  writeFileSync(sessionPath(), JSON.stringify({
    accountId: "local", expires: "2000-01-01T00:00:00Z", accessToken: "expired", cookies: {},
  }));
  const interfaceDir = path.join(root, "interface");
  mkdirSync(interfaceDir);
  const service = await startBrowserChat({
    interfaceDir, libraryRoot: root, chrome: "", chromeFlags: [], loopback: false, evidence: null,
  });
  try {
    const ended = JSON.parse(await failedRun());
    assert.match(ended.error, /Sign in/);
    assert.equal(ended.listed, null);
    assert.equal(ended.read, 0);
    assert.equal(ended.remaining, 1);
    assert.ok(ended.elapsedMs >= 0);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const record = db.prepare("select facts from log where sync=? and kind='reconciliation'").get(ended.id);
      assert.equal(JSON.parse(String(record?.facts)).error, ended.error);
    } finally {
      db.close();
    }
  } finally {
    await service.stop();
  }
});
