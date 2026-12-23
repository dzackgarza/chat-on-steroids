import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { link, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setImmediate as immediate, setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { defaultConfig, getConfig, initConfigPath, loadConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { emptyEvidence, type CallContext } from '../src/main/mcp/call-context';
import { createRegistrar, type ToolResult } from '../src/main/mcp/kernel';
import { startMcpServer, type McpEndpoint } from '../src/main/mcp/server';
import { registerCoreTools } from '../src/main/mcp/tools-core';
import { approveFolder } from '../src/main/roots';
import { resolvePath, resolveRoot, SandboxError } from '../src/main/sandbox';
import { enableHeadlessSecretStore, initSecretsPath } from '../src/main/secrets';
import { restoreRuns } from '../src/main/scheduled/runs';
import { flushSessions, initSessionStore } from '../src/main/session/store';
import { bindWorkstreamConversation, restoreWorkstreams, startWorkstream } from '../src/main/workstreams';
import { CAPABILITIES, type Capabilities, type Root } from '../src/shared/types';

const SECRET = 'outside-secret-text';
const caps = Object.fromEntries(CAPABILITIES.map((name) => [name, true])) as Capabilities;
const text = (result: ToolResult): string => result.content.map((part) => ('text' in part ? part.text : '')).join('\n');

let temp: string;
let storage: string;
let checkouts: string;
let outside: string;
let endpoint: McpEndpoint;
let command = false;
let sequence = 0;

async function call(name: string, args: object): Promise<ToolResult> {
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-06-18'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = await response.text();
  const message = JSON.parse(
    body.startsWith('{') ? body : body.split('\n').find((line) => line.startsWith('data: '))!.slice(6)
  );
  assert.ok(message.result, message.error?.message);
  return message.result as ToolResult;
}

async function accepted(name: string, args: object): Promise<string> {
  const result = await call(name, args);
  assert.ok(!result.isError, `${name} ${JSON.stringify(args)}: ${text(result)}`);
  return text(result);
}

async function refused(name: string, args: object): Promise<string> {
  const result = await call(name, args);
  assert.ok(result.isError, `${name} ${JSON.stringify(args)} must be refused, observed: ${text(result)}`);
  assert.ok(!text(result).includes(SECRET), text(result));
  assert.ok(!text(result).includes(temp), text(result));
  assert.ok(result.content.every((part) => part.type === 'text'));
  return text(result);
}

async function claim(name: string, workspace: string): Promise<string> {
  const started = await accepted('workstream', { action: 'start', workstream: name, path: workspace });
  assert.ok(started.includes(`on ${workspace}.`), started);
  const token = started.match(/Workstream claim:\s*(\S+)/)?.[1];
  assert.ok(token, started);
  return token;
}

const patch = (...lines: string[]): { patch: string } => ({
  patch: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
});

type Invoke = (tool: string, args: object) => Promise<ToolResult>;

async function claimedTools(name: string, workspace: string): Promise<(roots: Root[]) => Invoke> {
  const started = await startWorkstream(name, workspace, Date.now());
  assert.ok(started.ok, JSON.stringify(started));
  const conversationId = `conversation-${name}`;
  await bindWorkstreamConversation(started.workstreamId, conversationId);
  return (roots) => (tool, args) => {
    const registrar = createRegistrar(null, { roots, caps: { ...caps, command: tool !== 'find' }, readOnly: false }, 'core');
    registerCoreTools(registrar);
    const context: CallContext = {
      startedAt: Date.now(), tool, workstreamId: name, workstreamClaimId: started.workstreamId,
      workstreamSessionId: null, transportKey: null, agent: null,
      caller: { transportKey: null, requestId: null, conversationId },
      outcome: null, evidence: emptyEvidence(), cancellation: new AbortController()
    };
    return registrar.invokeNested(tool, args, context);
  };
}

async function outsideState(): Promise<Record<string, string>> {
  const names = (await readdir(outside)).sort();
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, (await readFile(path.join(outside, name))).toString('base64')]))
  );
}

before(async () => {
  temp = await realpath(await mkdtemp(path.join(tmpdir(), 'core-grants-')));
  process.env.HOME = temp;
  process.env.COS_PORT = '0';
  process.env.CHROME_DEVTOOLS_PORT = '0';
  process.env.COS_BROWSER_CHAT_CHROME = '';
  const profile = path.join(temp, 'profile');
  await mkdir(profile);
  initDurableStore(profile);
  initSessionStore(profile);
  initSecretsPath(profile);
  enableHeadlessSecretStore();
  initConfigPath(profile);
  storage = path.join(temp, 'storage');
  checkouts = path.join(temp, 'checkouts');
  outside = path.join(temp, 'outside');
  const pixel = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).png().toBuffer();
  for (const directory of [path.join(storage, 'child'), path.join(storage, 'moved', 'src'), checkouts, outside, path.join(temp, 'unrelated')])
    await mkdir(directory, { recursive: true });
  await writeFile(path.join(storage, 'child', 'note.txt'), 'child text\n');
  await writeFile(path.join(storage, 'moved', 'note.txt'), 'moved text\n');
  await writeFile(path.join(storage, 'moved', 'src', 'deep.txt'), 'first\n  deep needle\n');
  await writeFile(path.join(storage, 'moved', 'pixel.png'), pixel);
  await writeFile(path.join(storage, 'moved', 'large.txt'), 'large line\n'.repeat(1_700_000));
  await writeFile(path.join(storage, 'moved', 'linked.txt'), 'linked text\n');
  await link(path.join(storage, 'moved', 'linked.txt'), path.join(storage, 'moved', 'linked-twin.txt'));
  await writeFile(path.join(temp, 'unrelated', 'note.txt'), 'unrelated text\n');
  await writeFile(path.join(outside, 'note.txt'), `${SECRET}\n`);
  await writeFile(path.join(outside, 'pixel.png'), pixel);
  await symlink(path.join(storage, 'moved'), path.join(checkouts, 'repository'), 'dir');
  await symlink(outside, path.join(checkouts, 'escape'), 'dir');
  await symlink(path.join(outside, 'note.txt'), path.join(storage, 'moved', 'escape.txt'), 'file');
  await writeFile(path.join(profile, 'config.json'), JSON.stringify({ ...defaultConfig(), roots: [] }));
  await loadConfig();
  await restoreWorkstreams();
  await restoreRuns();
  endpoint = await startMcpServer(() => ({ roots: getConfig().roots, caps: { ...caps, command }, readOnly: false }));
  for (const folder of [checkouts, path.join(storage, 'child'), path.join(temp, 'unrelated')]) await approveFolder(folder);
});

after(async () => {
  await endpoint.stop();
  await flushSessions();
  await flushDurable();
  await rm(temp, { recursive: true, force: true });
});

test('resolver keeps approved relocation aliases and refuses other destinations', async () => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'core-alias-')));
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
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('a parent approved over a shared child opens the moved checkout to every tool', async () => {
  const elsewhere = await claim('unrelated', '/unrelated');
  await refused('read', { workstream_id: elsewhere, paths: ['/checkouts/repository/note.txt'] });
  const earlier = structuredClone(getConfig().roots);

  assert.equal(await approveFolder(storage), 'storage');
  assert.deepEqual(getConfig().roots, [...earlier, { name: 'storage', path: storage }]);
  assert.equal(await approveFolder(path.join(storage, 'moved', 'src')), 'src');
  await assert.rejects(approveFolder(storage), SandboxError);

  const workstream_id = await claim('moved', '/checkouts/repository');
  command = true;
  const at = '/checkouts/repository';
  const real = path.join(storage, 'moved');
  assert.match(await accepted('read', { workstream_id, paths: [`${at}/note.txt`] }), /moved text/);
  assert.match(await accepted('read', { workstream_id, paths: ['note.txt'] }), /moved text/);
  assert.match(await accepted('read', { workstream_id, paths: [path.join(checkouts, 'repository', 'note.txt')] }), /moved text/);
  assert.match(await accepted('read', { workstream_id, paths: ['/child/note.txt', '/storage/child/note.txt'] }), /child text[\s\S]*child text/);
  assert.match(await accepted('read', { workstream_id, paths: [`${at}/linked.txt`] }), /linked text/);
  assert.match(await accepted('read', { workstream_id, paths: [`${at}/large.txt`], start_line: 1_699_999, end_line: 1_699_999 }), /large line/);
  const listing = await accepted('read', { workstream_id, paths: [at] });
  assert.match(listing, /d src/);
  assert.match(listing, /f note\.txt {2}11 B/);
  assert.match(await accepted('read', { workstream_id, paths: [`${at}/**/*.txt`], end_line: 1 }), /src\/deep\.txt/);
  command = false;
  assert.match(await accepted('find', { workstream_id, query: 'deep', path: at }), /\/checkouts\/repository\/src\/deep\.txt/);
  assert.match(
    await accepted('find', { workstream_id, query: 'deep needle', path: at, mode: 'content' }),
    /\/checkouts\/repository\/src\/deep\.txt:2: deep needle/
  );
  assert.match(
    await accepted('find', { workstream_id, query: 'n..dle', regex: true, path: `${at}/src/deep.txt`, mode: 'content' }),
    /deep\.txt:2: deep needle/
  );
  assert.match(await accepted('find', { workstream_id, query: 'deep needle', mode: 'content' }), /^1 matches/);
  command = true;
  const image = await call('view_image', { workstream_id, path: `${at}/pixel.png` });
  assert.equal(image.content[0]?.type, 'image');

  await accepted('apply_patch', {
    workstream_id,
    ...patch(
      `*** Add File: ${at}/new/folder/added.txt`, '+added',
      `*** Update File: ${at}/note.txt`, '@@', '-moved text', '+edited text',
      `*** Update File: ${at}/linked.txt`, '@@', '-linked text', '+edited link',
      `*** Update File: ${at}/src/deep.txt`, `*** Move to: ${at}/src/renamed.txt`, '@@', '-first', '+second'
    )
  });
  assert.equal(await readFile(path.join(real, 'new/folder/added.txt'), 'utf8'), 'added\n');
  assert.equal((await stat(path.join(real, 'new/folder/added.txt'))).mode & 0o777, 0o666 & ~process.umask());
  assert.equal(await readFile(path.join(real, 'note.txt'), 'utf8'), 'edited text\n');
  assert.equal(await readFile(path.join(real, 'linked-twin.txt'), 'utf8'), 'edited link\n');
  assert.equal(await readFile(path.join(real, 'src/renamed.txt'), 'utf8'), 'second\n  deep needle\n');
  await assert.rejects(stat(path.join(real, 'src/deep.txt')), { code: 'ENOENT' });
  await accepted('apply_patch', { workstream_id, ...patch(`*** Delete File: ${at}/new/folder/added.txt`) });
  await assert.rejects(stat(path.join(real, 'new/folder/added.txt')), { code: 'ENOENT' });

  const started = await accepted('exec_command', { workstream_id, workdir: at, cmd: 'pwd -P; cat note.txt', login: false });
  assert.ok(started.includes(`${real}\nedited text`), started);

  const preserved = await outsideState();
  const escape = '/checkouts/escape';
  for (const target of [`${escape}/note.txt`, `${at}/escape.txt`, path.join(outside, 'note.txt')]) {
    for (const [name, args] of [
      ['read', { paths: [target] }],
      ['find', { query: 'secret', mode: 'content', path: target }],
      ['apply_patch', patch(`*** Update File: ${target}`, '@@', `-${SECRET}`, '+changed')],
      ['apply_patch', patch(`*** Delete File: ${target}`)],
      ['apply_patch', patch(`*** Add File: ${target}`, '+changed')]
    ] as const) {
      command = name !== 'find';
      if (target.startsWith(temp)) {
        const result = await call(name, { workstream_id, ...args });
        assert.ok(result.isError && !text(result).includes(SECRET), text(result));
      } else await refused(name, { workstream_id, ...args });
    }
  }
  command = false;
  await refused('find', { workstream_id, query: 'note', path: escape });
  command = true;
  await refused('read', { workstream_id, paths: [escape] });
  await refused('read', { workstream_id, paths: [`${escape}/*.txt`] });
  await refused('view_image', { workstream_id, path: `${escape}/pixel.png` });
  await refused('exec_command', { workstream_id, workdir: escape, cmd: 'cat note.txt' });
  await refused('apply_patch', { workstream_id, ...patch(`*** Add File: ${escape}/added.txt`, '+changed') });
  await refused('apply_patch', {
    workstream_id,
    ...patch(`*** Update File: ${at}/note.txt`, `*** Move to: ${escape}/moved.txt`, '@@', '-edited text', '+moved out')
  });
  await refused('workstream', { action: 'start', workstream: 'escape', path: escape });
  assert.equal(await readFile(path.join(real, 'note.txt'), 'utf8'), 'edited text\n');
  assert.deepEqual(await outsideState(), preserved);

  assert.match(await accepted('read', { workstream_id: elsewhere, paths: ['/unrelated/note.txt'] }), /unrelated text/);
  await accepted('apply_patch', {
    workstream_id: elsewhere,
    ...patch('*** Update File: /unrelated/note.txt', '@@', '-unrelated text', '+still usable')
  });
  assert.equal(await readFile(path.join(temp, 'unrelated/note.txt'), 'utf8'), 'still usable\n');
});

test('every spelling of a link gets one decision for each order of the approved folders', async () => {
  const links = path.join(temp, 'links');
  const targets = path.join(temp, 'targets');
  await mkdir(links);
  await mkdir(targets);
  await writeFile(path.join(targets, 'note.txt'), 'covered text\n');
  await symlink(targets, path.join(links, 'covered'), 'dir');
  await symlink(path.join(targets, 'note.txt'), path.join(links, 'covered.txt'), 'file');
  await symlink(outside, path.join(links, 'private'), 'dir');
  await symlink(path.join(outside, 'note.txt'), path.join(links, 'private.txt'), 'file');
  for (const folder of [links, targets]) await approveFolder(folder);
  const tools = await claimedTools('orders', '/links');
  const approved = getConfig().roots.filter((root) => root.path === links || root.path === targets);
  assert.deepEqual(approved.map((root) => root.path), [links, targets]);
  const covered = [
    path.join(links, 'covered', 'note.txt'), '/links/covered/note.txt',
    path.join(links, 'covered.txt'), '/links/covered.txt',
    path.join(targets, 'note.txt'), '/targets/note.txt'
  ];
  const uncovered = [
    path.join(links, 'private', 'note.txt'), '/links/private/note.txt',
    path.join(links, 'private.txt'), '/links/private.txt',
    path.join(outside, 'note.txt')
  ];
  const observed: string[] = [];
  const expected: string[] = [];
  for (const roots of [approved, [...approved].reverse()]) {
    const order = roots.map((root) => root.name).join(' then ');
    const invoke = tools(roots);
    for (const spelling of [...covered, ...uncovered]) {
      const result = await invoke('read', { paths: [spelling] });
      assert.ok(!text(result).includes(SECRET), text(result));
      const shown = `${order}: ${spelling.replace(temp, '')}`;
      observed.push(`${shown}: ${!result.isError && text(result).includes('covered text') ? 'read' : 'refused'}`);
      expected.push(`${shown}: ${covered.includes(spelling) ? 'read' : 'refused'}`);
    }
  }
  assert.deepEqual(observed, expected);
});

const turns = async (step: number): Promise<void> => {
  for (let turn = 0; turn < step; turn++) await immediate();
};

const changed: Array<{ tool: string; first: number; stride: number; args: object; pause?: (step: number) => Promise<void> }> = [
  { tool: 'read', first: 0, stride: 3, args: { paths: ['/busy/work/note.txt'] } },
  { tool: 'read', first: 0, stride: 4, args: { paths: ['/busy/work'] } },
  { tool: 'read', first: 80, stride: 5, args: { paths: ['/busy/work/**/*.txt'] } },
  { tool: 'find', first: 0, stride: 4, args: { query: 'only-outside', path: '/busy/work' } },
  { tool: 'find', first: 40, stride: 3, args: { query: 'secret', mode: 'content', path: '/busy/work' } },
  { tool: 'find', first: 0, stride: 3, args: { query: 'secret', mode: 'content', path: '/busy/work/note.txt' }, pause: (step) => delay(step / 4) },
  { tool: 'view_image', first: 30, stride: 3, args: { path: '/busy/work/pixel.png' } },
  { tool: 'apply_patch', first: 100, stride: 8, args: patch('*** Add File: /busy/work/added.txt', '+changed') },
  { tool: 'apply_patch', first: 100, stride: 8, args: patch('*** Add File: /busy/work/note.txt', '+changed') },
  { tool: 'apply_patch', first: 100, stride: 8, args: patch('*** Delete File: /busy/work/only-outside.txt') },
  { tool: 'exec_command', first: 90, stride: 6, args: { workdir: '/busy/work', cmd: 'cat note.txt', login: false } }
];

test('a registered workspace replaced by a link outside opens nothing', async () => {
  const registered = path.join(temp, 'registered');
  const work = path.join(registered, 'work');
  await mkdir(work, { recursive: true });
  await writeFile(path.join(work, 'note.txt'), 'registered text\n');
  await approveFolder(registered);
  command = true;
  const workstream_id = await claim('registered', '/registered/work');
  assert.match(await accepted('read', { workstream_id, paths: ['note.txt'] }), /registered text/);
  assert.match(await accepted('exec_command', { workstream_id, cmd: 'cat note.txt', login: false }), /registered text/);
  const preserved = await outsideState();
  renameSync(work, path.join(registered, 'earlier'));
  await symlink(outside, work, 'dir');
  await refused('read', { workstream_id, paths: ['note.txt'] });
  await refused('exec_command', { workstream_id, cmd: 'cat note.txt', login: false });
  await refused('apply_patch', { workstream_id, ...patch('*** Add File: added.txt', '+changed') });
  await refused('workstream', { action: 'start', workstream: 'replaced', path: '/registered/work' });
  assert.deepEqual(await outsideState(), preserved);
});

test('a target replaced during use gives no outside content and no outside change', async (t) => {
  const busy = path.join(temp, 'busy');
  const work = path.join(busy, 'work');
  const parked = path.join(busy, 'parked');
  await mkdir(busy);
  const far = path.join(temp, 'far');
  await mkdir(far);
  const secretPixel = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#abcdef' } }).png().toBuffer();
  await approveFolder(busy);
  await mkdir(path.join(busy, 'claim'));
  const tools = await claimedTools('busy', '/busy/claim');
  const invoke = tools(getConfig().roots);
  const insidePixel = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).png().toBuffer();
  const contents = { 'note.txt': `${SECRET}\n`, 'only-outside.txt': `${SECRET}\n`, 'pixel.png': secretPixel };

  for (const { tool, first, stride, args, pause = turns } of changed) {
    await t.test(`${tool} ${JSON.stringify(args)}`, async () => {
      for (let step = first; step < first + 40 * stride; step += stride) {
        await rm(work, { recursive: true, force: true });
        await rm(parked, { recursive: true, force: true });
        await rm(far, { recursive: true, force: true });
        await mkdir(work);
        await mkdir(far);
        await writeFile(path.join(work, 'note.txt'), 'inside text\n');
        await writeFile(path.join(work, 'pixel.png'), insidePixel);
        if (tool === 'apply_patch') await writeFile(path.join(work, 'only-outside.txt'), 'inside text\n');
        for (const [name, content] of Object.entries(contents)) await writeFile(path.join(far, name), content);
        await symlink(far, path.join(busy, 'replacement'), 'dir');
        const replaced = (async () => {
          await pause(step);
          renameSync(work, parked);
          renameSync(path.join(busy, 'replacement'), work);
        })();
        const result = await invoke(tool, args);
        await replaced;
        const shown = JSON.stringify(result);
        assert.ok(!shown.includes(SECRET), `step ${step}: ${shown}`);
        assert.ok(!/only-outside\.txt/.test(shown) || tool === 'apply_patch', `step ${step}: ${shown}`);
        assert.ok(!shown.includes(secretPixel.toString('base64')), `step ${step}: the outside image was returned`);
        assert.deepEqual((await readdir(far)).sort(), Object.keys(contents).sort(), `step ${step}`);
        for (const [name, content] of Object.entries(contents))
          assert.ok((await readFile(path.join(far, name))).equals(Buffer.from(content)), `step ${step}: ${name} changed`);
      }
    });
  }
});
