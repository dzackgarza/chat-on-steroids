#!/usr/bin/env node
import { bridge } from './scheduled-work.mjs';

const time = (at) => (at ? new Date(at).toISOString().replace(/\.\d+Z$/, 'Z') : '-');
const [command, ...args] = process.argv.slice(2);
const api = await bridge();
if (command === 'report') {
  console.log((await api(`/driven-tasks/report?drives=${Number(args[0] ?? 5)}`)).body.text);
} else if (command === 'drives') {
  const listed = (await api(`/driven-tasks?drives=${Number(args[1] ?? 20)}`)).body.tasks.find((entry) => entry.task.id === args[0]);
  if (!listed) {
    console.log(`No driven task has the id ${args[0]}. Run: just driven`);
    process.exit(1);
  }
  for (const run of listed.drives)
    console.log(`${time(run.createdAt)}  ${run.id}  ${run.drive?.kind ?? 'message'}${run.drive?.state ? ` (${run.drive.state})` : ''}  ${run.status}` +
      `${run.reason ? ` (${run.reason})` : ''}  ${run.callCount} calls  sent ${time(run.sentAt)}  ${run.conversation ?? '-'}`);
} else {
  console.log('Use: driven-tasks.mjs report [drives] | drives <task id> [count]');
  process.exit(2);
}
