import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { getLog, onLog } from '../src/main/logger';
import { startMcpServer } from '../src/main/mcp/server';
import { restoreRuns } from '../src/main/scheduled/runs';
import { flushRecorder } from '../src/main/session/recorder';
import { flushSessions, initSessionStore } from '../src/main/session/store';

test('admitted command history identifies each Git phase before it runs', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'baseline-history-private-'));
  const workspace = path.join(root, 'workspace');
  const bin = path.join(root, 'bin');
  const trace = path.join(root, 'observations');
  await mkdir(workspace);
  await mkdir(bin);
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  execFileSync(git, ['-C', workspace, 'init', '-q']);
  await writeFile(path.join(workspace, 'AGENTS.md'), 'Read these rules.\n');
  execFileSync(git, ['-C', workspace, 'add', 'AGENTS.md']);
  await writeFile(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *" diff "*) echo git-diff >> "${trace}" ;;
  *" ls-files --others "*) echo git-ls-files >> "${trace}" ;;
esac
exec "${git}" "$@"
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  const originalPort = process.env.COS_PORT;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.COS_PORT = '0';
  initDurableStore(root);
  initSessionStore(root);
  await restoreRuns();
  const server = await startMcpServer(() => ({
    roots: [{ name: 'workspace', path: workspace }], caps: defaultConfig().capabilities, readOnly: false,
  }));
  const unsubscribe = onLog(({ message }) => {
    const phase = /\bbaseline=(before|after) phase=(tracked|untracked|enumerated)\b/.exec(message);
    if (phase) appendFileSync(trace, `${phase[1]}-${phase[2]}\n`);
  });
  t.after(async () => {
    unsubscribe();
    await server.stop();
    await flushRecorder();
    await flushSessions();
    await flushDurable();
    process.env.PATH = originalPath;
    if (originalPort === undefined) delete process.env.COS_PORT;
    else process.env.COS_PORT = originalPort;
    await rm(root, { recursive: true, force: true });
  });
  async function call(name: string, args: Record<string, string | number | string[]>) {
    const response = await fetch(server.url, { method: 'POST', headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18', 'x-request-id': 'history-' + name,
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    assert.equal(response.status, 200);
    return response.text();
  }
  const setup = await call('workstream', { action: 'start', workstream: 'history', path: '/workspace' });
  const claim = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(setup)?.[1];
  assert.ok(claim);
  assert.match(await call('read', { workstream_id: claim, paths: ['AGENTS.md'] }), /Read these rules/);
  assert.match(await call('exec_command', { workstream_id: claim, cmd: 'printf private-output-canary', yield_time_ms: 10000 }), /private-output-canary/);
  assert.deepEqual((await readFile(trace, 'utf8')).trim().split('\n'), [
    'before-tracked', 'git-diff', 'before-untracked', 'git-ls-files', 'before-enumerated',
    'after-tracked', 'git-diff', 'after-untracked', 'git-ls-files', 'after-enumerated',
  ]);
  const messages = getLog().map(entry => entry.message);
  const receipt = messages.find(message => message.startsWith('MCP received') && message.includes('request=history-exec_command'));
  const callId = receipt?.match(/\bcall=[\w-]+/)?.[0];
  assert.ok(callId);
  for (const entry of messages.filter(message => message.includes('baseline='))) {
    assert.ok(entry.includes(callId) && entry.includes('request=history-exec_command'));
    assert.ok(![root, claim, 'private-output-canary'].some(value => entry.includes(value)));
  }
});
