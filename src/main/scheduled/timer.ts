/**
 * The one timer source of scheduled work: an entry in the user's system crontab that calls
 * the app each minute. The entry lives in a marked block; each other line of the crontab
 * stays as it is.
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { durableRoot } from "../durable.js";

const BEGIN = "# BEGIN Chat On Steroids recurring tasks";
const END = "# END Chat On Steroids recurring tasks";

export type TimerState =
  | { installed: true; error: null }
  | { installed: false; error: string | null };

let state: TimerState = { installed: false, error: null };

export function timerState(): TimerState {
  return state;
}

export function timerLog(): string {
  return path.join(os.homedir(), ".local", "state", "chat-on-steroids", "recurring-tasks.log");
}

/** Replaces the marked block and keeps each line outside it. `command` null removes the block. */
export function mergeCrontab(existing: string, command: string | null): string {
  const lines = existing.split("\n");
  const begins = lines.flatMap((line, index) => line === BEGIN ? [index] : []);
  const ends = lines.flatMap((line, index) => line === END ? [index] : []);
  if (begins.length > 1 || ends.length > 1 || begins.length !== ends.length ||
      (begins.length === 1 && begins[0]! >= ends[0]!))
    throw new Error("The crontab has a damaged or repeated Chat On Steroids block. Repair it by hand.");
  if (begins.length) lines.splice(begins[0]!, ends[0]! - begins[0]! + 1);
  let result = lines.join("\n");
  if (command) {
    if (result && !result.endsWith("\n")) result += "\n";
    result += `${BEGIN}\n* * * * * ${command}\n${END}\n`;
  }
  return result;
}

function quoteShell(value: string): string {
  if (/[\r\n%]/.test(value)) throw new Error("A path for the timer has a character that cron cannot hold.");
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function crontab(args: string[], input?: string): Promise<{ code: number; output: string; error: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("crontab", args, { stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), 12_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.stdout?.on("data", (data: Buffer) => out.push(data));
    child.stderr?.on("data", (data: Buffer) => err.push(data));
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, output: Buffer.concat(out).toString("utf8"), error: Buffer.concat(err).toString("utf8") });
    });
    if (input !== undefined && child.stdin) {
      // crontab can close its input before it reads all of it. Its exit code is the result.
      child.stdin.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "EPIPE") reject(error); });
      child.stdin.end(input);
    }
  });
}

/**
 * The script that cron runs. It records the minute of the signal before any network work,
 * calls the app, and writes the answer or the failure to the timer log.
 */
function tickScript(token: string): string {
  return `#!/bin/sh
set -eu
token=$(cat ${quoteShell(token)})
scheduled_at=$(( $(date +%s) / 60 * 60000 ))
payload=$(printf '{"scheduledAt":%s}' "$scheduled_at")
for port in 8765 8766 8767 8768 8769; do
  if /usr/bin/curl --fail-with-body --silent --show-error --connect-timeout 2 --max-time 50 \\
    --header "authorization: Bearer $token" --header "content-type: application/json" \\
    --write-out '\\n' --data "$payload" "http://127.0.0.1:$port/recurring-tasks/tick"; then
    exit 0
  fi
done
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) scheduled work: the app did not accept the timer signal for minute $scheduled_at" >&2
exit 1
`;
}

async function install(enabled: boolean): Promise<void> {
  if (process.platform === "win32") throw new Error("The system timer of scheduled work needs Linux or macOS.");
  const root = durableRoot();
  if (!root) throw new Error("The state directory of the app is not ready.");
  const script = path.join(root, "recurring-tasks-tick.sh");
  await fs.mkdir(path.dirname(timerLog()), { recursive: true, mode: 0o700 });
  const incoming = `${script}.incoming`;
  await fs.writeFile(incoming, tickScript(path.join(root, "local-token")), { mode: 0o700 });
  await fs.chmod(incoming, 0o700);
  await fs.rename(incoming, script);
  const existing = await crontab(["-l"]);
  if (existing.code !== 0 && !/no crontab for/i.test(existing.error))
    throw new Error(`The crontab cannot be read: ${existing.error.trim() || existing.code}`);
  const prior = existing.code === 0 ? existing.output : "";
  const next = mergeCrontab(prior, enabled
    ? `/bin/sh ${quoteShell(script)} >> ${quoteShell(timerLog())} 2>&1` : null);
  if (next === prior || (!next.trim() && existing.code !== 0)) return;
  const written = await crontab(["-"], next);
  if (written.code !== 0) throw new Error(`The crontab cannot be written: ${written.error.trim() || written.code}`);
  const verified = await crontab(["-l"]);
  if (verified.code !== 0 || verified.output !== next)
    throw new Error("The crontab does not hold the timer entry after it was written.");
}

/** Makes the crontab agree with the tasks: the entry exists when a task is enabled. */
export async function syncTimer(enabled: boolean): Promise<TimerState> {
  try {
    // crontab and the file system report a failure only by a rejection or an exit code.
    await install(enabled);
    state = enabled ? { installed: true, error: null } : { installed: false, error: null };
  } catch (error) {
    state = { installed: false, error: error instanceof Error ? error.message : String(error) };
  }
  return state;
}
