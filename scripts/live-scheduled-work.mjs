#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bridge } from './scheduled-work.mjs';

if (!process.argv.includes('--live')) {
  console.error('This script makes real ChatGPT conversations. Add --live to run it.');
  process.exit(2);
}
const [check, ...args] = process.argv.slice(2).filter((arg) => arg !== '--live');
let api = null;
const SERVICE = 'control-plane-chatgpt-connector.service';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'PASS ' + randomUUID();
const TOKEN_RULE = 'Reply with exactly: ' + TOKEN + '.';
const NO_TOOLS = 'This is a check of the scheduler. Do not use any tool and do not claim a workstream. ';
const LONG_TEXT = 'write a story of about 2500 words about the keeper of a lighthouse, and do not make it shorter';
const TERMINAL = new Set(['finished', 'not_sent', 'missed', 'skipped']);
const SETTLED_SENDS = new Set(['notSent', 'refused', 'recoveryEnded', 'unknownAnswer', 'terminalConfirmed']);
const POWERS = {
  Instant: ['gpt-6-2', null], Medium: ['gpt-6-2-thinking', 'standard'], High: ['gpt-6-2-thinking', 'extended'],
  'Extra High': ['gpt-6-2-thinking', 'max'], Pro: ['gpt-6-pro', null],
};
const RUN_LIMIT_MS = 480_000;
const started = Date.now();
const made = { tasks: new Set(), runs: new Set(), conversations: new Set() };
const note = (...parts) => console.log(`+${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s`, ...parts);

async function saveTask(body) {
  const answer = await api('/recurring-tasks/set', { schedule: '0 0 1 1 *', power: 'Instant', ...body });
  assert.equal(answer.status, 200, 'the check task was not saved: ' + JSON.stringify(answer.body));
  made.tasks.add(answer.body.task.id);
  return answer.body.task.id;
}

const setTask = (name, prompt, extra = {}) => saveTask({ title: 'Scheduled work check: ' + name, prompt, ...extra });

async function readRun(id) {
  const record = (await api('/recurring-tasks/run?id=' + id)).body;
  const { run } = record;
  if (run.reason === 'usage_limit' || run.send?.state === 'refused') {
    await api('/recurring-tasks/disable', { id: run.task });
    throw new Error('ChatGPT refused the send of ' + id + '; the task is disabled, and the check sends it no second time: ' +
      JSON.stringify(run.reasonFacts).slice(0, 300));
  }
  return record;
}

async function waitFor(id, done, limitMs = RUN_LIMIT_MS, everyMs = 2_000) {
  made.runs.add(id);
  const deadline = Date.now() + limitMs;
  let seen = '';
  for (;;) {
    const { run } = await readRun(id);
    const state = run.status + (run.reason ? ' (' + run.reason + ')' : '');
    if (state !== seen) { note(id, state); seen = state; }
    if (done(run)) return run;
    assert.ok(!TERMINAL.has(run.status), 'run ' + id + ' ended as ' + state);
    assert.ok(Date.now() < deadline, 'run ' + id + ' stayed ' + state);
    await sleep(everyMs);
  }
}

const ended = (run) => TERMINAL.has(run.status);

async function startRun(task) {
  const answer = await api('/recurring-tasks/run', { id: task });
  assert.equal(answer.status, 200, 'no run started: ' + JSON.stringify(answer.body));
  made.runs.add(answer.body.run.id);
  return answer.body.run.id;
}

async function runsOf(task) {
  const { runs } = (await api('/recurring-tasks/runs?task=' + task + '&limit=100')).body;
  for (const run of runs) {
    made.runs.add(run.id);
    if (!ended(run)) await readRun(run.id);
  }
  return runs.sort((a, b) => a.scheduledAt - b.scheduledAt);
}

const statusesOf = (evidence) => evidence.filter((row) => row.source === 'run' || row.source === 'timer')
  .map((row) => row.status).filter((status, index, all) => status !== all[index - 1]);
const acceptedOperations = (evidence) => new Set(evidence.filter((row) => row.source === 'run' && row.status === 'sent').map((row) => row.operation));
const answerOf = (evidence) => evidence.findLast((row) => row.source === 'answer')?.text ?? '';

async function browserChat(route, body) {
  const directory = path.join(process.env.XDG_RUNTIME_DIR, 'cos-browser-chat');
  assert.ok(existsSync(path.join(directory, 'http.sock')), 'the private chat API of the service does not run');
  const key = readFileSync(path.join(directory, 'key'), 'utf8').trim();
  return await new Promise((resolve, reject) => {
    const request = http.request({ socketPath: path.join(directory, 'http.sock'), path: route, method: body === undefined ? 'GET' : 'POST',
      headers: { host: '127.0.0.1:8780', 'x-cos-chat': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }, async (response) => {
      let text = '';
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode, body: text === '' ? null : JSON.parse(text) });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function ordinaryConversation(text, ready = ['terminalConfirmed']) {
  const operation = randomUUID();
  const sent = await browserChat('/api/send', { kind: 'next', operation, conversationId: null, parentId: null, text, power: 'instant' });
  assert.equal(sent.status, 202, 'the ordinary conversation was not sent: ' + JSON.stringify(sent.body));
  for (const deadline = Date.now() + RUN_LIMIT_MS; ; await sleep(1_000)) {
    const listed = await browserChat('/api/sends');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const { chat, state, reason } = listed.body.items.find((item) => item.operation === operation);
    if (chat !== null) made.conversations.add(chat);
    if (chat !== null && ready.includes(state)) {
      note('ordinary conversation', chat, 'from POST /api/send, 1 accepted message');
      return chat;
    }
    assert.ok(!SETTLED_SENDS.has(state) && Date.now() < deadline, 'the ordinary conversation is ' + state + ': ' + reason);
  }
}

async function auditOf(ids) {
  for (let attempt = 0; ; attempt++) {
    const audit = (await api('/recurring-tasks/audit?hours=1')).body;
    const rows = ids.map((id) => audit.rows.find((row) => row.run === id));
    assert.ok(rows.every(Boolean), 'the audit has no row for a run of the check');
    if (attempt === 4 || rows.every((row) => row.chatgpt !== 'not_read')) return rows;
    note('the audit could not read ChatGPT for a run; it asks again in 45 seconds');
    await sleep(45_000);
  }
}

async function assertTrueRecord(run, token = TOKEN) {
  assert.equal(run.status, 'finished', 'the run ended as ' + run.status + ': ' + JSON.stringify(run.reasonFacts).slice(0, 400));
  assert.equal(run.turnResult, 'completed');
  const { evidence } = await readRun(run.id);
  assert.ok(answerOf(evidence).includes(token), 'the saved answer has no token: ' + answerOf(evidence).slice(0, 300));
  assert.equal(acceptedOperations(evidence).size, 1, acceptedOperations(evidence).size + ' messages were accepted');
  assert.ok(acceptedOperations(evidence).has(run.send.operation), 'the run record and the send receipt name different operations');
  assert.equal(run.send.chat, run.conversation, 'the run record and the send receipt name different conversations');
  assert.equal(run.send.message, run.messageId, 'the run record and the send receipt name different messages');
  assert.equal(run.send.requests.counts.send, 1, 'the receipt counts ' + run.send.requests.counts.send + ' send requests');
  const [row] = await auditOf([run.id]);
  assert.deepEqual([row.chatgpt, row.agrees], run.temporary ? ['not_compared', null] : ['present', true], 'the audit differs: ' + row.detail);
  note('1 accepted message, ' + run.callCount + ' connector calls, ' + answerOf(evidence).length + ' characters of the answer saved');
}

const service = (...words) => execFileSync('systemctl', ['--user', ...words, SERVICE], { encoding: 'utf8' }).trim();

async function quietService(aheadMs) {
  for (const deadline = Date.now() + 1_800_000; ; await sleep(1_000)) {
    const tasks = (await api('/recurring-tasks')).body.tasks.filter((entry) => !made.tasks.has(entry.task.id) && entry.nextAt !== null && entry.nextAt < Date.now() + aheadMs);
    const runs = (await api('/recurring-tasks/runs?limit=500')).body.runs.filter((run) => !ended(run) && !made.runs.has(run.id));
    const driven = (await api('/driven-tasks')).body.tasks.filter((entry) => entry.task.enabled && !['finished', 'stopped'].includes(entry.state));
    const sends = (await browserChat('/api/sends')).body.items.filter((item) => item.active);
    if (tasks.length + runs.length + driven.length + sends.length === 0) return;
    assert.ok(Date.now() < deadline, 'this check stops the service, and other work is active: ' + tasks.length + ' due tasks, ' + runs.length + ' runs, ' +
      driven.length + ' driven tasks, ' + sends.length + ' sends');
  }
}

async function serviceBack() {
  for (const deadline = Date.now() + 120_000; ; await sleep(1_000)) {
    const found = await bridge().catch((error) => { assert.ok(Date.now() < deadline, error.message); return null; });
    if (found !== null) { api = found; return; }
  }
}

const connector = args.find((arg) => arg.startsWith('--connector='))?.slice(12) ?? null;
const directory = args.find((arg) => arg.startsWith('/')) ?? null;
const CLAIM = 'First claim the workstream as this message says. ' + (connector === null ? '' : 'Use only the tools of the connector "' + connector + '". ');

const checks = {
  async 'one-run'() {
    const run = await waitFor(await startRun(await setTask('one run', NO_TOOLS + TOKEN_RULE)), ended);
    await assertTrueRecord(run);
    assert.equal(run.temporary, true, 'a new-chat run does not use a Temporary Chat');
    const { evidence } = await readRun(run.id);
    assert.deepEqual(statusesOf(evidence), ['scheduled', 'sending', 'sent', 'finished']);
    const [{ executionReference }] = (await api('/workstreams')).body.workstreams.filter((entry) => entry.id === run.workstream);
    const expected = 'Before using any other Core/Desktop connector tool, call the Core workstream tool with action="continue" and workstream="' +
      executionReference + '". Then use that returned workstream_id for all ordinary connector calls.\n\n' + NO_TOOLS + TOKEN_RULE;
    assert.equal(run.textDigest, createHash('sha256').update(expected).digest('hex'), 'the message contains more than the claim instruction and the prompt');
    const listed = await browserChat('/api/sends');
    assert.equal(listed.body.items.find((item) => item.operation === run.operations[0])?.active ?? false, false, 'the send of the ended run is still active');
  },
  async long() {
    const filler = Array.from({ length: 160 }, (_, i) => '- item ' + i + ': `value_' + i + '` is **filler** for the length check; | a | b | take no action on it.').join('\n');
    const prompt = NO_TOOLS + '\n\n## Filler (ignore)\n\n| col | val |\n| --- | --- |\n| `x` | *y* |\n\n' + filler + '\n\n' + TOKEN_RULE;
    assert.ok(prompt.length > 12_000);
    await assertTrueRecord(await waitFor(await startRun(await setTask('long prompt', prompt)), ended));
  },
  async facts() {
    assert.ok(directory, 'give an approved directory, for example /chat-on-steroids/docs');
    const task = await setTask('facts', 'This is a check of the scheduler. ' + CLAIM + 'Then use the exec_command tool one time to run `ls ' + directory +
      '` . Then ' + TOKEN_RULE, { workspace: directory });
    const run = await waitFor(await startRun(task), ended);
    await assertTrueRecord(run);
    assert.ok(run.firstCallAt >= run.sentAt, 'the first connector call came before the message');
    assert.ok(run.callCount >= 2, 'the record counts ' + run.callCount + ' connector calls');
    assert.ok(statusesOf((await readRun(run.id)).evidence).includes('working'), 'the first connector call did not move the run to working');
    assert.ok(run.finishedAt >= run.lastCallAt, 'the turn ended before its last connector call');
  },
  async power() {
    const [position] = args;
    const expected = POWERS[position];
    assert.ok(expected, 'give Instant, Medium, High, "Extra High" or Pro');
    const run = await waitFor(await startRun(await setTask('power ' + position, NO_TOOLS + TOKEN_RULE, { power: position })), ended);
    await assertTrueRecord(run);
    assert.deepEqual([run.model, run.effort], expected, 'the request named a different model or effort');
  },
  async 'two-signals'() {
    const task = await setTask('two signals', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    const minute = Math.floor(Date.now() / 60_000) * 60_000 + 60_000;
    while (Date.now() < minute + 1_000) await sleep(200);
    const answers = await Promise.all([1, 2].map(() => api('/recurring-tasks/tick', { scheduledAt: minute })));
    for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const all = (await runsOf(task)).filter((run) => run.scheduledAt === minute);
    assert.equal(all.length, 1, 'the minute has ' + all.length + ' run records');
    const run = await waitFor(all[0].id, (entry) => entry.sentAt !== null || ended(entry));
    await api('/recurring-tasks/disable', { id: task });
    await assertTrueRecord(await waitFor(run.id, ended));
  },
  async 'same-chat'() {
    const conversation = await ordinaryConversation(NO_TOOLS + TOKEN_RULE);
    const prompt = 'This is a check of the scheduler. Do not use any tool. Reply with exactly: SAME CHAT PASS';
    const task = await setTask('same chat', prompt, { schedule: '* * * * *', target: 'same_chat', conversation });
    let sent = [];
    for (const deadline = Date.now() + 600_000; sent.length < 3; await sleep(2_000)) {
      assert.ok(Date.now() < deadline, 'fewer than three occurrences were sent in ten minutes');
      sent = (await runsOf(task)).filter((run) => run.sentAt !== null);
    }
    await api('/recurring-tasks/disable', { id: task });
    const done = [];
    for (const { id } of sent.slice(0, 3)) done.push(await waitFor(id, ended));
    for (const run of done) {
      assert.equal(run.conversation, conversation, 'a run went to a different conversation');
      assert.equal(run.textDigest, createHash('sha256').update(prompt).digest('hex'), 'the same-chat message is not the configured prompt');
      await assertTrueRecord(run, 'SAME CHAT PASS');
    }
    assert.equal(new Set(done.map((run) => run.messageId)).size, 3, 'two runs name the same message');
    assert.equal(new Set(done.flatMap((run) => run.turnMessageIds)).size, done.flatMap((run) => run.turnMessageIds).length, 'two runs claim the same message of ChatGPT');
  },
  async 'same-chat-busy'() {
    const conversation = await ordinaryConversation(NO_TOOLS + 'First write: ' + TOKEN + '. Then ' + LONG_TEXT + '.', ['streaming']);
    const task = await setTask('same chat busy', 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BUSY PASS', { target: 'same_chat', conversation });
    const run = await waitFor(await startRun(task), ended, 600_000);
    await assertTrueRecord(run, 'BUSY PASS');
    assert.equal(run.conversation, conversation);
    const { evidence } = await readRun(run.id);
    assert.ok(evidence.some((row) => row.status === 'waiting' && row.reason === 'chat_generating'), 'the run did not wait for the turn: ' + statusesOf(evidence).join(', '));
  },
  async 'control-plane'() {
    const yearly = (monthsAhead) => {
      const due = new Date(new Date().getFullYear(), new Date().getMonth() + monthsAhead, 1);
      return { schedule: '0 0 1 ' + (due.getMonth() + 1) + ' *', nextAt: due.getTime() };
    };
    for (const target of ['new_chat', 'same_chat']) {
      const first = yearly(5);
      const second = yearly(7);
      const shown = async (id) => (await api('/recurring-tasks')).body.tasks.filter((entry) => entry.task.id === id)
        .map(({ task, nextAt, runs }) => ({
          title: task.title, prompt: task.prompt, schedule: task.schedule, target: task.target,
          conversation: task.conversation, power: task.power, enabled: task.enabled, nextAt, runs,
        }));
      const wanted = {
        title: 'Scheduled work check: control plane ' + target + ' ' + randomUUID(), prompt: NO_TOOLS + TOKEN_RULE, schedule: first.schedule,
        target, conversation: target === 'same_chat' ? randomUUID() : null, power: 'Instant',
      };
      const id = await saveTask(wanted);
      const listed = { ...wanted, enabled: true, nextAt: first.nextAt, runs: [] };
      assert.deepEqual(await shown(id), [listed], 'the list does not show the created ' + target + ' task');

      const change = { title: wanted.title + ' changed', prompt: wanted.prompt + ' Changed.', schedule: second.schedule, power: 'Medium' };
      const changed = await api('/recurring-tasks/set', { id, ...change });
      assert.equal(changed.status, 200, 'the ' + target + ' task was not changed: ' + JSON.stringify(changed.body));
      const after = { ...listed, ...change, nextAt: second.nextAt };
      assert.deepEqual(await shown(id), [after], 'the list does not show the changed ' + target + ' task');

      for (const [action, rows] of [['disable', [{ ...after, enabled: false, nextAt: null }]], ['enable', [after]], ['delete', []]]) {
        const answer = await api('/recurring-tasks/' + action, { id });
        assert.equal(answer.status, 200, 'the ' + target + ' task did not take ' + action + ': ' + JSON.stringify(answer.body));
        assert.deepEqual(await shown(id), rows, 'the list does not show the ' + action + ' of the ' + target + ' task');
      }
      assert.deepEqual(await runsOf(id), [], 'the ' + target + ' task has a run, so a message could leave');
      note(target + ': created, listed, changed, disabled, enabled and deleted; no run');
    }
    const { connectorSchema } = (await api('/workstreams')).body;
    assert.ok(connectorSchema, 'ChatGPT has read no tool list since the service started. Refresh the connector first.');
    const { tools } = connectorSchema;
    assert.ok(tools.some((tool) => tool.name === 'workstream'), 'the tool list has no workstream tool');
    assert.deepEqual(tools.filter((tool) => /\bcron|schedul|recurring/i.test(JSON.stringify(tool))).map((tool) => tool.name), [],
      'the connector gives a worker a schedule action');
    note('the connector lists ' + tools.map((tool) => tool.name).join(', ') + '; none has a schedule action');
  },
  async 'window-end'() {
    const task = await setTask('window end', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *', model: 'a-model-that-chatgpt-does-not-have' });
    const occurrences = async () => {
      const { runs } = (await api('/recurring-tasks/runs?task=' + task + '&limit=100')).body;
      for (const run of runs) made.runs.add(run.id);
      return runs.sort((a, b) => a.scheduledAt - b.scheduledAt);
    };
    const until = async (label, test, limitMs) => {
      for (const deadline = Date.now() + limitMs; ; await sleep(2_000)) {
        const found = test(await occurrences());
        if (found) return found;
        assert.ok(Date.now() < deadline, label + ' did not happen in ' + limitMs / 1000 + ' s');
      }
    };
    const first = await until('the end of the first window', (runs) => runs[0] && ended(runs[0]) && runs[0], 210_000);
    assert.deepEqual([first.status, first.conversation, first.sentAt], ['not_sent', null, null], 'the first run is ' + first.status + ': ' + JSON.stringify(first.reasonFacts));
    assert.ok(first.finishedAt >= first.windowEndsAt, 'the first run ended before its window ended');
    const second = await until('a wait of the next occurrence', (runs) => runs.find((run) => run.scheduledAt === first.windowEndsAt && run.status === 'waiting'), 60_000);
    await api('/recurring-tasks/disable', { id: task });
    const stopped = await until('the end of the disabled run', (runs) => runs.find((run) => run.id === second.id && ended(run)), 60_000);
    assert.deepEqual([stopped.status, stopped.reason, stopped.sentAt], ['not_sent', 'task_changed', null]);
    await sleep(65_000);
    assert.ok((await occurrences()).every((run) => run.scheduledAt <= second.scheduledAt), 'a run started after the task was disabled');
  },
  async report() {
    const lines = (await api('/recurring-tasks/report?runs=6')).body.text.split('\n');
    let runs = 0;
    lines.forEach((line, index) => {
      if (!/^ {2}\d{4}-\d\d-\d\dT/.test(line)) return;
      runs++;
      const status = line.trim().split(/\s+/)[1];
      assert.ok([...TERMINAL, 'scheduled', 'waiting', 'sending', 'unresolved', 'sent', 'working'].includes(status), 'line ' + (index + 1) + ' has no status: ' + line);
      assert.ok(/^ {6}\S/.test(lines[index + 1] ?? ''), 'line ' + (index + 2) + ' is not a sentence: ' + lines[index + 1]);
      assert.ok(/^ {6}next: \S/.test(lines[index + 2] ?? ''), 'line ' + (index + 3) + ' is not the next action: ' + lines[index + 2]);
    });
    assert.ok(runs > 0, 'the report has no run');
    note(runs + ' runs in the report; each has a status, one sentence and the next action');
  },
  async 'app-down'() {
    const each = await setTask('app down', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *', enabled: false });
    await quietService(240_000);
    const lost = Math.floor(Date.now() / 60_000) * 60_000 + 120_000;
    while (Date.now() < lost - 15_000) await sleep(250);
    await api('/recurring-tasks/enable', { id: each });
    const once = await setTask('app down once', NO_TOOLS + TOKEN_RULE, { schedule: null, onceAt: lost });
    service('stop');
    note('stopped the service');
    try {
      while (Date.now() < lost + 25_000) await sleep(500);
    } finally {
      service('start');
    }
    await serviceBack();
    note('started the service');
    while (Date.now() < lost + 68_000) await sleep(500);
    await api('/recurring-tasks/disable', { id: each });
    const runs = await runsOf(each);
    assert.equal(runs.find((run) => run.scheduledAt === lost)?.status, 'missed', 'the occurrence in the outage was not missed');
    assert.ok(runs.some((run) => run.scheduledAt === lost + 60_000), 'the first occurrence after the outage has no run');
    const [late] = await runsOf(once);
    assert.equal(late?.scheduledAt, lost, 'the one-time task has no run of its instant');
    await assertTrueRecord(await waitFor(late.id, ended));
    note('the one-time occurrence started ' + Math.round((late.createdAt - lost) / 1000) + ' s late');
  },
  async restart() {
    const [at] = args;
    assert.ok(['sending', 'sent', 'working'].includes(at), 'give sending, sent or working');
    const working = at === 'working';
    assert.ok(!working || directory, 'give an approved directory for the claim, for example /chat-on-steroids/docs');
    const workstream = working ? 'scheduled-check-' + randomUUID().slice(0, 8) : null;
    const conversation = await ordinaryConversation(working
      ? 'This is a check of the scheduler. Call the Core workstream tool with action "start", workstream "' + workstream + '" and path "' + directory + '". Then reply with exactly: READY.'
      : NO_TOOLS + 'Reply with exactly: READY.');
    const task = await setTask('restart at ' + at, working
      ? 'This is a check of the scheduler. Call the Core sleep tool two times with 30 seconds and the workstream_id of your claim, one call after the other. Then ' + TOKEN_RULE
      : NO_TOOLS + 'First write: ' + TOKEN + '. Then ' + LONG_TEXT + '.', { target: 'same_chat', conversation, ...(working ? { workstream } : {}) });
    await quietService(180_000);
    const id = await startRun(task);
    const before = await waitFor(id, (run) => run.status === at, 180_000, 100);
    service('restart');
    note('restarted the service while the run was ' + at);
    await serviceBack();
    const run = await waitFor(id, ended, 600_000);
    note('statuses:', statusesOf((await readRun(id)).evidence).join(' -> '));
    if (at !== 'sending') assert.equal(run.messageId, before.messageId, 'the run names another message after the restart');
    assert.equal(run.conversation, conversation, 'the run went to a different conversation');
    await assertTrueRecord(run);
    assert.equal((await runsOf(task)).length, 1, 'the restart made another occurrence');
  },
  async burst() {
    const minutes = Number(args[0] ?? 10);
    const conversation = await ordinaryConversation(NO_TOOLS + TOKEN_RULE);
    const fresh = await setTask('burst new chat', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    const same = await setTask('burst same chat', 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BURST PASS',
      { schedule: '* * * * *', target: 'same_chat', conversation });
    for (const end = Date.now() + minutes * 60_000; Date.now() < end; await sleep(5_000)) for (const id of [fresh, same]) await runsOf(id);
    for (const id of [fresh, same]) await api('/recurring-tasks/disable', { id });
    let freshRuns;
    let sameRuns;
    for (const deadline = Date.now() + RUN_LIMIT_MS; ; await sleep(5_000)) {
      freshRuns = await runsOf(fresh);
      sameRuns = await runsOf(same);
      if ([...freshRuns, ...sameRuns].every(ended)) break;
      assert.ok(Date.now() < deadline, 'runs of the burst did not end in time');
    }
    const count = (runs) => JSON.stringify(Object.groupBy(runs, (run) => run.status), (key, value) => Array.isArray(value) ? value.length : value);
    note('new chat:', count(freshRuns), ' same chat:', count(sameRuns));
    assert.ok(freshRuns.length >= minutes - 1, 'only ' + freshRuns.length + ' new-chat runs in ' + minutes + ' minutes');
    for (const [runs, token] of [[freshRuns, TOKEN], [sameRuns, 'BURST PASS']]) {
      assert.equal(new Set(runs.map((run) => run.scheduledAt)).size, runs.length, 'a minute has two runs of one task');
      const sent = runs.filter((run) => run.sentAt !== null);
      assert.equal(new Set(sent.map((run) => run.messageId)).size, sent.length, 'two runs name one message');
      for (const run of sent) await assertTrueRecord((await readRun(run.id)).run, token);
      for (const run of runs.filter((entry) => entry.sentAt === null))
        assert.ok(['skipped', 'not_sent'].includes(run.status) && run.reason !== 'unknown_state', run.id + ' ended as ' + run.status + ' (' + run.reason + ')');
    }
    const conversations = freshRuns.map((run) => run.conversation).filter(Boolean);
    assert.equal(new Set(conversations).size, conversations.length, 'two new-chat runs name one conversation');
    assert.ok(sameRuns.every((run) => run.conversation === conversation), 'a same-chat run names another conversation');
  },
};

const body = checks[check];
if (!body) {
  console.error('Checks: ' + Object.keys(checks).join(', '));
  process.exit(2);
}
api = await bridge();
let failure = null;
try {
  await body();
} catch (error) {
  failure = error;
}
const left = [];
const tidy = async (label, answer) => {
  const { status, body: reply } = await answer.catch((error) => ({ status: 0, body: error.message }));
  if (status < 200 || status > 299) left.push(label + ': ' + JSON.stringify(reply));
};
const present = new Set((await api('/recurring-tasks')).body.tasks.map((entry) => entry.task.id));
for (const id of made.tasks) if (present.has(id)) await tidy('task ' + id, api('/recurring-tasks/delete', { id }));
let accepted = 0;
for (const id of made.runs) {
  const { run, evidence } = (await api('/recurring-tasks/run?id=' + id)).body;
  accepted += acceptedOperations(evidence).size;
  if (!run.temporary && run.conversation !== null && run.sentAt !== null) made.conversations.add(run.conversation);
  if (!ended(run)) left.push('run ' + id + ' is ' + run.status);
}
for (const id of made.conversations) await tidy('conversation ' + id, browserChat('/api/operation', { kind: 'archive', id }));
note(accepted + ' accepted messages of runs, ' + made.conversations.size + ' ordinary conversations archived');
if (left.length > 0) {
  note('LEFT BEHIND', left.join('; '));
  failure ??= new Error('the check left objects behind');
}
note(failure ? 'FAIL ' + check + ': ' + failure.message : 'PASS ' + check);
process.exit(failure ? 1 : 0);
