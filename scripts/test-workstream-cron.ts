/** Durable state-owner regression; real browser delivery is separately accepted live. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initDurableStore } from '../src/main/durable';
import { nextCronRun } from '../src/main/workstream-cron';
import {
  bindWorkstreamConversation, continueWorkstream, cronFireCurrent, cronStatus, workstreamClaimLine,
  bindWorkstreamReplacement, completeWorkstreamReplacementReceipt, cronTransferPrompt,
  finishCronFire, nextCronDueAt, pendingCronFires, pauseWorkstream,
  recordWorkstreamCommand, transferTerminalCronWorkstream,
  recoverStalledCronWorkstream, noteSuccessfulWorkstreamTool,
  restoreReleasedCronWorkstream,
  pruneDuplicateCronJob,
  nextWorkstreamActions, recoverUndeliveredCronTransfer,
  releaseUnredeemedBlockedBootstrap, blockWorkstreamAction,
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
    const retry = row().cronJobs.find((job) => job.id === recurring.id)!;
    assert.equal(retry.pendingAt, recurringFire.dueAt);
    const [retryFire] = await pendingCronFires(t + 3700000);
    assert.ok(retryFire);
    assert.equal(retryFire.dueAt, recurringFire.dueAt);
    await finishCronFire(retryFire, 'sent', null, t + 3700000);
    assert.deepEqual(row().cronJobs.find((job) => job.id === recurring.id)?.history?.map(
      entry => entry.outcome), ['failed', 'sent']);

    // A long-running turn can hold the next scheduled message across several
    // calendar times. Each time belongs either to the delivery or to a recorded gap.
    const quarterHour = await setCronJob('test-cron-pinned', work.workstreamId,
      { expression: '*/15 * * * *', timezone: 'UTC', message: 'Check the journal.' }, t);
    const [delayed] = await pendingCronFires(quarterHour.nextAt);
    assert.ok(delayed && delayed.job.id === quarterHour.id);
    const finishedAt = quarterHour.nextAt + 35 * 60_000;
    await finishCronFire(delayed, 'sent', null, finishedAt);
    const resumed = cronStatus('test-cron-pinned', work.workstreamId).jobs.find(job => job.id === quarterHour.id)!;
    assert.deepEqual(resumed.history?.map(entry => [entry.outcome, entry.dueAt, entry.at]), [
      ['sent', quarterHour.nextAt, finishedAt],
      ['skipped', quarterHour.nextAt + 15 * 60_000, finishedAt],
    ], 'the missed calendar window must remain visible when the late delivery succeeds');
    assert.equal(resumed.nextAt, quarterHour.nextAt + 45 * 60_000);
    await removeCronJob('test-cron-pinned', work.workstreamId, quarterHour.id);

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
    // A non-executing but responsive cron owner must transfer without the
    // destructive cron-release path, retaining the original schedule/prompt.
    const stalled = await startWorkstream('cron-stalled-owner', path.join(temp, 'stalled'), t);
    assert.ok(stalled.ok);
    if (!stalled.ok) throw new Error('stalled fixture missing');
    const stalledOwner = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    await bindWorkstreamConversation(stalled.workstreamId, stalledOwner);
    await setCronMode('cron-stalled-owner', stalled.workstreamId, true);
    const stalledJob = await setCronJob('cron-stalled-owner', stalled.workstreamId, {
      expression: '*/15 * * * *', timezone: 'Asia/Taipei',
      message: 'Original owner-directed cycle, unchanged.',
    }, t);
    const stalledRow = () => workstreamStatus().find(
      (entry) => entry.id === 'cron-stalled-owner')!;
    const observedActivity = stalledRow().lastActivity;
    const stalledAt = t + 60 * 60_000;
    await noteSuccessfulWorkstreamTool(stalled.id, stalled.workstreamId, t + 1000);
    await noteSuccessfulWorkstreamTool(stalled.id, stalled.workstreamId, stalledAt - 10 * 60_000);
    assert.equal(await recoverStalledCronWorkstream(
      stalled.id, stalledOwner, observedActivity, 5 * 60_000, stalledAt - 9 * 60_000), false,
      'the scheduled chat completed another tool one minute ago and must keep its job');
    assert.equal(await recoverStalledCronWorkstream(
      'cron-stalled-owner', stalledOwner, observedActivity + 1,
      5 * 60_000, stalledAt), false, 'stale observation cannot transfer ownership');
    assert.equal(await recoverStalledCronWorkstream(
      'cron-stalled-owner', stalledOwner, observedActivity,
      5 * 60_000, stalledAt), true);
    assert.equal(stalledRow().mode, 'cron');
    assert.equal(stalledRow().cronTransfer, true);
    assert.equal(stalledRow().phase, 'opening');
    assert.equal(stalledRow().conversationId, null);
    assert.equal(stalledRow().cronJobs[0]?.id, stalledJob.id);
    assert.equal(stalledRow().cronJobs[0]?.expression, stalledJob.expression);
    assert.equal(stalledRow().cronJobs[0]?.message, stalledJob.message);
    assert.deepEqual((await pendingCronFires(stalledAt + 60_000)).filter(
      (fire) => fire.workstreamId === 'cron-stalled-owner'), [],
      'unclaimed cron transfer never sends to retired owner');
    assert.equal(await recoverStalledCronWorkstream(
      'cron-stalled-owner', stalledOwner, observedActivity,
      5 * 60_000, stalledAt + 1000), false,
      'repeated diagnosis must not create a second successor');
    const abandoned = stalledRow();
    const reference = cronTransferPrompt(abandoned, 'Core2').match(/workstream="([^"]+)"/)?.[1];
    assert.ok(reference);
    assert.ok(await recordWorkstreamCommand(abandoned.id, abandoned.actionId!, 'unclaimed-successor'));
    assert.ok((await continueWorkstream(reference, stalledAt + 2000)).ok);
    const target = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    assert.ok(await bindWorkstreamReplacement('unclaimed-successor', target));
    assert.ok(await completeWorkstreamReplacementReceipt('unclaimed-successor', target));
    const activity = stalledRow().lastActivity;
    assert.equal(await recoverStalledCronWorkstream(abandoned.id, target, activity, 300000, activity + 1000), false);
    assert.equal(await recoverStalledCronWorkstream(abandoned.id, target, activity, 300000, activity + 3600000), true,
      'the owner can recover an idle successor that never published its claim without dropping the calendar');
    assert.equal(stalledRow().cronJobs[0]?.id, stalledJob.id);
    const opening = stalledRow();
    const lateReference = cronTransferPrompt(opening, 'Core2').match(/workstream="([^"]+)"/)![1]!;
    assert.ok(await recordWorkstreamCommand(opening.id, opening.actionId!, 'timed-out-page'));
    await blockWorkstreamAction(opening.id, opening.actionId!, 'cron_transfer_delivery_unconfirmed: page timed out');
    assert.equal(await recoverUndeliveredCronTransfer(opening.id), false);
    assert.equal(await recoverUndeliveredCronTransfer(opening.id, 'a-different-command'), false);
    assert.ok(await recoverUndeliveredCronTransfer(opening.id, 'timed-out-page'),
      'the operator must be able to fence a specific unclaimed invitation');
    assert.equal((await continueWorkstream(lateReference)).ok, false);
    const reissued = stalledRow();
    assert.equal(reissued.cronJobs[0]?.id, stalledJob.id);
    const retryReference = cronTransferPrompt(reissued, 'Core2').match(/workstream="([^"]+)"/)![1]!;
    assert.ok(await recordWorkstreamCommand(reissued.id, reissued.actionId!, 'late-page'));
    await blockWorkstreamAction(reissued.id, reissued.actionId!, 'cron_transfer_delivery_unconfirmed: page timed out');
    assert.ok((await continueWorkstream(retryReference, activity + 3602000)).ok,
      'a missing browser acknowledgement must not invalidate the exact invitation a late chat received');
    // A terminal cron chat must NOT be targeted again. Migrate the original
    // logical owner, preserving the exact prompt bytes and calendar rules.
    const migratedName = 'cron-context-exhausted';
    const exhausted = await startWorkstream(migratedName, path.join(temp, 'exhausted'), t);
    assert.ok(exhausted.ok);
    if (!exhausted.ok) throw new Error('fixture missing');
    const firstOwner = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    const secondOwner = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    await bindWorkstreamConversation(exhausted.workstreamId, firstOwner);
    await setCronMode(migratedName, exhausted.workstreamId, true);
    const originalMessage =
      'This is the recurring OpenMath orchestration wake-up for this SAME ChatGPT conversation.\n' +
      'Act as the sole orchestrator; do not create another manager or cron.';
    const job = await setCronJob(migratedName, exhausted.workstreamId, {
      expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage,
    }, t);
    const oldFire = (await pendingCronFires(job.nextAt))[0]!;
    assert.ok(oldFire && oldFire.conversationId === firstOwner);
    const terminalAt = t + 2000;
    assert.equal(await transferTerminalCronWorkstream(
      migratedName, firstOwner, terminalAt, t + 3000), true);
    const transferred = workstreamStatus().find((entry) => entry.id === migratedName)!;
    assert.equal(transferred.mode, 'cron');
    assert.equal(transferred.cronTransfer, true);
    assert.equal(transferred.phase, 'opening');
    assert.equal(transferred.conversationId, null);
    assert.equal(transferred.currentClaimant, null);
    assert.ok(transferred.retiredKeys.includes(exhausted.workstreamId));
    assert.ok(transferred.retiredConversations.includes(firstOwner));
    assert.equal(transferred.cronJobs[0]?.message, originalMessage);
    assert.equal(transferred.cronJobs[0]?.expression, job.expression);
    assert.equal(transferred.cronJobs[0]?.timezone, job.timezone);
    assert.equal(transferred.cronJobs[0]?.id, job.id);
    assert.ok(cronTransferPrompt(transferred, 'Core2').endsWith(originalMessage));
    assert.equal((await nextWorkstreamActions(t + 3500, true)).some((entry) =>
      entry.id === migratedName), false,
      'ordinary auto-advancement must never dispatch a competing cron-transfer chat');
    assert.equal(cronFireCurrent({
      ...oldFire, jobId: oldFire.job.id, revision: oldFire.job.revision,
    }), false, 'old conversation can no longer redeem a cron delivery');
    assert.deepEqual(await pendingCronFires(t + 4000), [],
      'while opening the new chat no cron sends target the exhausted one');
    assert.equal(await transferTerminalCronWorkstream(
      migratedName, firstOwner, terminalAt, t + 4000), false,
      'repeated terminal observations cannot allocate another successor');
    const transferCommand = 'cron-handoff-command';
    assert.ok(transferred.actionId);
    assert.equal(await recordWorkstreamCommand(
      migratedName, transferred.actionId!, transferCommand), true);
    assert.equal(await recoverUndeliveredCronTransfer(migratedName), false,
      'a transfer with a live browser command must not be retried');
    // Reproduce the 2026-11-23 actual handoff failure: competing cleanup
    // withdrew the command before any page redeemed it. Its original
    // recovery correctly proved "unredeemed" but stranded the cron in blocked.
    await blockWorkstreamAction(migratedName, transferred.actionId!,
      'workstream activity or takeover superseded recovery');
    assert.equal(await releaseUnredeemedBlockedBootstrap(migratedName, transferCommand), true);
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.phase, 'blocked');
    assert.equal(await recoverUndeliveredCronTransfer(migratedName), true);
    assert.equal(await recoverUndeliveredCronTransfer(migratedName), false,
      'restoring the same action is idempotent');
    const restoredTransfer = workstreamStatus().find((entry) => entry.id === migratedName)!;
    assert.equal(restoredTransfer.phase, 'opening');
    assert.equal(restoredTransfer.cronJobs[0]?.message, originalMessage);
    const retriedCommand = 'cron-handoff-verified-retry';
    assert.equal(await recordWorkstreamCommand(
      migratedName, restoredTransfer.actionId!, retriedCommand), true);
    // ChatGPT can take longer than the next cron interval to hydrate and
    // claim the replacement. Its opening message ALREADY executes the exact
    // standing task: an overdue scheduled send must not duplicate that work.
    const successorClaimAt = t + 16 * 60_000;
    const early = await continueWorkstream(migratedName, successorClaimAt - 7000);
    const transferArgument = cronTransferPrompt(restoredTransfer, 'Core2').match(/workstream="([^"]+)"/)?.[1];
    assert.ok(transferArgument);
    const successor = await continueWorkstream(transferArgument, successorClaimAt);
    assert.ok(successor.ok, 'an earlier call by project name must not consume the scheduled chat handoff');
    if (!successor.ok) throw new Error('successor was not permitted to claim');
    assert.equal(early.ok, false);
    assert.equal(successor.id, migratedName);
    assert.deepEqual(await continueWorkstream(transferArgument, successorClaimAt + 1), successor,
      'retrying a transfer before the ownership line arrives must return the same attachment');
    const claimed = workstreamStatus().find((entry) => entry.id === migratedName)!;
    assert.equal(claimed.mode, 'cron');
    assert.equal(claimed.cronTransfer, false);
    assert.equal(claimed.cronSuccessorClaimedAt, successorClaimAt);
    assert.equal(claimed.autoAdvance, false);
    assert.equal(claimed.cronJobs[0]?.message, originalMessage);
    assert.equal(claimed.cronJobs[0]?.pendingAt, null);
    assert.equal(claimed.cronJobs[0]?.lastOutcome, 'unconfirmed');
    assert.ok(claimed.cronJobs[0]!.nextAt > successorClaimAt,
      'the next scheduled wake must follow the successor claim');
    assert.equal(claimed.commandId, retriedCommand,
      'the real browser command remains current until its own late ACK');
    assert.equal(await bindWorkstreamConversation(successor.workstreamId, secondOwner),
      migratedName);
    assert.equal((await continueWorkstream(transferArgument, successorClaimAt + 2)).ok, false,
      'the transfer reference expires when the successor publishes its ownership line');
    assert.equal(await completeWorkstreamReplacementReceipt(retriedCommand, secondOwner), true);
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.commandId, null);
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.cronJobs[0]?.message,
      originalMessage);
    assert.deepEqual((await pendingCronFires(job.nextAt)).filter(
      (fire) => fire.workstreamId === migratedName), [],
      'the missed pre-claim occurrence cannot be delivered twice');
    assert.equal((await pendingCronFires(claimed.cronJobs[0]!.nextAt)).find(
      (fire) => fire.workstreamId === migratedName)?.conversationId, secondOwner,
      'the next scheduled fire targets only the new conversation');
    assert.deepEqual(await continueWorkstream(migratedName, t + 100000),
      { ok: false, code: 'WORKSTREAM_CRON_PINNED' },
      'ordinary takeover remains forbidden after cron ownership is restored');
    const beforeRelease = workstreamStatus().find((entry) => entry.id === migratedName)!;
    assert.equal(await releaseCronWorkstream(migratedName), true);
    assert.equal(await restoreReleasedCronWorkstream(
      migratedName, secondOwner, beforeRelease.lastActivity + 1,
      { expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage },
      successorClaimAt + 1000), false,
      'an outdated steward observation must not restore a released cron');
    assert.equal(await restoreReleasedCronWorkstream(
      migratedName, secondOwner, beforeRelease.lastActivity,
      { expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage },
      successorClaimAt + 1000), true);
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.mode, 'cron');
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.cronJobs[0]?.message,
      originalMessage, 'restore the exact original standing cycle message');
    assert.equal(await restoreReleasedCronWorkstream(
      migratedName, secondOwner, beforeRelease.lastActivity,
      { expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage },
      successorClaimAt + 2000), false, 'a duplicate restoration cannot install a second job');
    const current = workstreamStatus().find((entry) => entry.id === migratedName)!;
    const existingJob = current.cronJobs[0]!;
    const reRegistered = await setCronJob(migratedName, successor.workstreamId, {
      expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage,
    }, successorClaimAt + 3000);
    assert.equal(reRegistered.id, existingJob.id, 'identical schedule registration must reuse the existing job');
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.cronJobs.length, 1);
    const otherJob = await setCronJob(migratedName, successor.workstreamId, {
      expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: 'Distinct temporary message',
    }, successorClaimAt + 4000);
    await setCronJob(migratedName, successor.workstreamId, {
      id: otherJob.id, expression: '*/15 * * * *',
      timezone: 'Asia/Taipei', message: originalMessage,
    }, successorClaimAt + 5000);
    assert.equal(workstreamStatus().find((entry) => entry.id === migratedName)?.cronJobs.length, 2);
    assert.equal(await pruneDuplicateCronJob(migratedName,
      firstOwner, otherJob.id, existingJob.id), false, 'retired claimant cannot modify the active calendar');
    assert.equal(await pruneDuplicateCronJob(migratedName,
      secondOwner, otherJob.id, existingJob.id), true);
    assert.deepEqual(workstreamStatus().find((entry) => entry.id === migratedName)?.cronJobs.map(
      (entry) => entry.id), [otherJob.id], 'keep precisely one equivalent job');
    assert.equal(await pruneDuplicateCronJob(migratedName,
      secondOwner, otherJob.id, existingJob.id), false, 'duplicate removal must not repeat');
    await setCronMode(migratedName, successor.workstreamId, false);
    const reclaimAt = successorClaimAt + 3_600_000;
    const unobserved = await continueWorkstream(migratedName, reclaimAt);
    assert.ok(unobserved.ok);
    if (!unobserved.ok) throw new Error('fixture reclaim failed');
    const requested = { expression: '*/15 * * * *', timezone: 'Asia/Taipei', message: originalMessage };
    const restore = (conversation: string, line: string) => restoreReleasedCronWorkstream(
      migratedName, conversation, reclaimAt, { ...requested, observedClaimLine: line }, reclaimAt);
    assert.equal(await restore(secondOwner, workstreamClaimLine(successor.workstreamId)), false);
    assert.equal(await restore(firstOwner, workstreamClaimLine(unobserved.workstreamId)), false);
    assert.equal(await restore(secondOwner, workstreamClaimLine(unobserved.workstreamId)), true,
      'restore the schedule when the original transcript contains the current claim but the tab failed to report it');
    const armed = cronStatus(migratedName, unobserved.workstreamId);
    assert.equal(armed.conversationId, secondOwner);
    assert.deepEqual((await pendingCronFires(armed.jobs[0]!.nextAt))
      .filter(fire => fire.workstreamId === migratedName).map(fire => fire.conversationId), [secondOwner]);
    console.log('PASS: cron pinning, timezone arithmetic, persisted pending, no duplicate, cancellation, explicit release');
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
})().catch((err: unknown) => { console.error(err); process.exitCode = 1; });
