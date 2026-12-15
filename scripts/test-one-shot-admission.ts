import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultConfig, effectiveCapabilities, getConfig, initConfigPath, loadConfig } from '../src/main/config.js';
import { flushDurable, initDurableStore } from '../src/main/durable.js';
import { startMcpServer } from '../src/main/mcp/server.js';
import { enableHeadlessSecretStore, initSecretsPath } from '../src/main/secrets.js';
import { startScheduled, stopScheduled } from '../src/main/scheduled/engine.js';
import { MAX_TASKS, setTask } from '../src/main/scheduled/tasks.js';
import { flushSessions, initSessionStore } from '../src/main/session/store.js';

test('independent one-shot admissions do not depend on retained unrelated invocations', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cos-one-shot-admission-'));
  process.env.HOME = root;
  process.env.PATH = path.dirname(process.execPath);
  process.env.COS_PORT = '0';
  process.env.CHROME_DEVTOOLS_PORT = '0';
  process.env.COS_BROWSER_CHAT_CHROME = '';
  initDurableStore(root);
  initSessionStore(root);
  initSecretsPath(root);
  enableHeadlessSecretStore();
  initConfigPath(root);
  await writeFile(path.join(root, 'AGENTS.md'), '# Disposable admission fixture\n');
  await writeFile(path.join(root, 'config.json'), JSON.stringify({
    ...defaultConfig(), roots: [{ name: 'workspace', path: root }],
    multiAgent: { enabled: true, maxWorkers: 1 },
  }));
  await loadConfig();
  const endpoint = await startMcpServer(() => ({ roots: getConfig().roots,
    caps: effectiveCapabilities(getConfig()), readOnly: getConfig().readOnly }));
  let seq = 0;
  async function call(name: string, args: Record<string, unknown>) {
    const response = await fetch(endpoint.url, {
      method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const message = JSON.parse(body.startsWith('{') ? body : body.split('\n').find(line => line.startsWith('data: '))!.slice(6));
    assert.ok(message.result, message.error?.message);
    return message.result;
  }
  try {
    await startScheduled();
    const claims: string[] = [];
    for (const name of ['admission-a', 'admission-b']) {
      const claim = await call('workstream', { action: 'start', workstream: name, path: '/workspace' });
      assert.ok(!claim.isError, claim.content[0]?.text);
      const token = claim.content[0].text.match(/Workstream claim:\s*(\S+)/)?.[1];
      assert.ok(token);
      const rules = await call('read', { paths: ['/workspace/AGENTS.md'], workstream_id: token });
      assert.ok(!rules.isError, rules.content[0]?.text);
      claims.push(token);
    }
    const overflow = await call('workstream', { action: 'continue', workstream: 'admission-a' });
    assert.ok(overflow.isError);
    assert.match(overflow.content[0].text, /WORKSTREAM_HELD/);
    for (let i = 0; i < MAX_TASKS; i++) {
      const configured = await setTask({ title: 'Configured schedule ' + i, prompt: 'Review later.',
        onceAt: Date.now() + 3_600_000, enabled: false, target: 'new_chat' });
      assert.ok(configured.ok);
    }
    const extra = await setTask({ title: 'Extra configured schedule', prompt: 'Review later.',
      onceAt: Date.now() + 3_600_000, enabled: false, target: 'new_chat' });
    assert.ok(!extra.ok && extra.code === 'TASK_LIMIT');
    const runs = new Set<string>();
    for (let i = 0; i < 9; i++) {
      const result = await call('agents', { action: 'spawn', temporary: true,
        workers: [{ label: 'Independent review', task: 'Return the result of this independent invocation.' }],
        workstream_id: claims[i % 2] });
      assert.ok(!result.isError, 'distinct one-shot admission ' + (i + 1) + ': ' + result.content[0]?.text);
      const id = result.structuredContent?.run_id;
      assert.ok(id && !runs.has(id));
      runs.add(id);
    }
    await flushDurable();
    const stored = JSON.parse(await readFile(path.join(root, 'state', 'scheduled-runs.json'), 'utf8'));
    const admitted = stored.runs.filter((run: { id: string }) => runs.has(run.id));
    assert.equal(admitted.length, 9);
    assert.equal(new Set(admitted.map((run: { workstream: string }) => run.workstream)).size, 9);
    assert.ok(admitted.every((run: { sentAt: number | null }) => run.sentAt === null), 'no upstream send may occur');
    const foreign = await call('agents', { action: 'status', run_id: [...runs][0], workstream_id: claims[1] });
    assert.ok(foreign.isError, 'unrelated caller may not retrieve another invocation');
    await flushDurable();
    const restored = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      `import { initDurableStore } from './src/main/durable.ts';
       import { restoreTasks, listTasks } from './src/main/scheduled/tasks.ts';
       initDurableStore(${JSON.stringify(root)});
       await restoreTasks();
       const tasks = listTasks();
       console.log(JSON.stringify({ configured: tasks.filter(t => t.requestedBy === null).length,
         temporary: tasks.filter(t => t.requestedBy !== null).length }));`], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 20_000,
      }).trim().split('\n').at(-1)!);
    assert.deepEqual(restored, { configured: MAX_TASKS, temporary: 9 });
  } finally {
    await stopScheduled();
    await endpoint.stop();
    await flushDurable();
    await flushSessions();
    await rm(root, { recursive: true, force: true });
  }
});
