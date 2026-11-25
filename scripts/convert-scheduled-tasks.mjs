#!/usr/bin/env node
/**
 * One-time conversion of the state of the old recurring-task feature to scheduled work
 * (specs/001-scheduled-work/plan.md, "Conversion of present tasks").
 *
 * Run it while the app is stopped:
 *   node scripts/convert-scheduled-tasks.mjs <state directory>
 *
 * It converts each old task to a new-chat task with the power "Extra High", removes old queued
 * commands, and removes the workstream rows of old runs that ended. It renames the old task
 * file; the app does not read that file.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const stateDir = process.argv[2];
if (!stateDir || !existsSync(stateDir)) {
  console.error('Give the state directory of the app, for example ~/.config/chat-on-steroids/state');
  process.exit(2);
}
const file = (name) => path.join(stateDir, name);
const read = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
const write = (name, value) => {
  writeFileSync(`${file(name)}.incoming`, JSON.stringify(value));
  renameSync(`${file(name)}.incoming`, file(name));
};

if (!existsSync(file('recurring-tasks.json'))) {
  console.log('No old task file exists. Nothing to convert.');
  process.exit(0);
}
const old = read('recurring-tasks.json');
const next = existsSync(file('scheduled-tasks.json')) ? read('scheduled-tasks.json') : { version: 1, tasks: [] };
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const utc = (name) => name === 'UTC' || name === 'Etc/UTC';
const now = Date.now();
const refused = [];
let converted = 0;
for (const task of old.tasks) {
  if (next.tasks.some((entry) => entry.id === task.id)) continue;
  const [, hour, day, month, weekday] = task.expression.trim().split(/\s+/);
  const clockFree = [hour, day, month, weekday].every((field) => field === '*');
  const sameClock = task.timezone === zone || (utc(task.timezone) && utc(zone));
  if (!clockFree && !sameClock) {
    refused.push(`${task.id} "${task.title}": the schedule ${task.expression} is in ${task.timezone}; this computer uses ${zone}. Write the schedule in ${zone} and add the task by hand.`);
    continue;
  }
  next.tasks.push({
    id: task.id,
    revision: `rv_${randomBytes(8).toString('base64url')}`,
    title: task.title,
    prompt: task.prompt,
    schedule: task.expression,
    target: 'new_chat',
    conversation: null,
    continuationPrompt: null,
    power: 'Extra High',
    model: null,
    workspace: task.workspace,
    enabled: task.enabled,
    createdAt: task.createdAt,
    updatedAt: now,
  });
  converted++;
}
write('scheduled-tasks.json', next);
renameSync(file('recurring-tasks.json'), file(`recurring-tasks.converted-${new Date(now).toISOString().slice(0, 10)}.json`));

let droppedCommands = 0;
if (existsSync(file('bridge-commands.json'))) {
  const queue = read('bridge-commands.json');
  const kept = (queue.commands ?? []).filter((command) => !command.spec?.recurring);
  droppedCommands = (queue.commands ?? []).length - kept.length;
  if (droppedCommands > 0) write('bridge-commands.json', { ...queue, commands: kept });
}

let endedRows = 0;
let liveRows = 0;
if (existsSync(file('workstreams.json'))) {
  const streams = read('workstreams.json');
  const oldRun = (row) => row.scope === 'recurring_run' && !row.id.startsWith('run-');
  const rows = streams.rows.filter((row) => !(oldRun(row) && ['paused', 'blocked'].includes(row.phase)));
  endedRows = streams.rows.length - rows.length;
  liveRows = rows.filter(oldRun).length;
  if (endedRows > 0) write('workstreams.json', { ...streams, rows });
}

console.log(JSON.stringify({ converted, refused: refused.length, droppedCommands, endedRows, oldRunRowsStillLive: liveRows }));
for (const line of refused) console.error(line);
process.exit(refused.length > 0 ? 1 : 0);
