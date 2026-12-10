import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDurableStore } from '../src/main/durable';
import { worktreeMinted } from '../src/main/reuse-gate';

test('repeated command baselines find newly added source without listing unchanged data directories', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'reuse-untracked-'));
  const root = path.join(fixture, 'repo');
  const trace = path.join(fixture, 'trace');
  const previousTrace = process.env.GIT_TRACE2_PERF;
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  try {
    await mkdir(path.join(root, 'data'), { recursive: true });
    for (let n = 0; n < 128; n++) await writeFile(path.join(root, 'data', n + '.md'), 'card');
    git('init', '-q');
    git('add', '.');
    const base = git('write-tree').trim();
    initDurableStore(fixture);
    assert.deepEqual(await worktreeMinted(root, base), new Set());
    process.env.GIT_TRACE2_PERF = trace;
    assert.deepEqual(await worktreeMinted(root, base), new Set());
    const traversals = [...(await readFile(trace, 'utf8')).matchAll(/paths-visited:(\d+)/g)];
    assert.ok(traversals.every(match => Number(match[1]) < 128), 'the second baseline enumerated the unchanged card directory');
    await writeFile(path.join(root, 'data', 'worker.py'), 'def fresh_worker(): pass\n');
    assert.deepEqual(await worktreeMinted(root, base), new Set(['data/worker.py', 'fresh_worker']));
  } finally {
    if (previousTrace === undefined) delete process.env.GIT_TRACE2_PERF;
    else process.env.GIT_TRACE2_PERF = previousTrace;
    await rm(fixture, { recursive: true, force: true });
  }
});
