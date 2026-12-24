#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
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
const FAULT_CHECKS = new Set([
  'temporary-unavailable', 'temporary-acceptance-unknown', 'temporary-observation-lost', 'temporary-task-changed', 'temporary-answer-lost',
]);
const checkApp = FAULT_CHECKS.has(check) ? { child: null, mode: 'pass', sockets: new Set(), links: new Set(), withheld: 0, env: null, page: null, stop: null } : null;
let api = checkApp === null ? await bridge() : null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'PASS ' + randomUUID();
const TOKEN_RULE = 'Reply with exactly: ' + TOKEN + '.';
const NO_TOOLS = 'This is a check of the scheduler. Do not use any tool and do not claim a workstream. ';
const LONG_TEXT = 'write a story of about 2500 words about the keeper of a lighthouse, and do not make it shorter';
const TERMINAL = new Set(['finished', 'not_sent', 'rejected', 'missed', 'skipped']);
const started = Date.now();
const made = { tasks: new Set(), runs: new Set(), conversations: new Set() };
const POWER_EFFORTS = { Instant: [null, 'min'], Medium: ['standard'], High: ['extended'], 'Extra High': ['max'], Pro: [null, 'standard', 'extended', 'max'] };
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

async function recordOf(id) {
  return (await api(`/recurring-tasks/run?id=${id}`)).body;
}

const SENT_NOTHING = new Set(['wrong_setting_in_request', 'different_text_in_request', 'temporary_chat_unavailable', 'no_send_request']);

async function noRefusedSend({ run, evidence }) {
  const refused = factsOf(evidence, 'stream_response').find((facts) => facts.path === '/backend-api/f/conversation' && facts.status !== 200) ??
    (run.status === 'waiting' && (run.reason === 'usage_limit' || (run.controlUsedAt !== null && !SENT_NOTHING.has(run.reason))) ? run.reasonFacts : null);
  if (refused === null) return;
  await api('/recurring-tasks/disable', { id: run.task });
  throw new Error(`ChatGPT refused the send of ${run.id}; the task is disabled, and the check sends it no second time: ${JSON.stringify(refused).slice(0, 300)}`);
}

async function readRun(id) {
  const record = await recordOf(id);
  await noRefusedSend(record);
  return record;
}

async function waitFor(runId, done, limitMs = 480_000) {
  made.runs.add(runId);
  const deadline = Date.now() + limitMs;
  let seen = '';
  for (;;) {
    const { run } = await readRun(runId);
    const state = `${run.status}${run.reason ? ` (${run.reason})` : ''}`;
    if (state !== seen) { note(runId, state); seen = state; }
    if (done(run)) return run;
    assert.ok(Date.now() < deadline, `run ${runId} stayed ${state}`);
    if (checkApp !== null) assert.equal((await api('/recurring-tasks/tick', {})).status, 200, 'the app did not take the signal of the check');
    await sleep(2_000);
  }
}

async function startRun(taskId) {
  const answer = await api('/recurring-tasks/run', { id: taskId });
  assert.equal(answer.status, 200, `no run started: ${JSON.stringify(answer.body)}`);
  made.runs.add(answer.body.run.id);
  return answer.body.run.id;
}

const replied = (r) => (!r.temporary && r.firstReply !== null) || TERMINAL.has(r.status);
const REPLY_LIMIT_MS = 150_000;

const recordDir = path.join(STATE_DIR, 'scheduled-runs');
const factsOf = (evidence, stage) => evidence.map((row) => row.facts).filter((facts) => facts.stage === stage);
const acceptedMessages = (evidence) => evidence.filter((row) => row.to === 'sent').length;

async function browserChat(route, body) {
  const directory = path.join(process.env.XDG_RUNTIME_DIR, 'cos-browser-chat');
  const key = readFileSync(path.join(directory, 'key'), 'utf8').trim();
  return await new Promise((resolve, reject) => {
    const request = http.request({ socketPath: path.join(directory, 'http.sock'), path: route, method: body === undefined ? 'GET' : 'POST',
      headers: { host: '127.0.0.1:8780', 'x-cos-chat': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }, async (response) => {
      let text = '';
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode, body: JSON.parse(text) });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function browserReady(power) {
  const task = await setTask('browser ready', NO_TOOLS + TOKEN_RULE, { power });
  const probe = await api('/recurring-tasks/probe', { id: task });
  await cleanUp(task, []);
  assert.equal(probe.status, 200, JSON.stringify(probe.body));
  assert.equal(probe.body.outcome.kind, 'ready', `nothing was sent, because the browser cannot send: ${JSON.stringify(probe.body.outcome).slice(0, 300)}`);
  note(`the browser can send with the power ${power}`);
}

async function ordinaryConversation(text, ready) {
  const operation = randomUUID();
  const sent = await browserChat('/api/send', { kind: 'next', operation, conversationId: null, parentId: null, text, power: 'instant' });
  assert.equal(sent.status, 202, `the ordinary conversation was not sent: ${JSON.stringify(sent.body)}`);
  for (const deadline = Date.now() + REPLY_LIMIT_MS; ; await sleep(1_000)) {
    const listed = await browserChat('/api/sends');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const { chat, state, reason } = listed.body.items.find((item) => item.operation === operation);
    if (chat !== null) made.conversations.add(chat);
    if (chat !== null && ready.includes(state)) {
      note('ordinary conversation', chat, 'from POST /api/send, 1 accepted message');
      return chat;
    }
    assert.ok(!['notSent', 'refused', 'recoveryEnded', 'unknownAnswer', 'terminalConfirmed'].includes(state) && Date.now() < deadline,
      `the ordinary conversation is ${state}: ${reason}`);
  }
}

async function chatGPT(route) {
  const { accessToken, accountId, cookies } = JSON.parse(readFileSync(path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'),
    'chat-on-steroids', 'chatgpt-session.json'), 'utf8'));
  const response = await fetch(`https://chatgpt.com${route}`, {
    headers: {
      authorization: `Bearer ${accessToken}`, 'chatgpt-account-id': accountId, 'content-type': 'application/json',
      cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; '),
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
      origin: 'https://chatgpt.com', referer: 'https://chatgpt.com/',
    },
  });
  assert.equal(response.status, 200, `ChatGPT answered ${response.status} for ${route}`);
  return await response.json();
}

async function assertNoOrdinaryChat(run) {
  const listed = (await chatGPT('/backend-api/conversations?offset=0&limit=28&order=updated')).items.map((item) => item.id);
  assert.ok(run.conversation === null || !listed.includes(run.conversation), 'the message went to an ordinary chat: ChatGPT lists the conversation');
  const { rows } = (await api('/recurring-tasks/audit?hours=1')).body;
  const { chatgpt, agrees } = rows.find((row) => row.run === run.id);
  assert.deepEqual({ chatgpt, agrees }, { chatgpt: 'not_compared', agrees: null }, 'the audit compared a temporary run');
}

async function assertTemporaryRecord(run) {
  assert.equal(run.status, 'finished', `the run ended as ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 400)}`);
  assert.equal(run.turnResult, 'completed');
  const { evidence } = await readRun(run.id);
  const request = factsOf(evidence, 'temporary_request_verified').at(-1);
  assert.equal(request.history_and_training_disabled, true);
  assert.equal(request.temporary_chat_requests_personalization, true);
  const task = (await api('/recurring-tasks')).body.tasks.find((entry) => entry.task.id === run.task).task;
  assert.ok(POWER_EFFORTS[task.power].includes(request.effort), `the request used the effort ${request.effort} for ${task.power}`);
  assert.deepEqual([run.model, run.effort, run.messageId], [request.model, request.effort, request.messageId]);
  const sent = evidence.filter((row) => row.to === 'sent');
  assert.equal(sent.length, 1, `${sent.length} messages were accepted`);
  assert.equal(sent[0].facts.status, 200);
  assert.ok(run.conversation, 'the stream gave no conversation identity');
  const terminal = factsOf(evidence, 'stream_terminal_observed').at(-1);
  assert.deepEqual([terminal.conversation, terminal.messageId], [run.conversation, run.messageId]);
  const answer = readFileSync(path.join(recordDir, `${run.id}.answer.md`), 'utf8');
  assert.ok(answer.includes(TOKEN), `the saved answer has no token: ${answer.slice(0, 300)}`);
  assert.equal(run.firstCallAt !== null, evidence.some((row) => row.source === 'connector_log'), 'the run record and the connector log differ');
  await assertNoOrdinaryChat(run);
  note(`1 accepted message, ${run.callCount} connector calls, ${answer.length} characters of the answer saved`);
}

async function assertTrueRecord(run, from = 'reply') {
  if (run.temporary) return await assertTemporaryRecord(run);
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
  for (const run of runs) if (run.conversation && !run.temporary) await api('/recurring-tasks/archive', { run: run.id });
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
  const { runs } = (await api(`/recurring-tasks/runs?task=${taskId}&limit=40`)).body;
  for (const run of runs) if (!TERMINAL.has(run.status)) await readRun(run.id);
  return runs.sort((a, b) => a.scheduledAt - b.scheduledAt);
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

const REQUEST_BYTES = 600;
const faultProxy = http.createServer();
faultProxy.on('connect', (request, client, head) => {
  if (checkApp.mode === 'refuse') return client.end('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n');
  const [host, port] = checkApp.page === null ? request.url.split(':') : ['127.0.0.1', checkApp.page];
  const link = { answered: false, sent: 0 };
  checkApp.links.add(link);
  client.on('data', (bytes) => { if (link.answered) link.sent += bytes.length; });
  const server = net.connect(Number(port), host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    server.write(head);
    client.pipe(server);
  });
  server.on('data', (bytes) => {
    link.answered = true;
    if (checkApp.mode === 'withhold' && link.sent > REQUEST_BYTES) checkApp.withheld += bytes.length;
    else client.write(bytes);
  });
  for (const [socket, other] of [[client, server], [server, client]]) {
    checkApp.sockets.add(socket);
    socket.on('error', () => other.destroy());
    socket.on('close', () => { checkApp.sockets.delete(socket); checkApp.links.delete(link); other.destroy(); });
  }
});

function setNetwork(mode) {
  checkApp.mode = mode;
  if (mode === 'withhold') {
    checkApp.withheld = 0;
    for (const link of checkApp.links) link.sent = 0;
  }
  if (mode === 'refuse') for (const socket of checkApp.sockets) socket.destroy();
  note('network of the app under check:', mode);
}

const SEND_OBSERVER = `data:text/javascript,${encodeURIComponent(`const send = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const response = await send(url, init);
  if (url === 'https://chatgpt.com/backend-api/f/conversation' && response.status === 200) {
    const token = response.headers.get('x-conduit-token');
    process.send({ stop: { headers: token === null ? init.headers : { ...init.headers, 'x-conduit-token': token }, streamToken: token !== null } });
  }
  return response;
};`)}`;

async function interruptTurn(conversation) {
  assert.ok(conversation, 'the record has no conversation to interrupt');
  assert.ok(checkApp.stop, 'the stream of the app gave no turn to interrupt');
  const response = await fetch('https://chatgpt.com/backend-api/stop_conversation', {
    method: 'POST', headers: checkApp.stop.headers, body: JSON.stringify({ conversation_id: conversation, exclude_async_types: [] }),
  });
  note(`ChatGPT answered ${response.status} for the stop of the turn:`, (await response.text()).slice(0, 200), checkApp.stop.streamToken ? 'with the token of the stream' : 'with the token of the send');
  assert.equal(response.status, 200);
}

async function startCheckApp() {
  assert.ok(process.env.COS_STATE_DIR && process.env.COS_ROOT, 'this check starts its own app: set COS_STATE_DIR to a disposable state directory and COS_ROOT to a disposable approved directory');
  if (checkApp.env === null) {
    assert.ok(!existsSync(path.join(STATE_DIR, 'local-token')), `${STATE_DIR} belongs to an app that already started; give an empty directory`);
    await new Promise((resolve) => faultProxy.listen(0, '127.0.0.1', resolve));
    const proxy = `http://127.0.0.1:${faultProxy.address().port}`;
    checkApp.env = { ...process.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: '127.0.0.1,localhost',
      ...(checkApp.page === null ? {} : { COS_BROWSER_CHAT_CHROME_FLAGS: `${process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? ''} --ignore-certificate-errors --proxy-server=${proxy}`.trim() }) };
    delete checkApp.env.HTTP_PROXY;
    delete checkApp.env.http_proxy;
  }
  const log = openSync(path.join(path.dirname(STATE_DIR), 'app.log'), 'a', 0o600);
  checkApp.child = spawn(process.execPath, ['--import', SEND_OBSERVER, '--import', 'tsx', 'src/main/headless.ts'], { env: checkApp.env, stdio: ['ignore', log, log, 'ipc'] });
  checkApp.child.on('message', ({ stop }) => { checkApp.stop = stop; });
  await appBack();
  note('the app under check answers');
}

async function restartCheckApp() {
  const ended = new Promise((resolve) => checkApp.child.once('exit', resolve));
  checkApp.child.kill('SIGKILL');
  await ended;
  await startCheckApp();
}

async function untilEvidence(runId, wanted, limitMs = 120_000) {
  const file = path.join(recordDir, `${runId}.jsonl`);
  for (const deadline = Date.now() + limitMs; ; await sleep(5)) {
    const rows = readFileSync(file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
    const row = rows.find(wanted);
    if (row) return row;
    if (rows.at(-1)?.to === 'waiting' || rows.at(-1)?.facts.stage === 'stream_response') await readRun(runId);
    assert.ok(Date.now() < deadline, `the evidence of ${runId} did not arrive: ${JSON.stringify(rows.at(-1))}`);
  }
}

const observationEnded = (row) => row.facts.stage === 'observation_lost';
const seconds = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');

async function reportOf(run) {
  const { tasks } = (await api('/recurring-tasks')).body;
  const { sentence, next } = tasks.find((entry) => entry.task.id === run.task).runs.find((entry) => entry.id === run.id);
  note(run.id, 'report:', sentence, '| next:', next);
  return { sentence, next };
}

const CASE_1 = {
  sentence: "The message left, and it is not known if ChatGPT accepted it. No second message is sent. ChatGPT's history cannot decide it, because the chat is temporary.",
  next: 'The app waits for a connector call of the run.',
};
const case2 = (run) => ({
  sentence: `ChatGPT accepted the message. The app lost the stream of the answer. Last stream status: ${(run.lastStreamStatus?.status ?? null) === null ? 'not known' : `${run.lastStreamStatus.status} at ${seconds(run.lastStreamStatus.at)}`}.`,
  next: 'The app reads the stream status and the connector records.',
});
const case4 = (run) => ({
  sentence: `The turn ended, and its answer was not captured. ChatGPT cannot supply it, because the chat is temporary. The run made ${run.callCount} connector calls.`,
  next: 'none',
});
const endedWithResult = (by, run) => ({
  sentence: `The run ended by ${by}. The recorded result of its turn is ${run.turnResult} (${run.turnResultCode}). No recovery message is sent.`,
  next: 'none',
});

async function stopOnRequest(runId) {
  assert.equal((await api('/recurring-tasks/stop', { run: 'sr_unknown' })).status, 404);
  execFileSync(process.execPath, ['scripts/scheduled-work.mjs', 'stop', runId], { stdio: 'inherit' });
  const run = (await readRun(runId)).run;
  assert.equal(run.status, 'finished', `the stopped run is ${run.status}`);
  assert.equal((await api('/recurring-tasks/stop', { run: runId })).status, 409, 'a finished run was stopped again');
  return run;
}

async function noOtherSend(run, evidence, accepted) {
  const dispatched = factsOf(evidence, 'request_dispatch_started').length;
  assert.equal(dispatched, 1, `${dispatched} send requests left`);
  assert.equal(acceptedMessages(evidence), accepted);
  assert.equal(run.recovery, null, 'the run started a recovery');
  await assertNoOrdinaryChat(run);
}

const spacing = Number(args.find((arg) => arg.startsWith('--spacing='))?.slice(10) ?? 45);
const selected = args.filter((arg) => /^[1-9]$/.test(arg)).map(Number);
const marker = () => path.join(process.env.COS_ROOT, `check-${randomUUID()}.txt`);
const workPrompt = (file, calls, last = '', ending = `Then ${TOKEN_RULE}`) =>
  `This is a check of the scheduler. ${CLAIM}Then use the exec_command tool exactly ${calls} times to run \`date +%s >> ${file}\` , one call after the other, and use the sleep tool for ${spacing} seconds before each call. ${last}${ending}`;
const DONE = 'Then call the workstream tool with action="done", the workstream name that the answer to your claim gives for done, and your current workstream_id. Wait for its answer. ';
const connector = args.find((arg) => arg.startsWith('--connector='))?.slice(12) ?? null;
const CLAIM = `First claim the workstream as this message says. ${connector === null ? '' : `Use only the tools of the ${connector} connector. `}`;
const lines = (file) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => seconds(Number(line) * 1000)) : [];

async function faultRuns(all) {
  await startCheckApp();
  for (const [index, body] of all.entries()) {
    if (selected.length > 0 && !selected.includes(index + 1)) continue;
    note(`run ${index + 1}`);
    setNetwork('pass');
    await body();
  }
}

async function loseObservation(runId) {
  await untilEvidence(runId, (row) => row.to === 'sent');
  setNetwork('refuse');
  await untilEvidence(runId, observationEnded);
}

const checks = {
  async 'temporary-unavailable'() {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'cos-check-page-'));
    const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(directory, name));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=chatgpt.com',
      '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const page = `<!doctype html><title>ChatGPT</title><div contenteditable="true">&nbsp;</div><script>
      document.querySelector('div').addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        void fetch('/backend-api/f/conversation', { method: 'POST', headers: { Authorization: 'Bearer check' }, body: JSON.stringify({
          history_and_training_disabled: false, temporary_chat_requests_personalization: true,
          messages: [{ id: 'page', author: { role: 'user' }, content: { content_type: 'text', parts: ['ok'] } }] }) });
      });
    </script>`;
    const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(page);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    checkApp.page = server.address().port;
    await startCheckApp();
    const task = await setTask('temporary unavailable', NO_TOOLS + TOKEN_RULE);
    const runId = await startRun(task);
    await untilEvidence(runId, (row) => row.to === 'waiting');
    const { run, evidence } = await readRun(runId);
    assert.deepEqual([run.status, run.reason], ['waiting', 'temporary_chat_unavailable'], JSON.stringify(run.reasonFacts));
    assert.equal(run.reasonFacts.history_and_training_disabled, false);
    assert.equal(run.reasonFacts.temporary_chat_requests_personalization, true);
    assert.equal(factsOf(evidence, 'request_dispatch_started').length, 0, 'a send request left');
    assert.deepEqual([acceptedMessages(evidence), run.conversation], [0, null]);
    assert.deepEqual(await reportOf(run), {
      sentence: `ChatGPT did not give a Personalized Temporary Chat. Nothing was sent, and the message is not sent to an ordinary chat. The app tries again each minute until ${seconds(run.windowEndsAt)}.`,
      next: 'The app tries again at the next minute.',
    });
    server.close();
    rmSync(directory, { recursive: true });
  },
  async 'temporary-acceptance-unknown'() {
    const cutBeforeIdentity = async (runId) => {
      await untilEvidence(runId, (row) => row.facts.stage === 'request_dispatch_started');
      setNetwork('withhold');
      for (const deadline = Date.now() + 60_000; checkApp.withheld === 0; await sleep(50))
        assert.ok(Date.now() < deadline, 'ChatGPT did not answer the send request');
      note('the answer of the server to the send request was withheld');
      setNetwork('refuse');
      const row = await untilEvidence(runId, (entry) => entry.to === 'unresolved');
      setNetwork('pass');
      assert.equal(row.facts.acceptance, 'unknown');
    };
    await faultRuns([
      async () => {
        const due = new Date(Math.ceil((Date.now() + (spacing + 15) * 1_000) / 60_000) * 60_000);
        const task = await setTask('acceptance unknown', NO_TOOLS + TOKEN_RULE,
          { schedule: `${due.getMinutes()} ${due.getHours()} * * *` });
        const runId = await startRun(task);
        await cutBeforeIdentity(runId);
        await api('/recurring-tasks/disable', { id: task });
        assert.deepEqual(await reportOf((await readRun(runId)).run), CASE_1);
        await restartCheckApp();
        const kept = await waitFor(runId, (r) => Date.now() > r.windowEndsAt + 2_000 || r.status !== 'unresolved', 180_000);
        assert.equal(kept.status, 'unresolved', 'the restart or the end of the window changed the run');
        assert.deepEqual(await reportOf(kept), CASE_1);
        assert.deepEqual((await runsOf(task)).map((run) => run.id), [runId], 'an additional run was made');
        const stopped = await stopOnRequest(runId);
        assert.deepEqual([stopped.turnResult, stopped.turnResultCode], ['unknown_result', 'authorized_stop']);
        assert.deepEqual(await reportOf(stopped), {
          sentence: 'The run was stopped on request. The app did not see the end of its turn, and a turn at ChatGPT can still run.', next: 'none',
        });
        await noOtherSend(stopped, (await readRun(runId)).evidence, 0);
        await api('/recurring-tasks/delete', { id: task });
      },
      async () => {
        const file = marker();
        const runId = await startRun(await setTask('acceptance by claim', workPrompt(file, 2)));
        await cutBeforeIdentity(runId);
        const run = await waitFor(runId, (r) => r.status !== 'unresolved', 300_000);
        assert.equal(run.status, 'working', 'the connector claim did not move the run');
        const { evidence } = await readRun(runId);
        const claim = evidence.find((row) => row.from === 'unresolved' && row.to === 'working');
        assert.equal(claim.source, 'connector_log');
        assert.equal(run.sentAt, run.firstCallAt);
        assert.deepEqual(await reportOf(run), case2(run));
        await waitFor(runId, () => lines(file).length === 2, 300_000);
        await stopOnRequest(runId);
        await noOtherSend((await readRun(runId)).run, (await readRun(runId)).evidence, 0);
        note('1 accepted message, proved by the claim');
      },
    ]);
  },
  async 'temporary-observation-lost'() {
    const observe = async (name, lose) => {
      const file = marker();
      const runId = await startRun(await setTask(name, workPrompt(file, 4)));
      await lose(runId);
      const lost = await waitFor(runId, (r) => r.lastStreamStatus !== null || TERMINAL.has(r.status), 180_000);
      assert.ok(['sent', 'working'].includes(lost.status), `the run is ${lost.status} after the observation was lost`);
      assert.deepEqual(await reportOf(lost), case2(lost));
      setNetwork('pass');
      const ended = await waitFor(runId, (r) => (lines(file).length === 4 && r.lastStreamStatus?.status === 'COMPLETE') || TERMINAL.has(r.status) ||
        (lines(file).length < 4 && Date.now() > lost.sentAt + (spacing + 60) * 4_000), 1_200_000);
      const { evidence } = await readRun(runId);
      const reads = evidence.filter((row) => row.source === 'chatgpt_records' && 'streamStatus' in row.facts);
      note(`${reads.length} stream_status reads:`, reads.map((row) => `${row.facts.streamStatus ?? `read failed (${row.facts.observationError})`} at ${seconds(row.at)}`).join(', '));
      note('connector calls of the turn:', lines(file).join(', ') || 'none');
      assert.ok(['sent', 'working'].includes(ended.status), `the run ended as ${ended.status} from a stream status`);
      assert.deepEqual(await reportOf(ended), case2(ended));
      await noOtherSend(ended, evidence, 1);
      await stopOnRequest(runId);
    };
    await faultRuns([
      () => observe('observation lost', loseObservation),
      () => observe('observation lost by a restart', async (runId) => {
        await untilEvidence(runId, (row) => row.to === 'sent');
        setNetwork('refuse');
        await restartCheckApp();
      }),
    ]);
  },
  async 'temporary-task-changed'() {
    await faultRuns([async () => {
      const prompt = `This is a check of the scheduler. Do not use any tool. Your task is: ${LONG_TEXT}.`;
      const task = await setTask('task changed', prompt);
      const runId = await startRun(task);
      const { facts } = await untilEvidence(runId, (row) => row.to === 'sent');
      await setTask('task changed', `${prompt} Changed.`);
      await untilEvidence(runId, (row) => row.facts.stage === 'stream_resume_available');
      const { run: sent } = await readRun(runId);
      await sleep(3_000);
      await interruptTurn(sent.conversation);
      const run = await waitFor(runId, (r) => !['sent', 'working'].includes(r.status), 120_000);
      assert.equal(facts.status, 200);
      assert.deepEqual([run.status, run.turnResult, run.turnResultCode], ['unresolved', 'stopped_early', 'interrupted']);
      assert.deepEqual(await reportOf(run), {
        sentence: 'ChatGPT accepted the message, and its turn failed. Recovery stopped because the task was changed, disabled or deleted.', next: 'none',
      });
      const stopped = await stopOnRequest(runId);
      assert.deepEqual([stopped.turnResult, stopped.turnResultCode], ['stopped_early', 'interrupted']);
      assert.deepEqual(await reportOf(stopped), endedWithResult('a stop on request', stopped));
      await noOtherSend(stopped, (await readRun(runId)).evidence, 1);
    }]);
  },
  async 'temporary-answer-lost'() {
    const assertLost = async (run) => {
      assert.deepEqual([run.status, run.turnResult, run.turnResultCode], ['finished', 'unknown_result', 'temporary_result_unavailable']);
      assert.deepEqual(await reportOf(run), case4(run));
      await noOtherSend(run, (await readRun(run.id)).evidence, 1);
    };
    await faultRuns([
      async () => {
        const runId = await startRun(await setTask('answer not saved', NO_TOOLS + TOKEN_RULE));
        const blocked = path.join(recordDir, `${runId}.answer.md.pending.tmp`);
        mkdirSync(blocked);
        await untilEvidence(runId, (row) => row.facts.stage === 'result_persistence_waiting');
        assert.equal((await api('/recurring-tasks/stop', { run: runId })).status, 409, 'a run whose stream is observed was stopped');
        await restartCheckApp();
        await assertLost(await waitFor(runId, (r) => TERMINAL.has(r.status), 120_000));
        rmdirSync(blocked);
      },
      async () => {
        const file = marker();
        const runId = await startRun(await setTask('done after the loss', workPrompt(file, 2, DONE)));
        await loseObservation(runId);
        setNetwork('pass');
        const run = await waitFor(runId, (r) => TERMINAL.has(r.status), 600_000);
        await assertLost(run);
        assert.ok(run.callCount >= 2, `the record counts ${run.callCount} connector calls`);
      },
      async () => {
        const file = marker();
        const runId = await startRun(await setTask('done before the end of the stream',
          workPrompt(file, 1, DONE, 'If that call was refused, reply only with the text of its answer. Otherwise ' + LONG_TEXT + '.')));
        const { run: first } = await readRun(runId);
        const completion = async () => (await api('/workstreams')).body.workstreams.find((row) => row.id === first.workstream)?.lastCompletion;
        for (const deadline = Date.now() + 300_000; !(await completion()); await sleep(500)) assert.ok(Date.now() < deadline, 'the worker did not call done');
        await api('/recurring-tasks/tick', {});
        await sleep(2_000);
        const { run: observed } = await readRun(runId);
        assert.equal(observed.status, 'working', 'done ended the run while its stream was observed');
        await interruptTurn(observed.conversation);
        const run = await waitFor(runId, (r) => TERMINAL.has(r.status), 120_000);
        assert.deepEqual([run.status, run.turnResult, run.turnResultCode], ['finished', 'stopped_early', 'interrupted']);
        assert.deepEqual(await reportOf(run), endedWithResult('the done of the worker', run));
        await noOtherSend(run, (await readRun(runId)).evidence, 1);
      },
    ]);
  },
  async 'one-run'() {
    const task = await setTask('one run', NO_TOOLS + TOKEN_RULE);
    const browsers = () => execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).split('\n').filter((line) => line.includes('/cos-challenge-')).length;
    const before = browsers();
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    const statuses = (await readRun(run.id)).evidence.filter((row) => row.to).map((row) => row.to);
    assert.deepEqual(statuses, ['scheduled', 'sending', 'sent', 'finished']);
    for (const deadline = Date.now() + 15_000; browsers() > before; await sleep(500))
      assert.ok(Date.now() < deadline, 'an isolated browser process of the run remains');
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
      const conversation = await ordinaryConversation(NO_TOOLS + TOKEN_RULE, ['terminalConfirmed']);
      const opener = await setTask(`native ancestry opener ${TOKEN}`, NO_TOOLS + TOKEN_RULE, { target: 'same_chat', conversation });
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
      `This is a check of the scheduler. ${CLAIM}Then use the exec_command tool one time to run \`ls ${workspace}\` . Then ${TOKEN_RULE}`,
      { workspace });
    const run = await waitFor(await startRun(task), (r) => TERMINAL.has(r.status));
    await assertTrueRecord(run, 'end');
    assert.ok(run.firstCallAt !== null, 'the record has no first connector call');
    assert.ok(run.callCount >= 2, `the record counts ${run.callCount} connector calls`);
    const working = (await readRun(run.id)).evidence.find((row) => row.to === 'working');
    assert.equal(working?.source, 'connector_log', 'the first connector call did not move the run to working');
    assert.ok(run.finishedAt >= run.sentAt, 'the turn ended before the message was accepted');
    await cleanUp(task, [run]);
  },
  async power() {
    const position = args[0];
    const expected = position === 'Pro' ? undefined : POWER_EFFORTS[position];
    assert.ok(expected, 'give Instant, Medium, High or "Extra High"');
    const task = await setTask(`power ${position}`, NO_TOOLS + TOKEN_RULE, { power: position });
    const run = await waitFor(await startRun(task), replied, REPLY_LIMIT_MS);
    await assertTrueRecord(run);
    assert.ok(expected.includes(run.effort), `the request named the effort ${run.effort}`);
    await cleanUp(task, [run]);
  },
  async 'wrong-setting'() {
    const task = await setTask('wrong setting', NO_TOOLS + TOKEN_RULE, { model: 'a-model-that-chatgpt-does-not-have' });
    const runId = await startRun(task);
    const run = await waitFor(runId, (r) => r.status === 'waiting' || TERMINAL.has(r.status));
    assert.equal(run.status, 'waiting');
    assert.equal(run.reason, 'wrong_setting_in_request', JSON.stringify(run.reasonFacts).slice(0, 300));
    assert.equal(run.conversation, null);
    assert.ok(run.reasonFacts.model.length > 0, 'the record does not hold the model of the request');
    assert.equal(run.reasonFacts.requiredModel, 'a-model-that-chatgpt-does-not-have');
    note('the request named', run.reasonFacts.model, run.reasonFacts.effort);
    await api('/recurring-tasks/delete', { id: task });
    await api('/recurring-tasks/tick', {});
    const ended = await waitFor(runId, (r) => TERMINAL.has(r.status), 180_000);
    assert.equal(ended.status, 'not_sent');
    const { evidence } = await readRun(runId);
    assert.equal(factsOf(evidence, 'request_dispatch_started').length, 0, 'a send request left');
    assert.equal(acceptedMessages(evidence), 0);
    await assertNoOrdinaryChat(ended);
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
    await browserReady('Instant');
    const conversation = await ordinaryConversation(NO_TOOLS + TOKEN_RULE, ['terminalConfirmed']);
    const title = 'Scheduled work check: same chat';
    const saved = await api('/recurring-tasks/set', {
      title, prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: SAME CHAT PASS',
      schedule: '* * * * *', target: 'same_chat', conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const task = saved.body.task.id;
    made.tasks.add(task);
    let occurrences = [];
    for (const deadline = Date.now() + 600_000; occurrences.filter((run) => run.sentAt !== null).length < 3; await sleep(2_000)) {
      assert.ok(Date.now() < deadline, `${occurrences.length} occurrences came due, and fewer than three were sent in ten minutes`);
      occurrences = await runsOf(task);
      for (const run of occurrences) made.runs.add(run.id);
    }
    await api('/recurring-tasks/disable', { id: task });
    const done = [];
    for (const { id } of occurrences.filter((run) => run.sentAt !== null)) done.push(await waitFor(id, (r) => r.firstReply !== null || TERMINAL.has(r.status), 300_000));
    assert.equal(done.length, 3, `${done.length} occurrences were sent`);
    for (const run of done) assert.ok(['sent', 'working', 'finished'].includes(run.status), `a same-chat run ended as ${run.status}: ${JSON.stringify(run.reasonFacts).slice(0, 300)}`);
    const messages = new Set(done.map((run) => run.messageId));
    assert.equal(messages.size, done.length, 'two runs name the same message');
    for (const run of done) {
      assert.equal(run.conversation, conversation, 'a run went to a different conversation');
      assert.ok((run.firstReply ?? '').includes('SAME CHAT PASS'), `the first reply has no token: ${run.firstReply}`);
    }
    const audit = (await api('/recurring-tasks/audit?hours=1')).body;
    for (const run of done) {
      const row = audit.rows.find((entry) => entry.run === run.id);
      assert.ok(row && row.agrees !== false, `the audit differs for ${run.id}: ${row?.chatgpt} ${row?.detail}`);
    }
    await sleep(3_000);
    await cleanUp(task, [done[0]]);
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
    const conversation = await ordinaryConversation(
      `${NO_TOOLS}First write: ${TOKEN}. Then ${LONG_TEXT}.`, ['streaming']);
    const saved = await api('/recurring-tasks/set', {
      title: 'Scheduled work check: same chat busy', prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BUSY PASS',
      schedule: '0 0 1 1 *', target: 'same_chat', conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    made.tasks.add(saved.body.task.id);
    const runId = await startRun(saved.body.task.id);
    const run = await waitFor(runId, (r) => r.firstReply !== null || TERMINAL.has(r.status), 600_000);
    const waits = (await readRun(runId)).evidence.filter((event) => event.to === 'waiting');
    assert.ok(waits.some((event) => event.facts.streamStatus === 'IS_STREAMING'),
      `the run did not wait for the turn: ${JSON.stringify(waits.map((event) => event.facts)).slice(0, 300)}`);
    assert.equal(run.conversation, conversation);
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
    const conversation = await ordinaryConversation(NO_TOOLS + TOKEN_RULE, ['terminalConfirmed']);
    const fresh = await setTask('burst new chat', NO_TOOLS + TOKEN_RULE, { schedule: '* * * * *' });
    const saved = await api('/recurring-tasks/set', {
      title: 'Scheduled work check: burst same chat', prompt: 'This is a check of the scheduler. Do not use any tool. Reply with exactly: BURST PASS',
      schedule: '* * * * *', target: 'same_chat', conversation, power: 'Instant',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const same = saved.body.task.id;
    made.tasks.add(same);
    const startedAt = Date.now();
    while (Date.now() < startedAt + minutes * 60_000) {
      for (const id of [fresh, same]) await runsOf(id);
      await sleep(5_000);
    }
    await api('/recurring-tasks/disable', { id: fresh });
    await api('/recurring-tasks/disable', { id: same });
    const settled = replied;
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
    for (const run of freshRuns.filter((entry) => entry.sentAt !== null)) await assertTemporaryRecord(run);
    const sent = sameRuns.filter((run) => run.sentAt !== null);
    assert.equal(new Set(sent.map((run) => run.messageId)).size, sent.length, 'two same-chat runs name one message');
    for (const run of sent) {
      assert.equal(run.conversation, conversation);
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
    const run = (await recordOf(id).catch(() => null))?.run;
    if (!run?.conversation || run.temporary || archived.has(run.conversation)) continue;
    archived.add(run.conversation);
    await api('/recurring-tasks/archive', { run: id }).catch(() => null);
  }
  let accepted = 0;
  let statusReads = 0;
  for (const id of made.runs) {
    const evidence = (await recordOf(id).catch(() => null))?.evidence ?? [];
    accepted += acceptedMessages(evidence) || Number(evidence.some((row) => row.from === 'unresolved' && row.to === 'working'));
    statusReads += evidence.filter((row) => row.source === 'chatgpt_records' && 'streamStatus' in row.facts).length;
  }
  note(`${accepted} accepted messages of runs, ${made.conversations.size} of ordinary conversations, ${statusReads} stream_status reads`);
  for (const id of made.conversations) if (!archived.has(id)) await browserChat('/api/operation', { kind: 'archive', id }).catch(() => null);
  for (const id of made.tasks) await api('/recurring-tasks/delete', { id }).catch(() => null);
  checkApp?.child?.kill('SIGTERM');
  note(failure ? `FAIL ${check}: ${failure.message}` : `PASS ${check}`);
  process.exit(failure ? 1 : 0);
}
