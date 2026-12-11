import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { worktreeMinted } from '../src/main/reuse-gate';

test('baseline scans changed definitions without opening unrelated data diffs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reuse-baseline-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  try {
    git('init', '-q');
    await writeFile(path.join(root, '.gitattributes'), '*.dat diff=unavailable\n');
    await writeFile(path.join(root, 'card.dat'), 'old card\n');
    await writeFile(path.join(root, 'worker.py'), 'def original(): pass\n');
    git('add', '.');
    const tree = git('write-tree').trim();
    git('config', 'diff.unavailable.textconv', 'false');
    await writeFile(path.join(root, 'card.dat'), 'changed card\n');
    await writeFile(path.join(root, 'worker.py'), 'def original(): pass\ndef added_worker(): pass\n');
    await writeFile(path.join(root, 'new.py'), 'def new_worker(): pass\n');
    assert.deepEqual(await worktreeMinted(root, tree), new Set(['added_worker', 'new.py', 'new_worker']));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
