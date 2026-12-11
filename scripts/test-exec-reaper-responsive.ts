import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { UnifiedExecProcessManager } from '../src/main/codex/unified-exec';
import { startupExecOrphanSweep } from '../src/main/exec-reaper';

if (process.argv.includes('--sweep')) {
  const order: string[] = [];
  const heartbeat = delay(100).then(() => order.push('heartbeat'));
  const manager = new UnifiedExecProcessManager(60_000);
  startupExecOrphanSweep(manager, { ownerAlive: () => true }).then(async () => {
    order.push('sweep');
    await heartbeat;
    process.stdout.write(JSON.stringify(order));
  });
} else {
  test('startup handles a heartbeat while a process marker read is blocked', { skip: process.platform !== 'linux' }, () => {
    const result = spawnSync('strace', [
      '-f', '-qq', '-P', '/proc/1/environ', '-e', 'trace=openat', '-e', 'inject=openat:delay_exit=2s',
      process.execPath, '--import', 'tsx', process.argv[1]!, '--sweep',
    ], { encoding: 'utf8', timeout: 45_000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /\/proc\/1\/environ.*DELAYED/);
    assert.deepEqual(JSON.parse(result.stdout), ['heartbeat', 'sweep']);
  });
}
