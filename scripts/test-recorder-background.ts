import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { defaultConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { startMcpServer } from '../src/main/mcp/server';
import { restoreRuns } from '../src/main/scheduled/runs';
import { flushRecorder } from '../src/main/session/recorder';
import { flushSessions, initSessionStore } from '../src/main/session/store';
import { restoreWorkstreams, workstreamRecordingSession } from '../src/main/workstreams';

test('direct and nested tool replies precede their ordered recorder writes', { skip: process.platform !== 'linux' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'recorder-background-'));
  const originalPort = process.env.COS_PORT;
  process.env.COS_PORT = '0';
  await writeFile(path.join(root, 'AGENTS.md'), 'Workspace rules.\n');
  await writeFile(path.join(root, 'result.txt'), 'visible result\n');
  initSessionStore(root);
  initDurableStore(root);
  await restoreWorkstreams();
  await restoreRuns();
  const service = await startMcpServer(() => ({
    roots: [{ name: 'project', path: root }], caps: defaultConfig().capabilities, readOnly: false,
  }));
  t.after(async () => {
    await service.stop();
    await flushRecorder();
    await flushSessions();
    await flushDurable();
    if (originalPort === undefined) delete process.env.COS_PORT;
    else process.env.COS_PORT = originalPort;
    await rm(root, { recursive: true, force: true });
  });
  async function call(id: number, name: string, args: Record<string, string | string[]>) {
    const response = await fetch(service.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18', 'X-Request-Id': 'recorder-' + id },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const data = body.split('\n').find((line) => line.startsWith('data: '))?.slice(6) ?? body;
    const reply = JSON.parse(data) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.notEqual(reply.result.isError, true, reply.result.content[0]?.text);
    return reply.result.content.map(part => part.text).join('\n');
  }
  const setup = await call(1, 'workstream', { action: 'start', workstream: 'recording', path: '/project' });
  const claim = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(setup)?.[1];
  assert.ok(claim);
  await call(2, 'read', { workstream_id: claim, paths: ['AGENTS.md'] });
  await flushRecorder();
  const session = workstreamRecordingSession('recording');
  assert.ok(session);
  const journal = path.join(root, 'sessions', session, 'events.jsonl');
  const holder = spawn('python3', ['-u', '-c', [
    'import fcntl, os, signal, sys',
    'signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGIO})',
    'fd = os.open(sys.argv[1], os.O_RDWR)',
    'fcntl.fcntl(fd, fcntl.F_SETLEASE, fcntl.F_WRLCK)',
    'print("leased")',
    'signal.sigwait({signal.SIGIO})',
    'print("append pending")',
    'sys.stdin.readline()',
    'fcntl.fcntl(fd, fcntl.F_SETLEASE, fcntl.F_UNLCK)',
  ].join('\n'), journal], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
  const closed = once(holder, 'exit');
  let calls: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    assert.equal((await lines.next()).value, 'leased');
    calls = (async () => {
      assert.match(await call(3, 'read', { workstream_id: claim, paths: ['result.txt'] }), /visible result/);
      assert.match(await call(4, 'exec', {
        workstream_id: claim,
        code: "const reply = await tools.read({paths:['result.txt']}); text(reply.content[0].text);",
      }), /visible result/);
    })();
    assert.equal((await lines.next()).value, 'append pending');
    const completed = await Promise.race([
      calls.then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3000); }),
    ]);
    assert.equal(completed, true, 'Tool replies waited for the recorder journal to become writable');
  } finally {
    clearTimeout(timer);
    holder.kill();
    await closed;
    await calls;
  }
  await flushRecorder();
  const entries = (await readFile(journal, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {
    call?: { tool: string; nested?: boolean; workstreamId: string; requestId: string };
  }).flatMap(event => event.call ? [event.call] : []);
  assert.deepEqual(entries.map(entry => [entry.tool, !!entry.nested, entry.workstreamId]), [
    ['read', false, 'recording'], ['read', false, 'recording'], ['read', true, 'recording'], ['exec', false, 'recording'],
  ]);
  assert.equal(entries[1]!.requestId, 'recorder-3');
  assert.equal(entries[3]!.requestId, 'recorder-4');
});
