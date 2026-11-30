import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { defaultConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { buildServer } from '../src/main/mcp/tools';
import { restoreWorkstreams } from '../src/main/workstreams';
import { initSessionStore } from '../src/main/session/store';
import { restoreRuns } from '../src/main/scheduled/runs';

type JsonRpcReply = {
  id?: number;
  error?: { message: string };
  result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
};

void (async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reuse-gate-'));
  try {
    initDurableStore(root);
    initSessionStore(root);
    await restoreWorkstreams();
    await restoreRuns();
    const upstream = path.join(root, 'upstream');
    const workspace = path.join(root, 'checkout');
    await mkdir(upstream);
    execFileSync('git', ['init', '-q', '-b', 'main', upstream]);
    execFileSync('git', ['-C', upstream, 'config', 'user.name', 'Example Maintainer']);
    execFileSync('git', ['-C', upstream, 'config', 'user.email', 'maintainer@example.invalid']);
    await writeFile(path.join(upstream, 'AGENTS.md'), 'Read the repository rules before changing files.\n');
    await writeFile(path.join(upstream, 'README.md'), 'baseline\n');
    await writeFile(path.join(upstream, 'justfile'), 'test-commit:\n    @ai-review-ci local-check --scope staged\n\ntest-push:\n    @ai-review-ci local-check --scope push\n');
    execFileSync('git', ['-C', upstream, 'add', '.']);
    execFileSync('git', ['-C', upstream, 'commit', '-qm', 'Initial repository']);
    execFileSync('git', ['clone', '-q', upstream, workspace]);
    execFileSync('git', ['-C', workspace, 'config', 'user.name', 'Example Contributor']);
    execFileSync('git', ['-C', workspace, 'config', 'user.email', 'contributor@example.invalid']);
    await mkdir(path.join(upstream, 'src'));
    await writeFile(path.join(upstream, 'src/runtime.py'), 'def published_owner():\n    return 1\n');
    execFileSync('git', ['-C', upstream, 'add', '.']);
    execFileSync('git', ['-C', upstream, 'commit', '-qm', 'Publish existing owner']);

    const cfg = defaultConfig();
    const server = buildServer({ roots: [{ name: 'workspace', path: workspace }], caps: cfg.capabilities, readOnly: false, sessionTools: true, agentTools: true }, 'core');
    const [transport, client] = InMemoryTransport.createLinkedPair();
    const pending = new Map<number, (message: JsonRpcReply) => void>();
    let requestId = 0;
    client.onmessage = (message) => {
      if ('id' in message && typeof message.id === 'number' && pending.has(message.id)) {
        pending.get(message.id)!(message as JsonRpcReply);
        pending.delete(message.id);
      }
    };
    await server.connect(transport);
    await client.start();
    const call = (method: string, params: Record<string, unknown>): Promise<JsonRpcReply> => new Promise((resolve, reject) => {
      const id = ++requestId;
      pending.set(id, resolve);
      client.send({ jsonrpc: '2.0', id, method, params }).catch(reject);
    });
    try {
      assert.ok((await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'reuse-gate-regression', version: '1' } })).result);
      await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const started = await call('tools/call', { name: 'workstream', arguments: { action: 'start', workstream: 'reuse-recovery', path: '/workspace' } });
      const claim = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(started.result?.content?.[0]?.text ?? '')?.[1];
      assert.ok(claim, JSON.stringify(started));
      const tool = (name: string, args: Record<string, unknown>) => call('tools/call', { name, arguments: { workstream_id: claim, ...args } });
      const read = await tool('read', { paths: ['/workspace/AGENTS.md'] });
      assert.ok(read.result && !read.result.isError, JSON.stringify(read));

      const imported = await tool('exec_command', { cmds: ['git fetch origin', 'git merge --ff-only origin/main'], workdir: '/workspace', login: false, yield_time_ms: 10000 });
      assert.ok(imported.result && !imported.result.isError, JSON.stringify(imported));
      assert.equal(execFileSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }));
      const continued = await tool('exec_command', { cmd: "printf 'continued\\n' > continuation.txt", workdir: '/workspace', login: false, yield_time_ms: 10000 });
      assert.ok(continued.result && !continued.result.isError, JSON.stringify(continued));
      assert.equal(await readFile(path.join(workspace, 'continuation.txt'), 'utf8'), 'continued\n');

      const authored = await tool('exec_command', { cmds: ["printf '\\ndef created_here():\\n    return 2\\n' >> src/runtime.py", 'git add src/runtime.py', "git commit -qm 'Author a new definition'"], workdir: '/workspace', login: false, yield_time_ms: 10000 });
      assert.ok(authored.result && !authored.result.isError, JSON.stringify(authored));
      assert.match(execFileSync('git', ['-C', workspace, 'show', 'HEAD:src/runtime.py'], { encoding: 'utf8' }), /def created_here\(\)/);
      const blocked = await tool('exec_command', { cmd: "printf 'unsafe\\n' > must-not-exist.txt", workdir: '/workspace', login: false, yield_time_ms: 10000 });
      assert.equal(blocked.result?.isError, true, JSON.stringify(blocked));
      await assert.rejects(readFile(path.join(workspace, 'must-not-exist.txt')), { code: 'ENOENT' });

      const patch = '*** Begin Patch\n*** Update File: /workspace/README.md\n@@\n baseline\n*** End Patch';
      const query = '/workspace/src/*runtime*.py';
      const record = [{ names: ['created_here'], searched: [query], found: 'src/runtime.py contains the imported published_owner implementation.', why_new: 'The regression deliberately authored a distinct definition to exercise required review.' }];
      const fabricated = await tool('apply_patch', { patch, reuse_search: record });
      assert.equal(fabricated.result?.isError, true, JSON.stringify(fabricated));
      const selfQuery = '/workspace/src/**/created_here*.py';
      const selfSearch = await tool('read', { paths: [selfQuery] });
      assert.ok(selfSearch.result && !selfSearch.result.isError, JSON.stringify(selfSearch));
      const selfReceipt = await tool('apply_patch', { patch, reuse_search: [{ ...record[0], searched: [selfQuery] }] });
      assert.equal(selfReceipt.result?.isError, true, JSON.stringify(selfReceipt));
      const discovered = await tool('read', { paths: [query] });
      assert.ok(discovered.result && !discovered.result.isError, JSON.stringify(discovered));
      assert.match(JSON.stringify(discovered), /published_owner/);
      const receipt = await tool('apply_patch', { patch, reuse_search: record });
      assert.ok(receipt.result && !receipt.result.isError, JSON.stringify(receipt));
      assert.equal(execFileSync('git', ['-C', workspace, 'diff', '--exit-code'], { encoding: 'utf8' }), '');
      const recovered = await tool('exec_command', { cmd: "printf 'recovered\\n' > recovery.txt", workdir: '/workspace', login: false, yield_time_ms: 10000 });
      assert.ok(recovered.result && !recovered.result.isError, JSON.stringify(recovered));
      assert.equal(await readFile(path.join(workspace, 'recovery.txt'), 'utf8'), 'recovered\n');
      process.stdout.write('Native fast-forward imports remain usable; authored commits require actual glob search receipts before mutation.\n');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await flushDurable();
    await rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
