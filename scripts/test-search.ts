import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_EXCLUDES, MAX_CONTENT_FILE_BYTES, search, searchOneFile, type SearchRequest } from '../src/main/search.js';

test('real file listing and content search preserve the find contract', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'cos-search-'));
  const root = path.join(fixture, 'root');
  const virtual = '/project';
  const put = async (name: string, body: string | Buffer): Promise<void> => {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  };
  const req = (overrides: Partial<SearchRequest> = {}): SearchRequest => ({
    realDir: root, virtualDir: virtual, query: 'needle', mode: 'content',
    exclude: [...DEFAULT_EXCLUDES, 'cache[1]'], caseSensitive: false, maxResults: 50, ...overrides
  });
  const paths = (result: Awaited<ReturnType<typeof search>>): string[] => result.hits.map(hit => hit.path);
  try {
    await put('src/needle.txt', 'first\n  NEEDLE café\nfoo.bar\nfooxbar\n');
    await put('needle[1].txt', 'needle\n');
    await put('.needle.txt', 'needle\n');
    await put('cache1/needle.txt', 'needle\n');
    await put('cache[1]/needle.txt', 'needle\n');
    await put('BUILD/needle.txt', 'needle\n');
    await put('release-test/needle.txt', 'needle\n');
    await put('nested/BUILD/needle.txt', 'needle\n');
    await put('plain/BUILD', 'unrelated\n');
    await put('other/needle.TXT', 'needle\n');
    await put('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('needle café\n', 'utf16le')]));
    await put('.gitignore', 'src/\n');
    await put('oversize.txt', Buffer.concat([Buffer.from('needle\n'), Buffer.alloc(MAX_CONTENT_FILE_BYTES, 97)]));
    await put('long.txt', 'needle ' + 'é'.repeat(400) + '\n');
    const outside = path.join(fixture, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'needle.txt'), 'needle\n');
    await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    if (process.platform !== 'win32') {
      await put('new\nneedle.txt', 'needle\n');
      await symlink(path.join(outside, 'needle.txt'), path.join(root, 'symlink-needle.txt'));
    }

    const names = ['/project/.needle.txt', '/project/cache1/needle.txt', '/project/needle[1].txt',
      '/project/other/needle.TXT', '/project/src/needle.txt'];
    if (process.platform !== 'win32') names.push('/project/new\nneedle.txt');
    names.sort();
    const nameRequest = req({ mode: 'name', include: '**/*.txt' });
    assert.deepEqual(paths(await search(nameRequest)).sort(), names);
    assert.deepEqual(paths(await search(nameRequest)), paths(await search(nameRequest)));
    assert.deepEqual(paths(await search(req({ mode: 'name', include: 'needle[1].txt' }))), ['/project/needle[1].txt']);
    assert.deepEqual(paths(await search(req({ mode: 'name', include: '**/*.TXT', caseSensitive: true }))), ['/project/other/needle.TXT']);
    assert.deepEqual(paths(await search(req({ mode: 'name', query: 'needle', exclude: [], include: 'BUILD/*.txt' }))), ['/project/BUILD/needle.txt']);

    assert.deepEqual(paths(await search(req({ mode: 'name', query: 'build', include: 'plain/*' }))), ['/project/plain/BUILD']);
    const content = await search(req({ include: '**/*.txt' }));
    assert.deepEqual(paths(content).sort(), [...names, '/project/long.txt', '/project/utf16.txt'].sort());
    assert.deepEqual(content.hits.find(hit => hit.path === '/project/src/needle.txt'),
      { path: '/project/src/needle.txt', line: 2, text: 'NEEDLE café' });
    assert.deepEqual(content.hits.find(hit => hit.path === '/project/utf16.txt'),
      { path: '/project/utf16.txt', line: 1, text: 'needle café' });
    assert.equal(content.hits.find(hit => hit.path === '/project/long.txt')?.text?.length, 301);
    assert.ok(content.filesScanned >= content.hits.length);
    assert.equal(content.truncated, false);
    assert.deepEqual((await search(req({ query: 'foo.bar', caseSensitive: true }))).hits.map(hit => hit.line), [3]);
    assert.deepEqual((await search(req({ query: 'foo.bar', regex: true, caseSensitive: true }))).hits.map(hit => hit.line), [3, 4]);
    assert.deepEqual(paths(await search(req({ query: 'needle', caseSensitive: true, include: 'src/*.txt' }))), []);
    assert.deepEqual(paths(await search(req({ include: 'needle[1].txt' }))), ['/project/needle[1].txt']);
    assert.deepEqual(paths(await search(req({ query: 'absent' }))), []);
    await assert.rejects(search(req({ query: '[', regex: true })), /ripgrep search failed/);
    const config = path.join(fixture, 'rg.conf');
    await writeFile(config, '--glob=!*.txt\n');
    const oldConfig = process.env.RIPGREP_CONFIG_PATH;
    process.env.RIPGREP_CONFIG_PATH = config;
    try {
      assert.deepEqual(paths(await search(nameRequest)).sort(), names);
      assert.deepEqual(paths(await search(req({ include: '**/*.txt' }))).sort(), paths(content).sort());
    } finally {
      if (oldConfig === undefined) delete process.env.RIPGREP_CONFIG_PATH;
      else process.env.RIPGREP_CONFIG_PATH = oldConfig;
    }
    const limitedFile = await searchOneFile(path.join(root, 'src/needle.txt'), '/project/src/needle.txt',
      req({ query: 'foo', maxResults: 1 }));
    assert.equal(limitedFile.hits.length, 1);
    assert.equal(limitedFile.stoppedBecause, 'limit');
    const expiredFile = await searchOneFile(path.join(root, 'src/needle.txt'), '/project/src/needle.txt',
      req({ deadline: Date.now() - 1 }));
    assert.equal(expiredFile.stoppedBecause, 'time');
    for (const mode of ['name', 'content'] as const) {
      const limited = await search(req({ mode, maxResults: 2 }));
      assert.equal(limited.hits.length, 2);
      assert.equal(limited.stoppedBecause, 'limit');
      assert.equal(limited.truncated, true);
      const expired = await search(req({ mode, deadline: Date.now() - 1 }));
      assert.equal(expired.stoppedBecause, 'time');
      assert.equal(expired.hits.length, 0);
    }
    const oversized = await searchOneFile(path.join(root, 'oversize.txt'), '/project/oversize.txt', req());
    assert.equal(oversized.stoppedBecause, 'size');
    assert.equal(oversized.hits.length, 0);
    assert.deepEqual(paths(await searchOneFile(path.join(root, 'src/needle.txt'), '/project/src/needle.txt',
      req({ include: '*.md' }))), []);
    assert.deepEqual(paths(await searchOneFile(path.join(root, 'src/needle.txt'), '/project/src/needle.txt',
      req({ mode: 'name', include: '*.txt' }))), ['/project/src/needle.txt']);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('missing ripgrep is a deployment error, not a second search backend', async () => {
  const copy = await mkdtemp(path.join(process.cwd(), '.search-missing-'));
  try {
    await cp(path.join(process.cwd(), 'src/main'), path.join(copy, 'src/main'), { recursive: true });
    const target = path.join(copy, 'needle.txt');
    await writeFile(target, 'needle\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
    env.PATH = copy;
    const script = `
      const assert = require('node:assert/strict');
      const { search, searchOneFile } = require(${JSON.stringify(path.join(copy, 'src/main/search.ts'))});
      const { locateRipgrep } = require(${JSON.stringify(path.join(copy, 'src/main/ripgrep.ts'))});
      const req = {realDir: ${JSON.stringify(copy)}, virtualDir: '/project', query: 'needle',
        mode: 'content', exclude: [], caseSensitive: false, maxResults: 50};
      (async () => {
        assert.equal(locateRipgrep(), null);
        for (const options of [{mode: 'content'}, {mode: 'content', regex: true}, {mode: 'name'}]) {
          await assert.rejects(search({...req, ...options}), /ripgrep/i);
          await assert.rejects(searchOneFile(${JSON.stringify(target)}, '/project/needle.txt', {...req, ...options}), /ripgrep/i);
        }
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--eval', script], {
      env, encoding: 'utf8', timeout: 20_000, windowsHide: true
    });
    assert.equal(child.status, 0, child.stderr || String(child.error));
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});
