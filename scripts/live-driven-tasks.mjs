#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bridge } from './scheduled-work.mjs';

if (!process.argv.includes('--live')) {
  console.error('This script makes real ChatGPT conversations. Add --live to run it.');
  process.exit(2);
}
const [check, ...args] = process.argv.slice(2).filter((arg) => arg !== '--live');
let api = null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();
const note = (...parts) => console.log(`+${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s`, ...parts);
const made = { tasks: new Set(), racks: new Set(), runs: new Set(), chats: new Set(), names: new Set(), dirs: new Set() };
const STATE_DIR = process.env.COS_STATE_DIR ?? path.join(os.homedir(), '.config', 'chat-on-steroids', 'state');
const SERVICE = 'control-plane-chatgpt-connector.service';
const QUIET_MS = 60_000;
const MODES = ['driven', 'interactive', 'one-shot'];
const mode = args.find((arg) => MODES.includes(arg)) ?? 'driven';
const suffix = Math.random().toString(36).slice(2, 8);
const LONG_TURN = 'Use no tool and write no code. Write in plain text the numbers from 1 to 4000, one number per line, each followed by its English name and its Roman numeral, and nothing else. Then end the turn.';
const NUMBERS = 'write in plain text, without a tool, the numbers from 1 to 400, one number per line, each followed by its English name';
const NO_OTHER_WORK = 'This is a check of the driver of continually driven tasks. Do no other work, edit no file, and run no command.';

function workspaceDir() {
  const real = path.join(os.homedir(), '.cache', 'cos-driven-checks', suffix);
  mkdirSync(real, { recursive: true });
  made.dirs.add(real);
  return `/home/.cache/cos-driven-checks/${suffix}`;
}

function gitWorkspace() {
  const workspace = workspaceDir();
  const real = path.join(os.homedir(), workspace.replace(/^\/home\//, ''));
  execFileSync('git', ['init', '-q', real]);
  const git = (...words) => execFileSync('git', ['-C', real, '-c', 'user.name=check', '-c', 'user.email=check@example.invalid', ...words], { input: '' }).toString().trim();
  git('update-ref', 'HEAD', git('commit-tree', '-m', 'check workspace', git('hash-object', '-t', 'tree', '-w', '--stdin')));
  return workspace;
}

async function setDriven(body) {
  const answer = await api('/driven-tasks/set', { power: 'Instant', ...body });
  assert.equal(answer.status, 200, `the driven task was not saved: ${JSON.stringify(answer.body)}`);
  made.tasks.add(answer.body.task.id);
  return answer.body.task;
}

async function drives(taskId) {
  const listed = (await api('/driven-tasks?drives=40')).body.tasks.find((entry) => entry.task.id === taskId);
  assert.ok(listed, `the task ${taskId} is not listed`);
  return { ...listed, drives: [...listed.drives].sort((a, b) => a.createdAt - b.createdAt) };
}

async function until(label, read, limitMs) {
  const deadline = Date.now() + limitMs;
  let seen = '';
  for (;;) {
    const value = await read();
    const shown = JSON.stringify(value.shown);
    if (shown !== seen) { note(label, shown); seen = shown; }
    if (value.done) return value;
    assert.ok(Date.now() < deadline, `${label}: not reached in ${limitMs / 1000} s; last ${shown}`);
    await sleep(3_000);
  }
}

const shownOf = (listed) => ({ state: listed.state, drives: listed.drives.map((run) => `${run.drive?.kind}${run.drive?.state ? `(${run.drive.state})` : ''}:${run.status}`) });

const stepBrief = (workstream, count) => `${NO_OTHER_WORK}\n\nThe work has ${count} steps. Do exactly one step in each turn, then end the turn. ` +
  `Step k is: call the Core sleep tool once with 15 seconds, then reply with exactly the line "STEP k DONE" with the number k. ` +
  `Start with step 1. When a message asks you to continue, do the next step. After step ${count}, reply with exactly "ALL STEPS DONE" in each later turn and use no tool.`;

const declare = (statement) => 'call the Core workstream tool with action "done", the name of your workstream, the workstream_id of your claim and the statement "' +
  statement + '"; then reply with exactly "' + statement + '"';

async function browserChat(route, body) {
  const directory = path.join(process.env.XDG_RUNTIME_DIR, 'cos-browser-chat');
  assert.ok(existsSync(path.join(directory, 'http.sock')), 'the private chat API of the service does not run (' + path.join(directory, 'http.sock') + ')');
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

let directRequests = 0;
async function chatGPT(route, body) {
  const { accessToken, accountId, cookies } = JSON.parse(readFileSync(path.join(path.dirname(STATE_DIR), 'chatgpt-session.json'), 'utf8'));
  directRequests += 1;
  const response = await fetch('https://chatgpt.com' + route, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    headers: {
      authorization: 'Bearer ' + accessToken, 'chatgpt-account-id': accountId, 'content-type': 'application/json',
      cookie: Object.entries(cookies).map(([name, value]) => name + '=' + value).join('; '),
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
      origin: 'https://chatgpt.com', referer: 'https://chatgpt.com/',
    },
  });
  assert.equal(response.status, 200, 'ChatGPT answered ' + response.status + ' for ' + route);
  return await response.json();
}

async function chatRecord(conversation) {
  assert.ok(conversation, 'the work has no conversation');
  const body = await chatGPT('/backend-api/conversation/' + conversation);
  const shown = (message) => message && message.metadata?.is_visually_hidden_from_conversation !== true &&
    !['user_editable_context', 'model_editable_context'].includes(message.content?.content_type);
  const branch = [];
  for (let key = body.current_node; key; key = body.mapping[key].parent) if (shown(body.mapping[key].message)) branch.unshift(body.mapping[key].message);
  const turns = [];
  for (const message of branch) {
    if (message.author.role === 'user') turns.push({ text: message.content.parts.join('\n').trim(), at: message.create_time * 1000, replies: [] });
    else turns.at(-1)?.replies.push(message);
  }
  return {
    current: body.current_node,
    accepted: Object.values(body.mapping).filter((node) => shown(node.message) && node.message.author.role === 'user').length,
    turns: turns.map(({ text, at, replies }) => {
      const last = replies.at(-1);
      return { text, at, reply: replies.filter((message) => message.recipient === 'all').flatMap((message) => message.content?.parts ?? []).join('\n'),
        endedAt: last ? (last.update_time ?? last.create_time) * 1000 : null,
        interrupted: last?.metadata?.finish_details?.type === 'interrupted',
        healthy: last?.status === 'finished_successfully' && last.metadata?.finish_details?.type !== 'interrupted' };
    }),
  };
}

async function interrupt(conversation) {
  assert.ok(conversation, 'the work has no conversation to interrupt');
  await chatGPT('/backend-api/stop_conversation', { conversation_id: conversation });
  note('ChatGPT interrupted the turn; no stop went to the service');
}

async function begin(title, brief, extra = {}) {
  const name = `driven-check-${suffix}${made.names.size === 0 ? '' : `-${made.names.size}`}`;
  const kind = extra.mode ?? mode;
  const { mode: _kind, conversation = null, ...rest } = extra;
  made.names.add(name);
  const workspace = workspaceDir();
  const text = NO_OTHER_WORK + '\n\n' + brief;
  if (kind === 'driven') {
    const task = await setDriven({ title: 'Driven check: ' + title, workstream: name, workspace, brief: text, ...(conversation === null ? {} : { conversation }), ...rest });
    return { kind, name, brief: text, task: task.id };
  }
  if (kind === 'one-shot') {
    const saved = await api('/recurring-tasks/set', { title: 'Driven check: ' + title, prompt: text, schedule: '0 0 1 1 *', power: 'Instant', workspace,
      ...(conversation === null ? { target: 'new_chat' } : { target: 'same_chat', conversation, workstream: name, continuationPrompt: text }) });
    assert.equal(saved.status, 200, 'the one-shot was not saved: ' + JSON.stringify(saved.body));
    made.racks.add(saved.body.task.id);
    const run = await api('/recurring-tasks/run', { id: saved.body.task.id });
    assert.equal(run.status, 200, 'the one-shot did not start: ' + JSON.stringify(run.body));
    made.runs.add(run.body.run.id);
    return { kind, name: run.body.run.workstream, brief: text, task: saved.body.task.id, run: run.body.run.id };
  }
  const operation = randomUUID();
  const claim = 'Before your first other connector call, call the Core workstream tool with action "start", workstream "' + name + '" and path "' + workspace +
    '", and use the returned workstream_id in each other call.';
  const parentId = conversation === null ? null : (await chatRecord(conversation)).current;
  const sent = await browserChat('/api/send', { kind: 'next', operation, conversationId: conversation, parentId, text: text + '\n\n' + claim, power: 'instant' });
  assert.equal(sent.status, 202, 'the interactive message was not taken: ' + JSON.stringify(sent.body));
  return { kind, name, brief: text, operation };
}

async function look(work) {
  const listed = (await api('/workstreams')).body;
  const row = [...listed.workstreams, ...listed.workers].filter((entry) => entry.logicalWorkstream === work.name).at(-1) ?? null;
  if (row !== null) work.row = row;
  if (work.kind === 'interactive') {
    const { status, body } = await browserChat('/api/outcome?id=' + work.operation);
    assert.equal(status, 200, JSON.stringify(body));
    const chat = row?.conversationId ?? body.chat;
    if (chat !== null) { work.chat = chat; made.chats.add(chat); }
    return { chat, runs: [], sends: body.acceptedAt ? 1 : 0, running: body.acceptedAt !== null && body.outcome?.terminal !== true,
      claimed: (row?.lastSuccessfulToolAt ?? 0) > 0, ended: body.outcome?.terminal === true, shown: { state: body.state, row: row?.phase, done: row?.lastCompletion?.statement } };
  }
  const runs = work.kind === 'driven' ? (await drives(work.task)).drives
    : (await api('/recurring-tasks/runs?task=' + work.task + '&limit=40')).body.runs.sort((a, b) => a.createdAt - b.createdAt);
  for (const run of runs) if (work.kind === 'one-shot') made.runs.add(run.id);
  const last = runs.at(-1);
  const chat = last?.conversation ?? null;
  if (chat !== null) { work.chat = chat; made.chats.add(chat); }
  return { chat, runs, sends: runs.filter((run) => run.sentAt !== null).length, running: ['sent', 'working'].includes(last?.status),
    claimed: last !== undefined && last.firstCallAt !== null, ended: last?.status === 'finished',
    shown: { runs: runs.map((run) => (run.drive?.kind ?? 'message') + ':' + run.status), done: work.row?.lastCompletion?.statement } };
}

const reach = (label, work, test, limitMs = 300_000) => until(label, async () => {
  const seen = await look(work);
  return { ...seen, done: Boolean(test(seen)) };
}, limitMs);

const declared = (work, statement) => (seen) => work.row?.lastCompletion?.statement === statement ||
  (work.kind === 'one-shot' && seen.runs.some((run) => run.status === 'finished' && (run.finalAnswerExcerpt ?? '').includes(statement)));

const invocationOf = (work) => work.row ? { revision: work.row.assignment.revision, episode: work.row.assignment.episode } : null;

async function quietRecord(work, accepted) {
  const before = await look(work);
  note('waiting ' + QUIET_MS / 1000 + ' s to see that no other message leaves');
  await sleep(QUIET_MS);
  const after = await look(work);
  assert.equal(after.sends, before.sends, 'the service sent ' + (after.sends - before.sends) + ' more messages');
  const record = await chatRecord(work.chat);
  assert.equal(record.accepted, accepted, "ChatGPT's record has " + record.accepted + ' messages of this work, not ' + accepted);
  return record;
}

async function assertRecovered(work, held, record) {
  const now = invocationOf(work);
  if (held !== null) assert.deepEqual(now, held, 'the recovery started another invocation');
  if (work.kind === 'driven') {
    const { runs } = await look(work);
    assert.deepEqual(runs.map((run) => run.drive.kind), ['opening', 'rescue'], 'the second drive is not the recovery of the first');
  } else if (work.kind === 'one-shot') assert.equal((await look(work)).runs.length, 1, 'the recovery made another occurrence of the schedule');
  assert.ok(record.turns[0].interrupted, "ChatGPT's record does not show the interrupted turn");
  assert.notEqual(record.turns[1].text, work.brief, 'the recovery sent the brief as a new assignment');
}

const service = (...words) => execFileSync('systemctl', ['--user', ...words, SERVICE], { encoding: 'utf8' }).trim();

async function onlyThisWork() {
  const driven = (await api('/driven-tasks')).body.tasks.filter((entry) => entry.task.enabled && !made.tasks.has(entry.task.id) && !['finished', 'stopped'].includes(entry.state));
  const runs = (await api('/recurring-tasks/runs?limit=500')).body.runs.filter((run) => ['waiting', 'sending', 'unresolved', 'sent', 'working'].includes(run.status));
  const sends = (await browserChat('/api/sends')).body.items
    .filter((item) => !['notSent', 'refused', 'recoveryEnded', 'unknownAnswer', 'terminalConfirmed'].includes(item.state));
  assert.equal(driven.length + runs.length + sends.length, 0,
    'this check stops the service or its connections, and other work is active: ' + driven.length + ' driven tasks, ' + runs.length + ' runs, ' + sends.length + ' sends. Nothing was sent');
}

async function serviceBack() {
  for (const deadline = Date.now() + 120_000; ; await sleep(1_000)) {
    const found = await bridge().catch((error) => { assert.ok(Date.now() < deadline, error.message); return null; });
    if (found !== null && (await found('/workstreams')).status === 200) { api = found; return; }
  }
}

async function freezeAtDispatch(work) {
  for (const deadline = Date.now() + 120_000; ; await sleep(50)) {
    const [run] = (await drives(work.task)).drives;
    const evidence = run ? (await api('/recurring-tasks/run?id=' + run.id)).body.evidence : [];
    assert.ok(!evidence.some((row) => row.to === 'sent'), 'the service recorded the acceptance before the check froze it; the case did not get its input');
    if (evidence.some((row) => row.facts.stage === 'request_dispatch_started')) break;
    assert.ok(Date.now() < deadline, 'no send request left the service');
  }
  await sleep(300);
  service('kill', '--signal=SIGSTOP');
  note('the service is frozen; ChatGPT takes the request');
  await sleep(5_000);
}

function dropConnections() {
  const members = new Set(readFileSync('/sys/fs/cgroup' + service('show', '--property=ControlGroup', '--value') + '/cgroup.procs', 'utf8').trim().split('\n'));
  const lines = execFileSync('ss', ['-tnpH', 'state', 'established', 'dport = :443'], { encoding: 'utf8' }).trim().split('\n');
  const own = lines.filter((line) => [...line.matchAll(/pid=(\d+)/g)].some(([, pid]) => members.has(pid)));
  assert.ok(own.length > 0, 'the service has no open connection to drop');
  for (const line of own) {
    const port = line.trim().split(/\s+/)[2].split(':').at(-1);
    execFileSync('sudo', ['-n', 'ss', '-K', '-tn', 'sport = :' + port + ' and dport = :443']);
  }
  note('dropped ' + own.length + ' connections of the service');
}

async function reconciled(work) {
  const [run] = (await look(work)).runs;
  const states = (await api('/recurring-tasks/run?id=' + run.id)).body.evidence.filter((row) => row.to !== null);
  const lost = states.findIndex((row) => row.to === 'unresolved');
  const found = states.findIndex((row, index) => index > lost && row.to === 'sent');
  assert.ok(lost >= 0 && found > lost, 'the drive was not unresolved and then sent: ' + states.map((row) => row.to).join(', '));
  assert.equal(states[found].source, 'chatgpt_records', "the acceptance does not come from ChatGPT's records");
}

async function requestCounts() {
  if (made.chats.size === 0) return note('requests to ChatGPT: 0 messages, 0 others');
  const file = path.join(STATE_DIR, 'core.sqlite');
  assert.ok(existsSync(file), 'the request records of the service do not exist (' + file + '); #11 T010 puts the sends of all modes there');
  const db = new DatabaseSync(file, { readOnly: true });
  const marks = [...made.chats].map(() => '?').join(',');
  const byClass = (rows) => Object.fromEntries(rows.map((row) => [row.class, row.n]));
  const counts = byClass(db.prepare('select class, count(*) as n from chat_requests where started >= ? and operation in ' +
    "(select operation from chat_operations where json_extract(receipt, '$.chat') in (" + marks + ')) group by class').all(started, ...made.chats));
  const all = byClass(db.prepare('select class, count(*) as n from chat_requests where started >= ? group by class').all(started));
  db.close();
  assert.ok(counts.send > 0, 'the request records of the service name no message of these conversations; #11 T010 puts the sends of all modes there');
  const { send = 0, ...others } = counts;
  note('requests to ChatGPT: ' + send + ' messages, ' + Object.values(others).reduce((sum, n) => sum + n, 0) + ' others ' + JSON.stringify(others) +
    '; all requests of the service since the check started, with synchronization and other work: ' + JSON.stringify(all) + '; the check itself made ' + directRequests + ' direct reads or interruptions');
}

async function refusedBeside(id, title, conversation) {
  const rack = await api('/recurring-tasks/set', { title: 'Driven check: rack task in a driven chat', prompt: 'unused', schedule: '0 0 1 1 *', target: 'same_chat', conversation,
    power: 'Instant', enabled: false });
  if (rack.status === 200) made.racks.add(rack.body.task.id);
  const second = await api('/driven-tasks/set', { title: 'Driven check: second driver', workstream: `driven-check-${suffix}-second`, brief: 'unused', conversation, power: 'Instant', enabled: false });
  if (second.status === 200) made.tasks.add(second.body.task.id);
  for (const [name, answer] of [['rack task', rack], ['second driven task', second]]) {
    assert.equal(answer.status, 409, 'the ' + name + ' was not refused as held: ' + JSON.stringify(answer.body));
    assert.ok(answer.body.error.includes(id) && answer.body.error.includes(title), 'the refusal of the ' + name + ' does not name the holder: ' + answer.body.error);
    note('refused the ' + name + ':', answer.body.error);
  }
}

const INPUTS = { 'app-down': /^(healthy|failed|uncertain)$/, 'carry-over': /^[0-9a-f]{8}-[0-9a-f-]{27}$/ };
const WAITS = {
  steps: 'T006', done: 'T006', 'done-interrupted': 'T012', healthy: 'T006', interruption: 'T012', 'owner-stall': 'T012', 'default-stall': 'T012', 'owner-stop': 'T012',
  concurrent: 'T012 and T019', 'lost-stream': '#11 T010 and T012', 'app-down': '#11 T010 and T012', reset: 'T006', adopt: '#11 T010 and T006', 'carry-over': '#11 T011 and T014',
  report: 'T013', migration: 'the installed service; T017 and T018 add their workstreams after the decision of the owner',
};

const checks = {
  async steps() {
    const workstream = `driven-check-${suffix}`;
    made.names.add(workstream);
    const task = await setDriven({ title: 'Driven check: steps', workstream, workspace: workspaceDir(), brief: stepBrief(workstream, 4), stallMinutes: 3 });
    const work = { kind: 'driven', name: workstream, task: task.id };
    await reach('step four runs', work, (seen) => seen.sends === 4 && seen.running, 480_000);
    await api('/driven-tasks/disable', { id: task.id });
    const end = await reach('step four ended', work, (seen) => seen.runs.every((run) => run.status === 'finished'), 240_000);
    assert.equal(new Set(end.runs.map((run) => run.conversation)).size, 1, 'the drives went to more than one conversation');
    const record = await quietRecord(work, 4);
    for (const [index, turn] of record.turns.entries()) {
      assert.ok(turn.healthy, 'the turn of step ' + (index + 1) + ' did not end by itself');
      assert.ok(turn.reply.includes('STEP ' + (index + 1) + ' DONE'), 'turn ' + (index + 1) + ' did not do its step: ' + turn.reply.slice(-200));
    }
    const gaps = record.turns.slice(1).map((turn, index) => Math.round((turn.at - record.turns[index].endedAt) / 1000));
    note("seconds from each turn end to the next message in ChatGPT's record:", gaps.join(', '));
    assert.ok(gaps.every((gap) => gap <= 60), 'a continuation came later than one minute after the turn end: ' + gaps.join(', '));
  },
  async 'worker-launch'() {
    const workstream = `driven-check-${suffix}`;
    const label = `check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: worker launch', workstream, workspace: workspaceDir(), stallMinutes: 10,
      brief: `${NO_OTHER_WORK}\n\nDo these steps in this turn. 1. Call the Core agents tool with action "spawn" and one worker: label "${label}", ` +
        'task "Reply with exactly WORKER-OK. Then call the Core agents tool with action finish and the result WORKER-OK." ' +
        `2. Call the Core workstream tool with action "done", your workstream "${workstream}", the workstream_id of your claim and the statement "SPAWNED". ` +
        '3. Reply with exactly "SPAWNED".',
    });
    const swarm = () => JSON.parse(readFileSync(path.join(os.homedir(), '.config/chat-on-steroids/state/swarm.json'), 'utf8'));
    const worker = () => [...swarm().runs, ...swarm().dormantRuns].flatMap((run) => run.agents).map((agent) => agent.info).find((info) => info.label === label) ?? null;
    const end = await until('worker-launch', async () => {
      const info = worker();
      return { done: info !== null && (info.state === 'failed' || info.result === 'WORKER-OK'),
        shown: info ? { state: info.state, conversation: info.conversationId, delivered: info.delivered } : 'no worker yet', info };
    }, 600_000);
    note('worker-launch', end.info.state, (end.info.result ?? '').slice(0, 300));
    assert.notEqual(end.info.state, 'failed', `the worker launch failed: ${String(end.info.result ?? '').slice(0, 400)}`);
    const bound = await until('worker chat recorded', async () => {
      const info = worker();
      return { done: info.conversationId !== null || info.state === 'failed', shown: { state: info.state, conversation: info.conversationId }, info };
    }, 90_000).catch(() => ({ info: worker() }));
    assert.ok(bound.info.conversationId, `the worker finished (${bound.info.state}, ${bound.info.result}) and 90 s later the app had recorded no chat for it, so it cannot wake it again`);
  },
  async 'worker-wake'() {
    const workstream = `driven-check-${suffix}`;
    const label = `check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: worker wake', workstream, workspace: workspaceDir(), stallMinutes: 10,
      brief: `${NO_OTHER_WORK}\n\nDo these steps in this turn. 1. Call the Core agents tool with action "spawn" and one worker: label "${label}", ` +
        'task "Reply with exactly WORKER-OK. Then call the Core agents tool with action finish and the result WORKER-OK. ' +
        'When a later message asks you to, call the Core agents tool with action finish and the result WOKE-OK." ' +
        '2. Reply with exactly "SPAWNED". Do not call the workstream tool with action done.',
      continuation: `${NO_OTHER_WORK}\n\nCall the Core agents tool with action "status". ` +
        `If the worker "${label}" has finished with the result WORKER-OK, call the Core agents tool with action "message" to that worker with the text ` +
        '"Call the Core agents tool with action finish and the result WOKE-OK." and reply with exactly "MESSAGED". ' +
        `If it has finished with the result WOKE-OK, call the Core workstream tool with action "done", your workstream "${workstream}", the workstream_id of your claim and the statement "WOKEN", and reply with exactly "WOKEN". ` +
        'Otherwise reply with exactly "WAITING".',
    });
    const swarm = () => JSON.parse(readFileSync(path.join(os.homedir(), '.config/chat-on-steroids/state/swarm.json'), 'utf8'));
    const worker = () => [...swarm().runs, ...swarm().dormantRuns].flatMap((run) => run.agents).map((agent) => agent.info).find((info) => info.label === label) ?? null;
    let woken = false;
    const end = await until('worker-wake', async () => {
      const info = worker();
      if (info?.state === 'waking') woken = true;
      const fellBack = woken && info?.state === 'sleeping' && info.result === 'WORKER-OK';
      return { done: info !== null && (info.state === 'failed' || info.result === 'WOKE-OK' || fellBack), fellBack,
        shown: info ? { state: info.state, result: info.result, conversation: info.conversationId } : 'no worker yet', info };
    }, 900_000);
    assert.ok(!end.fellBack, 'the first wake did not deliver: the worker went from waking back to sleeping without the message');
    assert.equal(end.info.result, 'WOKE-OK', `the worker was not woken: ${end.info.state}, ${String(end.info.result ?? '').slice(0, 300)}`);
    assert.ok(task.id);
  },
  async 'stop-request'() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: stop request', workstream, workspace: workspaceDir(), stallMinutes: 30, power: 'High',
      brief: `${NO_OTHER_WORK}\n\n${LONG_TURN}`,
    });
    await until('turn streaming', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.some((run) => ['sent', 'working'].includes(run.status) && run.firstReply !== null), shown: shownOf(listed), listed };
    }, 240_000);
    const requests = [];
    const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
    const sockets = list.filter((target) => target.type === 'page' && target.url.startsWith('https://chatgpt.com/')).map((target) => {
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Network.enable' }));
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.method !== 'Network.requestWillBeSent') return;
        const request = message.params.request;
        if (request.method !== 'GET' && request.url.includes('/backend-api/'))
          requests.push({ page: target.url.slice(0, 60), method: request.method, path: new URL(request.url).pathname, body: (request.postData ?? '').slice(0, 300) });
      };
      return socket;
    });
    await sleep(2_000);
    const stopped = await api('/driven-tasks/stop', { id: task.id });
    await sleep(15_000);
    for (const socket of sockets) socket.close();
    note('stop-request', JSON.stringify(stopped.body).slice(0, 300));
    note('requests during the stop', JSON.stringify(requests, null, 1));
    assert.equal(stopped.body?.outcome?.kind, 'stopped', `the driver could not stop the turn: ${JSON.stringify(stopped.body)}`);
  },
  async 'stop-after-restart'() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: stop after restart', workstream, workspace: workspaceDir(), stallMinutes: 30, power: 'High',
      brief: `${NO_OTHER_WORK}\n\n${LONG_TURN}`,
    });
    await until('turn streaming', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.some((run) => ['sent', 'working'].includes(run.status) && run.firstReply !== null), shown: shownOf(listed), listed };
    }, 240_000);
    execFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'restart-when-quiet.sh'), ['120'], { stdio: 'inherit' });
    api = await bridge();
    const stopped = await api('/driven-tasks/stop', { id: task.id });
    note('stop-after-restart', stopped.body);
    assert.equal(stopped.body?.outcome?.kind, 'stopped', `after a restart of the app the driver could not stop the turn: ${JSON.stringify(stopped.body)}`);
  },
  async 'state-command'() {
    const workstream = `driven-check-${suffix}`;
    const mark = `STATE-${suffix}`;
    const answer = await api('/driven-tasks/set', {
      power: 'Instant', title: 'Driven check: state command', workstream, workspace: workspaceDir(), stallMinutes: 3,
      brief: stepBrief(workstream, 2), continuation: 'Continue.', stateCommand: `printf '%s\\n' '${mark}'; pwd`,
    });
    assert.equal(answer.status, 200, `the driven task was not saved: ${JSON.stringify(answer.body)}`);
    made.tasks.add(answer.body.task.id);
    const end = await until('state-command', async () => {
      const listed = await drives(answer.body.task.id);
      return { done: listed.drives.length > 1, shown: shownOf(listed), listed };
    }, 300_000);
    const opening = end.listed.drives[0].drive?.text ?? '';
    const continuation = end.listed.drives[1].drive?.text ?? '';
    note('state-command', opening.slice(-120), '|', continuation);
    assert.ok(opening.includes(mark), `the opening drive does not carry the output of the task's state command: ${opening.slice(-300)}`);
    assert.equal(continuation, 'Continue.', 'a continuation drive of a chat that already has its context must say only the continuation');
  },
  async 'unread-stream'() {
    const others = (await api('/driven-tasks')).body.tasks.filter((entry) => entry.task.enabled && !entry.task.title.startsWith('Driven check'));
    assert.equal(others.length, 0, `this check stops the browser, which stops the reads of every driven task; it runs only when no other driven task is enabled: ${others.map((entry) => entry.task.title).join(', ')}`);
    const workstream = `driven-check-${suffix}`;
    const workspace = gitWorkspace();
    const task = await setDriven({
      title: 'Driven check: unread stream', workstream, workspace, stallMinutes: 5,
      brief: 'This is a check of the driver of continually driven tasks. Do no other work and edit no file.\n\n' +
        `Call the Core exec_command tool once with cmd "sleep 150; echo SLEPT", workdir "${workspace}" and yield_time_ms 30000; while it says ` +
        'that the process still runs, call the Core write_stdin tool with its session id, chars "" and yield_time_ms 30000; when it has printed ' +
        `SLEPT, call the Core workstream tool with action "done", your workstream "${workstream}", the workstream_id of your claim and the ` +
        'statement "SLEPT", then reply with exactly "SLEPT".',
    });
    await until('turn running', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.some((run) => run.status === 'working' && Date.now() - run.sentAt > 20_000), shown: shownOf(listed), listed };
    }, 240_000);
    execFileSync('systemctl', ['--user', 'stop', 'chat-on-steroids-browser.service']);
    note('stopped the browser');
    let listed;
    try {
      await new Promise((resolve) => setTimeout(resolve, 45_000));
      listed = await drives(task.id);
    } finally {
      execFileSync('systemctl', ['--user', 'start', 'chat-on-steroids-browser.service']);
      note('started the browser');
    }
    assert.equal(listed.drives.length, 1,
      `while the browser was down and the turn ran, the driver made ${listed.drives.length - 1} more drives: ` +
      listed.drives.map((run) => `${run.drive?.kind}:${run.status}`).join(', '));
    const end = await until('unread-stream', async () => {
      const now = await drives(task.id);
      return { done: now.state === 'finished', shown: shownOf(now), listed: now };
    }, 420_000);
    assert.equal(end.listed.task.driven.finished.statement, 'SLEPT');
  },
  async 'one-drive'() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: one drive', workstream, workspace: workspaceDir(), brief: stepBrief(workstream, 2), stallMinutes: 3,
    });
    await until('opening sent', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.some((run) => ['sent', 'working', 'finished'].includes(run.status)), shown: shownOf(listed), listed };
    }, 180_000);
    await api('/driven-tasks/disable', { id: task.id });
    await until('opening finished while disabled', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.every((run) => run.status === 'finished'), shown: shownOf(listed), listed };
    }, 240_000);
    await Promise.all([api('/driven-tasks/enable', { id: task.id }), api('/driven-tasks/enable', { id: task.id })]);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    const listed = await drives(task.id);
    note('one-drive', shownOf(listed));
    const after = listed.drives.slice(1);
    assert.equal(after.length, 1, `two examinations after one ended turn made ${after.length} drives: ${after.map((run) => `${run.drive?.kind}:${run.status}`).join(', ')}`);
  },
  async 'turn-ends'() {
    const workstream = `driven-check-${suffix}`;
    const workspace = gitWorkspace();
    const task = await setDriven({
      title: 'Driven check: turn ends', workstream, workspace, stallMinutes: 5,
      brief: 'This is a check of the driver of continually driven tasks. Do no other work and edit no file.\n\n' +
        'The work has 2 steps. Do exactly one step in each turn, then end the turn. Step k is: call the Core exec_command tool once with ' +
        `cmd "sleep S; echo SLEPT", where S is 130 in step 1 and 300 in step 2, workdir "${workspace}" and yield_time_ms 30000; while it says that the process still runs, call the Core ` +
        'write_stdin tool with its session id, chars "" and yield_time_ms 30000; when it has printed SLEPT, reply with exactly the line ' +
        '"STEP k DONE" with the number k. Start with step 1. When a message asks you to continue, do the next step. After step 2, call the ' +
        `Core workstream tool with action "done", your workstream "${workstream}", the workstream_id of your claim and the statement "SLEPT 2", ` +
        'then reply with exactly "ALL STEPS DONE".',
    });
    const end = await until('turn-ends', async () => {
      const listed = await drives(task.id);
      const sent = listed.drives.filter((run) => run.sentAt !== null);
      for (let i = 1; i < sent.length; i++) {
        const before = sent[i - 1];
        const after = sent[i];
        const running = ['sent', 'working'].includes(after.status) && Date.now() - after.sentAt > 240_000;
        assert.ok(!running || ['finished', 'rejected', 'not_sent'].includes(before.status),
          `drive ${before.id} is still ${before.status} while the next drive ${after.id} has run for ` +
          `${Math.round((Date.now() - after.sentAt) / 1000)} s in the same conversation: the record of an ended turn did not end`);
      }
      return { done: listed.state === 'finished', shown: shownOf(listed), listed };
    }, 900_000);
    assert.equal(end.listed.task.driven.finished.statement, 'SLEPT 2');
  },
  async done() {
    const work = await begin('done', 'The work has two steps, one in each turn. Step 1: call the Core sleep tool once with 5 seconds, then reply with exactly "STEP 1 DONE". ' +
      'Step 2, in the next turn: ' + declare('TWO STEPS DONE') + '.', { mode: 'driven', stallMinutes: 3 });
    await reach('done', work, declared(work, 'TWO STEPS DONE'), 420_000);
    const listed = await until('the task is finished', async () => {
      const task = await drives(work.task);
      return { done: task.state === 'finished', shown: shownOf(task), task: task.task };
    }, 60_000);
    assert.equal(listed.task.driven.finished.statement, 'TWO STEPS DONE');
    await quietRecord(work, 2);
  },
  async 'done-interrupted'() {
    const work = await begin('done interrupted', 'Do this in one turn. First ' + declare('DECLARED').split('; then')[0] + '. Then ' + NUMBERS + '.');
    await reach('declared', work, (seen) => seen.running && work.row?.lastCompletion?.statement === 'DECLARED');
    await interrupt(work.chat);
    const record = await quietRecord(work, 1);
    assert.ok(record.turns[0].interrupted, "ChatGPT's record does not show the interrupted turn");
  },
  async 'not-a-schedule'() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: not a schedule', workstream, workspace: workspaceDir(), stallMinutes: 3,
      brief: `${NO_OTHER_WORK}\n\nDo these steps in this turn. 1. Call the Core cron tool with action "list" and the workstream_id of your claim. ` +
        '2. For each id that the list shows, call the Core cron tool with action "remove", that id and the workstream_id of your claim. ' +
        `3. Call the Core workstream tool with action "done", your workstream "${workstream}", the workstream_id of your claim and the statement "CHECKED". ` +
        '4. Reply with exactly "CHECKED" and the text that the cron list gave.',
    });
    const end = await until('not-a-schedule', async () => {
      const listed = (await api('/driven-tasks?drives=10')).body.tasks.find((entry) => entry.task.id === task.id);
      if (!listed) return { done: true, shown: 'the driven task is gone', listed: null };
      return { done: listed.state === 'finished', shown: shownOf(listed), listed };
    }, 420_000);
    assert.ok(end.listed !== null, 'the cron tool removed the driven task of the chat');
    assert.equal(end.listed.task.driven.finished.statement, 'CHECKED');
  },
  async healthy() {
    const tools = args.includes('tools') ? 'call the Core sleep tool once with 5 seconds, then ' : 'use no connector tool and ';
    const work = await begin('healthy', 'In every turn, ' + tools + 'reply with exactly "NOT COMPLETE: two parts remain".',
      mode === 'driven' ? { stallMinutes: 3, continuation: 'Continue with the next part.' } : {});
    if (mode === 'driven') {
      await reach('third turn', work, (seen) => seen.sends === 3, 420_000);
      await api('/driven-tasks/disable', { id: work.task });
    }
    const end = await reach('healthy end', work, (seen) => seen.ended);
    const record = await quietRecord(work, mode === 'driven' ? 3 : 1);
    assert.ok(record.turns.every((turn) => turn.healthy), "ChatGPT's record shows a turn that did not end by itself");
    if (mode === 'driven') {
      assert.deepEqual(end.runs.map((run) => run.drive.kind), ['opening', 'continuation', 'continuation'], 'a healthy turn was handled as a failure');
      for (const turn of record.turns.slice(1)) assert.equal(turn.text, 'Continue with the next part.', 'the message is not the configured continuation');
    }
  },
  async interruption() {
    const restart = args.includes('restart');
    const beforeClaim = args.includes('before-claim');
    if (restart) await onlyThisWork();
    const work = await begin('interruption', 'Do this in one turn. First, ' + (beforeClaim ? 'before any connector call, ' + NUMBERS : 'call the Core sleep tool once with 90 seconds') +
      '. Then ' + declare('RECOVERED') + '.', mode === 'driven' ? { stallMinutes: 10 } : {});
    await reach('the turn runs ' + (beforeClaim ? 'before' : 'after') + ' the claim', work, (seen) => seen.running && seen.chat !== null && seen.claimed === !beforeClaim);
    if (beforeClaim) {
      await sleep(4_000);
      assert.equal((await look(work)).claimed, false, 'the model claimed before the interruption; the case did not get its input');
    } else await sleep(5_000);
    const held = invocationOf(work);
    if (restart) service('stop');
    try {
      await interrupt(work.chat);
    } finally {
      if (restart) { service('start'); await serviceBack(); }
    }
    await reach('recovered', work, declared(work, 'RECOVERED'), 480_000);
    await assertRecovered(work, held, await quietRecord(work, 2));
  },
  async 'owner-stall'() {
    const work = await begin('owner stall limit', 'Do this in one turn. First, call the Core sleep tool once with 240 seconds. Then reply with exactly "WAITED". ' +
      'When a later message comes, do not call the sleep tool: ' + declare('RECOVERED') + '.', { mode: 'driven', stallMinutes: 1 });
    await reach('the call runs', work, (seen) => seen.running && seen.claimed);
    const held = invocationOf(work);
    await reach('recovered', work, declared(work, 'RECOVERED'), 480_000);
    const record = await quietRecord(work, 2);
    await assertRecovered(work, held, record);
    const rescue = (await look(work)).runs[1];
    assert.match(JSON.stringify({ state: rescue.drive.state, evidence: rescue.drive.evidence }), /stall/i, 'the recovery does not record the stall limit as the cause of the stop');
  },
  async 'default-stall'() {
    const work = await begin('default stall limit', 'In your first turn, call the Core sleep tool once with 280 seconds, then reply with exactly "WAITED". ' +
      'When a later message comes, ' + declare('CONTINUED') + '.', { mode: 'driven' });
    const { task } = await drives(work.task);
    const running = await reach('the turn runs', work, (seen) => seen.running && seen.claimed);
    const [first] = running.runs;
    await reach('continued', work, declared(work, 'CONTINUED'), 600_000);
    const record = await quietRecord(work, 2);
    assert.ok(record.turns[0].healthy, 'the turn did not end by itself after the default stall limit expired');
    assert.ok(record.turns[0].endedAt - first.sentAt > task.driven.stallMinutes * 60_000, 'the turn ended before the default stall limit; the case did not get its input');
    const { runs } = await look(work);
    assert.deepEqual(runs.map((run) => run.drive.kind), ['opening', 'continuation'], 'the default stall limit caused more than a read');
    const { evidence } = (await api('/recurring-tasks/run?id=' + first.id)).body;
    assert.ok(evidence.some((row) => row.source === 'chatgpt_records' && row.at >= first.sentAt + task.driven.stallMinutes * 60_000 && row.at < record.turns[0].endedAt),
      "the expired default stall limit caused no read of ChatGPT's records");
  },
  async 'owner-stop'() {
    const work = await begin('owner stop', 'Do this in one turn: ' + NUMBERS + '. Then ' + declare('NOT STOPPED') + '.', mode === 'driven' ? { stallMinutes: 3 } : {});
    const seen = await reach('the turn runs', work, (now) => now.running && now.chat !== null);
    await sleep(3_000);
    const stopped = mode === 'driven' ? await api('/driven-tasks/stop', { id: work.task })
      : mode === 'one-shot' ? await api('/recurring-tasks/stop', { run: seen.runs[0].id })
        : await browserChat('/api/operation', { kind: 'stop', operation: work.operation });
    note('owner stop:', stopped.status, JSON.stringify(stopped.body?.outcome?.kind ?? stopped.body?.run?.turnResult ?? null));
    assert.ok(stopped.status >= 200 && stopped.status < 300, 'the service refused the stop: ' + JSON.stringify(stopped.body));
    const record = await quietRecord(work, 1);
    assert.ok(record.turns[0].interrupted, "ChatGPT's record does not show the stopped turn");
  },
  async concurrent() {
    const local = await begin('concurrent local', 'Do this in one turn. First, call the Core sleep tool once with 90 seconds. Then ' + declare('RECOVERED') + '.', { mode: 'driven', stallMinutes: 10 });
    const owner = await begin('concurrent interactive', 'Do this in one turn. First, call the Core sleep tool once with 200 seconds. Then ' + declare('UNDISTURBED') + '.', { mode: 'interactive' });
    await reach('the interactive turn runs', owner, (seen) => seen.running && seen.claimed);
    await reach('the local turn runs', local, (seen) => seen.running && seen.claimed);
    const held = { local: invocationOf(local), owner: invocationOf(owner) };
    assert.notEqual(local.chat, owner.chat, 'the two uses share a conversation');
    assert.notDeepEqual(held.local, held.owner, 'the two uses share an invocation');
    await interrupt(local.chat);
    await reach('the local work recovered', local, declared(local, 'RECOVERED'), 480_000);
    await reach('the interactive work ended', owner, declared(owner, 'UNDISTURBED'), 300_000);
    await assertRecovered(local, held.local, await quietRecord(local, 2));
    assert.deepEqual(invocationOf(owner), held.owner, 'the recovery of the local work changed the interactive invocation');
    const record = await quietRecord(owner, 1);
    assert.ok(record.turns[0].healthy, 'the recovery of the local work stopped the interactive turn');
  },
  async 'lost-stream'() {
    await onlyThisWork();
    const work = await begin('lost stream', 'Do this in one turn: ' + declare('ANSWERED') + '.', { mode: 'driven', stallMinutes: 3 });
    try {
      await freezeAtDispatch(work);
      dropConnections();
    } finally {
      service('kill', '--signal=SIGCONT');
    }
    await reach('answered', work, declared(work, 'ANSWERED'));
    await quietRecord(work, 1);
    await reconciled(work);
  },
  async 'app-down'() {
    const chosen = args.find((arg) => INPUTS['app-down'].test(arg));
    if (chosen === 'failed') {
      args.push('restart');
      return await checks.interruption();
    }
    await onlyThisWork();
    const kind = chosen === 'uncertain' ? 'driven' : mode;
    const work = await begin('app down ' + chosen, 'In your first turn, ' + NUMBERS + '. When a later message comes, ' + declare('CONTINUED') + '.',
      { mode: kind, ...(kind === 'driven' ? { stallMinutes: 10 } : {}) });
    if (chosen === 'uncertain') {
      try {
        await freezeAtDispatch(work);
      } finally {
        service('kill', '--signal=SIGKILL');
        service('restart');
      }
    } else {
      await reach('the turn runs', work, (seen) => seen.running && seen.chat !== null);
      service('restart');
    }
    await serviceBack();
    if (kind === 'driven') await reach('continued', work, declared(work, 'CONTINUED'), 480_000);
    else await reach('ended', work, (seen) => seen.ended);
    const record = await quietRecord(work, kind === 'driven' ? 2 : 1);
    assert.ok(record.turns[0].healthy, 'the restart ended the turn');
    if (kind === 'driven') assert.deepEqual((await look(work)).runs.map((run) => run.drive.kind), ['opening', 'continuation'], 'the healthy end did not cause one normal continuation');
    if (chosen === 'uncertain') await reconciled(work);
  },
  async reset() {
    const work = await begin('reset', 'When this text is the first message of the conversation, call the Core sleep tool two times with 45 seconds, one call after the other, ' +
      'then reply with exactly "WAITED". When this text comes again, use no tool and reply with exactly "AGAIN".', { mode: 'driven', stallMinutes: 5, resetMinutes: 1 });
    await reach('the second drive is accepted', work, (seen) => seen.sends === 2, 300_000);
    await api('/driven-tasks/disable', { id: work.task });
    const end = await reach('ended', work, (seen) => seen.ended);
    assert.deepEqual(end.runs.map((run) => run.drive.kind), ['opening', 'reset'], 'the second drive is not the reset');
    assert.equal(end.runs[0].conversation, end.runs[1].conversation, 'the reset opened another conversation');
    const record = await quietRecord(work, 2);
    assert.ok(record.turns[0].healthy, 'the reset stopped the running turn');
    assert.equal(record.turns[1].text, work.brief, 'the reset did not send the brief unchanged');
  },
  async adopt() {
    const opener = await begin('adopt opener', 'Use no tool and reply with exactly "OPEN".', { mode: 'interactive' });
    await reach('opener', opener, (seen) => seen.ended, 60_000);
    const work = await begin('adopt', 'Use no tool and reply with exactly "ADOPTED".', { mode: 'driven', conversation: opener.chat, stallMinutes: 3 });
    await refusedBeside(work.task, 'Driven check: adopt', opener.chat);
    await reach('adopted', work, (seen) => seen.sends === 1, 60_000);
    await api('/driven-tasks/disable', { id: work.task });
    const end = await reach('ended', work, (seen) => seen.ended, 60_000);
    assert.equal(end.chat, opener.chat, 'the drive went to another conversation');
    const record = await chatRecord(opener.chat);
    assert.equal(record.accepted, 2, "ChatGPT's record has " + record.accepted + ' messages, not 2');
    assert.equal(record.turns[1].text, work.brief, 'the adoption message is not the brief, unchanged');
    assert.ok(Date.now() - started < 120_000, 'the smallest check took ' + Math.round((Date.now() - started) / 1000) + ' s; its limit is 120 s');
  },
  async 'adopt-refusals'() {
    const conversation = randomUUID();
    const title = 'Driven check: adopt refusals';
    const task = await setDriven({ title, workstream: `driven-check-${suffix}`, workspace: workspaceDir(), brief: 'unused', conversation, enabled: false });
    made.names.add(task.workstream);
    await refusedBeside(task.id, title, conversation);
  },
  async 'carry-over'() {
    const old = args.find((arg) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(arg));
    const before = (await chatRecord(old)).accepted;
    const plain = args.includes('plain') || mode !== 'driven';
    const contents = 'CONTENTS-' + suffix;
    const output = 'OUTPUT-' + suffix;
    const stateCommand = "printf '%s%s\\n' 'OUTPUT-' '" + suffix + "'";
    workspaceDir();
    writeFileSync(path.join(os.homedir(), '.cache', 'cos-driven-checks', suffix, 'STATE.md'), '# State\n\n' + contents + '\n');
    const work = await begin('carry-over', mode === 'driven'
      ? 'In your first turn, call the Core sleep tool once with 5 seconds and reply with exactly "CARRIED". When a later message comes, ' + declare('CARRIED OVER') + '.'
      : 'Do this in one turn: ' + declare('CARRIED OVER') + '.',
    { conversation: old, ...(mode === 'driven' ? { stallMinutes: 3, continuation: 'Continue.', ...(plain ? {} : { stateFiles: ['STATE.md'], stateCommand }) } : {}) });
    const first = await look(work);
    const held = invocationOf(work);
    const issued = work.row?.claimIssuedAt ?? 0;
    const end = await reach('carried over', work, (seen) => seen.chat !== old && declared(work, 'CARRIED OVER')(seen), 480_000);
    assert.notEqual(end.chat, old);
    if (first.chat === old && held !== null) assert.deepEqual(invocationOf(work), held, 'the replacement is another invocation');
    assert.equal(work.row.conversationId, end.chat, 'the claim did not move to the replacement');
    assert.ok(work.row.claimIssuedAt > issued, 'the claim of the old conversation is still the current claim');
    const record = await quietRecord(work, mode === 'driven' ? 2 : 1);
    assert.equal((await chatRecord(old)).accepted, before, 'the old conversation took a message');
    const message = record.turns[0].text;
    const at = message.indexOf(work.brief);
    assert.ok(at > 0, 'the first message does not contain the brief, unchanged');
    assert.match(message.slice(0, at), /call the Core workstream tool with action="(continue|start)"/, 'the first message does not start with the claim instruction');
    const rest = message.slice(at + work.brief.length);
    if (plain) assert.ok(mode === 'interactive' || rest.trim() === '', 'the first message has a part that FR-012 does not name: ' + rest.slice(0, 300));
    else {
      assert.ok(rest.includes(stateCommand) && rest.includes('STATE.md'), 'the first message does not name the command and the file with the state: ' + rest.slice(0, 300));
      assert.ok(!rest.includes(contents) && !rest.includes(output), 'the first message contains the state itself, which the worker must read');
    }
    if (mode !== 'driven') return;
    assert.equal(record.turns[1].text, 'Continue.', 'the next message in the replacement is not the configured continuation');
    const { task } = await drives(work.task);
    assert.equal(task.conversation, end.chat, 'the task did not move to the replacement');
    assert.ok(task.driven.conversations.includes(old), 'the old conversation is not in the list of earlier conversations');
    assert.equal(end.runs.filter((run) => run.drive.kind === 'carry_over').length, 1, 'there is not exactly one carry-over drive');
  },
  async report() {
    const text = execFileSync('just', ['driven'], { cwd: path.dirname(path.dirname(new URL(import.meta.url).pathname)), encoding: 'utf8' });
    console.log(text);
    const tasks = (await api('/driven-tasks?drives=500')).body.tasks;
    assert.ok(tasks.length > 0, 'no driven task exists; the case has no input');
    const day = Date.now() - 24 * 3_600_000;
    const at = (time) => new Date(time).toISOString().replace(/\.\d+Z$/, 'Z');
    const faults = [];
    for (const { task, state, drives: runs } of tasks) {
      const block = text.split('\n\n').find((part) => part.split('\n')[0].includes(task.id))?.split('\n') ?? [];
      const need = (good, fault) => { if (!good) faults.push(task.title + ': ' + fault); };
      need(block[0]?.split(/\s{3,}/).includes(state), 'the state ' + state + ' is missing');
      need(block.some((line) => /^ {2}last progress: \S/.test(line)), 'the last progress is missing');
      need(block.some((line) => /^ {2}next: \S/.test(line)), 'the next action is missing');
      need(!block.some((line) => /it stops a turn with no progress/.test(line)), 'the next action claims a stop on every stall limit; a default limit causes only a read');
      for (const [index, line] of block.entries())
        if (/^ {2}\d{4}-\S+Z {2}/.test(line)) need(/^ {6}\S.*\.$/.test(block[index + 1] ?? ''), 'a drive has no sentence with its reason: ' + line.trim());
      for (const run of runs.filter((entry) => entry.createdAt >= day && ['rescue', 'carry_over', 'reset'].includes(entry.drive?.kind)))
        need(block.some((line) => line.startsWith('  ' + at(run.createdAt) + '  ' + run.drive.kind)), 'the ' + run.drive.kind + ' of ' + at(run.createdAt) + ' is missing');
    }
    assert.deepEqual(faults, [], 'the report is not complete and true:\n  ' + faults.join('\n  '));
  },
  async migration() {
    const names = args.length > 0 ? args : ['tmux-claude-openmath-status'];
    const driven = (await api('/driven-tasks')).body.tasks;
    const racks = (await api('/recurring-tasks')).body.tasks.map((entry) => entry.task).filter((task) => task.driven === null);
    for (const name of names) {
      const entry = driven.find(({ task }) => task.workstream === name);
      assert.ok(entry, 'no driven task drives the workstream ' + name);
      assert.ok(entry.task.enabled && entry.task.conversation !== null, 'the driven task of ' + name + ' does not drive a conversation');
      const chats = [entry.task.conversation, ...entry.task.driven.conversations];
      const left = racks.filter((task) => chats.includes(task.conversation)).map((task) => task.title);
      assert.deepEqual(left, [], 'a rack task still sends to a conversation of ' + name);
    }
  },
};

const body = checks[check];
if (!body) {
  console.error(`Checks: ${Object.keys(checks).join(', ')}`);
  process.exit(2);
}
if (INPUTS[check] && !args.some((arg) => INPUTS[check].test(arg))) {
  console.error(check === 'app-down' ? 'Give one case: healthy, failed or uncertain.' : 'Give a conversation that ChatGPT refuses as too long.');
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
const kept = args.find((arg) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(arg));
const archived = new Set([kept]);
const archiveRun = async (run) => {
  if (!run.conversation || archived.has(run.conversation) || run.sentAt === null) return;
  archived.add(run.conversation);
  await tidy('conversation ' + run.conversation, api('/recurring-tasks/archive', { run: run.id }));
};
for (const id of made.tasks) {
  await tidy('task ' + id, api('/driven-tasks/disable', { id }));
  const listed = await drives(id).catch(() => null);
  if (listed !== null) {
    made.names.add(listed.task.workstream);
    for (const run of listed.drives) {
      if (run.conversation && run.sentAt !== null) made.chats.add(run.conversation);
      await archiveRun(run);
    }
  }
  await tidy('task ' + id, api('/driven-tasks/delete', { id }));
}
for (const id of made.runs) {
  const record = (await api('/recurring-tasks/run?id=' + id).catch(() => null))?.body?.run;
  if (record) await archiveRun(record);
}
for (const id of made.racks) await tidy('rack task ' + id, api('/recurring-tasks/delete', { id }));
for (const id of made.chats) {
  if (archived.has(id)) continue;
  archived.add(id);
  await tidy('conversation ' + id, browserChat('/api/operation', { kind: 'archive', id }));
}
for (const id of made.names) {
  if (!id.startsWith('driven-check-')) continue;
  await api('/workstreams/pause', { id }).catch(() => null);
  await api('/workstreams/retire', { id }).catch(() => null);
}
for (const dir of made.dirs) execFileSync('trash', [dir]);
await requestCounts().catch((error) => {
  note('requests to ChatGPT: not counted: ' + error.message);
  failure ??= error;
});
if (left.length > 0) {
  note('LEFT BEHIND', left.join('; '));
  failure ??= new Error('the check left objects behind');
}
if (failure && WAITS[check]) note(check + ' waits for ' + WAITS[check]);
note(failure ? `FAIL ${check}: ${failure.message}` : `PASS ${check}`);
process.exit(failure ? 1 : 0);
