#!/usr/bin/env node
/** Real host cron, fresh browser conversations, and independent recorder acceptance. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

if (!process.argv.includes('--live'))
  throw new Error('Refusing to create real ChatGPT conversations without --live.');
const token = (await readFile(path.join(os.homedir(),
  '.config/chat-on-steroids/state/local-token'), 'utf8')).trim();
let bridge = null;
for (const port of [8765,8766,8767,8768,8769]) {
  const url = 'http://127.0.0.1:' + port;
  try {
    const r = await fetch(url + '/hello', { signal: AbortSignal.timeout(3000) });
    if (r.ok && (await r.json()).app === 'chat-on-steroids') { bridge = url; break; }
  } catch { /* next port */ }
}
assert.ok(bridge, 'The real Core2 bridge is required.');
async function api(route, body) {
  const r = await fetch(bridge + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const result = await r.json();
  if (!r.ok) throw new Error(route + ' HTTP ' + r.status + ': ' + JSON.stringify(result));
  return result;
}
async function waitFor(label, predicate, duration) {
  const until = Date.now() + duration;
  while (Date.now() < until) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  throw new Error('No actual ChatGPT evidence for ' + label + ' within ' + duration + ' ms');
}

const t = Date.now();
// Leave at least 25 seconds to install cron, open the first new chat and let
// cron discover the definition; use the next minute when that is sufficient.
const due = Math.floor(t / 60000) * 60000 +
  (t % 60000 < 35000 ? 60000 : 120000);
const date = new Date(due);
const expr = [date.getUTCMinutes(), date.getUTCHours(),
  date.getUTCDate(), date.getUTCMonth() + 1, '*'].join(' ');
let taskId = null;
try {
  const task = await api('/recurring-tasks/set', {
    title: 'Disposable live recurrence ' + t,
    prompt: 'LIVE ACCEPTANCE ONLY. Do not edit files. Call Core2 workstream action=continue ' +
      'with the run-specific workstream given in this first user message, then output the exact ' +
      'Workstream claim line and reply "RECURRING_ACCEPTED_' + t + '". No further tools.',
    expression: expr, timezone: 'UTC',
    workstreamPrefix: 'live-recurring', autoAdvance: false, enabled: true,
  });
  taskId = task.task.id;
  const actualCrontab = execFileSync('crontab', ['-l'], { encoding: 'utf8' });
  assert.ok(actualCrontab.includes('* * * * * /bin/sh '), 'Real OS cron must have the job.');
  console.log(JSON.stringify({ stage: 'system_cron_installed', taskId,
    scheduled: new Date(due).toISOString() }));
  const manual = await api('/recurring-tasks/run', { id: taskId });
  assert.equal(manual.status, 'queued');
  const one = await waitFor('manually launched fresh chat', async () => {
    const item = (await api('/recurring-tasks')).tasks.find(x => x.id === taskId);
    const run = item?.runs.find(x => x.id === manual.runId);
    if (['failed','unconfirmed'].includes(run?.status))
      throw new Error('Manual run failed: ' + JSON.stringify(run));
    return run?.status === 'verified' &&
      /^[0-9a-f-]{8,64}$/i.test(run.conversationId ?? '') ? run : null;
  }, 360000);
  console.log(JSON.stringify({ stage: 'first_chat_verified', conversationId: one.conversationId }));
  const two = await waitFor('system cron triggered independent fresh chat', async () => {
    const item = (await api('/recurring-tasks')).tasks.find(x => x.id === taskId);
    const run = item?.runs.find(x => x.occurrenceAt === due && x.id !== manual.runId);
    if (['failed','unconfirmed'].includes(run?.status))
      throw new Error('Cron occurrence failed: ' + JSON.stringify(run));
    return run?.status === 'verified' &&
      /^[0-9a-f-]{8,64}$/i.test(run.conversationId ?? '') ? run : null;
  }, Math.max(360000, due - Date.now() + 360000));
  assert.notEqual(one.id, two.id);
  assert.notEqual(one.conversationId, two.conversationId);
  assert.notEqual(one.workstream, two.workstream);
  const rows = (await api('/workstreams')).workstreams;
  for (const run of [one,two]) {
    const holder = rows.find(row => row.id === run.workstream);
    assert.ok(holder && holder.scope === 'recurring_run');
    assert.equal(holder.conversationId, run.conversationId);
  }
  // The two independent authoritative records must agree: Core2's ownership
  // is not enough if ChatGPT never executed the task. Require the actual first
  // user message and the model's returned fixture marker in canonical shards.
  for (const run of [one, two]) {
    await waitFor('ChatGPT answered scheduled run ' + run.id, async () => {
      const status = await api('/conversation/status?conversationId=' + run.conversationId);
      if (!status.sessionId) return false;
      const directory = path.join(os.homedir(), '.config/chat-on-steroids',
        'sessions', status.sessionId, 'messages');
      let names;
      try { names = (await readdir(directory)).filter(name => /^[0-9a-f]{64}\.json$/.test(name)); }
      catch { return false; }
      const messages = await Promise.all(names.map(async name => {
        try { return JSON.parse(await readFile(path.join(directory, name), 'utf8')); }
        catch { return null; }
      }));
      const user = messages.some(message => message?.kind === 'user_message' &&
        message.message?.text?.includes('Run: ' + run.id + ' (new chat; no history from previous scheduled runs)'));
      const assistant = messages.some(message => message?.kind === 'assistant_message' &&
        String(message.message?.text ?? '').replaceAll('\\_', '_').includes('RECURRING_ACCEPTED_' + t));
      return user && assistant;
    }, 180000);
  }
  console.log(JSON.stringify({ ok: true, actualCron: true,
    manualChat: one.conversationId, scheduledChat: two.conversationId,
    independentWorkstreams: true, recorderVerifiedBoth: true,
    assistantRespondedInBothChats: true }, null, 2));
} finally {
  if (taskId) {
    await api('/recurring-tasks/disable', { id: taskId }).catch(console.error);
    await api('/recurring-tasks/delete', { id: taskId }).catch(console.error);
    // A disposable acceptance leaves durable run-scoped workstreams as well
    // as task definitions. Retaining their finished chats as "active" forced
    // the tab reaper to keep each huge ChatGPT renderer alive indefinitely,
    // starving future cron bootstraps. Retire ONLY this fixture's exact run
    // prefix; canonical ChatGPT transcripts remain available in the recorder.
    try {
      const status = await api('/workstreams');
      const prefix = 'live-recurring-' + taskId.slice(3) + '-';
      const runs = status.workstreams.filter(row =>
        row.scope === 'recurring_run' && row.id.startsWith(prefix));
      for (const run of runs) {
        await api('/workstreams/pause', { id: run.id });
        await api('/workstreams/retire', { id: run.id });
      }
    } catch (error) {
      console.error('Fixture workstream retirement failed:', String(error));
    }
  }
}
