#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { bridge } from './scheduled-work.mjs';

if (!process.argv.includes('--live')) {
  console.error('This script makes real ChatGPT conversations. Add --live to run it.');
  process.exit(2);
}
const [check, ...args] = process.argv.slice(2).filter((arg) => arg !== '--live');
let api = await bridge();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN_RULE = 'Reply with exactly: PASS followed by one space and the run id from the Run line of this message.';
const NO_TOOLS = 'This is a check of the scheduler. Do not use any tool and do not claim a workstream. ';
const TERMINAL = new Set(['finished', 'not_sent', 'rejected', 'missed', 'skipped']);
const started = Date.now();
const made = { tasks: new Set(), runs: new Set() };
const note = (...parts) => console.log(`+${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s`, ...parts);

async function setTask(name, prompt, extra = {}) {
  const title = `Scheduled work check: ${name}`;
  const existing = (await api('/recurring-tasks')).body.tasks.find((entry) => entry.task.title === title);
  const answer = await api('/recurring-tasks/set', {
    ...(existing ? { id: existing.task.id } : {}), title, prompt, schedule: '0 0 1 1 *', power: 'Instant', ...extra,
  });
  assert.equal(answer.status, 200, `the check task was not saved: ${JSON.stringify(answer.body)}`);
  made.tasks.add(answer.body.task.id);
  return answer.body.task.id;
}

async function readRun(id) {
  return (await api(`/recurring-tasks/run?id=${id}`)).body;
}

async function waitFor(runId, done, limitMs = 480_000) {
  const deadline = Date.now() + limitMs;
  let seen = '';
  for (;;) {
    const { run } = await readRun(runId);
    const state = `${run.status}${run.reason ? ` (${run.reason})` : ''}`;
    if (state !== seen) { note(runId, state); seen = state; }
    if (done(run)) return run;
    assert.ok(Date.now() < deadline, `run ${runId} stayed ${state}`);
    await sleep(2_000);
  }
}

async function startRun(taskId) {
  const answer = await api('/recurring-tasks/run', { id: taskId });
  assert.equal(answer.status, 200, `no run started: ${JSON.stringify(answer.body)}`);
  made.runs.add(answer.body.run.id);
  return answer.body.run.id;
}

const replied = (r) => r.firstReply !== null || TERMINAL.has(r.status);
const REPLY_LIMIT_MS = 150_000;

async function assertTrueRecord(run, from = 'reply') {
  if (from === 'reply') {
    assert.ok(['sent', 'working', 'finished'].includes(run.status), `the run is ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 400)}`);
    assert.ok((run.firstReply ?? '').includes(`PASS ${run.id}`), `the first reply has no token: ${run.firstReply}`);
    note(`the first reply came ${((run.firstReplyAt - run.sentAt) / 1000).toFixed(1)} s after the server accepted the message`);
  } else {
    assert.equal(run.status, 'finished', `the run ended as ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 400)}`);
    assert.equal(run.turnResult, 'completed');
    assert.ok((run.finalAnswerExcerpt ?? '').includes(`PASS ${run.id}`), `the answer has no token: ${run.finalAnswerExcerpt}`);
  }
  let row;
  for (let attempt = 0; attempt < 4; attempt++) {
    const audit = (await api('/recurring-tasks/audit?hours=1')).body;
    row = audit.rows.find((entry) => entry.run === run.id);
    assert.ok(row, 'the audit has no row for the run');
    if (row.chatgpt !== 'not_read') break;
    note(`the audit could not read ChatGPT (${row.detail}); it asks again in 45 seconds`);
    await sleep(45_000);
  }
  assert.equal(row.agrees, true, `the audit differs: ${row.chatgpt} ${row.detail}`);
}

async function cleanUp(taskId, runs) {
  for (const run of runs) if (run.conversation) await api('/recurring-tasks/archive', { run: run.id });
  await api('/recurring-tasks/delete', { id: taskId });
}

function pages() {
  return fetch('http://127.0.0.1:9222/json').then((response) => response.json())
    .then((targets) => targets.filter((target) => target.type === 'page' && target.url.startsWith('https://chatgpt.com')));
}

const checks = {
  async 'one-run'() {
    const task = await setTask('one run', NO_TOOLS + TOKEN_RULE);
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    assert.equal((await api('/recurring-tasks')).body.tabs.filter((tab) => tab.purpose === 'run').length, 0, 'a run tab is still held');
    await cleanUp(task, [run]);
  },
  async long() {
    const filler = Array.from({ length: 160 }, (_, i) => `- item ${i}: \`value_${i}\` is **filler** for the length check; | a | b | take no action on it.`).join('\n');
    const prompt = `${NO_TOOLS}\n\n## Filler (ignore)\n\n| col | val |\n| --- | --- |\n| \`x\` | *y* |\n\n${filler}\n\n${TOKEN_RULE}`;
    assert.ok(prompt.length > 12_000);
    const task = await setTask('long prompt', prompt);
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    await cleanUp(task, [run]);
  },
  async facts() {
    const workspace = args[0];
    assert.ok(workspace, 'give an approved directory, for example /chat-on-steroids/docs');
    const task = await setTask('facts',
      `This is a check of the scheduler. First claim the workstream as this message says. Then use the read tool once to list the directory ${workspace} . Then ${TOKEN_RULE}`,
      { workspace });
    const run = await waitFor(await startRun(task), (r) => TERMINAL.has(r.status));
    await assertTrueRecord(run, 'end');
    assert.ok(run.firstReply !== null, 'the record has no first reply');
    assert.ok(run.firstCallAt !== null, 'the record has no first connector call');
    assert.ok(run.callCount >= 1, `the record counts ${run.callCount} connector calls`);
    assert.ok(run.finishedAt >= run.sentAt, 'the turn ended before the message was accepted');
    await cleanUp(task, [run]);
  },
  async power() {
    const position = args[0];
    const expected = { Instant: null, Medium: 'standard', High: 'extended', 'Extra High': 'max' }[position];
    assert.ok(expected !== undefined, 'give Instant, Medium, High or "Extra High"');
    const task = await setTask(`power ${position}`, NO_TOOLS + TOKEN_RULE, { power: position });
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    assert.equal(run.effort, expected, `the request named the effort ${run.effort}`);
    await cleanUp(task, [run]);
  },
  async 'wrong-setting'() {
    const task = await setTask('wrong setting', NO_TOOLS + TOKEN_RULE, { model: 'a-model-that-chatgpt-does-not-have' });
    const runId = await startRun(task);
    const run = await waitFor(runId, (r) => r.status === 'waiting' || TERMINAL.has(r.status));
    assert.equal(run.status, 'waiting');
    assert.equal(run.reason, 'wrong_setting_in_request', JSON.stringify(run.reasonFacts).slice(0, 300));
    assert.equal(run.conversation, null);
    assert.equal(run.reasonFacts.request.model.length > 0, true, 'the record does not hold the model of the request');
    note('the request named', run.reasonFacts.request.model, run.reasonFacts.request.effort);
    await api('/recurring-tasks/delete', { id: task });
    await api('/recurring-tasks/tick', {});
    const ended = await waitFor(runId, (r) => TERMINAL.has(r.status), 180_000);
    assert.equal(ended.status, 'not_sent');
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = (await api('/recurring-tasks/audit?hours=1')).body.rows.find((entry) => entry.run === runId);
      if (row.chatgpt === 'not_read') { note(`the audit could not read ChatGPT (${row.detail}); it asks again`); await sleep(45_000); continue; }
      assert.equal(row.chatgpt, 'no_conversation_found', row.detail);
      return;
    }
    assert.fail('the audit could not read ChatGPT');
  },
  async 'two-signals'() {
    const task = await setTask('two signals', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    const minute = Math.floor(Date.now() / 60_000) * 60_000 + 60_000;
    while (Date.now() < minute + 1_000) await sleep(500);
    const answers = await Promise.all([api('/recurring-tasks/tick', { scheduledAt: minute }), api('/recurring-tasks/tick', { scheduledAt: minute })]);
    await api('/recurring-tasks/disable', { id: task });
    const made = answers.flatMap((answer) => answer.body.runs).filter((run) => run.task === task);
    const ids = new Set(made.map((run) => run.run));
    assert.equal(ids.size, 1, `the signals named ${ids.size} runs`);
    const all = (await api(`/recurring-tasks/runs?task=${task}&limit=10`)).body.runs.filter((run) => run.scheduledAt === minute);
    assert.equal(all.length, 1, `the minute has ${all.length} run records`);
    await api('/recurring-tasks/enable', { id: task });
    const run = await waitFor(all[0].id, replied, REPLY_LIMIT_MS);
    await api('/recurring-tasks/disable', { id: task });
    await assertTrueRecord(run);
    const later = (await api(`/recurring-tasks/runs?task=${task}&limit=10`)).body.runs;
    await cleanUp(task, later);
  },
  async 'tab-lost'() {
    const task = await setTask('tab lost', NO_TOOLS + TOKEN_RULE);
    const runId = await startRun(task);
    for (;;) {
      const { evidence, run } = await readRun(runId);
      assert.ok(!TERMINAL.has(run.status) && run.status !== 'sent', `the run was ${run.status} before the tab was closed`);
      if (evidence.some((event) => event.facts.stage === 'request_sent')) break;
      await sleep(150);
    }
    const tab = (await api('/recurring-tasks')).body.tabs.find((entry) => entry.purpose === 'run');
    if (tab) await fetch(`http://127.0.0.1:9222/json/close/${tab.targetId}`);
    note('closed the tab of the run');
    const run = await waitFor(runId, (r) => TERMINAL.has(r.status));
    const { evidence } = await readRun(runId);
    note('statuses:', evidence.filter((event) => event.to).map((event) => event.to).join(' -> '));
    await assertTrueRecord(run, 'end');
    await cleanUp(task, [run]);
  },
  async tabs() {
    const before = (await pages()).length;
    const task = await setTask('tabs', NO_TOOLS + TOKEN_RULE);
    const runs = [];
    for (let i = 0; i < 5; i++) runs.push(await waitFor(await startRun(task), replied, REPLY_LIMIT_MS));
    for (const run of runs) await assertTrueRecord(run);
    note('waiting two minutes for the reader page to close');
    await sleep(130_000);
    const after = (await pages()).length;
    assert.ok(after <= before, `the browser had ${before} ChatGPT tabs before and has ${after} now`);
    await cleanUp(task, runs);
  },
  async 'same-chat'() {
    const opener = await setTask('same chat opener', NO_TOOLS + TOKEN_RULE);
    const first = await waitFor(await startRun(opener), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(first);
    const title = 'Scheduled work check: same chat';
    const saved = await api('/recurring-tasks/set', {
      title, prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: SAME CHAT PASS',
      schedule: '0 0 1 1 *', target: 'same_chat', conversation: first.conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const task = saved.body.task.id;
    made.tasks.add(task);
    const done = [];
    for (let i = 0; i < 3; i++) done.push(await waitFor(await startRun(task), (r) => r.firstReply !== null || TERMINAL.has(r.status), 900_000));
    for (const run of done) assert.ok(['sent', 'working', 'finished'].includes(run.status), `a same-chat run ended as ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 300)}`);
    const messages = new Set(done.map((run) => run.messageId));
    assert.equal(messages.size, done.length, 'two runs name the same message');
    for (const run of done) {
      assert.equal(run.conversation, first.conversation, 'a run went to a different conversation');
      assert.ok((run.firstReply ?? '').includes('SAME CHAT PASS'), `the first reply has no token: ${run.firstReply}`);
    }
    const audit = (await api('/recurring-tasks/audit?hours=1')).body;
    for (const run of done) {
      const row = audit.rows.find((entry) => entry.run === run.id);
      assert.ok(row && row.agrees !== false, `the audit differs for ${run.id}: ${row?.chatgpt} ${row?.detail}`);
    }
    await sleep(3_000);
    await api('/recurring-tasks/delete', { id: task });
    await cleanUp(opener, [first]);
  },
  async 'cron-tool'() {
    const prompt = [
      'This is a check of the scheduler. Do these steps in this sequence.',
      '1. Claim the workstream as this message says.',
      '2. Call the tool `cron` one time with action "set", after_seconds 45, the message "Reply with exactly: CRON TOOL PASS", and the workstream_id of your claim.',
      '3. Reply with exactly: ARMED, then one space, then the id that the cron tool gave.',
      'Use no other tool.',
    ].join(' ');
    const task = await setTask('cron tool', prompt);
    const first = await waitFor(await startRun(task), (r) => TERMINAL.has(r.status));
    assert.equal(first.status, 'finished', `the first run ended as ${first.status}`);
    assert.ok((first.finalAnswerExcerpt ?? '').includes('ARMED'), `the model did not arm the schedule: ${first.finalAnswerExcerpt}`);
    const listed = (await api('/recurring-tasks')).body.tasks;
    const armed = listed.find((entry) => entry.task.target === 'same_chat' && entry.task.conversation === first.conversation);
    assert.ok(armed, 'the cron tool made no same-chat task for the conversation of the run');
    made.tasks.add(armed.task.id);
    assert.equal(armed.task.schedule, null, 'the task is not a one-time task');
    assert.equal(armed.task.workstream, first.workstream);
    note(`the cron tool made ${armed.task.id}, due ${new Date(armed.nextAt).toISOString()}`);
    let second;
    for (const deadline = Date.now() + 300_000; ; await sleep(3_000)) {
      second = (await api(`/recurring-tasks/runs?task=${armed.task.id}&limit=1`)).body.runs[0];
      if (second) break;
      assert.ok(Date.now() < deadline, 'no run of the one-time task started');
    }
    made.runs.add(second.id);
    const done = await waitFor(second.id, (r) => TERMINAL.has(r.status), 600_000);
    assert.equal(done.status, 'finished', `the scheduled message ended as ${done.status}: ${JSON.stringify(done.reasonFacts).slice(0, 300)}`);
    assert.equal(done.conversation, first.conversation, 'the scheduled message went to a different conversation');
    assert.ok((done.finalAnswerExcerpt ?? '').includes('CRON TOOL PASS'), `the answer has no token: ${done.finalAnswerExcerpt}`);
    await sleep(5_000);
    const after = (await api('/recurring-tasks')).body.tasks;
    assert.ok(!after.some((entry) => entry.task.id === armed.task.id), 'the one-time task still exists after its run');
    const held = async () => (await api('/workstreams')).body.workstreams.some((row) => row.id === first.workstream);
    for (const deadline = Date.now() + 150_000; await held(); await sleep(5_000))
      assert.ok(Date.now() < deadline, 'the workstream of the first run still exists after the one-time task ended');
    await cleanUp(task, [first]);
  },
  async restart() {
    const at = args[0] ?? 'sending';
    const task = await setTask(`restart at ${at}`, NO_TOOLS + TOKEN_RULE);
    const runId = await startRun(task);
    await waitFor(runId, (r) => r.status === at || TERMINAL.has(r.status), 120_000);
    execFileSync('systemctl', ['--user', 'restart', 'chat-on-steroids.service']);
    note('restarted the app');
    for (;;) {
      await sleep(3_000);
      api = await bridge().catch(() => null);
      if (api && (await api('/recurring-tasks').catch(() => null))?.status === 200) break;
    }
    const run = await waitFor(runId, (r) => TERMINAL.has(r.status), 600_000);
    const { evidence } = await readRun(runId);
    note('statuses:', evidence.filter((event) => event.to).map((event) => event.to).join(' -> '));
    await assertTrueRecord(run, 'end');
    await cleanUp(task, [run]);
  },
  async 'browser-down'() {
    const task = await setTask('browser down', NO_TOOLS + TOKEN_RULE);
    execFileSync('systemctl', ['--user', 'stop', 'chat-on-steroids-browser.service']);
    note('stopped the browser');
    const runId = await startRun(task);
    await waitFor(runId, (r) => r.status === 'waiting' && r.reason === 'browser_not_reachable', 120_000);
    execFileSync('systemctl', ['--user', 'start', 'chat-on-steroids-browser.service']);
    note('started the browser');
    const run = await waitFor(runId, (r) => TERMINAL.has(r.status), 600_000);
    assert.ok(run.tries >= 2, `the run made ${run.tries} tries`);
    await assertTrueRecord(run);
    await cleanUp(task, [run]);
  },
};

const body = checks[check];
if (!body) {
  console.error(`Checks: ${Object.keys(checks).join(', ')}`);
  process.exit(2);
}
let failure = null;
try {
  await body();
} catch (error) {
  failure = error;
}
const archived = new Set();
for (const id of made.runs) {
  const run = (await readRun(id).catch(() => null))?.run;
  if (!run?.conversation || archived.has(run.conversation)) continue;
  archived.add(run.conversation);
  await api('/recurring-tasks/archive', { run: id }).catch(() => null);
}
for (const id of made.tasks) await api('/recurring-tasks/delete', { id }).catch(() => null);
note(failure ? `FAIL ${check}: ${failure.message}` : `PASS ${check}`);
process.exit(failure ? 1 : 0);
