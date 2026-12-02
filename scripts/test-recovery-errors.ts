import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { restoreCommands } from "../src/main/bridge";
import { initDurableStore, readDurable } from "../src/main/durable";
import { initSessionStore, getSession } from "../src/main/session/store";

test("a corrupt command queue is distinguishable from first startup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "queue-read-"));
  try {
    initDurableStore(root);
    await mkdir(path.join(root, "state"));
    assert.equal(await readDurable("bridge-commands"), null);
    await writeFile(path.join(root, "state/bridge-commands.json"), "{");
    await assert.rejects(restoreCommands(), /Could not read bridge-commands state/);
  } finally { await rm(root, { recursive: true }); }
});

test("an unreadable existing journal cannot be reported as an absent session", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "journal-read-"));
  try {
    initSessionStore(root);
    const id = "2026-11-24-00000001";
    await mkdir(path.join(root, "sessions", id, "events.jsonl"), {recursive:true});
    await assert.rejects(getSession(id), {code:"EISDIR"});
  } finally { await rm(root, { recursive: true }); }
});
