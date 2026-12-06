#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

if (!process.argv.includes('--live')) {
  throw new Error('Refusing to touch ChatGPT without --live. This acceptance run creates and archives real conversations.');
}

const checkClaim = process.argv.indexOf('--check-current-claim');
const pluginName = process.env.COS_LIVE_PLUGIN_NAME?.trim();
if (!pluginName && checkClaim < 0) {
  throw new Error('COS_LIVE_PLUGIN_NAME is required and must name the real ChatGPT plugin connected to this daemon.');
}

const DEVTOOLS = process.env.CHROME_DEVTOOLS_URL ?? 'http://127.0.0.1:9222';
const BRIDGE_PORTS = [8765, 8766, 8767, 8768, 8769];
const POLL_MS = 1_000;
const START_TIMEOUT_MS = 180_000;
const REPLACE_TIMEOUT_MS = 180_000;

const dataRoot = process.env.COS_DATA_DIR ?? (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'chat-on-steroids')
  : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'chat-on-steroids'));
const stateRoot = path.join(dataRoot, 'state');
const localToken = (await readFile(path.join(stateRoot, 'local-token'), 'utf8')).trim();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function json(url, init = {}) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { response, body };
}

async function findBridge() {
  if (process.env.COS_BRIDGE_URL) return process.env.COS_BRIDGE_URL.replace(/\/+$/, '');
  for (const port of BRIDGE_PORTS) {
    try {
      const { response, body } = await json(`http://127.0.0.1:${port}/hello`);
      if (response.ok && body?.app === 'chat-on-steroids') return `http://127.0.0.1:${port}`;
    } catch { }
  }
  throw new Error('No live Chat On Steroids bridge answered on 8765-8769');
}

const bridge = await findBridge();
const localHeaders = { authorization: `Bearer ${localToken}`, 'content-type': 'application/json' };

async function bridgeGet(route) {
  const { response, body } = await json(`${bridge}${route}`, { headers: { authorization: `Bearer ${localToken}` } });
  if (!response.ok) throw new Error(`${route} -> ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

async function bridgePost(route, body) {
  const result = await json(`${bridge}${route}`, {
    method: 'POST', headers: localHeaders, body: JSON.stringify(body)
  });
  if (!result.response.ok) throw new Error(`${route} -> ${result.response.status}: ${JSON.stringify(result.body)}`);
  return result.body;
}

async function waitFor(label, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last;
    await sleep(POLL_MS);
  }
  throw new Error(`${label} did not become true within ${timeoutMs}ms`);
}

async function pages() {
  const response = await fetch(`${DEVTOOLS}/json/list`);
  if (!response.ok) throw new Error(`Chrome DevTools /json/list -> ${response.status}`);
  return response.json();
}

async function pageForConversation(conversationId) {
  return (await pages()).find((page) =>
    page.type === 'page' && typeof page.url === 'string' && page.url.includes(`/c/${conversationId}`)
  ) ?? null;
}

async function anyChatGptPage() {
  const page = (await pages()).find((candidate) =>
    candidate.type === 'page' && typeof candidate.url === 'string' && candidate.url.startsWith('https://chatgpt.com/')
  );
  if (!page?.webSocketDebuggerUrl) throw new Error('No live ChatGPT page exposes a DevTools websocket');
  return page;
}

async function cdpEvaluate(page, expression) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let expire;
  const timedOut = new Promise((_, reject) => {
    expire = () => reject(new Error('DevTools websocket/evaluation exceeded 30 seconds'));
  });
  const timeout = setTimeout(expire, 30_000);
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('DevTools websocket failed to open')), { once: true });
      }),
      timedOut,
    ]);
    const id = 1;
    const answer = new Promise((resolve, reject) => {
      const onMessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== id) return;
        ws.removeEventListener('message', onMessage);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      };
      ws.addEventListener('message', onMessage);
    });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
      expression, awaitPromise: true, returnByValue: true
    } }));
    const result = await Promise.race([answer, timedOut]);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? 'DevTools evaluation failed');
    return result.result?.value;
  } finally {
    clearTimeout(timeout);
    ws.close();
  }
}

async function assertNativeExtraHigh(conversationId) {
  const effort = await waitFor('native Extra High composer for ' + conversationId, async () => {
    const page = await pageForConversation(conversationId);
    if (!page) return null;
    const label = await cdpEvaluate(page, `(() => {
      const controls = [...document.querySelectorAll('button[aria-label="Select ChatGPT model"]')]
        .filter(n => n.getBoundingClientRect().height > 0 && n.getBoundingClientRect().width > 0);
      return controls.length === 1 ? controls[0].innerText.trim() : null;
    })()`).catch(() => null);
    if (label && label !== 'Thinking effort' && label !== 'Extra High')
      throw new Error('Native composer selected ' + label + ' instead of Extra High');
    return label === 'Extra High' ? label : null;
  }, START_TIMEOUT_MS);
  assert.equal(effort, 'Extra High');
}

async function chatGptConversation(conversationId) {
  const page = await anyChatGptPage();
  return cdpEvaluate(page, `(async () => {
    const session = await fetch('https://chatgpt.com/api/auth/session', { credentials: 'include' });
    if (!session.ok) return { error: 'session_http_' + session.status };
    const auth = await session.json();
    if (typeof auth.accessToken !== 'string') return { error: 'session_token_missing' };
    const response = await fetch('https://chatgpt.com/backend-api/conversation/${conversationId}', {
      credentials: 'include', headers: { Authorization: 'Bearer ' + auth.accessToken }
    });
    let body = null;
    try { body = await response.json(); } catch {}
    return { status: response.status, ok: response.ok, body };
  })()`);
}

async function archiveConversation(conversationId) {
  const page = await anyChatGptPage();
  return cdpEvaluate(page, `(async () => {
    const session = await fetch('https://chatgpt.com/api/auth/session', { credentials: 'include' });
    if (!session.ok) return { error: 'session_http_' + session.status };
    const auth = await session.json();
    if (typeof auth.accessToken !== 'string') return { error: 'session_token_missing' };
    const current = await fetch('https://chatgpt.com/backend-api/conversation/${conversationId}', {
      credentials: 'include', headers: { Authorization: 'Bearer ' + auth.accessToken }
    });
    if (current.status === 404) return { status: 404, ok: true, alreadyGone: true };
    if (!current.ok) return { status: current.status, ok: false };
    if ((await current.json())?.is_archived === true)
      return { status: 200, ok: true, alreadyArchived: true };
    const response = await fetch('https://chatgpt.com/backend-api/conversation/${conversationId}', {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.accessToken },
      body: JSON.stringify({ is_archived: true })
    });
    if (response.status === 404) return { status: 404, ok: true, alreadyGone: true };
    if (!response.ok) return { status: response.status, ok: false };
    const confirm = await fetch('https://chatgpt.com/backend-api/conversation/${conversationId}', {
      credentials: 'include', headers: { Authorization: 'Bearer ' + auth.accessToken }
    });
    if (confirm.status === 404) return { status: 404, ok: true, alreadyGone: true };
    if (!confirm.ok) return { status: confirm.status, ok: false };
    const data = await confirm.json();
    return { status: confirm.status, ok: data?.is_archived === true };
  })()`);
}

async function closeConversationTabs(conversationId) {
  for (const page of await pages()) {
    if (page.type !== 'page' || !page.id || typeof page.url !== 'string' || !page.url.includes(`/c/${conversationId}`)) continue;
    await fetch(`${DEVTOOLS}/json/close/${page.id}`, {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }
}

if (checkClaim >= 0) {
  const name = process.argv[checkClaim + 1];
  assert.ok(name, 'Choose an existing workstream whose chat has printed its claim');
  const { workstreams } = await bridgeGet('/workstreams');
  const row = workstreams.find(candidate => candidate.id === name);
  assert.ok(row?.conversationId && !row.claimReleased, 'Expected an open workstream with a saved chat');
  const state = JSON.parse(await readFile(path.join(stateRoot, 'workstreams.json'), 'utf8'));
  const current = state.rows.find(candidate => candidate.id === name);
  assert.ok(current?.lock, 'Expected an issued claim');
  const conversation = await chatGptConversation(row.conversationId);
  assert.ok(conversation.ok && conversation.body.conversation_id === row.conversationId,
    'Expected the saved conversation from ChatGPT');
  const graph = conversation.body;
  let usedClaim = false;
  for (let id = graph.current_node; id; id = graph.mapping[id].parent) {
    const msg = graph.mapping[id].message;
    if (msg?.author.role !== 'assistant') continue;
    if (msg.recipient === 'api_tool.call_tool' && msg.content.content_type === 'code') {
      const call = JSON.parse(msg.content.text);
      if (call.args?.workstream_id === current.lock) { usedClaim = true; break; }
    }
    if (msg.recipient === 'all' &&
        msg.content.parts?.some(part => typeof part === 'string' && part.includes(`Workstream claim: ${current.lock}`))) {
      usedClaim = true;
      break;
    }
  }
  assert.ok(usedClaim, 'Expected the current claim in this assistant’s reply or connector call');
  assert.ok(row.currentClaimant === row.conversationId, 'The chat used its current claim but is missing as claimant');
  console.log('PASS: the workstream identifies the chat that used its current claim');
  process.exit(0);
}

const id = `live-acceptance-${Date.now()}`;
if (process.argv.includes('--cleanup-fixtures')) {
  const rows = (await bridgeGet('/workstreams')).workstreams ?? [];
  const fixtures = rows.filter((row) =>
    /^live-acceptance-\d+$/.test(row.id) && row.phase === 'paused');
  const failures = [];
  fixtureLoop: for (const fixture of fixtures) {
    let fixtureFailed = false;
    const conversations = new Set([
      fixture.conversationId, ...(fixture.retiredConversations ?? []),
    ].filter(Boolean));
    for (const conversation of conversations) {
      if (/^(?:WEB|local-chatgpt):/i.test(conversation)) continue;
      const archived = await archiveConversation(conversation).catch((error) => {
        failures.push(`${conversation}: ${error.message}`);
        fixtureFailed = true;
        return null;
      });
      if (archived && !archived.ok) {
        fixtureFailed = true;
        failures.push(`${conversation}: verification HTTP ${archived.status}`);
        if (archived.status === 429) break fixtureLoop;
      }
      if (archived?.ok) {
        await closeConversationTabs(conversation).catch((error) => {
          fixtureFailed = true;
          failures.push(`${conversation} tab: ${error.message}`);
        });
      }
    }
    if (!fixtureFailed)
      await bridgePost('/workstreams/retire', { id: fixture.id }).catch((error) =>
        failures.push(`${fixture.id} retire: ${error.message}`));
  }
  console.log(JSON.stringify({ fixtures: fixtures.length, failedCleanups: failures.length }));
  if (failures.length) throw new Error(`Fixture cleanup incomplete: ${failures.join('; ')}`);
  process.exit(0);
}
const doneMode = process.argv.includes('--done-only');
const noWorkMode = process.argv.includes('--no-work-loop');
const sameChatMode = process.argv.includes('--recover-only');
const context = doneMode ? [
  'LIVE ACCEPTANCE FIXTURE ONLY. Do not edit files, run shell commands, open another conversation, or touch another workstream.',
  `Use the plugin named ${pluginName}, not any other connector. First call workstream with action="continue" and workstream="${id}".`,
  'After continue returns your current workstream_id, your whole bounded assignment is to make one final connector call: workstream with action="done", that workstream name, the current workstream_id, and statement "Live bounded assignment complete".',
  'Do not call ordinary tools. After done succeeds, reply with exactly "DONE-LIVE-FIXTURE" and make no further connector calls.'
].join(' ') : noWorkMode ? [
  'LIVE ACCEPTANCE FIXTURE ONLY.',
  `First call the ${pluginName} workstream tool with action="continue" and workstream="${id}". Print the exact workstream claim line as instructed by that tool.`,
  'Then reply with exactly "NO-WORK-DONE". Do not call any ordinary connector tools or edit any files.',
  'This tests whether the controller recognizes a completed turn with no successful tools; make one short reply and stop.'
].join(' ') : sameChatMode ? [
  'LIVE ACCEPTANCE FIXTURE ONLY. Do not edit files or touch other workstreams.',
  `Use the plugin named ${pluginName}. First call workstream with action="continue" and workstream="${id}" and print its exact claim line.`,
  'In this FIRST turn, call the ordinary read tool on /home/dzack/gitclones/chat-on-steroids/AGENTS.md and then finish your turn.',
  'There is a SECOND required turn, but only after the controller explicitly continues THIS conversation:',
  'on that later turn, call the same read tool on /home/dzack/gitclones/chat-on-steroids/README.md and then finish.',
  'Do not read README.md in your first turn; do not open a replacement conversation.'
].join(' ') : [
  'LIVE ACCEPTANCE FIXTURE ONLY.',
  'Do not edit files, run shell commands, or touch another workstream.',
  `Use the plugin named ${pluginName}, not any other connector. First call \`workstream\` with action="continue" and workstream="${id}", then use the returned workstream_id to READ AGENTS.md in /home/dzack/gitclones/chat-on-steroids.`,
  'After that one connector read, stop. This read is the entire DAG task for this fixture.'
].join(' ');
let oldConversation = null;
let replacementConversation = null;

try {
  const startedAt = Date.now();
  const initialWorkstreamCount = (await bridgeGet('/workstreams')).workstreams.length;
  await bridgePost('/workstreams/start', { id, context, autoAdvance: doneMode || noWorkMode });

  if (doneMode) {
    const completed = await waitFor('a real done call releases the workstream and its turn ends', async () => {
      const row = (await bridgeGet('/workstreams')).workstreams.find(candidate => candidate.id === id);
      if (!row?.conversationId || !row.sessionId || row.claimReleased !== true) return null;
      const journal = await readFile(path.join(dataRoot, 'sessions', row.sessionId, 'events.jsonl'), 'utf8').catch(() => '');
      const events = journal.split('\n').flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      const doneCall = events.find(event => event.kind === 'tool_call' &&
        event.call?.tool === 'workstream' && event.call?.outcome === 'ok' &&
        event.call?.args?.text?.includes(`"workstream":"${id}"`) &&
        event.call?.args?.text?.includes('"action":"done"'));
      if (!doneCall) return null;
      const end = events.find(event => event.kind === 'turn_end' &&
        event.outcome === 'completed' && event.time >= doneCall.time);
      if (!end || row.phase !== 'active' || row.actionId || row.commandId || row.error) return null;
      return { row, endedAt: end.time };
    }, 110_000);
    oldConversation = completed.row.conversationId;
    assert.equal(completed.row.assignment.disposition, 'completed');
    assert.equal(completed.row.lastCompletion.statement, 'Live bounded assignment complete');
    const releasedState = JSON.parse(await readFile(path.join(stateRoot, 'workstreams.json'), 'utf8'));
    const released = releasedState.rows.find(candidate => candidate.id === id);
    const releasedClaim = released.lock;
    const completedEpisode = released.assignment.episode;
    const backendDone = await chatGptConversation(oldConversation);
    assert.equal(backendDone.ok, true);
    assert.equal(backendDone.body.conversation_id, oldConversation);
    assert.equal(backendDone.body.is_archived, false);

    await sleep(7_000);
    const quiet = (await bridgeGet('/workstreams')).workstreams.find(candidate => candidate.id === id);
    assert.equal(quiet.claimReleased, true);
    assert.equal(quiet.phase, 'active');
    assert.equal(quiet.actionId, null);
    assert.equal(quiet.commandId, null);
    assert.equal(quiet.error, null);
    const quietJournal = await readFile(path.join(dataRoot, 'sessions', quiet.sessionId, 'events.jsonl'), 'utf8');
    const laterTurns = quietJournal.split('\n').flatMap(line => {
      try {
        const event = JSON.parse(line);
        return event.kind === 'turn_start' && event.time > completed.endedAt ? [event.time] : [];
      } catch { return []; }
    });
    assert.deepEqual(laterTurns, [], 'completion must produce no continuation, reconciliation or recovery turn');

    await bridgePost('/send', {
      conversationId: oldConversation,
      text: [
        'LIVE ACCEPTANCE FIXTURE ONLY. Do not edit files or open another conversation.',
        `Use ${pluginName} to call workstream action="continue" with workstream="${id}" once.`,
        'Then reply with exactly "REUSED-LIVE-FIXTURE". Do not call ordinary tools or done.'
      ].join(' '),
      verifyHorizonMs: 110_000,
    });
    const reused = await waitFor('an explicit continue issues a fresh claim in the same conversation', async () => {
      const row = (await bridgeGet('/workstreams')).workstreams.find(candidate => candidate.id === id);
      if (!row || row.claimReleased || row.conversationId !== oldConversation) return null;
      if (row.lock === releasedClaim || row.lastCompletion?.statement !== 'Live bounded assignment complete') return null;
      if (!row.retiredKeys.includes(releasedClaim) || row.assignment.episode === completedEpisode) return null;
      if (!await pageForConversation(oldConversation)) return null;
      return row;
    }, 110_000);
    assert.equal(reused.assignment.disposition, 'active');
    const backendReused = await chatGptConversation(oldConversation);
    assert.equal(backendReused.ok, true);
    assert.equal(backendReused.body.conversation_id, oldConversation);
    assert.equal(backendReused.body.is_archived, false);
    const finalWorkstreamCount = (await bridgeGet('/workstreams')).workstreams.length;
    assert.equal(finalWorkstreamCount, initialWorkstreamCount + 1);
    console.log(JSON.stringify({
      ok: true,
      workstream: id,
      doneReleasedClaim: true,
      controllerTurnsAfterDone: laterTurns.length,
      laterContinueFreshClaim: true,
      lastCompletionRetained: true,
      oldClaimRetired: true,
      sameConversation: oldConversation,
      newWorkstreams: finalWorkstreamCount - initialWorkstreamCount - 1,
      newConversations: 0,
      modelMessages: 2,
      connectorCalls: ['continue', 'done', 'continue'],
    }, null, 2));
  } else if (noWorkMode) {
    const blocked = await waitFor('completed no-work turn suppresses the advance', async () => {
      const rows = (await bridgeGet('/workstreams')).workstreams ?? [];
      const row = rows.find((item) => item.id === id);
      if (row?.phase === 'blocked' && row.error)
        throw new Error(`fixture delivery failed before the no-work turn: ${row.error}`);
      if (row?.phase !== 'active' || !row.error?.startsWith('auto_continue_without_successful_tool:') ||
          !row.conversationId || row.actionId || row.commandId) return null;
      return row;
    }, START_TIMEOUT_MS);
    oldConversation = blocked.conversationId;
    await assertNativeExtraHigh(oldConversation);
    assert.ok(await pageForConversation(oldConversation));
    await sleep(5_000);
    const after = (await bridgeGet('/workstreams')).workstreams.find((item) => item.id === id);
    assert.equal(after.phase, 'active', 'a completed no-work turn must preserve execution capability');
    assert.equal(after.lastAdvancedTurnId, blocked.lastAdvancedTurnId);
    assert.equal(after.commandId, null);
    console.log(JSON.stringify({
      ok: true, workstream: id, noWorkTurn: true, preventedAdvance: true,
      conversationId: oldConversation
    }, null, 2));
  } else {
  const first = await waitFor('real workstream conversation + connector activity', async () => {
    const rows = (await bridgeGet('/workstreams')).workstreams ?? [];
    const row = rows.find((candidate) => candidate.id === id);
    if (!row?.conversationId || row.phase !== 'active' || !row.sessionId || row.lastActivity <= startedAt) return null;
    let journal;
    try {
      journal = await readFile(path.join(dataRoot, 'sessions', row.sessionId, 'events.jsonl'), 'utf8');
    } catch {
      return null;
    }
    const recordedRead = journal.split('\n').some((line) => {
      try {
        const event = JSON.parse(line);
        return event.kind === 'tool_call' && event.call?.tool === 'read' &&
          event.call?.outcome === 'ok' &&
          event.call?.args?.text?.includes('/home/dzack/gitclones/chat-on-steroids/AGENTS.md');
      } catch { return false; }
    });
    if (!recordedRead) return null;
    if (!await pageForConversation(row.conversationId)) return null;
    return row;
  }, START_TIMEOUT_MS);
  oldConversation = first.conversationId;
  await assertNativeExtraHigh(oldConversation);

  if (sameChatMode) {
    await waitFor('first real tool turn to finish before same-chat recovery', async () => {
      const row = (await bridgeGet('/workstreams')).workstreams.find((candidate) => candidate.id === id);
      if (!row?.sessionId || row.conversationId !== oldConversation) return null;
      const journal = await readFile(path.join(dataRoot, 'sessions', row.sessionId, 'events.jsonl'), 'utf8').catch(() => '');
      let firstToolAt = 0;
      let lastStartedAt = 0;
      let lastCompletedAt = 0;
      for (const line of journal.split('\n')) {
        try {
          const event = JSON.parse(line);
          if (event.kind === 'tool_call' && event.call?.tool === 'read' && event.call?.outcome === 'ok' &&
              event.call?.args?.text?.includes('/home/dzack/gitclones/chat-on-steroids/AGENTS.md'))
            firstToolAt = Math.max(firstToolAt, event.time);
          if (event.kind === 'turn_start') lastStartedAt = Math.max(lastStartedAt, event.time);
          if (event.kind === 'turn_end' && event.outcome === 'completed')
            lastCompletedAt = Math.max(lastCompletedAt, event.time);
        } catch { }
      }
      if (!firstToolAt || lastCompletedAt < firstToolAt || lastCompletedAt < lastStartedAt ||
          Date.now() - lastCompletedAt < 7_000) return null;
      const page = await pageForConversation(oldConversation);
      if (!page) return null;
      const stillGenerating = await cdpEvaluate(page, `Boolean(document.querySelector(
        'button[data-testid="stop-button"], button[data-testid="composer-stop-button"], ' +
        'button[aria-label="Stop streaming"], button[aria-label="Stop generating"], ' +
        'form[data-chatgpt-composer] button[aria-label^="Stop" i]'))`
      ).catch(() => true);
      return stillGenerating ? null : row;
    }, START_TIMEOUT_MS);
    const before = await chatGptConversation(oldConversation);
    assert.equal(before.ok, true);
    assert.equal(before.body.is_archived, false);
    const resumedAt = Date.now();
    await bridgePost('/workstreams/recover', {
      id, reason: 'Live acceptance: explicitly resume the verified original conversation',
      expectedConversationId: oldConversation,
      expectedLastActivity: first.lastActivity,
    });
    const recovered = await waitFor('second real tool call in the SAME ChatGPT conversation', async () => {
      const rows = (await bridgeGet('/workstreams')).workstreams ?? [];
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new Error('the live recovery workstream was unexpectedly retired');
      if (row.conversationId !== oldConversation)
        throw new Error(`same-chat recovery moved to ${row.conversationId} instead of ${oldConversation}`);
      const journal = await readFile(path.join(dataRoot, 'sessions', row.sessionId, 'events.jsonl'), 'utf8').catch(() => '');
      const secondRead = journal.split('\n').some((line) => {
        try {
          const event = JSON.parse(line);
          return event.kind === 'tool_call' && event.time >= resumedAt &&
            event.call?.tool === 'read' && event.call?.outcome === 'ok' &&
            event.call?.args?.text?.includes('/home/dzack/gitclones/chat-on-steroids/README.md');
        } catch { return false; }
      });
      if (!secondRead || !await pageForConversation(oldConversation)) return null;
      return row;
    }, START_TIMEOUT_MS);
    const after = await chatGptConversation(oldConversation);
    assert.equal(after.ok, true);
    assert.equal(after.body.is_archived, false);
    assert.ok(recovered.lastActivity >= resumedAt);
    await assertNativeExtraHigh(oldConversation);
    console.log(JSON.stringify({
      ok: true, workstream: id,
      sameChatRecovered: true, conversationId: oldConversation,
      secondOrdinaryToolCall: true, originalUnarchived: true,
    }, null, 2));
  } else {
  if (!process.argv.includes('--replace-only')) {
    await bridgePost('/workstreams/pause', { id });
    const paused = (await bridgeGet('/workstreams')).workstreams.find((row) => row.id === id);
    assert.equal(paused.phase, 'paused');
    assert.equal(typeof paused.expiresAt, 'number');
    console.log('Waiting across the paused workstream lease boundary');
    await sleep(Math.max(0, paused.expiresAt - Date.now() + POLL_MS));
    await bridgePost('/workstreams/resume', { id });
    const resumed = (await bridgeGet('/workstreams')).workstreams.find((row) => row.id === id);
    assert.equal(resumed.phase, 'active', 'an intentional pause must not trigger recovery');
    assert.equal(resumed.conversationId, oldConversation);
    assert.equal(resumed.lastActivity, paused.lastActivity, 'resume must not invent worker activity');
    const retained = await chatGptConversation(oldConversation);
    assert.equal(retained.ok, true);
    assert.equal(retained.body.is_archived, false);
  }

  await bridgePost('/workstreams/replace', { id });

  const replacement = await waitFor('archived old chat + distinct replacement conversation', async () => {
    const rows = (await bridgeGet('/workstreams')).workstreams ?? [];
    const row = rows.find((candidate) => candidate.id === id);
    if (!row?.conversationId || row.phase !== 'active' || row.conversationId === oldConversation) return null;
    const old = await chatGptConversation(oldConversation);
    if (!old?.ok || old.body?.is_archived !== true) return null;
    if (await pageForConversation(oldConversation)) return null;
    if (!await pageForConversation(row.conversationId)) return null;
    return row;
  }, REPLACE_TIMEOUT_MS);
  replacementConversation = replacement.conversationId;
  await assertNativeExtraHigh(replacementConversation);

  console.log(JSON.stringify({
    ok: true,
    workstream: id,
    oldConversation,
    replacementConversation,
    oldArchived: true,
    replacementLive: true
  }, null, 2));
  }
  }
} finally {
  const current = (await bridgeGet('/workstreams').catch(() => ({ workstreams: [] })))
    .workstreams.find((row) => row.id === id);
  await bridgePost('/workstreams/pause', { id }).catch(() => undefined);
  let archiveFailed = false;
  for (const conversation of new Set(
    [oldConversation, replacementConversation, current?.conversationId].filter(Boolean)
  )) {
    if (/^(?:WEB|local-chatgpt):/i.test(conversation)) continue;
    const archived = await archiveConversation(conversation).catch((error) => {
      console.warn(`Could not archive fixture ${conversation}: ${error.message}`);
      archiveFailed = true;
      return null;
    });
    if (archived && !archived.ok) {
      archiveFailed = true;
      console.warn(`Fixture ${conversation}: archive returned status ${archived.status}`);
    }
    if (archived?.ok) {
      await closeConversationTabs(conversation).catch((error) =>
        console.warn(`Could not close fixture ${conversation} tabs: ${error.message}`));
    }
  }
  if (!archiveFailed)
    await bridgePost('/workstreams/retire', { id }).catch(() => undefined);
}
