#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const stateDir = process.env.COS_STATE_DIR ?? path.join(os.homedir(), '.config', 'chat-on-steroids', 'state');

export async function bridge() {
  const token = (await readFile(path.join(stateDir, 'local-token'), 'utf8')).trim();
  for (const port of [8765, 8766, 8767, 8768, 8769]) {
    const base = `http://127.0.0.1:${port}`;
    const hello = await fetch(`${base}/hello`, { signal: AbortSignal.timeout(3000) }).then(
      (response) => response.ok ? response.json() : null, () => null);
    if (hello?.app !== 'chat-on-steroids') continue;
    const allowed = await fetch(`${base}/recurring-tasks`, {
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
    });
    if (allowed.status === 401 || allowed.status === 403) continue;
    return async (route, body) => {
      const response = await fetch(base + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(300_000),
      });
      return { status: response.status, body: await response.json() };
    };
  }
  throw new Error('The app does not answer on ports 8765 to 8769. Start it and try again.');
}

const time = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const api = await bridge();
  if (command === 'tasks') {
    const status = (await api('/recurring-tasks')).body;
    const timer = status.timer;
    console.log(`timer: ${timer.installed ? 'installed' : `NOT installed${timer.error ? ` (${timer.error})` : ''}`}` +
      `   last signal: ${timer.lastSignalAt ? time(timer.lastSignalAt) : 'none'}${timer.stopped ? '   THE SYSTEM TIMER STOPPED' : ''}\n`);
    console.log((await api(`/recurring-tasks/report?runs=${Number(args[0] ?? 5)}`)).body.text);
    return 0;
  }
  if (command === 'runs') {
    const answer = await api(`/recurring-tasks/runs?task=${encodeURIComponent(args[0] ?? '')}&limit=${Number(args[1] ?? 20)}`);
    for (const run of answer.body.runs)
      console.log(`${time(run.scheduledAt)}  ${run.id}  ${run.status}${run.reason ? ` (${run.reason})` : ''}  ${run.callCount} calls  ${run.turnResult ?? '-'}  ${run.conversation ?? '-'}`);
    return 0;
  }
  if (command === 'run') {
    const answer = await api('/recurring-tasks/run', { id: args[0] });
    console.log(answer.status === 200 ? `Run ${answer.body.run.id} started.` : `No run started: ${answer.body.error}`);
    return answer.status === 200 ? 0 : 1;
  }
  if (command === 'stop') {
    const answer = await api('/recurring-tasks/stop', { run: args[0] });
    console.log(answer.status === 200
      ? `Run ${answer.body.run.id} is ${answer.body.run.status} (${answer.body.run.turnResult}${answer.body.run.turnResultCode ? `: ${answer.body.run.turnResultCode}` : ''}).`
      : `Nothing changed: ${answer.body.error}`);
    return answer.status === 200 ? 0 : 1;
  }
  if (command === 'probe') {
    const answer = await api('/recurring-tasks/probe', { id: args[0] });
    if (answer.status !== 200) {
      console.log(`No probe ran: ${answer.body.error}`);
      return 1;
    }
    const { outcome, stages } = answer.body;
    for (const stage of stages) console.log(`${(stage.ms / 1000).toFixed(1).padStart(6)} s  ${stage.name}  ${JSON.stringify(stage.facts)}`);
    const { page, ...facts } = outcome.facts ?? {};
    console.log(outcome.kind === 'ready'
      ? `Ready: the page reached the power setting ${JSON.stringify(facts)}. No text was typed and no message was sent.`
      : `Not ready: ${outcome.kind}${outcome.reason ? ` (${outcome.reason})` : ''} ${JSON.stringify(facts).slice(0, 600)}. No message was sent.`);
    return outcome.kind === 'ready' ? 0 : 1;
  }
  if (command === 'audit') {
    const hours = Number(args.find((arg) => !arg.startsWith('--')) ?? 24);
    const answer = await api(`/recurring-tasks/audit?hours=${hours}`);
    const { rows, differences, notRead } = answer.body;
    for (const row of rows.filter((entry) => entry.agrees !== true))
      console.log(`${time(row.scheduledAt)}  ${row.run}  record: ${row.status}  ChatGPT: ${row.chatgpt}  ${row.agrees === false ? 'DIFFERENCE' : 'not compared'}  ${row.detail}`);
    console.log(`${rows.length} runs in ${hours} hours: ${rows.filter((row) => row.agrees === true).length} agree, ${differences} differ, ${notRead} not read.`);
    if (args.includes('--states')) {
      const runs = (await api(`/recurring-tasks/runs?limit=500`)).body.runs.filter((run) => run.scheduledAt >= Date.now() - hours * 3_600_000);
      const counts = new Map();
      for (const run of runs) {
        const key = run.reason ? `${run.status}: ${run.reason}` : run.status;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log('\nStates of the runs in the period:');
      for (const [key, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(4)}  ${key}`);
    }
    return differences > 0 ? 1 : 0;
  }
  console.error('Use: tasks [runs] | runs <task id> [limit] | run <task id> | stop <run id> | probe <task id> | audit [hours] [--states]');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(await main());
