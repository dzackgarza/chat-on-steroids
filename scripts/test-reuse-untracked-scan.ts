import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { worktreeMinted } from '../src/main/reuse-gate';

test('baseline finds additions and deletions inside a data directory with an unchanged mtime', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reuse-untracked-'));
  const data = path.join(root, 'data');
  const source = path.join(data, 'worker.py');
  const directoryTime = 1_000_000_000;
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  try {
    await mkdir(data);
    await writeFile(path.join(data, 'card.md'), 'card');
    git('init', '-q');
    git('add', '.');
    const base = git('write-tree').trim();
    await utimes(data, directoryTime, directoryTime);
    assert.deepEqual(await worktreeMinted(root, base), new Set());
    await writeFile(source, 'def fresh_worker(): pass\n');
    await utimes(data, directoryTime, directoryTime);
    assert.deepEqual(await worktreeMinted(root, base), new Set(['data/worker.py', 'fresh_worker']));
    await unlink(source);
    await utimes(data, directoryTime, directoryTime);
    assert.deepEqual(await worktreeMinted(root, base), new Set());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
