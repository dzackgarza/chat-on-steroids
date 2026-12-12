import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lineDelta, formatDelta } from '../src/main/diffstat';
import { replaceTextFile } from '../src/main/fsops';

const text = (lines: readonly string[]): string => lines.join('\n') + '\n';
const repeated = (line: string, count: number): string[] => Array<string>(count).fill(line);

void (async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cos-diffstat-'));
  try {
    const oldPath = path.join(dir, 'old.txt');
    const newPath = path.join(dir, 'new.txt');
    // Git's minimal diff is an independent oracle for LF-terminated text.
    // The logical-line policy for other terminators is checked separately.
    async function compareGit(before: string, after: string): Promise<void> {
      await writeFile(oldPath, before);
      await writeFile(newPath, after);
      const result = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--minimal', '--numstat', '--', oldPath, newPath], { encoding: 'utf8' });
      assert.ok(result.status === 0 || result.status === 1, result.stderr);
      const [added, removed] = result.stdout.trim().split('\t');
      const expected = result.status === 0 ? { added: 0, removed: 0 } : { added: Number(added), removed: Number(removed) };
      const { delta } = await replaceTextFile(oldPath, after);
      assert.deepEqual(delta, { ...expected, approximate: false });
      assert.equal(await readFile(oldPath, 'utf8'), after);
    }

    for (const [before, after, added, removed] of [
      ['', '', 0, 0], ['', '\n', 1, 0], ['\n', '', 0, 1],
      ['a\n', 'a', 0, 0], ['a', 'a\n', 0, 0],
      ['a\r\nb\r\n', 'a\nb\n', 0, 0], ['a\rb\r', 'a\nb', 0, 0],
      ['a\r\n\rb\n', 'a\n\nb', 0, 0],
      ['a\n\n', 'a\n', 0, 1], ['a\n', 'a \n', 1, 1],
      ['\t\n', ' \n', 1, 1],
    ] as const) {
      assert.deepEqual(lineDelta(before, after), { added, removed, approximate: false });
    }

    await compareGit('a\nb\na\nc\n', 'a\na\nd\nc\n');
    await compareGit('a\nb\nc\n', 'c\nb\na\n');
    await compareGit(text([...repeated('a', 150), ...repeated('c', 100), ...repeated('a', 150)]),
      text([...repeated('b', 150), ...repeated('c', 100), ...repeated('b', 150)]));
    // All residual blocks up to 1,500 lines remain exact, even at distance 3,000.
    await compareGit(text(repeated('a', 1500)), text(repeated('b', 1500)));

    const middle = Array.from({ length: 4000 }, (_, i) => `shared ${i}`);
    await compareGit(text(['old start', ...middle, 'old end']), text(['new start', ...middle, 'new end']));
    // The threshold is inclusive: 256 replacements are 512 edits.
    await compareGit(text([...repeated('a', 128), ...middle, ...repeated('a', 128)]),
      text([...repeated('b', 128), ...middle, ...repeated('b', 128)]));
    const before = text(['prefix', ...repeated('a', 128), ...middle, ...repeated('a', 129), 'suffix']);
    const after = text(['prefix', ...repeated('b', 128), ...middle, ...repeated('b', 129), 'suffix']);
    // At 514 edits the large residual is bounded. Only the outer equal lines are excluded.
    assert.deepEqual(lineDelta(before, after), { added: 4257, removed: 4257, approximate: true });
    assert.deepEqual(lineDelta(text(repeated('a', 1501)), text(repeated('b', 1501))), { added: 1501, removed: 1501, approximate: true });

    const insertion = text(repeated('inserted', 4000));
    assert.deepEqual(lineDelta('', insertion), { added: 4000, removed: 0, approximate: false });
    assert.deepEqual(lineDelta(insertion, ''), { added: 0, removed: 4000, approximate: false });
    assert.deepEqual(lineDelta('first\nlast\n', 'first\n' + insertion + 'last\n'), { added: 4000, removed: 0, approximate: false });
    assert.equal(formatDelta(lineDelta('a\n', 'b\nc\n')), '+2 −1');
    assert.equal(formatDelta(lineDelta('a\n', 'a')), null);
    console.log('PASS: logical-line policy, real file writes versus Git minimal diff, exactness bounds and formatting');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
})().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
