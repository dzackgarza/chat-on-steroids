/** Real host-crontab and durable task-state acceptance. Never mock the OS cron utility. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDurableStore } from "../src/main/durable.js";
import {
  deleteRecurringTask, dueRecurringTaskIds, mergeRecurringCrontab,
  recordRecurringRun, recurringRunCurrent, recurringTaskDue, recurringTaskStatus,
  reserveRecurringRun, restoreRecurringTasks, setRecurringTaskEnabled,
  upsertRecurringTask,
} from "../src/main/recurring-tasks.js";
import {
  continueWorkstream, reserveWorkstream, restoreWorkstreams, startWorkstream,
  workstreamStatus,
} from "../src/main/workstreams.js";

void (async () => {
  const root = await mkdtemp(path.join(tmpdir(), "core2-recurring-"));
  let before = "";
  let fixtureInstalled = false;
  try {
    before = execFileSync("crontab", ["-l"], { encoding: "utf8" });
    assert.ok(!before.includes("# BEGIN Chat On Steroids recurring tasks"),
      "An active production recurring-task crontab must not be replaced by an acceptance fixture.");
    const control = "MAILTO=somebody@example.test\n0 9 * * * /bin/true\n";
    assert.equal(mergeRecurringCrontab(control, null), control);
    const replaced = mergeRecurringCrontab(control, "/bin/true");
    assert.ok(replaced.includes("0 9 * * * /bin/true\n"));
    assert.equal(mergeRecurringCrontab(replaced, null), control);
    assert.throws(() => mergeRecurringCrontab(
      "# BEGIN Chat On Steroids recurring tasks\n", "/bin/true"), /Malformed/);

    initDurableStore(root);
    await restoreWorkstreams();
    await restoreRecurringTasks();
    const t = Date.parse("2026-11-23T01:00:00Z"); // Monday, 09:00 Asia/Taipei
    const workspace = path.join(root, "same-project");
    const task = await upsertRecurringTask({
      title: "Cron fixture", prompt: "Prove the given claim.",
      expression: "0 9 * * 1-5", timezone: "Asia/Taipei",
      workspace, workstreamPrefix: "fixture", enabled: false,
    }, t - 60000);
    assert.equal(recurringTaskDue(task, t), false);
    assert.equal(recurringTaskDue({ ...task, enabled: true }, t), true);
    assert.equal(recurringTaskDue({ ...task, enabled: true }, t - 60000), false);
    assert.equal(recurringTaskStatus(t - 60000).tasks[0]?.nextAt, null);
    assert.deepEqual(dueRecurringTaskIds(t), []);

    // Test a historical Monday 09:00 using a historical activation time.
    // setRecurringTaskEnabled intentionally stamps the REAL current time,
    // which must not retroactively activate a past occurrence.
    await upsertRecurringTask({ id: task.id, enabled: true }, t - 60000);
    fixtureInstalled = true;
    const installed = execFileSync("crontab", ["-l"], { encoding: "utf8" });
    assert.ok(installed.startsWith(before),
      "The host crontab must retain every preexisting task byte-for-byte.");
    assert.ok(installed.includes("* * * * * /bin/sh "));
    assert.ok(installed.includes("# END Chat On Steroids recurring tasks"));
    const runner = path.join(root, "state", "recurring-tasks-tick.sh");
    const script = await readFile(runner, "utf8");
    assert.ok(script.includes("/recurring-tasks/tick"), "Cron must call the real bridge endpoint.");
    assert.ok(script.includes("scheduled_at=$(( $(date +%s) / 60 * 60000 ))"),
      "Cron must capture the host trigger minute before contacting a possibly loaded bridge.");
    assert.ok(script.includes('scheduledAt'),
      "The immutable cron invocation minute must travel with the authenticated request.");
    assert.ok(script.includes('payload=$(printf'),
      "The system runner must construct its JSON with printf rather than shell-interpolated quotes.");
    assert.ok(script.includes('--data "$payload"'),
      "Curl must transmit the exact JSON payload without shell quote loss.");
    assert.equal((await stat(runner)).mode & 0o777, 0o700);
    assert.deepEqual(dueRecurringTaskIds(t), [task.id]);

    const first = await reserveRecurringRun(task.id, t);
    assert.ok(first?.fresh);
    assert.equal(first.run.workstream.startsWith("fixture-"), true);
    const twice = await reserveRecurringRun(task.id, t + 15000);
    assert.ok(twice && !twice.fresh);
    assert.equal(twice.run.id, first.run.id,
      "Repeated system cron invocations in the same minute must not create a second run.");
    assert.equal(recurringRunCurrent(task.id, first.run.id, first.run.revision), true);
    const manual1 = await reserveRecurringRun(task.id, t + 70000, true);
    const manual2 = await reserveRecurringRun(task.id, t + 70001, true);
    assert.ok(manual1?.fresh && manual2?.fresh && manual1.run.id !== manual2.run.id);

    // Repeat occurrences may target the same repository without competing for
    // the globally unique normal PROJECT workstream.
    const a = await reserveWorkstream(first.run.workstream,
      "One recurring task run", "cmd-first", false, t,
      { scope: "recurring_run", workspace, freshOnly: true });
    assert.equal(a.ok, true);
    const b = await reserveWorkstream(manual1.run.workstream,
      "Another recurring task run", "cmd-second", false, t + 1,
      { scope: "recurring_run", workspace, freshOnly: true });
    assert.equal(b.ok, true);
    assert.equal((await reserveWorkstream(first.run.workstream, "wrong", "cmd-third",
      false, t + 2, { scope: "recurring_run", workspace, freshOnly: true })).ok, false);
    assert.equal((await continueWorkstream(first.run.workstream, t + 3)).ok, true);
    assert.equal((await startWorkstream("normal-project", workspace, t + 4)).ok, true);
    assert.equal(workstreamStatus().find((row) => row.id === first.run.workstream)?.scope,
      "recurring_run");

    await recordRecurringRun(task.id, first.run.id, "verified", "example-command",
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    assert.equal(recurringTaskStatus().tasks[0]?.runs[0]?.status, "verified");
    const revised = await upsertRecurringTask({
      id: task.id, prompt: "Updated scheduled prompt.",
    }, t + 30000);
    assert.notEqual(revised.revision, task.revision);
    assert.equal(recurringRunCurrent(task.id, manual1.run.id, manual1.run.revision), false);
    assert.equal(recurringTaskStatus().tasks.length, 1);

    await setRecurringTaskEnabled(task.id, false);
    fixtureInstalled = false;
    assert.equal(execFileSync("crontab", ["-l"], { encoding: "utf8" }), before,
      "Cancelling the fixture must restore all preexisting cron jobs unmodified.");
    assert.equal(await deleteRecurringTask(task.id), true);
    assert.equal(recurringTaskStatus().tasks.length, 0);
    console.log("PASS: actual OS crontab install/remove, unrelated cron preserved, timezone, per-run identity, duplicate prevention and cancellation");
  } finally {
    if (fixtureInstalled) {
      // Remove ONLY the fixture's managed block. Never reset/replace another
      // agent's unrelated live crontab modifications.
      const current = execFileSync("crontab", ["-l"], { encoding: "utf8" });
      const cleaned = mergeRecurringCrontab(current, null);
      if (cleaned !== current) {
        const result = spawnSync("crontab", ["-"], { input: cleaned });
        if (result.status !== 0) console.error("Could not clean up cron fixture:", String(result.stderr));
      }
    }
    await rm(root, { recursive: true, force: true });
  }
})().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
