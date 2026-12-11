import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolvePath, resolveRoot, SandboxError } from '../src/main/sandbox';
import type { Root } from '../src/shared/types';

void (async () => {
const temp = await mkdtemp(path.join(tmpdir(), 'core2-approved-alias-'));
try {
  const home = path.join(temp, 'home');
  const elsewhere = path.join(temp, 'outside');
  const storage = path.join(home, '.local', 'data');
  await mkdir(storage, { recursive: true });
  await mkdir(elsewhere);
  await writeFile(path.join(storage, 'AGENTS.md'), 'source');
  await writeFile(path.join(elsewhere, 'private'), 'must not expose');
  const alias = path.join(home, 'research');
  await symlink(storage, alias, 'dir');
  const roots: Root[] = [{ name: 'research', path: alias }, { name: 'home', path: home }];

  const expected = await realpath(path.join(storage, 'AGENTS.md'));
  const read = await resolvePath(roots, '/research/AGENTS.md');
  assert.equal(read.real, expected);
  assert.equal(read.virtual, '/research/AGENTS.md');
  assert.equal((await resolveRoot(roots, 'research')).real, storage);
  assert.equal((await resolvePath(roots, '/home/.local/data/AGENTS.md')).real, expected);

  await assert.rejects(resolvePath([roots[0]!], '/research/AGENTS.md'), SandboxError);
  await assert.rejects(resolveRoot([roots[0]!], 'research'), SandboxError);

  await rm(alias);
  await symlink(elsewhere, alias, 'dir');
  await assert.rejects(resolvePath(roots, '/research/private'), SandboxError);
  await assert.rejects(resolveRoot(roots, 'research'), SandboxError);
  await rm(alias);
  await symlink(storage, alias, 'dir');
  await symlink(elsewhere, path.join(storage, 'escape'), 'dir');
  await assert.rejects(resolvePath(roots, '/research/escape/private'), SandboxError);

  const secondAlias = path.join(temp, 'home-alias');
  await symlink(home, secondAlias, 'dir');
  await assert.rejects(
    resolvePath([{ name: 'research', path: alias }, { name: 'home', path: secondAlias }], '/research/AGENTS.md'),
    SandboxError,
  );
  const checkouts = path.join(temp, 'checkouts');
  await mkdir(checkouts);
  const checkout = path.join(checkouts, 'repository');
  await symlink(storage, checkout, 'dir');
  const separate: Root[] = [
    { name: 'checkouts', path: await realpath(checkouts) },
    { name: 'storage', path: await realpath(storage) }
  ];
  await assert.rejects(resolvePath(separate.slice(0, 1), '/checkouts/repository/AGENTS.md'), SandboxError);
  for (const grants of [separate, [...separate].reverse()]) {
    for (const spelling of ['/checkouts/repository/AGENTS.md', path.join(checkout, 'AGENTS.md'), expected]) {
      assert.equal((await resolvePath(grants, spelling)).real, expected);
    }
    const future = await resolvePath(grants, '/checkouts/repository/new/file.txt', { allowMissing: true });
    assert.equal(future.real, path.join(storage, 'new', 'file.txt'));
    await assert.rejects(resolvePath(grants, '/checkouts/repository/new/file.txt'), SandboxError);
    await assert.rejects(resolvePath(grants, '/checkouts/repository/escape/private'), SandboxError);
  }
  await rm(checkout);
  await symlink(elsewhere, checkout, 'dir');
  await assert.rejects(resolvePath(separate, '/checkouts/repository/private'), SandboxError);
  console.log('PASS: approved relocation alias and negative containment cases');
} finally {
  await rm(temp, { recursive: true, force: true });
}
})().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
