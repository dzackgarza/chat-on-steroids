import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDurableStore } from '../src/main/durable';
import { createSession, initSessionStore } from '../src/main/session/store';
import { restoreWorkstreams, setWorkstreamRecordingSession, startWorkstream } from '../src/main/workstreams';

test('restoring detached workstream recordings leaves their history unopened', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cos-recorder-restore-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  initDurableStore(directory);
  initSessionStore(directory);
  await restoreWorkstreams();
  const begun = await startWorkstream('restore-test', directory);
  assert.ok(begun.ok);
  const recording = await createSession({ conversationId: 'legacy-conversation' });
  assert.ok(await setWorkstreamRecordingSession('restore-test', recording.id));

  const child = `(async () => {
    const { initDurableStore } = require('./src/main/durable.ts');
    const { initSessionStore } = require('./src/main/session/store.ts');
    const { restoreWorkstreams } = require('./src/main/workstreams.ts');
    initDurableStore(process.argv[1]);
    initSessionStore(process.argv[1]);
    await restoreWorkstreams();
  })().catch(error => { console.error(error); process.exitCode = 1; });`;
  const args = ['--import', 'tsx', '-e', child, directory];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  const session = path.join(directory, 'sessions', recording.id);
  const metadata = JSON.parse(await readFile(path.join(session, 'meta.json'), 'utf8'));
  assert.equal(metadata.conversationId, null);
  assert.deepEqual(metadata.chatIds, ['legacy-conversation']);

  const trace = path.join(directory, 'open.trace');
  const second = spawnSync('strace', ['-f', '-qq', '-e', 'trace=openat', '-P',
    path.join(session, 'events.jsonl'), '-P', path.join(session, 'messages.json'),
    '-o', trace, process.execPath, ...args], { encoding: 'utf8' });
  assert.equal(second.status, 0, second.error?.message ?? second.stderr);
  assert.doesNotMatch(await readFile(trace, 'utf8'), /openat\(/,
    'A subsequent restore opened history to detach a recording whose current conversation was already null');
});
