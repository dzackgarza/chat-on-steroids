#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridge } from './scheduled-work.mjs';

if (!process.argv.includes('--live')) {
  console.error('This script makes real ChatGPT conversations. Add --live to run it.');
  process.exit(2);
}
const [check, ...args] = process.argv.slice(2).filter((arg) => arg !== '--live');
let api = await bridge();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();
const note = (...parts) => console.log(`+${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s`, ...parts);
const made = { tasks: new Set(), dirs: new Set() };
const suffix = Math.random().toString(36).slice(2, 8);
const LONG_TURN = 'Use no tool and write no code. Write in plain text the numbers from 1 to 4000, one number per line, each followed by its English name and its Roman numeral, and nothing else. Then end the turn.';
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
  `Step k is: call the Core read tool once on the workspace directory, then reply with exactly the line "STEP k DONE" with the number k. ` +
  `Start with step 1. When a message asks you to continue, do the next step. After step ${count}, reply with exactly "ALL STEPS DONE" in each later turn and use no tool.`;

const checks = {
  async steps() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({ title: 'Driven check: steps', workstream, workspace: workspaceDir(), brief: stepBrief(workstream, 3), stallMinutes: 3 });
    const said = (run, text) => `${run.firstReply ?? ''}\n${run.finalAnswerExcerpt ?? ''}`.includes(text);
    await until('steps', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.some((run) => said(run, 'STEP 3 DONE')), shown: shownOf(listed), listed };
    }, 420_000);
    await api('/driven-tasks/disable', { id: task.id });
    const end = await until('records', async () => {
      const listed = await drives(task.id);
      return { done: listed.drives.every((run) => ['finished', 'not_sent'].includes(run.status)), shown: shownOf(listed), listed };
    }, 240_000);
    for (let k = 1; k <= 3; k++)
      assert.ok(end.listed.drives.some((run) => said(run, `STEP ${k} DONE`)), `no turn did step ${k}`);
    const conversations = new Set(end.listed.drives.map((run) => run.conversation).filter(Boolean));
    assert.equal(conversations.size, 1, `the drives went to ${conversations.size} conversations`);
    const gaps = [];
    const sent = end.listed.drives.filter((run) => run.sentAt !== null);
    for (let i = 1; i < sent.length; i++) {
      const before = sent[i - 1];
      const after = sent[i];
      const reused = await api(`/recurring-tasks/run?id=${after.id}`).then((answer) => answer.body.evidence.some((event) => event.facts.stage === 'page_reused'));
      if (before.finishedAt && after.sentAt) gaps.push({ seconds: Math.round((after.sentAt - before.finishedAt) / 1000), reused });
    }
    note('seconds from each turn end to the next accepted drive:', gaps.map((gap) => `${gap.seconds}${gap.reused ? ' (kept page)' : ' (page load)'}`).join(', '));
    assert.ok(gaps.length >= 2, 'fewer than two continuations');
    assert.ok(gaps.every((gap) => gap.seconds <= (gap.reused ? 60 : 300)),
      `a continuation came late: through a kept page the limit is 60 s, with a page load 300 s: ${JSON.stringify(gaps)}`);
    assert.ok(gaps.slice(1).every((gap) => gap.reused), 'a continuation after the first did not use the kept page');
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
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: done', workstream, workspace: workspaceDir(), stallMinutes: 3,
      brief: `${NO_OTHER_WORK}\n\nThe work has two steps, one in each turn. Step 1: call the Core read tool once on the workspace directory, ` +
        'then reply with exactly "STEP 1 DONE". Step 2, in the next turn: call the Core workstream tool with action "done", your workstream ' +
        `"${workstream}", the workstream_id of your claim, and the statement "TWO STEPS DONE"; then reply with exactly "FINISHED".`,
    });
    const end = await until('done', async () => {
      const listed = await drives(task.id);
      return { done: listed.state === 'finished', shown: shownOf(listed), listed };
    }, 420_000);
    assert.equal(end.listed.task.driven.finished.statement, 'TWO STEPS DONE');
    const count = end.listed.drives.length;
    note('waiting 60 s to see that the driver sends nothing more');
    await sleep(60_000);
    const later = await drives(task.id);
    assert.equal(later.drives.length, count, `the driver made ${later.drives.length - count} drives after done`);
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
  async 'no-progress'() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: no progress', workstream, workspace: workspaceDir(), stallMinutes: 3,
      brief: `${NO_OTHER_WORK}\n\nIn every turn, reply with exactly "NO TOOL" and use no tool, also when a message asks you to use the connector.`,
    });
    const end = await until('no-progress', async () => {
      const listed = await drives(task.id);
      return { done: listed.state === 'stopped', shown: shownOf(listed), listed };
    }, 420_000);
    const rescues = end.listed.drives.filter((run) => run.drive?.state === 'no_progress_turn');
    assert.equal(rescues.length, 2, `${rescues.length} no-progress rescues before the stop`);
    assert.equal(end.listed.task.driven.stopped.reason, 'no_progress');
  },
  async stop() {
    const workstream = `driven-check-${suffix}`;
    const task = await setDriven({
      title: 'Driven check: stop', workstream, workspace: workspaceDir(), stallMinutes: 5, power: 'High',
      brief: `${NO_OTHER_WORK}\n\nThe work has three turns. Turn 1: call the Core read tool once on the workspace directory and reply with exactly "READY". ` +
        'Turn 2: use no tool and write a detailed essay of about 6000 words on the history of the theory of prime numbers, in twelve sections. ' +
        'Turn 3: call the Core read tool once, then call the Core workstream tool with action "done", ' +
        `your workstream "${workstream}", the workstream_id of your claim, and the statement "STOPPED AND CONTINUED"; then reply with exactly "FINISHED".`,
    });
    await until('stop: the second turn streams', async () => {
      const listed = await drives(task.id);
      const second = listed.drives[1];
      return { done: second !== undefined && ['sent', 'working'].includes(second.status) && second.firstReplyAt !== null, shown: shownOf(listed), listed };
    }, 400_000);
    const stopped = (await api('/driven-tasks/stop', { id: task.id })).body.outcome;
    note('the stop:', JSON.stringify(stopped));
    assert.equal(stopped.kind, 'stopped', `the turn was not stopped: ${JSON.stringify(stopped)}`);
    const end = await until('stop: continued', async () => {
      const listed = await drives(task.id);
      return { done: listed.state === 'finished', shown: shownOf(listed), listed };
    }, 420_000);
    assert.equal(end.listed.task.driven.finished.statement, 'STOPPED AND CONTINUED');
  },
  async adopt() {
    const workstream = `driven-check-${suffix}`;
    const opener = await setDriven({ title: 'Driven check: adopt opener', workstream, workspace: workspaceDir(), brief: stepBrief(workstream, 1), stallMinutes: 3 });
    const opened = await until('opener', async () => {
      const listed = await drives(opener.id);
      return { done: listed.task.conversation !== null && listed.drives.length >= 2, shown: shownOf(listed), listed };
    }, 300_000);
    await api('/driven-tasks/disable', { id: opener.id });
    const conversation = opened.listed.task.conversation;
    await api('/driven-tasks/delete', { id: opener.id });
    made.tasks.delete(opener.id);
    const refused = await api('/recurring-tasks/set', {
      title: 'Driven check: rack task in a driven chat', prompt: 'unused', schedule: '0 0 1 1 *', target: 'same_chat', conversation, power: 'Instant',
    });
    assert.equal(refused.status, 200, 'a rack task in a chat without a driver must be allowed');
    const rack = refused.body.task.id;
    const blocked = await api('/driven-tasks/set', { title: 'Driven check: adopt', workstream, brief: stepBrief(workstream, 2), conversation, stallMinutes: 3 });
    assert.equal(blocked.status, 409, `a driven task in a chat that a rack task sends to must be refused: ${JSON.stringify(blocked.body)}`);
    note('refused:', blocked.body.error);
    await api('/recurring-tasks/delete', { id: rack });
    const task = await setDriven({ title: 'Driven check: adopt', workstream, brief: stepBrief(workstream, 2), conversation, stallMinutes: 3 });
    const end = await until('adopt', async () => {
      const listed = await drives(task.id);
      const first = listed.drives[0];
      if (first?.sentAt !== null && first?.sentAt !== undefined) {
        const record = await api(`/recurring-tasks/run?id=${first.id}`);
        const accepted = record.body.evidence.find((event) => event.source === 'send_request' && event.to === 'sent');
        assert.ok(accepted, 'the adopted message has no accepted send evidence');
        assert.ok(first.messageId, 'the accepted message has no backend identity');
        assert.equal(first.textDigest, createHash('sha256').update(stepBrief(workstream, 2)).digest('hex'),
          'the accepted adoption message must contain only the configured brief');
      }
      return { done: listed.drives.some((run) => `${run.firstReply ?? ''}${run.finalAnswerExcerpt ?? ''}`.includes('STEP 2 DONE')), shown: shownOf(listed), listed };
    }, 300_000);
    await api('/driven-tasks/disable', { id: task.id });
    assert.ok(end.listed.drives.every((run) => run.conversation === conversation), 'a drive of the adopted task went to another conversation');
  },
  async 'carry-over'() {
    const old = args[0];
    assert.ok(old, 'give a conversation that ChatGPT refuses as too long');
    const workstream = `driven-check-${suffix}`;
    const workspace = workspaceDir();
    writeFileSync(path.join(os.homedir(), workspace.replace(/^\/home\//, ''), 'STATE.md'), [
      '# Handoff — check', '', '## Next cycle', '',
      '1. Read `AGENTS.md` and the run [run 45624284682](https://github.com/example/repo/actions/runs/45624284682).',
      '2. #319: the verdict is in `/tmp/check-review.txt`; see Review.cfg and machine.py.',
      '- one item with *stars* and _underscores_ and a \\ backslash', '',
    ].join('\n'));
    const task = await setDriven({
      title: 'Driven check: carry-over', workstream, workspace, conversation: old, stallMinutes: 3, stateFiles: ['STATE.md'],
      brief: `${NO_OTHER_WORK}\n\nCall the Core read tool once on the workspace directory, then call the Core workstream tool with action "done", ` +
        `your workstream "${workstream}", the workstream_id of your claim, and the statement "CARRIED OVER"; then reply with exactly "CARRIED OVER".`,
    });
    const end = await until('carry-over', async () => {
      const listed = await drives(task.id);
      const refused = listed.drives.find((run) => String(run.reasonFacts?.step ?? '').startsWith('the app stopped the send request: text'));
      assert.equal(refused, undefined, 'the app refused its own carry-over message: the text of the send request differs from the message');
      return { done: listed.state === 'finished', shown: shownOf(listed), listed };
    }, 480_000);
    await api('/driven-tasks/disable', { id: task.id });
    const carried = end.listed.drives.find((run) => run.drive?.kind === 'carry_over');
    assert.notEqual(carried.conversation, old);
    assert.equal(end.listed.task.conversation, carried.conversation, 'the task did not move to the new conversation');
    assert.ok(end.listed.task.driven.conversations.includes(old), 'the old conversation is not in the list of earlier conversations');
    assert.equal(end.listed.task.driven.finished.statement, 'CARRIED OVER', 'the new conversation did not finish the work');
  },
  async report() {
    const text = (await api('/driven-tasks/report')).body.text;
    console.log(text);
    assert.ok(text.length > 0);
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
for (const id of made.tasks) {
  const listed = (await api('/driven-tasks?drives=40').catch(() => null))?.body?.tasks?.find((entry) => entry.task.id === id);
  await api('/driven-tasks/disable', { id }).catch(() => null);
  const conversations = new Set([...(listed?.drives ?? []).map((run) => run.conversation), listed?.task?.conversation].filter(Boolean));
  for (const run of listed?.drives ?? []) {
    if (!run.conversation || !conversations.has(run.conversation) || run.conversation === args[0]) continue;
    conversations.delete(run.conversation);
    await api('/recurring-tasks/archive', { run: run.id }).catch(() => null);
  }
  await api('/driven-tasks/delete', { id }).catch(() => null);
  const workstream = listed?.task?.workstream;
  if (workstream && workstream.startsWith('driven-check-')) {
    await api('/workstreams/pause', { id: workstream }).catch(() => null);
    await api('/workstreams/retire', { id: workstream }).catch(() => null);
  }
}
for (const dir of made.dirs) execFileSync('trash', [dir]);
note(failure ? `FAIL ${check}: ${failure.message}` : `PASS ${check}`);
process.exit(failure ? 1 : 0);
