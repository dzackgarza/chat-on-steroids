import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('headless startup keeps the configured connector credential out of service output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'headless-startup-privacy-'));
  const token = randomUUID();
  const daemon = spawn(process.execPath, ['--import', 'tsx', 'src/main/headless.ts'], {
    env: { ...process.env, COS_DATA_DIR: root, COS_ROOT: root, COS_TOKEN: token,
      COS_PORT: '0', COS_EXTERNAL_URL: 'https://connector.example.invalid', CLF_DEBUG: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(daemon, 'close');
  let output = '';
  for (const stream of [daemon.stdout, daemon.stderr]) {
    stream.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  }
  try {
    const lines = createInterface({ input: daemon.stdout });
    let port: string | undefined;
    for await (const line of lines) {
      port = /^Local MCP endpoint listening on port (\d+)$/.exec(line)?.[1];
      if (port) break;
    }
    assert.ok(port, 'headless daemon must publish its local listening port');
    const response = await fetch(`http://127.0.0.1:${port}/mcp/core/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /"name":"read"/);
  } finally {
    daemon.kill('SIGTERM');
    await closed;
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(output.includes(token), false, 'service output disclosed the connector credential');
});
