import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultConfig } from '../src/main/config';
import { initDurableStore } from '../src/main/durable';
import { enableConsoleFailureEcho } from '../src/main/logger';
import { startMcpServer } from '../src/main/mcp/server';
import { initSessionStore } from '../src/main/session/store';

async function exercise() {
  const root = await mkdtemp(path.join(tmpdir(), 'headless-history-'));
  initDurableStore(root);
  initSessionStore(root);
  enableConsoleFailureEcho();
  const endpoint = await startMcpServer(() => ({
    roots: [{ name: 'workspace', path: root }],
    caps: defaultConfig().capabilities,
    readOnly: false,
  }));
  try {
    const response = await fetch(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'x-request-id': 'history-regression', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'read', arguments: { paths: ['/workspace/private-file'], workstream_id: 'private-invalid-claim' } } }),
    });
    assert.match(await response.text(), /WORKSTREAM_CLAIM_MALFORMED/);
  } finally {
    await endpoint.stop();
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv.includes('--exercise')) {
  void exercise().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const child = spawnSync(process.execPath, ['--import', 'tsx', process.argv[1]!, '--exercise'], {
    encoding: 'utf8', env: { ...process.env, COS_PORT: '0', CLF_DEBUG: '0' },
  });
  assert.equal(child.status, 0, child.stderr);
  const records = child.stderr.split('\n').filter(line => line.includes('history-regression'));
  assert.ok(records.some(line => line.includes('tool=read') && line.includes('WORKSTREAM_CLAIM_MALFORMED')),
    'Headless stderr must identify the failed request, tool, and admission refusal');
  assert.doesNotMatch(child.stderr, /private-invalid-claim|private-file/);
}
