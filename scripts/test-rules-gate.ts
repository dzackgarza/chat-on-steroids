import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
  const root = await mkdtemp(path.join(tmpdir(), 'rules-gate-'));
  try {
    initDurableStore(root);
    initSessionStore(root);
    await restoreWorkstreams();
    await restoreRuns();
    const cfg = defaultConfig();
    const server = buildServer({ roots: [{ name: 'workspace', path: root }], caps: cfg.capabilities, readOnly: false, sessionTools: true, agentTools: true }, 'core');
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
    const call = (method: string, params: Record<string, string | Record<string, string | number | string[]>>): Promise<JsonRpcReply> => new Promise((resolve, reject) => {
      const id = ++requestId;
      pending.set(id, resolve);
      client.send({ jsonrpc: '2.0', id, method, params }).catch(reject);
    });
    try {
      assert.ok((await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'rules-gate-regression', version: '1' } })).result);
      await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      await writeFile(path.join(root, 'AGENTS.global.md'), 'first\nsecond\nthird\n');
      for (const name of ['linked', 'regular', 'unrelated']) {
        const workspace = path.join(root, name);
        await mkdir(workspace);
        execFileSync('git', ['init', '-q', workspace]);
        if (name === 'linked') await symlink('../AGENTS.global.md', path.join(workspace, 'AGENTS.md'), 'file');
        else await writeFile(path.join(workspace, 'AGENTS.md'), 'first\nsecond\nthird\n');
        await writeFile(path.join(workspace, 'result.md'), 'before\n');
      }
      for (const name of ['linked', 'regular']) {
        const workspace = `/workspace/${name}`;
        const started = await call('tools/call', { name: 'workstream', arguments: { action: 'start', workstream: name, path: workspace } });
        const claim = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(started.result?.content?.[0]?.text ?? '')?.[1];
        assert.ok(claim, JSON.stringify(started));
        const instructions = started.result?.content?.[0]?.text ?? '';
        assert.ok(instructions.includes(claim));
        assert.ok(instructions.includes(`${workspace}/AGENTS.md`));
        assert.doesNotMatch(instructions, /Assignment revision:|connector request evidence|owns recovery and continuation|second driver/,
          'a successful claim must give the recipient actionable setup, not controller internals');
        const patch = `*** Begin Patch\n*** Update File: ${workspace}/result.md\n@@\n-before\n+after\n*** End Patch`;
        const act = () => call('tools/call', { name: 'apply_patch', arguments: { workstream_id: claim, patch } });
        const read = (file: string, start_line: number, end_line: number) => call('tools/call', { name: 'read', arguments: { workstream_id: claim, paths: [file], start_line, end_line } });
        const before = await act();
        assert.equal(before.result?.isError, true, JSON.stringify(before));
        assert.equal(await readFile(path.join(root, name, 'result.md'), 'utf8'), 'before\n');
        const other = await read('/workspace/unrelated/AGENTS.md', 1, 3);
        assert.ok(other.result && !other.result.isError, JSON.stringify(other));
        assert.equal((await act()).result?.isError, true);
        assert.equal(await readFile(path.join(root, name, 'result.md'), 'utf8'), 'before\n');
        const first = await read(`${workspace}/AGENTS.md`, 1, 1);
        assert.ok(first.result && !first.result.isError, JSON.stringify(first));
        assert.equal((await act()).result?.isError, true);
        assert.equal(await readFile(path.join(root, name, 'result.md'), 'utf8'), 'before\n');
        const rest = await read(name === 'linked' ? '/workspace/AGENTS.global.md' : `${workspace}/AGENTS.md`, 2, 3);
        assert.ok(rest.result && !rest.result.isError, JSON.stringify(rest));
        const after = await act();
        assert.ok(after.result && !after.result.isError, JSON.stringify(after));
        assert.equal(await readFile(path.join(root, name, 'result.md'), 'utf8'), 'after\n');
      }
    } finally {
      await client.close();
      await server.close();
    }
    process.stdout.write('Rules gate admits complete canonical reads and refuses partial or unrelated reads.\n');
  } finally {
    await flushDurable();
    await rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
