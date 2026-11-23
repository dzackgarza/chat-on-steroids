#!/usr/bin/env node
/** Real host cron, fresh browser conversations, and independent recorder acceptance. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  }, 210000);
  console.log(JSON.stringify({ stage: 'first_chat_verified', conversationId: one.conversationId }));
  const two = await waitFor('system cron triggered independent fresh chat', async () => {
    const item = (await api('/recurring-tasks')).tasks.find(x => x.id === taskId);
    const run = item?.runs.find(x => x.occurrenceAt === due && x.id !== manual.runId);
    if (['failed','unconfirmed'].includes(run?.status))
      throw new Error('Cron occurrence failed: ' + JSON.stringify(run));
    return run?.status === 'verified' &&
      /^[0-9a-f-]{8,64}$/i.test(run.conversationId ?? '') ? run : null;
  }, Math.max(210000, due - Date.now() + 210000));
  assert.notEqual(one.id, two.id);
  assert.notEqual(one.conversationId, two.conversationId);
  assert.notEqual(one.workstream, two.workstream);
  const rows = (await api('/workstreams')).workstreams;
  for (const run of [one,two]) {
    const holder = rows.find(row => row.id === run.workstream);
    assert.ok(holder && holder.scope === 'recurring_run');
    assert.equal(holder.conversationId, run.conversationId);
  }
  console.log(JSON.stringify({ ok: true, actualCron: true,
    manualChat: one.conversationId, scheduledChat: two.conversationId,
    independentWorkstreams: true, recorderVerifiedBoth: true }, null, 2));
} finally {
  if (taskId) {
    await api('/recurring-tasks/disable', { id: taskId }).catch(console.error);
    await api('/recurring-tasks/delete', { id: taskId }).catch(console.error);
  }
}
