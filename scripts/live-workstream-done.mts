import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const out = process.argv[2]!;
const connector = process.argv[3]!;
const data = path.join(os.homedir(), '.config', 'chat-on-steroids');
const token = readFileSync(path.join(data, 'state', 'local-token'), 'utf8').trim();
const name = 'done-check-' + Date.now();
const folder = path.join(os.homedir(), 'gitclones', name);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...words: unknown[]) => console.log(new Date().toISOString(), ...words);
let chat: string | null = null;
const facts: Record<string, unknown> = { name, startedAt: new Date().toISOString() };

async function bridge(route: string, body?: object) {
  const answer = await fetch('http://127.0.0.1:8765' + route, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: answer.status, body: await answer.json() };
}
const rows = async () => JSON.parse(readFileSync(path.join(data, 'state', 'workstreams.json'), 'utf8')).rows as any[];
const mine = async () => (await rows()).find((row) => row.id === name) ?? null;

async function chatService(route: string, body?: object): Promise<{ status: number; body: any }> {
  if (!body) for (let left = 4; left > 0; left--) try { return await chatRequest(route); } catch (error) { log('retry', String(error)); await sleep(1_000); }
  return await chatRequest(route, body);
}
async function chatRequest(route: string, body?: object): Promise<{ status: number; body: any }> {
  const directory = path.join(process.env['XDG_RUNTIME_DIR']!, 'cos-browser-chat');
  const key = readFileSync(path.join(directory, 'key'), 'utf8').trim();
  return await new Promise((resolve, reject) => {
    const request = http.request({ agent: false, socketPath: path.join(directory, 'http.sock'), path: route, method: body ? 'POST' : 'GET',
      headers: { host: '127.0.0.1:8780', 'x-cos-chat': key, ...(body ? { 'content-type': 'application/json' } : {}) } }, async (response) => {
      let text = '';
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode!, body: JSON.parse(text) });
    });
    request.on('error', reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
}

async function send(text: string, conversationId: string | null, parentId: string | null) {
  const operation = randomUUID();
  const sent = await chatService('/api/send', { kind: 'next', operation, conversationId, parentId, text, power: 'instant' });
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  let last = '';
  for (const deadline = Date.now() + 180_000; ; await sleep(1_000)) {
    const listed = await chatService('/api/sends');
    const item = listed.body.items.find((entry: any) => entry.operation === operation);
    if (item && item.state !== last) { last = item.state; log('send', item.state, item.chat, item.reason ?? ''); }
    if (item?.chat) { chat = item.chat; facts['chat'] = chat; }
    if (item?.state === 'terminalConfirmed') return item.chat as string;
    assert.ok(!['notSent', 'refused', 'recoveryEnded', 'unknownAnswer'].includes(last) && Date.now() < deadline, 'send ' + last);
  }
}

function record(chat: string) {
  const ran = spawnSync('node', ['--import', 'tsx', 'scripts/chat-backend.ts'], { encoding: 'utf8',
    input: JSON.stringify({ trigger: '005 T005 record', parallel: 1, stopAt429: true, requests: [{ method: 'GET', path: '/backend-api/conversation/' + chat }] }) });
  assert.equal(ran.status, 0, ran.stderr);
  const answer = JSON.parse(ran.stdout);
  const first = Array.isArray(answer) ? answer[0] : (answer.responses ?? answer.results ?? answer.answers)[0];
  const body = typeof first.body === 'string' ? JSON.parse(first.body) : first.body;
  assert.equal(body.conversation_id, chat);
  return body;
}
const usersOf = (body: any) => Object.values<any>(body.mapping).filter((node) => node.message?.author.role === 'user' && !node.message.metadata?.is_visually_hidden_from_conversation).map((node) => node.message.id);

mkdirSync(folder);
try {
  const before = (await rows()).length;
  chat = await send([
    'This is an acceptance check of one tool. Do not edit files, run commands or read files.',
    'Use only the workstream tool of the ' + connector + ' connector.',
    '1. Call it with action="start", workstream="' + name + '", path="/gitclones/' + name + '".',
    '2. Then call it with action="done", workstream="' + name + '", the workstream_id that step 1 returned, and statement="Live bounded assignment complete".',
    'Then reply with exactly DONE-LIVE-FIXTURE.',
  ].join('\n'), null, null);
  facts['chat'] = chat;
  const done = await mine();
  log('row after the turn', JSON.stringify(done));
  facts['afterDone'] = done;
  assert.ok(done, 'the workstream was not started');
  const saved = JSON.parse(readFileSync(path.join(data, 'state', 'workstreams.json'), 'utf8')).rows.find((row: any) => row.id === name);
  facts['savedAfterDone'] = { autoAdvance: saved.autoAdvance, claimReleased: saved.claimReleased, assignment: saved.assignment, lastCompletion: saved.lastCompletion && { statement: saved.lastCompletion.statement } };
  assert.equal(saved.autoAdvance, true);
  assert.equal(saved.claimReleased, true);
  assert.equal(saved.assignment.disposition, 'completed');
  assert.equal(saved.lastCompletion.statement, 'Live bounded assignment complete');
  await sleep(150_000);
  const quiet = await mine();
  facts['afterQuiet'] = quiet;
  assert.equal(quiet.claimReleased, true);
  assert.ok(!quiet.actionId && !quiet.commandId && !quiet.error, JSON.stringify(quiet));
  const one = record(chat);
  facts['userMessagesAfterQuiet'] = usersOf(one);
  assert.equal(usersOf(one).length, 1, 'a controller message reached the conversation');
  log('SC-001 holds: 1 user message, 150 s after the end of the turn');

  const countBefore = (await rows()).length;
  await send('Use only the workstream tool of the ' + connector + ' connector. Call it once with action="continue" and workstream="' + name + '". Then reply with exactly REUSED-LIVE-FIXTURE.', chat, one.current_node);
  const again = JSON.parse(readFileSync(path.join(data, 'state', 'workstreams.json'), 'utf8')).rows.find((row: any) => row.id === name);
  facts['afterContinue'] = { claimReleased: again.claimReleased, newClaim: again.lock !== saved.lock, retired: again.retiredKeys.includes(saved.lock), newEpisode: again.assignment.episode !== saved.assignment.episode, disposition: again.assignment.disposition, conversation: again.conversationId, statement: again.lastCompletion?.statement };
  log('row after continue', JSON.stringify(facts['afterContinue']));
  assert.equal(again.claimReleased, false);
  assert.notEqual(again.lock, saved.lock);
  assert.ok(again.retiredKeys.includes(saved.lock));
  const two = record(chat);
  facts['userMessagesAfterContinue'] = usersOf(two);
  assert.equal(usersOf(two).length, 2);
  assert.equal((await rows()).length, countBefore, 'a workstream was added');
  assert.equal(countBefore, before + 1);
  facts['ok'] = true;
  log('SC-003 holds');
} catch (error) {
  facts['error'] = String(error);
  log('FAIL', error);
  process.exitCode = 1;
} finally {
  facts['paused'] = (await bridge('/workstreams/auto-advance', { id: name, enabled: false })).status;
  facts['pause'] = (await bridge('/workstreams/pause', { id: name })).body;
  facts['retired'] = (await bridge('/workstreams/retire', { id: name })).status;
  if (chat) facts['archived'] = (await chatService('/api/operation', { kind: 'archive', id: chat })).status;
  rmdirSync(folder);
  writeFileSync(out, JSON.stringify(facts, null, 2));
  log('cleanup', facts['paused'], facts['retired'], facts['archived']);
}
