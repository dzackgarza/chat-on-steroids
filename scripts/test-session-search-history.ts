import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultConfig } from '../src/main/config';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { emptyEvidence } from '../src/main/mcp/call-context';
import { createRegistrar } from '../src/main/mcp/kernel';
import { registerSessionTool } from '../src/main/mcp/session-tool';
import { restoreRuns } from '../src/main/scheduled/runs';
import { flushRecorder } from '../src/main/session/recorder';
import { createSession, endSession, flushSessions, initSessionStore, sessionsRoot } from '../src/main/session/store';
import { restoreWorkstreams, startWorkstream } from '../src/main/workstreams';

test('session search finds the newest recording beyond the first 5000 directories', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'session-search-history-'));
  t.after(async () => {
    await flushRecorder();
    await flushSessions();
    await flushDurable();
    await rm(root, { recursive: true, force: true });
  });
  initDurableStore(root);
  initSessionStore(root);
  await restoreWorkstreams();
  await restoreRuns();
  const started = await startWorkstream('discovery', '/workspace', Date.now());
  assert.ok(started.ok);
  const template = await createSession({ title: 'Archive' });
  await endSession(template.id);
  const sessions = sessionsRoot();
  const ids = Array.from({ length: 5001 }, (_, i) => `recording-${i}`);
  for (let offset = 0; offset < ids.length; offset += 50) {
    await Promise.all(ids.slice(offset, offset + 50).map(async (id) => {
      await mkdir(path.join(sessions, id));
      await writeFile(path.join(sessions, id, 'meta.json'), JSON.stringify({
        ...template, id, updatedAt: 1, __historySeq: 0,
      }));
    }));
  }
  const newest = (await readdir(sessions)).slice(5000).find((id) => ids.includes(id));
  assert.ok(newest);
  await writeFile(path.join(sessions, newest, 'meta.json'), JSON.stringify({
    ...template, id: newest, updatedAt: Date.now() + 1, title: 'Expedition journal', __historySeq: 0,
  }));
  initSessionStore(root);
  const reg = createRegistrar(null, {
    roots: [{ name: 'workspace', path: root }], caps: defaultConfig().capabilities, readOnly: false, sessionTools: true,
  }, 'core');
  registerSessionTool(reg);
  const result = await reg.invokeNested('session', { action: 'search', query: 'Expedition journal' }, {
    startedAt: Date.now(), tool: 'exec', workstreamId: 'discovery', workstreamClaimId: started.workstreamId,
    workstreamSessionId: null, transportKey: null, agent: null,
    caller: { transportKey: null, requestId: null, conversationId: null },
    outcome: null, evidence: emptyEvidence(), cancellation: new AbortController(),
  });
  const text = result.content.map((part) => 'text' in part ? part.text : '').join('\n');
  assert.match(text, new RegExp(newest));
  assert.match(text, /matches: title 1/);
});
