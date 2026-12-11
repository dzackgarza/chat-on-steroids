import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initDurableStore } from "../src/main/durable.js";
import { changeRun, createRun, noteRun, readEvidence, restoreRuns } from "../src/main/scheduled/runs.js";
import { restoreTasks, setTask } from "../src/main/scheduled/tasks.js";

test("an older run can record its workstream release after newer occurrences finish", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cos-scheduled-retention-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  initDurableStore(directory);
  await restoreTasks();
  await restoreRuns();
  const task = await setTask({ title: "Scheduled task", prompt: "Report progress.", schedule: "* * * * *" });
  assert.ok(task.ok);
  const old = await createRun(task.task, 60_000, false, 120_000, {
    status: "scheduled", source: "timer", facts: {},
  });
  assert.ok(old.ok);
  const id = old.run.id;
  await changeRun(id, "sending", "app_state", {});
  await changeRun(id, "sent", "send_request", {});
  await changeRun(id, "working", "connector_log", {});
  for (let minute = 2; minute <= 101; minute++) {
    const missed = await createRun(task.task, minute * 60_000, false, (minute + 1) * 60_000, {
      status: "missed", source: "timer", facts: {},
    });
    assert.ok(missed.ok);
  }

  await changeRun(id, "finished", "chatgpt_records", {}, { turnResult: "completed" });
  await noteRun(id, "app_state", { step: "the workstream of the run ended", recording: "recording-1" },
    { recording: "recording-1", workstreamHeld: false });
  const evidence = await readEvidence(id);
  assert.deepEqual(evidence.slice(-2).map(({ from, to, facts }) => [from, to, facts]), [
    ["working", "finished", {}],
    ["finished", null, { step: "the workstream of the run ended", recording: "recording-1" }],
  ]);
});
