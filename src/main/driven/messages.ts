import { promises as fs } from "node:fs";
import path from "node:path";
import { getConfig } from "../config.js";
import { SandboxError, resolvePath } from "../sandbox.js";
import type { Task } from "../scheduled/tasks.js";
import { workstreamExecutionReference } from "../workstreams.js";
import { execFile } from "node:child_process";

export const DEFAULT_CONTINUATION =
  "Continue the work of your brief from the current state of the workspace. Use the connector for each step. " +
  'When the whole brief is done, give the actual result and state that the assignment is complete in the final answer.';

const STATE_FILE_CHARS = 12_000;

export function claimInstruction(workstream: string): string {
  return `Before using any other Core/Desktop connector tool, call the Core workstream tool with action="continue" ` +
    `and workstream="${workstreamExecutionReference(workstream)}". then use that returned workstream_id ` +
    `for all ordinary connector calls.`;
}

function drivenOf(task: Task): NonNullable<Task["driven"]> {
  if (task.driven === null) throw new Error(`Task ${task.id} is not a driven task.`);
  return task.driven;
}

export function openingText(task: Task): string {
  return `${claimInstruction(task.workstream!)}\n\n${task.prompt}`;
}

export function adoptionText(task: Task): string {
  return "From now on the app drives the work of this conversation: after each turn that ends, it sends the next message, " +
    "and it moves the work to a new conversation when this one is too long. No timer or scheduled message is needed for that. " +
    `The work is:\n\n${task.prompt}`;
}

export function continuationText(task: Task, fact: string | null): string {
  const continuation = drivenOf(task).continuation ?? DEFAULT_CONTINUATION;
  return fact === null ? continuation : `${fact}\n\n${continuation}`;
}

export function resetText(task: Task): string {
  return `The driver stopped the work on its reset interval and starts it again from the brief.\n\n${task.prompt}`;
}

const STATE_COMMAND_MS = 150_000;
const STATE_COMMAND_CHARS = 12_000;

export async function stateCommandText(task: Task): Promise<string | null> {
  const command = task.driven?.stateCommand ?? null;
  if (command === null || task.workspace === null) return null;
  const resolved = await resolvePath(getConfig().roots, task.workspace);
  const run = await new Promise<{ code: number | null; output: string; timedOut: boolean }>((resolve) => {
    execFile("bash", ["-lc", command], { cwd: resolved.real, timeout: STATE_COMMAND_MS, maxBuffer: 4_000_000 },
      (error, stdout, stderr) => resolve({
        code: error ? (typeof error.code === "number" ? error.code : null) : 0,
        output: `${stdout}${stderr}`,
        timedOut: Boolean(error && error.killed),
      }));
  });
  const output = run.output.length > STATE_COMMAND_CHARS ? `${run.output.slice(0, STATE_COMMAND_CHARS)}\n[cut at ${STATE_COMMAND_CHARS} characters]` : run.output;
  const status = run.timedOut ? `it did not end within ${STATE_COMMAND_MS / 1000} s` : run.code === 0 ? "exit 0" : `exit ${run.code ?? "unknown"}`;
  return `The state of the work now, from \`${command}\` in ${task.workspace} (${status}):\n\n${output.trimEnd()}`;
}

type StateFile = { path: string; text: string } | { path: string; missing: string };

async function readStateFile(workspace: string, name: string): Promise<StateFile> {
  try {
    const resolved = await resolvePath(getConfig().roots, path.posix.join(workspace, name));
    const stat = await fs.stat(resolved.real);
    let real = resolved.real;
    let shown = resolved.virtual;
    if (stat.isDirectory()) {
      const entries = await fs.readdir(real, { withFileTypes: true });
      const files = await Promise.all(entries.filter((entry) => entry.isFile())
        .map(async (entry) => ({ name: entry.name, at: (await fs.stat(path.join(real, entry.name))).mtimeMs })));
      const newest = files.sort((a, b) => b.at - a.at)[0];
      if (!newest) return { path: shown, missing: "the directory has no file" };
      real = path.join(real, newest.name);
      shown = path.posix.join(shown, newest.name);
    }
    const text = await fs.readFile(real, "utf8");
    return { path: shown, text: text.length > STATE_FILE_CHARS ? `${text.slice(0, STATE_FILE_CHARS)}\n[cut at ${STATE_FILE_CHARS} characters]` : text };
  } catch (error) {
    if (error instanceof SandboxError) return { path: name, missing: error.message };
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { path: name, missing: "it does not exist" };
    throw error;
  }
}

export async function carryOverText(task: Task): Promise<string> {
  const driven = drivenOf(task);
  const parts = [
    "This conversation continues work whose earlier conversation reached ChatGPT's maximum length and takes no more messages.",
    claimInstruction(task.workstream!),
    task.prompt,
  ];
  if (task.workspace !== null) {
    for (const name of driven.stateFiles) {
      const file = await readStateFile(task.workspace, name);
      parts.push("text" in file
        ? `The current state of the work, from ${file.path}:\n\n${file.text}`
        : `The state file ${file.path} could not be read: ${file.missing}.`);
    }
  }
  const state = await stateCommandText(task);
  if (state !== null) parts.push(state);
  return parts.join("\n\n");
}
