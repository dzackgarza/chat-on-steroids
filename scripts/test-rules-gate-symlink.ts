import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { flushDurable, initDurableStore } from '../src/main/durable';
import { initSessionStore } from '../src/main/session/store';
import { emptyEvidence, type CallContext } from '../src/main/mcp/call-context';
import { createRegistrar, type ToolResult } from '../src/main/mcp/kernel';
import { registerCoreTools } from '../src/main/mcp/tools-core';
import { restoreRuns } from '../src/main/scheduled/runs';
import { bindWorkstreamConversation, restoreWorkstreams, startWorkstream } from '../src/main/workstreams';
import { CAPABILITIES, type Capabilities } from '../src/shared/types';

void (async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'rules-gate-symlink-'));
  try {
    initDurableStore(temp);
    initSessionStore(temp);
    await restoreWorkstreams();
    await restoreRuns();
    const caps = Object.fromEntries(CAPABILITIES.map(name => [name, true])) as Capabilities;
    const reg = createRegistrar(null, { roots: [{ name: 'workspace', path: temp }], caps, readOnly: false }, 'core');
    registerCoreTools(reg);
    const text = (result: ToolResult) => result.content.map(part => 'text' in part ? part.text : '').join('\n');
    const rules = 'rule one\nrule two\nrule three\n';
    await writeFile(path.join(temp, 'AGENTS.global.md'), rules);
    for (const name of ['linked', 'regular', 'unrelated']) {
      const workspace = path.join(temp, name);
      await mkdir(workspace);
      if (name === 'linked') await symlink('../AGENTS.global.md', path.join(workspace, 'AGENTS.md'), 'file');
      else await writeFile(path.join(workspace, 'AGENTS.md'), rules);
      const git = (...args: string[]) => execFileSync('git', ['-C', workspace, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args]);
      git('init', '-q');
      git('add', 'AGENTS.md');
      git('commit', '-q', '-m', 'rules');
    }
    for (const name of ['linked', 'regular']) {
      const workspace = `/workspace/${name}`;
      const conversation = `conversation-${name}`;
      const started = await startWorkstream(name, workspace, Date.now());
      assert.ok(started.ok, JSON.stringify(started));
      await bindWorkstreamConversation(started.workstreamId, conversation);
      const call: CallContext = {
        startedAt: Date.now(), tool: 'exec', workstreamId: name, workstreamClaimId: started.workstreamId,
        workstreamSessionId: null, transportKey: null, agent: null,
        caller: { transportKey: null, requestId: null, conversationId: conversation },
        outcome: null, evidence: emptyEvidence(), cancellation: new AbortController(),
      };
      const act = async () => text(await reg.invokeNested('exec_command', { cmd: 'printf acted' }, call));
      const read = async (file: string, first: number, last: number) => text(await reg.invokeNested('read', { paths: [file], start_line: first, end_line: last }, call));
      assert.match(await act(), /^RULES_UNREAD/);
      assert.match(await read('/workspace/unrelated/AGENTS.md', 1, 3), /lines 1-3 of 3/);
      assert.match(await act(), /^RULES_UNREAD/);
      assert.match(await read(`${workspace}/AGENTS.md`, 1, 1), /lines 1-1 of 3/);
      const partial = await act();
      assert.match(partial, /^RULES_UNREAD/);
      assert.match(await read(name === 'linked' ? '/workspace/AGENTS.global.md' : `${workspace}/AGENTS.md`, 2, 3), /lines 2-3 of 3/);
      const complete = await act();
      assert.match(complete, /acted/, `${name}: complete rules read must permit execution; observed ${complete}`);
      assert.match(partial, /Still unread: lines 2-3/);
    }
    console.log('PASS: linked and regular rules permit execution only after complete reads of the required file');
  } finally {
    await flushDurable();
    await rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
