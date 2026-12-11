import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { startMcpServer } from '../src/main/mcp/server';
import { restoreRuns } from '../src/main/scheduled/runs';
import { flushRecorder } from '../src/main/session/recorder';
import { flushSessions, initSessionStore } from '../src/main/session/store';
import { restoreWorkstreams } from '../src/main/workstreams';

test('a slow Git baseline yields an owned session for one command and its reuse evidence', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-preflight-'));
  const workspace = path.join(root, 'workspace');
  const bin = path.join(root, 'bin');
  const originalPath = process.env.PATH;
  const originalPort = process.env.COS_PORT;
  await mkdir(workspace);
  await mkdir(bin);
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  execFileSync(git, ['-C', workspace, 'init', '-q']);
  await writeFile(path.join(workspace, 'AGENTS.md'), 'Use this workspace.\n');
  execFileSync(git, ['-C', workspace, 'add', 'AGENTS.md']);
  await writeFile(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *" diff "*)
    printf 'diff\\n' >> '${root}/comparisons'
    if mkdir '${root}/first' 2>/dev/null; then sleep 2; fi
    ;;
esac
exec '${git}' "$@"
`, { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.COS_PORT = '0';
  initDurableStore(root);
  initSessionStore(root);
  await restoreWorkstreams();
  await restoreRuns();
  const service = await startMcpServer(() => ({
    roots: [{ name: 'workspace', path: workspace }],
    caps: defaultConfig().capabilities, readOnly: false,
  }));
  t.after(async () => {
    await service.stop();
    await flushRecorder();
    await flushSessions();
    await flushDurable();
    if (originalPort === undefined) delete process.env.COS_PORT;
    else process.env.COS_PORT = originalPort;
    process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
  });
  let requestId = 0;
  async function call(name: string, args: Record<string, string | number | string[]>) {
    const response = await fetch(service.url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const data = body.split('\n').find((line) => line.startsWith('data: '))?.slice(6) ?? body;
    const reply = JSON.parse(data) as { result: {
      isError?: boolean, content: Array<{ text: string }>, structuredContent?: { session_id?: number; exit_code?: number; output?: string },
    } };
    return reply.result;
  }
  const setup = await call('workstream', { action: 'start', workstream: 'slow-command', path: '/workspace' });
  const claim = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(setup.content[0]!.text)?.[1];
  assert.ok(claim);
  const rules = await call('read', { workstream_id: claim, paths: ['AGENTS.md'] });
  assert.match(rules.content[0]!.text, /Use this workspace/);
  const started = await call('exec_command', { workstream_id: claim, cmd: "printf x >> runs.txt; printf 'def from_shell(): pass\\n' > result.py; printf ready", yield_time_ms: 250 });
  const session = started.structuredContent?.session_id;
  assert.notEqual(started.isError, true, started.content[0]!.text);
  assert.ok(session, `expected a pollable preflight session; got ${JSON.stringify(started.structuredContent)}`);
  const completed = await call('write_stdin', { workstream_id: claim, session_id: session, chars: '', yield_time_ms: 5000 });
  assert.equal(completed.structuredContent?.exit_code, 0);
  assert.match(completed.structuredContent?.output ?? '', /ready/);
  assert.match(completed.content.map((part) => part.text).join('\n'), /REUSE_SEARCH_PENDING.*from_shell/);
  assert.equal(await readFile(path.join(workspace, 'runs.txt'), 'utf8'), 'x');
  assert.equal(await readFile(path.join(root, 'comparisons'), 'utf8'), 'diff\ndiff\n');
});
