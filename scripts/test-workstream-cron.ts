/** Durable state-owner regression; real browser delivery is separately accepted live. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initDurableStore } from '../src/main/durable';
import { nextCronRun } from '../src/main/workstream-cron';
import {
  bindWorkstreamConversation, continueWorkstream, cronFireCurrent, cronStatus,
  finishCronFire, nextCronDueAt, pendingCronFires, pauseWorkstream,
  releaseCronWorkstream, removeCronJob, reserveWorkstream, restoreWorkstreams,
  resumeWorkstream, setCronJob, setCronMode, setWorkstreamAutoAdvance,
  startWorkstream, workstreamStatus,
} from '../src/main/workstreams';

void (async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'workstream-cron-'));
  const other = await mkdtemp(path.join(tmpdir(), 'workstream-cron-other-'));
  try {
    initDurableStore(temp);
    await restoreWorkstreams();
    const t = Date.parse('2026-11-23T00:00:00Z'); // Monday, 08:00 Asia/Taipei
    assert.equal(nextCronRun('0 9 * * 1-5', 'Asia/Taipei', t), t + 3600000);
    assert.throws(() => nextCronRun('* * * * * *', 'UTC', t), /five cron fields/);
    assert.throws(() => nextCronRun('0 9 * * *', 'Not-A-Timezone', t), /IANA/);
    const work = await startWorkstream('test-cron-pinned', path.join(temp, 'project'), t);
    assert.equal(work.ok, true);
    if (!work.ok) throw new Error('fixture failed');
    const claimant = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    assert.equal(await bindWorkstreamConversation(work.workstreamId, claimant), 'test-cron-pinned');
    assert.equal(await setWorkstreamAutoAdvance('test-cron-pinned', true), true);
    await setCronMode('test-cron-pinned', work.workstreamId, true);
    const row = () => workstreamStatus().find((entry) => entry.id === 'test-cron-pinned')!;
    assert.equal(row().mode, 'cron');
    assert.equal(row().autoAdvance, false);
    assert.deepEqual(await continueWorkstream('test-cron-pinned', t + 86400000),
      { ok: false, code: 'WORKSTREAM_CRON_PINNED' });
    assert.deepEqual(await reserveWorkstream('test-cron-pinned', 'replacement', 'cmd', true, t + 86400000),
      { ok: false, code: 'WORKSTREAM_CRON_PINNED' });
    assert.equal(await setWorkstreamAutoAdvance('test-cron-pinned', true), false);
    const once = await setCronJob('test-cron-pinned', work.workstreamId,
      { afterSeconds: 5, message: 'Resume the current proof task.' }, t);
    assert.equal(once.nextAt, t + 5000);
    assert.equal(nextCronDueAt(), t + 5000);
    assert.deepEqual(await pendingCronFires(t + 4999), []);
    const [fire] = await pendingCronFires(t + 5000);
    assert.ok(fire);
    assert.equal(fire.conversationId, claimant);
    assert.equal(fire.claimId, work.workstreamId);
    assert.equal(fire.job.message, 'Resume the current proof task.');
    assert.equal(fire.dueAt, t + 5000);
    assert.equal((await pendingCronFires(t + 5001)).length, 1,
      'one outstanding calendar occurrence must not create a second run');
    assert.ok(cronFireCurrent({ ...fire, jobId: once.id, revision: once.revision }));

    // Reload from the exact persisted state rather than reusing in-memory rows.
    initDurableStore(other);
    await restoreWorkstreams();
    initDurableStore(temp);
    await restoreWorkstreams();
    const [restored] = await pendingCronFires(t + 6000);
    assert.ok(restored);
    assert.equal(restored.dueAt, fire.dueAt);
    assert.equal(restored.claimId, fire.claimId);
    assert.equal(await finishCronFire(restored, 'sent', null, t + 6000), true);
    assert.equal(await finishCronFire(restored, 'sent', null, t + 6001), false);
    assert.equal(row().cronJobs[0]?.nextAt, 0);
    assert.equal(row().cronJobs[0]?.lastOutcome, 'sent');
    assert.equal(nextCronDueAt(), null);

    const recurring = await setCronJob('test-cron-pinned', work.workstreamId,
      { expression: '0 9 * * 1-5', timezone: 'Asia/Taipei', message: 'Daily proof check.' }, t);
    assert.equal(recurring.nextAt, t + 3600000);
    const [recurringFire] = await pendingCronFires(t + 3600000);
    assert.ok(recurringFire);
    assert.equal(recurringFire.job.id, recurring.id);
    assert.equal(await finishCronFire(recurringFire, 'failed', 'test delivery failure', t + 3600100), true);
    assert.equal(row().cronJobs.find((job) => job.id === recurring.id)?.nextAt,
      t + 86400000 + 3600000);

    const replaced = await setCronJob('test-cron-pinned', work.workstreamId,
      { id: recurring.id, afterSeconds: 9, message: 'Replacement wake.' }, t + 4000000);
    assert.equal(replaced.id, recurring.id);
    assert.notEqual(replaced.revision, recurring.revision);
    assert.equal(replaced.pendingAt, null);
    // Replacing a queued occurrence at the SAME instant must retire its old
    // message, not silently reuse its browser command just because id/time match.
    const [originalPending] = await pendingCronFires(t + 4009000);
    assert.ok(originalPending);
    const sameTime = await setCronJob('test-cron-pinned', work.workstreamId,
      { id: recurring.id, afterSeconds: 9, message: 'New message at the same instant.' },
      t + 4000000);
    assert.equal(sameTime.nextAt, originalPending.dueAt);
    assert.equal(cronFireCurrent({
      ...originalPending, jobId: originalPending.job.id,
      revision: originalPending.job.revision,
    }), false, 'an edited job must fence its old pending send');
    assert.notEqual(sameTime.revision, originalPending.job.revision);
    assert.equal(await removeCronJob('test-cron-pinned', work.workstreamId, replaced.id), true);
    assert.equal(row().cronJobs.some((job) => job.id === recurring.id), false);
    await pauseWorkstream('test-cron-pinned');
    assert.deepEqual(await pendingCronFires(t + 999999999), []);
    await resumeWorkstream('test-cron-pinned');
    assert.equal(cronStatus('test-cron-pinned', work.workstreamId).mode, 'cron');
    await setCronMode('test-cron-pinned', work.workstreamId, false);
    assert.equal(row().cronJobs.length, 0);
    assert.equal(row().autoAdvance, false);
    assert.equal((await continueWorkstream('test-cron-pinned', t + 86400000)).ok, true);

    const rescued = await startWorkstream('cron-owner-override', path.join(temp, 'other'), t);
    assert.equal(rescued.ok, true);
    if (!rescued.ok) throw new Error('fixture failed');
    await bindWorkstreamConversation(rescued.workstreamId, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
    await setCronMode('cron-owner-override', rescued.workstreamId, true);
    assert.equal(await releaseCronWorkstream('cron-owner-override'), true);
    assert.equal(workstreamStatus().find((entry) => entry.id === 'cron-owner-override')?.mode,
      'continuation');
    console.log('PASS: cron pinning, timezone arithmetic, persisted pending, no duplicate, cancellation, explicit release');
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
})().catch((err: unknown) => { console.error(err); process.exitCode = 1; });
