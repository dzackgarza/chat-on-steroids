import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initDurableStore } from '../src/main/durable';
import {
  completeWorkstreamClaim,
  continueWorkstream,
  pauseWorkstream,
  restoreWorkstreams,
  retireWorkstream,
  startWorkstream,
} from '../src/main/workstreams';
import { workstreamRefusal } from '../src/main/mcp/workstream-refusal';

void (async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'workstream-retire-'));
  try {
    initDurableStore(temp);
    await restoreWorkstreams();
    const workspace = path.join(temp, 'auditor');
    await mkdir(workspace);
    const started = await startWorkstream('auditor', workspace, 1000);
    assert.equal(started.ok, true);
    assert.equal(await pauseWorkstream('auditor'), true);
    assert.equal(await retireWorkstream('auditor'), true);

    const reclaim = await continueWorkstream('auditor', 2000);
    assert.deepEqual(reclaim, { ok: false, code: 'WORKSTREAM_RETIRED', id: 'auditor', workspace });
    if (reclaim.ok) throw new Error('unreachable');
    assert.equal(
      workstreamRefusal(reclaim),
      `Workstream "auditor" was retired and no longer exists. Re-register it with action="start", workstream="auditor", path="${workspace}", then continue your assignment.`,
    );

    await restoreWorkstreams();
    assert.deepEqual(await continueWorkstream('auditor', 2100),
      { ok: false, code: 'WORKSTREAM_RETIRED', id: 'auditor', workspace });

    assert.equal((await startWorkstream('auditor', workspace, 3000)).ok, true);
    assert.equal(await pauseWorkstream('auditor'), true);
    assert.equal((await continueWorkstream('never-registered', 3100)).ok, false);
    assert.deepEqual(await continueWorkstream('never-registered', 3100),
      { ok: false, code: 'WORKSTREAM_NOT_FOUND' });

    const recurringWorkspace = path.join(temp, 'recurring');
    await mkdir(recurringWorkspace);
    const recurring = await startWorkstream('recurring', recurringWorkspace, 4000);
    if (!recurring.ok) throw new Error('recurring start refused');
    assert.equal(await completeWorkstreamClaim('recurring', recurring.workstreamId, 'first episode', 4100), 'done');
    assert.equal(await pauseWorkstream('recurring'), true);
    assert.equal(await retireWorkstream('recurring'), false);
    assert.equal((await continueWorkstream('recurring', 4200)).ok, true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
