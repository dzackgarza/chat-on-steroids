#!/usr/bin/env node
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

const CRON_FIELDS = ['mode', 'cronJobs', 'cronTransfer', 'cronTransferReference', 'cronTerminalHandledAt', 'cronSuccessorClaimedAt'];
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const now = Date.now();

function offsetMinutes(name, at) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(at));
  const value = (type) => Number(parts.find((part) => part.type === type).value);
  const local = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
  return Math.round((local - Math.floor(at / 1000) * 1000) / 60_000);
}

function sameInstants(expression, named) {
  const months = Array.from({ length: 12 }, (_, month) => Date.UTC(new Date(now).getUTCFullYear(), month, 15, 12));
  const differences = months.map((at) => offsetMinutes(named, at) - offsetMinutes(zone, at));
  if (differences.every((difference) => difference === 0)) return true;
  const [, hour, day, month, weekday] = expression.trim().split(/\s+/);
  const minuteOnly = [hour, day, month, weekday].every((field) => field === '*');
  return minuteOnly && differences.every((difference) => difference % 60 === 0);
}

const tasks = existsSync(file('scheduled-tasks.json')) ? read('scheduled-tasks.json') : { version: 1, tasks: [] };
const refused = [];
const newTask = (fields) => ({
  id: `rt_${randomBytes(9).toString('base64url')}`,
  revision: `rv_${randomBytes(8).toString('base64url')}`,
  schedule: null,
  onceAt: null,
  conversation: null,
  continuationPrompt: null,
  workstream: null,
  handOverRun: null,
  power: 'Extra High',
  model: null,
  enabled: true,
  createdAt: now,
  updatedAt: now,
  ...fields,
});

let convertedTasks = 0;
if (existsSync(file('recurring-tasks.json'))) {
  for (const task of read('recurring-tasks.json').tasks) {
    if (tasks.tasks.some((entry) => entry.id === task.id)) continue;
    if (!sameInstants(task.expression, task.timezone)) {
      refused.push(`Recurring task ${task.id} "${task.title}": the schedule ${task.expression} is in ${task.timezone}, and this computer uses ${zone}. Write the schedule in ${zone} and add the task by hand.`);
      continue;
    }
    tasks.tasks.push(newTask({
      id: task.id, title: task.title, prompt: task.prompt, schedule: task.expression, target: 'new_chat',
      workspace: task.workspace, enabled: task.enabled, createdAt: task.createdAt,
    }));
    convertedTasks++;
  }
  renameSync(file('recurring-tasks.json'), file(`recurring-tasks.converted-${new Date(now).toISOString().slice(0, 10)}.json`));
}

let convertedCronJobs = 0;
let endedCronJobs = 0;
let endedRows = 0;
let liveOldRunRows = 0;
let rowsWithCronFields = 0;
if (existsSync(file('workstreams.json'))) {
  const streams = read('workstreams.json');
  const notConverted = [];
  for (const row of streams.rows) {
    for (const job of row.cronJobs ?? []) {
      const oneTime = job.expression === null;
      if (oneTime && job.nextAt <= now) { endedCronJobs++; continue; }
      const same = (entry) => entry.target === 'same_chat' && entry.workstream === row.id && entry.prompt === job.message &&
        entry.schedule === job.expression && (oneTime ? entry.onceAt === job.nextAt : true);
      if (tasks.tasks.some(same)) continue;
      const what = `Cron job ${job.id} of the workstream ${row.id}`;
      const again = 'It is in the file of jobs that were not converted. To add it again, the model in that conversation calls the cron tool with action=set.';
      if (!row.conversationId) {
        refused.push(`${what}: the workstream has no conversation, so no chat can get the message. ${again}`);
        notConverted.push({ workstream: row.id, job });
        continue;
      }
      if (!oneTime && !sameInstants(job.expression, job.timezone)) {
        refused.push(`${what}: the schedule ${job.expression} is in ${job.timezone}, and this computer uses ${zone}. ${again} Write the schedule in ${zone}.`);
        notConverted.push({ workstream: row.id, job });
        continue;
      }
      tasks.tasks.push(newTask({
        title: `Scheduled message to ${row.id}`.slice(0, 160),
        prompt: job.message,
        schedule: job.expression,
        onceAt: oneTime ? job.nextAt : null,
        target: 'same_chat',
        conversation: row.conversationId,
        workstream: row.id,
        workspace: row.workspace ?? null,
      }));
      convertedCronJobs++;
    }
  }
  if (notConverted.length > 0)
    write(`cron-jobs-not-converted-${new Date(now).toISOString().slice(0, 10)}.json`, { jobs: notConverted });
  const oldRun = (row) => row.scope === 'recurring_run' && !row.id.startsWith('run-');
  const rows = streams.rows
    .filter((row) => !(oldRun(row) && ['paused', 'blocked'].includes(row.phase)))
    .map((row) => {
      if (!CRON_FIELDS.some((field) => field in row)) return row;
      rowsWithCronFields++;
      return Object.fromEntries(Object.entries(row).filter(([field]) => !CRON_FIELDS.includes(field)));
    });
  endedRows = streams.rows.length - rows.length;
  liveOldRunRows = rows.filter(oldRun).length;
  write('scheduled-tasks.json', tasks);
  if (endedRows > 0 || rowsWithCronFields > 0) write('workstreams.json', { ...streams, rows });
} else {
  write('scheduled-tasks.json', tasks);
}

let droppedCommands = 0;
if (existsSync(file('bridge-commands.json'))) {
  const queue = read('bridge-commands.json');
  const kept = (queue.commands ?? []).filter((command) => !command.spec?.recurring && !command.spec?.cron);
  droppedCommands = (queue.commands ?? []).length - kept.length;
  if (droppedCommands > 0) write('bridge-commands.json', { ...queue, commands: kept });
}

console.log(JSON.stringify({
  convertedTasks, convertedCronJobs, endedCronJobs, rowsWithCronFields, endedRows, liveOldRunRows, droppedCommands,
  refused: refused.length,
}));
for (const line of refused) console.error(line);
process.exit(refused.length > 0 ? 1 : 0);
