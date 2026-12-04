import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initConfigPath } from '../src/main/config';
import { initDurableStore } from '../src/main/durable';
import { initSessionStore } from '../src/main/session/store';
import { conversationTurnState, recordChatObservations } from '../src/main/session/recorder';
import { restoreWorkstreams } from '../src/main/workstreams';

test('conversation status preserves the latest page fault and turn outcome as facts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'conversation-status-'));
  const conversationId = '00000000-0000-4000-8000-000000000001';
  try {
    initConfigPath(root);
    initDurableStore(root);
    initSessionStore(root);
    await restoreWorkstreams();
    await recordChatObservations(conversationId, [
      { kind: 'turn_start', time: 1_000, turnId: 'turn-one' },
      {
        kind: 'turn_end',
        time: 2_000,
        turnId: 'turn-one',
        outcome: 'stalled',
        detail: 'no visible output and no progress for five minutes',
      },
      { kind: 'chat_error', time: 3_000, text: 'The observation transport failed' },
    ], "extension");
    const state = conversationTurnState(conversationId);
    assert.deepEqual(state['lastTurnEnd'], {
      at: 2_000,
      turnId: 'turn-one',
      outcome: 'stalled',
      detail: 'no visible output and no progress for five minutes',
    });
    assert.deepEqual(state['lastChatError'], {
      at: 3_000,
      text: 'The observation transport failed',
    });
    const longFault = 'observation-transport-overflow'.repeat(150);
    await recordChatObservations(conversationId, [
      { kind: 'chat_error', time: 4_000, text: longFault },
    ], "extension");
    const bounded = conversationTurnState(conversationId)['lastChatError'];
    assert.deepEqual(bounded, { at: 4_000, text: longFault.slice(0, 2_000) });
    assert.equal(bounded?.text.length, 2_000);
  } finally {
    await rm(root, { recursive: true });
  }
});
