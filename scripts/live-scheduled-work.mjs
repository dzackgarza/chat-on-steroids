#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridge } from './scheduled-work.mjs';

const STATE_DIR = process.env.COS_STATE_DIR ?? path.join(os.homedir(), '.config', 'chat-on-steroids', 'state');
const TIMER_LOG = path.join(os.homedir(), '.local', 'state', 'chat-on-steroids', 'recurring-tasks.log');

if (!process.argv.includes('--live')) {
  console.error('This script makes real ChatGPT conversations. Add --live to run it.');
  process.exit(2);
}
const [check, ...args] = process.argv.slice(2).filter((arg) => arg !== '--live');
let api = await bridge();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'PASS ' + randomUUID();
const TOKEN_RULE = 'Reply with exactly: ' + TOKEN + '.';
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
    assert.ok((run.firstReply ?? '').includes(TOKEN), `the first reply has no token: ${run.firstReply}`);
    note(`the first reply came ${((run.firstReplyAt - run.sentAt) / 1000).toFixed(1)} s after the server accepted the message`);
  } else {
    assert.equal(run.status, 'finished', `the run ended as ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 400)}`);
    assert.equal(run.turnResult, 'completed');
    assert.ok((run.finalAnswerExcerpt ?? '').includes(TOKEN), `the answer has no token: ${run.finalAnswerExcerpt}`);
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

const OWNER_MINUTES = new Set([0, 1, 15, 30, 35, 43, 45]);

async function untilSecond(second, quietMinutes = 0) {
  for (;;) {
    const now = new Date();
    const free = Array.from({ length: quietMinutes + 1 }, (_, i) => (now.getUTCMinutes() + i) % 60)
      .every((minute) => !OWNER_MINUTES.has(minute));
    if (free && now.getUTCSeconds() === second) return Math.floor(now.getTime() / 60_000) * 60_000;
    await sleep(250);
  }
}

async function runsOf(taskId) {
  return (await api(`/recurring-tasks/runs?task=${taskId}&limit=40`)).body.runs.sort((a, b) => a.scheduledAt - b.scheduledAt);
}

async function appBack() {
  for (;;) {
    await sleep(2_000);
    api = await bridge().catch(() => null);
    if (api && (await api('/recurring-tasks').catch(() => null))?.status === 200) return;
  }
}

async function quietApp() {
  for (const deadline = Date.now() + 300_000; ; await sleep(2_000)) {
    const rows = (await api('/workstreams')).body.workstreams;
    const calls = rows.reduce((sum, row) => sum + (Array.isArray(row.inFlightCalls) ? row.inFlightCalls.length : Number(row.inFlightCalls ?? 0)), 0);
    const sending = (await api('/recurring-tasks/runs?limit=10')).body.runs.filter((run) => ['sending', 'unresolved'].includes(run.status)).length;
    if (calls === 0 && sending === 0) return;
    assert.ok(Date.now() < deadline, `the app did not become quiet: ${calls} connector calls, ${sending} sends`);
  }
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
    const expected = `Before using any other Core/Desktop connector tool, call the Core workstream tool with action="continue" and workstream="${run.workstream}". Then use that returned workstream_id for all ordinary connector calls.\n\n` + NO_TOOLS + TOKEN_RULE;
    assert.equal(run.textDigest, createHash('sha256').update(expected).digest('hex'),
      'the accepted scheduled message must contain only the connector setup and configured prompt');
    const runTabs = (await api('/recurring-tasks')).body.tabs.filter((tab) => tab.purpose === 'run').length;
    const sending = (await api('/recurring-tasks/runs?limit=50')).body.runs.filter((entry) => entry.status === 'sending').length;
    assert.ok(runTabs <= sending, `${runTabs} run tabs are held while ${sending} runs are sending`);
    await cleanUp(task, [run]);
  },
  async 'turn-message-ids'(context) {
    const fresh = args.includes('--fresh');
    assert.ok(fresh || args[0], 'give an existing qualifying run, or --fresh to create two disposable native turns');
    const { turnFactsFrom } = await import('../src/main/scheduled/records.ts');
    const { DEVTOOLS, extensionWorker, extensionRequest } = await import('./verify-chatgpt-backend-rate.mjs');
    const targets = await (await fetch(`${DEVTOOLS}/json/list`)).json();
    const worker = await extensionWorker(targets);
    context.after(() => worker.close());
    const since = fresh ? Date.now() : 0;
    const baseline = await extensionRequest(worker, `/chatgpt-backend/requests?since=${since}`);
    assert.equal(baseline.status, 200, 'the installed app has no authenticated backend-job history');
    assert.ok(Array.isArray(baseline.body.requests), 'the installed app has no backend-job history');
    let run;
    let nextMessage = null;
    if (fresh) {
      const deadline = Date.now() + 12 * 60_000;
      context.after(async () => {
        const failures = [];
        for (const id of made.tasks) {
          try {
            assert.equal((await api('/recurring-tasks/delete', { id })).status, 200, `the disposable task ${id} was not deleted`);
          } catch (error) { failures.push(error); }
        }
        const archived = new Set();
        for (const id of made.runs) {
          try {
            const current = (await readRun(id)).run;
            assert.ok(TERMINAL.has(current.status), `the disposable run ${id} is still ${current.status}; its active conversation was retained`);
            if (!current.conversation || archived.has(current.conversation)) continue;
            const answer = await api('/recurring-tasks/archive', { run: id });
            assert.equal(answer.status, 200, `the disposable conversation of ${id} was not archived`);
            assert.equal(answer.body.archived, true);
            archived.add(current.conversation);
          } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'native ancestry fixture cleanup failed');
      });
      const opener = await setTask(`native ancestry opener ${TOKEN}`, NO_TOOLS + TOKEN_RULE);
      const first = await waitFor(await startRun(opener), (entry) => entry.messageId !== null || TERMINAL.has(entry.status),
        Math.max(1, deadline - Date.now()));
      assert.ok(first.conversation && first.messageId, `the opener has no accepted native message: ${first.status}`);
      const following = await setTask(`native ancestry follow-up ${TOKEN}`, NO_TOOLS + TOKEN_RULE,
        { target: 'same_chat', conversation: first.conversation });
      const second = await waitFor(await startRun(following), (entry) => TERMINAL.has(entry.status),
        Math.max(1, deadline - Date.now()));
      assert.equal(second.status, 'finished', 'the second native occurrence did not finish');
      assert.equal(second.turnResult, 'completed');
      assert.equal(second.conversation, first.conversation);
      assert.ok(second.messageId && second.messageId !== first.messageId, 'the two occurrences must have distinct native user messages');
      nextMessage = second.messageId;
      run = await waitFor(first.id, (entry) => TERMINAL.has(entry.status), Math.max(1, deadline - Date.now()));
      assert.equal(run.status, 'finished', 'the first native occurrence did not finish');
      assert.equal(run.turnResult, 'completed');
    } else {
      ({ run } = await readRun(args[0]));
    }
    assert.ok(run?.conversation && run.messageId, 'the named run has no accepted native conversation and user message');
    const history = await extensionRequest(worker, `/chatgpt-backend/requests?since=${since}`);
    assert.equal(history.status, 200, 'the installed app lost its backend-job history');
    const request = history.body.requests.filter((entry) => entry.source === 'scheduled_reader' && entry.method === 'GET' &&
      entry.path === `/backend-api/conversation/${run.conversation}` && entry.status === 200 && entry.error === null)
      .sort((left, right) => left.startedAt - right.startedAt).at(-1);
    assert.ok(request?.id, 'no retained scheduler conversation job exists for this run; deploy the reader repair and use --fresh');
    const captured = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(request.id)}`);
    assert.equal(captured.status, 200, 'the scheduler conversation job is no longer retained; use --fresh');
    assert.equal(captured.body.result.status, 200, 'the actual scheduler conversation response was not successful');
    assert.equal(captured.body.result.error, null);
    assert.equal(captured.body.result.jsonError, null);
    assert.equal(captured.body.result.startedAt, request.startedAt, 'the retained response must belong to the observed scheduler job');
    const graph = captured.body.result.body;
    assert.equal(graph.conversation_id, run.conversation);
    const branch = [];
    const visited = new Set();
    for (let nodeId = graph.current_node; nodeId; nodeId = graph.mapping[nodeId].parent) {
      assert.ok(!visited.has(nodeId) && graph.mapping[nodeId], 'the authenticated graph has a missing or cyclic parent');
      visited.add(nodeId);
      if (graph.mapping[nodeId].message) branch.unshift(graph.mapping[nodeId].message);
    }
    const start = branch.findIndex((message) => message.id === run.messageId);
    assert.ok(start >= 0, 'the accepted message is absent from the current native branch');
    assert.equal(branch[start].author.role, 'user');
    const later = branch.findIndex((message, index) => index > start && message.author.role === 'user');
    assert.ok(later > start, 'choose a run with a later native user message so the occurrence boundary is exercised');
    if (nextMessage) assert.equal(branch[later].id, nextMessage, 'the next native user must be the second actual occurrence');
    const segment = branch.slice(start, later);
    const assistant = segment.find((message) => message.author.role === 'assistant');
    assert.ok(assistant, 'the native occurrence has no assistant response');
    const expected = segment.map((message) => message.id);
    const absent = randomUUID();
    assert.ok(!branch.some((message) => message.id === absent));
    const observed = turnFactsFrom(graph, [run.messageId, absent, assistant.id]);
    assert.deepEqual(observed[run.messageId]?.messageIds, expected,
      'the native reader must retain exactly this accepted user message and its current-branch replies before the next user');
    assert.equal(observed[absent], null, 'an absent native message must not acquire a turn');
    assert.equal(observed[assistant.id], null, 'an assistant message must not acquire a user turn');
    const current = (await readRun(run.id)).run;
    assert.deepEqual(current.turnMessageIds, expected, 'the public run record lost the native turn message identities');
    const runs = (await api(`/recurring-tasks/runs?task=${encodeURIComponent(run.task)}&limit=100`)).body.runs;
    assert.deepEqual(runs.find((entry) => entry.id === run.id)?.turnMessageIds, expected,
      'the public run history lost the native turn message identities');
    const saved = JSON.parse(readFileSync(path.join(STATE_DIR, 'scheduled-runs.json'), 'utf8'));
    assert.deepEqual(saved.runs.find((entry) => entry.id === run.id)?.turnMessageIds, expected,
      'the durable run lost the native turn message identities');
    note(`${expected.length} native message identities agree with scheduler job ${request.id}; the next user and other branches are excluded`);
  },
  async 'turn-evidence-retry'(context) {
    assert.ok(args[0], 'give an existing run with an accepted native user message');
    const { run } = await readRun(args[0]);
    assert.ok(run?.conversation && run.messageId, 'the named run has no accepted native conversation and user message');
    const { durableRoot, initDurableStore, writeDurableNow } = await import('../src/main/durable.ts');
    const { evidenceFile, getRun, noteTurnMessages, readEvidence, restoreRuns } = await import('../src/main/scheduled/runs.ts');
    const directory = mkdtempSync(path.join(os.tmpdir(), 'cos-turn-evidence-'));
    context.after(() => rmSync(directory, { recursive: true }));
    initDurableStore(directory);
    const legacy = structuredClone(run);
    delete legacy.turnMessageIds;
    await writeDurableNow('scheduled-runs', { version: 1, runs: [legacy] });
    await restoreRuns();
    assert.equal(getRun(run.id).turnMessageIds, null, 'an existing run without ancestry must remain unobserved');
    const messageIds = [run.messageId];
    const obstruction = evidenceFile(run.id);
    mkdirSync(obstruction);
    await assert.rejects(noteTurnMessages(run.id, run.conversation, run.messageId, messageIds), { code: 'EISDIR' });
    rmdirSync(obstruction);
    await noteTurnMessages(run.id, run.conversation, run.messageId, messageIds);
    const saved = JSON.parse(readFileSync(path.join(durableRoot(), 'scheduled-runs.json'), 'utf8'));
    assert.deepEqual(saved, {
      version: 1,
      runs: [{ ...legacy, turnMessageIds: messageIds, updatedAt: saved.runs[0]?.updatedAt }],
    }, 'retry must persist the observed native IDs without changing the original occurrence');
    await restoreRuns();
    assert.deepEqual(getRun(run.id), saved.runs[0], 'reopening must retain the exact durable occurrence');
    await noteTurnMessages(run.id, run.conversation, run.messageId, messageIds);
    const recorded = readEvidence(run.id);
    await assert.doesNotReject(recorded, 'retry must persist the native evidence that the first write could not append');
    assert.deepEqual((await recorded).map(({ at, ...event }) => event), [{
      from: run.status,
      to: null,
      source: 'chatgpt_records',
      facts: { conversation: run.conversation, messageId: run.messageId, turnMessageIds: messageIds },
    }], 'the retried observation must have one exact evidence event, including after reopening');
    note('the native observation and its evidence survived a failed append, retry and reopen');
  },
  async 'storage-keys'() {
    const task = await setTask('storage keys', NO_TOOLS + TOKEN_RULE);
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    await cleanUp(task, [run]);
    const deadline = Date.now() + 90_000;
    let storage = (await api('/recurring-tasks/browser-storage')).body;
    while (storage.leftover > 0 && Date.now() < deadline) {
      await sleep(10_000);
      storage = (await api('/recurring-tasks/browser-storage')).body;
    }
    note('storage', storage);
    assert.equal(storage.leftover, 0,
      `ChatGPT's leftover dictation keys stay in the browser: ${storage.leftover} keys with ${storage.leftoverChars} characters of names; ` +
      'the sentinel turnstile token carries every key name, and above about 100 KB of headers ChatGPT refuses each send');
  },
  async 'page-history-reads'() {
    const seconds = Number(args[0] ?? 75);
    const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
    const pages = list.filter((target) => target.type === 'page' && target.url.startsWith('https://chatgpt.com/c/'));
    assert.ok(pages.length > 0, 'no ChatGPT chat page is open in the managed browser, so nothing can be observed');
    const reads = [];
    const sockets = pages.map((page) => {
      const socket = new WebSocket(page.webSocketDebuggerUrl);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Network.enable' }));
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.method !== 'Network.requestWillBeSent') return;
        const url = message.params.request.url;
        if (!/\/backend-api\/conversations?\/[0-9a-f-]{20,}(\?|$)/.test(url)) return;
        const frames = message.params.initiator?.stack?.callFrames ?? [];
        const fromExtension = frames.find((frame) => frame.url.startsWith('chrome-extension://') && !frame.url.endsWith('/fiber.js'));
        if (fromExtension) reads.push({ page: page.url.slice(0, 70), script: fromExtension.url.split('/').pop(), function: fromExtension.functionName });
      };
      return socket;
    });
    await sleep(seconds * 1000);
    for (const socket of sockets) socket.close();
    note('pages', pages.length, 'extension reads of a whole conversation', reads.length, JSON.stringify(reads.slice(0, 6)));
    assert.equal(reads.length, 0,
      `the extension loaded whole conversations ${reads.length} times in ${seconds} s outside the app's read budget; ` +
      "each load counts against ChatGPT's history read limit, and when that limit answers 429 no same-chat send can load its page");
  },
  async 'no-page-during-background-turn'() {
    const readerPage = (await (await fetch('http://127.0.0.1:9222/json/list')).json())
      .find((target) => target.type === 'page' && target.url === 'https://chatgpt.com/robots.txt');
    assert.ok(readerPage, "the app's reader page is not open, so turn states cannot be read");
    const facts = async (ids) => {
      const socket = new WebSocket(readerPage.webSocketDebuggerUrl);
      await new Promise((resolve) => { socket.onopen = resolve; });
      const expression = `(async () => {
        const token = (await (await fetch('/api/auth/session')).json()).accessToken;
        const answer = await fetch('/backend-api/conversations/batch', { method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversation_ids: ${JSON.stringify(ids)}, include_full_history: false }) });
        return (await answer.json()).map((item) => ({ id: item.id, asyncStatus: item.async_status ?? null }));
      })()`;
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const value = await new Promise((resolve) => { socket.onmessage = (event) => { const message = JSON.parse(event.data); if (message.id === 1) resolve(message.result.result.value); }; });
      socket.close();
      return value;
    };
    const rows = (await api('/workstreams')).body.workstreams.filter((row) => row.phase === 'active' && row.conversationId && row.autoAdvance !== true);
    const running = (await facts(rows.map((row) => row.conversationId))).filter((item) => item.asyncStatus === 3).map((item) => item.id);
    assert.ok(running.length > 0, 'no active workstream without auto-advance has a running background turn now, so the check has nothing to observe');
    const chat = running[0];
    const pagesOf = async () => (await (await fetch('http://127.0.0.1:9222/json/list')).json())
      .filter((target) => target.type === 'page' && target.url.includes(chat));
    for (const page of await pagesOf()) await fetch(`http://127.0.0.1:9222/json/close/${page.id}`);
    note('closed the pages of', chat, 'whose background turn runs');
    const deadline = Date.now() + 150_000;
    let reopened = [];
    while (Date.now() < deadline && reopened.length === 0) {
      await sleep(10_000);
      if ((await facts([chat]))[0]?.asyncStatus !== 3) { note('the turn ended before the deadline'); return; }
      reopened = await pagesOf();
    }
    assert.equal(reopened.length, 0,
      `the app opened a page on ${chat} while ChatGPT ran its background turn; such a page loads the conversation about every 15 s, ` +
      "and each load counts against the account's history read limit that every same-chat send needs");
  },
  async 'no-worker-page-during-turn'() {
    const readerPage = (await (await fetch('http://127.0.0.1:9222/json/list')).json())
      .find((target) => target.type === 'page' && target.url === 'https://chatgpt.com/robots.txt');
    assert.ok(readerPage, "the app's reader page is not open, so turn states cannot be read");
    const swarm = JSON.parse(readFileSync(path.join(STATE_DIR, 'swarm.json'), 'utf8'));
    const chats = [...swarm.runs, ...swarm.dormantRuns].flatMap((run) => run.agents).map((agent) => agent.info)
      .filter((info) => info.role === 'worker' && ['active', 'detached'].includes(info.state) && /^[0-9a-f-]{36}$/.test(info.conversationId ?? ''))
      .map((info) => info.conversationId);
    assert.ok(chats.length > 0, 'no worker is running with a recorded chat now, so the check has nothing to observe');
    const socket = new WebSocket(readerPage.webSocketDebuggerUrl);
    await new Promise((resolve) => { socket.onopen = resolve; });
    const expression = `(async () => {
      const token = (await (await fetch('/api/auth/session')).json()).accessToken;
      const answer = await fetch('/backend-api/conversations/batch', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_ids: ${JSON.stringify(chats)}, include_full_history: false }) });
      return (await answer.json()).map((item) => ({ id: item.id, asyncStatus: item.async_status ?? null }));
    })()`;
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const facts = await new Promise((resolve) => { socket.onmessage = (event) => { const message = JSON.parse(event.data); if (message.id === 1) resolve(message.result.result.value); }; });
    socket.close();
    const running = facts.filter((item) => item.asyncStatus === 3).map((item) => item.id);
    assert.ok(running.length > 0, 'no running worker has a background turn now, so the check has nothing to observe');
    await sleep(90_000);
    const pages = (await (await fetch('http://127.0.0.1:9222/json/list')).json())
      .filter((target) => target.type === 'page' && running.some((chat) => target.url.includes(chat)) && !target.url.includes('clf='));
    note('workers with a background turn', running.length, 'their open pages', pages.map((page) => page.url.slice(22, 60)));
    assert.equal(pages.length, 0,
      `${pages.length} pages stay open on worker chats during their background turns; such a page loads its conversation about every 15 s ` +
      "against the account's history read limit, and with many workers no page of the account can load a conversation");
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
  async 'control-plane'() {
    const yearly = (monthsAhead) => {
      const due = new Date(new Date().getFullYear(), new Date().getMonth() + monthsAhead, 1);
      return { schedule: `0 0 1 ${due.getMonth() + 1} *`, nextAt: due.getTime() };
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
        title: `Scheduled work check: control plane ${target} ${randomUUID()}`, prompt: NO_TOOLS + TOKEN_RULE, schedule: first.schedule,
        target, conversation: target === 'same_chat' ? randomUUID() : null, power: 'Instant',
      };
      const created = await api('/recurring-tasks/set', wanted);
      assert.equal(created.status, 200, `the ${target} task was not created: ${JSON.stringify(created.body)}`);
      const id = created.body.task.id;
      made.tasks.add(id);
      const listed = { ...wanted, enabled: true, nextAt: first.nextAt, runs: [] };
      assert.deepEqual(await shown(id), [listed], `the list does not show the created ${target} task`);

      const change = { title: `${wanted.title} changed`, prompt: `${wanted.prompt} Changed.`, schedule: second.schedule, power: 'Medium' };
      const changed = await api('/recurring-tasks/set', { id, ...change });
      assert.equal(changed.status, 200, `the ${target} task was not changed: ${JSON.stringify(changed.body)}`);
      const after = { ...listed, ...change, nextAt: second.nextAt };
      assert.deepEqual(await shown(id), [after], `the list does not show the changed ${target} task`);

      assert.deepEqual(await api('/recurring-tasks/disable', { id }), { status: 200, body: { changed: true } });
      assert.deepEqual(await shown(id), [{ ...after, enabled: false, nextAt: null }], `the list does not show the disabled ${target} task`);

      assert.deepEqual(await api('/recurring-tasks/enable', { id }), { status: 200, body: { changed: true } });
      assert.deepEqual(await shown(id), [after], `the list does not show the enabled ${target} task`);

      assert.deepEqual(await api('/recurring-tasks/delete', { id }), { status: 200, body: { changed: true } });
      assert.deepEqual(await shown(id), [], `the list still shows the deleted ${target} task`);
      assert.deepEqual(await runsOf(id), [], `the ${target} task has a run, so a message could leave`);
      note(`${target}: created, listed, changed, disabled, enabled and deleted; no run`);
    }
    const { connectorSchema } = (await api('/workstreams')).body;
    assert.ok(connectorSchema.kind !== 'stale' || connectorSchema.fetched === null,
      'ChatGPT holds an older tool list; a tool list read by this check would record it as current. Refresh the connector first.');
    const connector = readFileSync(path.join(path.dirname(STATE_DIR), 'mcp-url'), 'utf8').trim();
    const answer = await fetch(connector, {
      method: 'POST',
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(answer.status, 200, 'the connector did not list its tools');
    const text = await answer.text();
    const { tools } = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data: ')).slice(6)).result;
    assert.deepEqual(tools.find((tool) => tool.name === 'workstream').inputSchema.properties.action.enum, ['start', 'continue', 'done'],
      'the workstream tool has an action outside the worker connector contract');
    assert.deepEqual(tools.filter((tool) => /\bcron|schedul|recurring/i.test(JSON.stringify(tool))).map((tool) => tool.name), [],
      'the connector gives a worker a schedule action');
    note(`the connector lists ${tools.map((tool) => tool.name).join(', ')}; none has a schedule action`);
  },
  async 'window-end'() {
    const task = await setTask('window end', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *', model: 'a-model-that-chatgpt-does-not-have' });
    let first;
    for (const deadline = Date.now() + 90_000; !(first = (await runsOf(task))[0]); await sleep(2_000))
      assert.ok(Date.now() < deadline, 'no occurrence started in 90 seconds');
    made.runs.add(first.id);
    const waited = await waitFor(first.id, (r) => r.status === 'waiting' || TERMINAL.has(r.status), 120_000);
    assert.equal(waited.reason, 'wrong_setting_in_request', JSON.stringify(waited.reasonFacts).slice(0, 300));
    const ended = await waitFor(first.id, (r) => TERMINAL.has(r.status), 150_000);
    assert.equal(ended.status, 'not_sent');
    assert.equal(ended.conversation, null);
    const endEvent = (await readRun(first.id)).evidence.find((event) => event.to === 'not_sent');
    assert.match(String(endEvent.facts.why), /window/, `the end says: ${JSON.stringify(endEvent.facts)}`);
    const second = (await runsOf(task)).find((run) => run.scheduledAt === first.windowEndsAt);
    assert.ok(second, 'the next occurrence has no run');
    made.runs.add(second.id);
    await waitFor(second.id, (r) => r.status === 'waiting' || TERMINAL.has(r.status), 120_000);
    await api('/recurring-tasks/disable', { id: task });
    await api('/recurring-tasks/tick', {});
    const stopped = await waitFor(second.id, (r) => TERMINAL.has(r.status), 120_000);
    assert.equal(stopped.status, 'not_sent');
    const why = (await readRun(second.id)).evidence.find((event) => event.to === 'not_sent').facts.why;
    assert.equal(why, 'the task was disabled');
    await sleep(65_000);
    const later = (await runsOf(task)).filter((run) => run.scheduledAt > second.scheduledAt);
    assert.equal(later.length, 0, `${later.length} runs started after the task was disabled`);
  },
  async 'same-chat-busy'() {
    const opener = await setTask('busy opener',
      `${NO_TOOLS}First write: ${TOKEN}. Then write the whole numbers from 1 to 1500 in English words, one on each line.`);
    const first = await waitFor(await startRun(opener), replied, REPLY_LIMIT_MS);
    assert.ok(['sent', 'working'].includes(first.status), `the opener is ${first.status}; its turn ended before the check could start`);
    const saved = await api('/recurring-tasks/set', {
      title: 'Scheduled work check: same chat busy', prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BUSY PASS',
      schedule: '0 0 1 1 *', target: 'same_chat', conversation: first.conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    made.tasks.add(saved.body.task.id);
    const runId = await startRun(saved.body.task.id);
    const run = await waitFor(runId, (r) => r.firstReply !== null || TERMINAL.has(r.status), 600_000);
    const waits = (await readRun(runId)).evidence.filter((event) => event.to === 'waiting');
    assert.ok(waits.some((event) => event.facts.streamStatus === 'IS_STREAMING'),
      `the run did not wait for the turn: ${JSON.stringify(waits.map((event) => event.facts)).slice(0, 300)}`);
    assert.equal(run.conversation, first.conversation);
    assert.ok((run.firstReply ?? '').includes('BUSY PASS'), `the first reply has no token: ${run.firstReply}`);
    note(`the run waited ${waits.length} times while the chat generated, then sent`);
  },
  async report() {
    const text = (await api('/recurring-tasks/report?runs=6')).body.text;
    const lines = text.split('\n');
    let runs = 0;
    lines.forEach((line, index) => {
      if (!/^ {2}\d{4}-\d\d-\d\dT/.test(line)) return;
      runs++;
      const status = line.trim().split(/\s+/)[1];
      assert.ok(['scheduled', 'waiting', 'sending', 'unresolved', 'sent', 'working', 'finished', 'not_sent', 'rejected', 'missed', 'skipped'].includes(status), `line ${index + 1} has no status: ${line}`);
      assert.ok(/^ {6}\S/.test(lines[index + 1] ?? ''), `line ${index + 2} is not a sentence: ${lines[index + 1]}`);
      assert.ok(/^ {6}next: \S/.test(lines[index + 2] ?? ''), `line ${index + 3} is not the next action: ${lines[index + 2]}`);
    });
    assert.ok(runs > 0, 'the report has no run');
    note(`${runs} runs in the report; each has a status, one sentence and the next action`);
  },
  async records() {
    const task = await setTask('records', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    await api('/recurring-tasks/disable', { id: task });
    const dir = path.join(STATE_DIR, 'scheduled-runs');
    const minute = await untilSecond(40, 2);
    await api('/recurring-tasks/enable', { id: task });
    await sleep(5_000);
    let refused;
    chmodSync(dir, 0o500);
    try {
      refused = await api('/recurring-tasks/run', { id: task });
      while (Date.now() < minute + 60_000 + 8_000) await sleep(500);
    } finally {
      chmodSync(dir, 0o700);
    }
    assert.equal(refused.status, 507, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'records_not_writable');
    const blocked = minute + 60_000;
    const log = readFileSync(TIMER_LOG, 'utf8').split('\n').filter((line) => line.includes('records_not_writable'));
    assert.ok(log.length > 0, 'the timer log has no line for the refused write');
    assert.equal((await runsOf(task)).filter((run) => run.scheduledAt === blocked).length, 0, 'a run was recorded while the records were not writable');
    note('the run and the timer signal were refused; the records are writable again');
    while (Date.now() < blocked + 60_000 + 8_000) await sleep(500);
    await api('/recurring-tasks/disable', { id: task });
    const after = await runsOf(task);
    for (const run of after) made.runs.add(run.id);
    const lost = after.find((run) => run.scheduledAt === blocked);
    assert.ok(lost, 'the occurrence whose record could not be written has no run after the records became writable');
    assert.equal(lost.status, 'missed', `the occurrence is ${lost.status}`);
    assert.ok(after.some((run) => run.scheduledAt === blocked + 60_000), 'the next occurrence has no run');
  },
  async 'app-down'() {
    const each = await setTask('app down', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    await api('/recurring-tasks/disable', { id: each });
    await quietApp();
    const minute = await untilSecond(45, 3);
    const lost = minute + 60_000;
    await api('/recurring-tasks/enable', { id: each });
    const once = await setTask('app down once', NO_TOOLS + TOKEN_RULE, { schedule: null, onceAt: lost });
    await sleep(5_000);
    execFileSync('systemctl', ['--user', 'stop', 'chat-on-steroids.service']);
    note('stopped the app');
    while (Date.now() < lost + 25_000) await sleep(500);
    execFileSync('systemctl', ['--user', 'start', 'chat-on-steroids.service']);
    await appBack();
    note('started the app');
    while (Date.now() < lost + 60_000 + 8_000) await sleep(500);
    await api('/recurring-tasks/disable', { id: each });
    const runs = await runsOf(each);
    for (const run of runs) made.runs.add(run.id);
    const missed = runs.find((run) => run.scheduledAt === lost);
    assert.ok(missed, 'the occurrence in the outage has no run');
    assert.equal(missed.status, 'missed', `the occurrence in the outage is ${missed.status}`);
    assert.ok(runs.some((run) => run.scheduledAt === lost + 60_000), 'the first occurrence after the outage has no run');
    const late = (await runsOf(once))[0];
    assert.ok(late, 'the one-time task has no run');
    made.runs.add(late.id);
    assert.equal(late.scheduledAt, lost);
    const done = await waitFor(late.id, replied, REPLY_LIMIT_MS);
    await assertTrueRecord(done);
    note(`the one-time occurrence started ${Math.round((done.createdAt - lost) / 1000)} s late`);
  },
  async 'hand-over'() {
    const old = args[0];
    assert.ok(old, 'give the id of a conversation that ChatGPT refuses as too long');
    const saved = await api('/recurring-tasks/set', {
      title: 'Scheduled work check: hand-over', prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: SAME CHAT PASS',
      continuationPrompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: HAND-OVER PASS',
      schedule: '0 0 1 1 *', target: 'same_chat', conversation: old, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const task = saved.body.task.id;
    made.tasks.add(task);
    const probe = (await api('/recurring-tasks/probe', { id: task })).body;
    const refusedOnSend = args.includes('--refused-on-send');
    assert.ok(probe.outcome.kind === 'rejected' || (refusedOnSend && probe.outcome.kind === 'ready'),
      `the page of ${old} loads (${JSON.stringify(probe.outcome).slice(0, 300)}); nothing was sent. ` +
      'Give --refused-on-send when ChatGPT refuses new messages in that conversation only at the send.');
    note(probe.outcome.kind === 'rejected' ? `the probe saw the code ${probe.outcome.code}` : 'the page loads; the refusal must come at the send');
    const refusedId = await startRun(task);
    const refused = await waitFor(refusedId, (r) => TERMINAL.has(r.status) || r.status === 'sent', 300_000);
    assert.notEqual(refused.status, 'sent', `ChatGPT accepted the check message in ${old}; that conversation is not too long`);
    assert.equal(refused.status, 'rejected');
    assert.equal(refused.turnResult, 'too_long');
    let handOver;
    for (const deadline = Date.now() + 60_000; ; await sleep(2_000)) {
      handOver = (await runsOf(task)).find((run) => run.handOver !== null);
      if (handOver) break;
      assert.ok(Date.now() < deadline, 'no hand-over run started');
    }
    made.runs.add(handOver.id);
    const moved = await waitFor(handOver.id, replied, REPLY_LIMIT_MS);
    assert.ok((moved.firstReply ?? '').includes('HAND-OVER PASS'), `the first reply has no token: ${moved.firstReply}`);
    assert.notEqual(moved.conversation, old);
    const after = (await api('/recurring-tasks')).body.tasks.find((entry) => entry.task.id === task).task;
    assert.equal(after.conversation, moved.conversation, 'the task did not move to the new conversation');
    const nextId = await startRun(task);
    const next = await waitFor(nextId, (r) => r.firstReply !== null || TERMINAL.has(r.status), 600_000);
    assert.equal(next.conversation, moved.conversation, 'the next run went to a different conversation');
    assert.ok((next.firstReply ?? '').includes('SAME CHAT PASS'), `the first reply has no token: ${next.firstReply}`);
    note(`the task moved from ${old} to ${moved.conversation}`);
  },
  async burst() {
    const minutes = Number(args[0] ?? 10);
    const opener = await setTask('burst opener', NO_TOOLS + TOKEN_RULE);
    const first = await waitFor(await startRun(opener), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(first);
    const fresh = await setTask('burst new chat', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    const saved = await api('/recurring-tasks/set', {
      title: 'Scheduled work check: burst same chat', prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BURST PASS',
      schedule: '* * * * *', target: 'same_chat', conversation: first.conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const same = saved.body.task.id;
    made.tasks.add(same);
    const startedAt = Date.now();
    while (Date.now() < startedAt + minutes * 60_000) await sleep(5_000);
    await api('/recurring-tasks/disable', { id: fresh });
    await api('/recurring-tasks/disable', { id: same });
    const settled = (run) => TERMINAL.has(run.status) || run.firstReply !== null;
    let freshRuns, sameRuns;
    for (const deadline = Date.now() + 300_000; ; await sleep(5_000)) {
      freshRuns = await runsOf(fresh);
      sameRuns = await runsOf(same);
      if ([...freshRuns, ...sameRuns].every(settled)) break;
      assert.ok(Date.now() < deadline, 'runs of the burst did not settle in five minutes');
    }
    for (const run of [...freshRuns, ...sameRuns]) made.runs.add(run.id);
    const count = (runs) => runs.reduce((all, run) => ({ ...all, [run.status]: (all[run.status] ?? 0) + 1 }), {});
    note('new chat:', JSON.stringify(count(freshRuns)), ' same chat:', JSON.stringify(count(sameRuns)));
    const minutesSeen = new Set(freshRuns.map((run) => run.scheduledAt));
    assert.equal(minutesSeen.size, freshRuns.length, 'a minute has two new-chat runs');
    assert.ok(freshRuns.length >= minutes - 1, `only ${freshRuns.length} new-chat runs in ${minutes} minutes`);
    const conversations = freshRuns.map((run) => run.conversation).filter(Boolean);
    assert.equal(new Set(conversations).size, conversations.length, 'two new-chat runs name one conversation');
    for (const run of freshRuns.filter((entry) => entry.sentAt !== null))
      assert.ok((run.firstReply ?? '').includes(TOKEN), `${run.id}: the first reply has no token: ${run.firstReply}`);
    const sent = sameRuns.filter((run) => run.sentAt !== null);
    assert.equal(new Set(sent.map((run) => run.messageId)).size, sent.length, 'two same-chat runs name one message');
    for (const run of sent) {
      assert.equal(run.conversation, first.conversation);
      assert.ok((run.firstReply ?? '').includes('BURST PASS'), `${run.id}: the first reply has no token: ${run.firstReply}`);
    }
    for (const run of sameRuns.filter((entry) => entry.sentAt === null))
      assert.ok(['skipped', 'not_sent'].includes(run.status) && (run.reason === null || run.reason !== 'unknown_state'),
        `${run.id} ended as ${run.status} (${run.reason})`);
    let rows;
    for (let attempt = 0; attempt < 6; attempt++) {
      rows = (await api('/recurring-tasks/audit?hours=1')).body.rows.filter((row) => made.runs.has(row.run));
      if (!rows.some((row) => row.chatgpt === 'not_read')) break;
      note('the audit could not read ChatGPT for some runs; it asks again in 45 seconds');
      await sleep(45_000);
    }
    const differ = rows.filter((row) => row.agrees === false);
    assert.equal(differ.length, 0, `the audit differs: ${JSON.stringify(differ).slice(0, 400)}`);
    note(`${rows.length} runs in the audit, 0 differ`);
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
if (check === 'turn-message-ids' || check === 'turn-evidence-retry') {
  const { test: nativeTest } = await import('node:test');
  await nativeTest(check, { timeout: check === 'turn-evidence-retry' ? 60_000 : args.includes('--fresh') ? 15 * 60_000 : 90_000 }, body);
} else {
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
}
