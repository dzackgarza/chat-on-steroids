import { readFile, readdir } from 'node:fs/promises';
import { logInfo, logWarn } from './logger.js';
import { EXEC_RUN_ID, EXEC_SPAWN_MARKER_ENV, parseExecSpawnMarker, type ExecSpawnMarker } from './exec-spawn-marker.js';
import type { UnifiedExecProcessManager } from './codex/unified-exec.js';

export const DEFAULT_EXEC_REAP_INTERVAL_MS = 10 * 60_000;
export const DEFAULT_EXEC_ORPHAN_LIFETIME_MS = 10 * 60_000;
export const MIN_EXEC_ORPHAN_LIFETIME_MS = 60_000;

function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

export function configuredReapIntervalMs(): number {
  return envMs('COS_EXEC_REAP_INTERVAL_MS', DEFAULT_EXEC_REAP_INTERVAL_MS);
}

export function configuredOrphanLifetimeMs(): number {
  const value = envMs('COS_EXEC_ORPHAN_LIFETIME_MS', DEFAULT_EXEC_ORPHAN_LIFETIME_MS);
  return Math.max(MIN_EXEC_ORPHAN_LIFETIME_MS, value);
}

export interface MarkedProcess {
  pid: number;
  marker: ExecSpawnMarker;
  commandLine: string;
  pgid: number | null;
  ageSeconds: number | null;
}

async function readProcFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function readStat(pid: number): Promise<{ pgid: number | null; startTicks: number | null }> {
  const stat = await readProcFile(`/proc/${pid}/stat`);
  if (!stat) return { pgid: null, startTicks: null };
  const close = stat.lastIndexOf(')');
  if (close === -1) return { pgid: null, startTicks: null };
  const fields = stat.slice(close + 1).trim().split(/\s+/);
  const pgid = Number.parseInt(fields[2] ?? '', 10);
  const startTicks = Number.parseInt(fields[19] ?? '', 10);
  return {
    pgid: Number.isSafeInteger(pgid) && pgid > 0 ? pgid : null,
    startTicks: Number.isSafeInteger(startTicks) && startTicks >= 0 ? startTicks : null
  };
}

async function uptimeSeconds(): Promise<number | null> {
  const raw = await readProcFile('/proc/uptime');
  const value = raw === null ? Number.NaN : Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
}

const CLOCK_TICKS_PER_SECOND = 100;

export async function scanMarkedProcesses(): Promise<MarkedProcess[]> {
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return [];
  }
  const uptime = await uptimeSeconds();
  const found: MarkedProcess[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    if (pid === process.pid) continue;
    const environ = await readProcFile(`/proc/${pid}/environ`);
    if (!environ) continue;
    let markerValue: string | null = null;
    for (const pair of environ.split('\0')) {
      if (pair.startsWith(`${EXEC_SPAWN_MARKER_ENV}=`)) {
        markerValue = pair.slice(EXEC_SPAWN_MARKER_ENV.length + 1);
        break;
      }
    }
    if (markerValue === null) continue;
    const marker = parseExecSpawnMarker(markerValue);
    if (!marker) continue;
    const commandLine =
      (await readProcFile(`/proc/${pid}/cmdline`))?.split('\0').filter(Boolean).join(' ').trim() ||
      (await readProcFile(`/proc/${pid}/comm`))?.trim() ||
      '(unknown command)';
    const { pgid, startTicks } = await readStat(pid);
    const ageSeconds =
      uptime !== null && startTicks !== null ? Math.max(0, uptime - startTicks / CLOCK_TICKS_PER_SECOND) : null;
    found.push({ pid, marker, commandLine, pgid, ageSeconds });
  }
  return found;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function ownPgid(): Promise<number | null> {
  return (await readStat(process.pid)).pgid;
}

async function killEscapee(pid: number, pgid: number | null): Promise<void> {
  if (pgid !== null && pgid > 1 && pgid !== await ownPgid()) {
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
  }
}

export interface SweepResult {
  reapedSessions: number;
  reapedEscapees: number;
  skipped: number;
}

interface Log {
  info: (message: string) => void;
  warn: (message: string) => void;
}

const defaultLog: Log = { info: logInfo, warn: logWarn };

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)}s`;
}

const reportedForeignSkips = new Set<number>();

export interface SweepOptions {
  lifetimeMs?: number;
  log?: Log;
  now?: number;
  ownerAlive?: (pid: number) => boolean;
}

export async function sweepExecOrphans(
  manager: UnifiedExecProcessManager,
  options: SweepOptions = {}
): Promise<SweepResult> {
  const lifetimeMs = options.lifetimeMs ?? configuredOrphanLifetimeMs();
  const log = options.log ?? defaultLog;
  const now = options.now ?? Date.now();
  const ownerAlive = options.ownerAlive ?? pidAlive;
  const result: SweepResult = { reapedSessions: 0, reapedEscapees: 0, skipped: 0 };

  const reaped = await manager.reapIdleSessions(lifetimeMs, now);
  for (const session of reaped) {
    result.reapedSessions += 1;
    const what =
      session.exitedWith === undefined
        ? `killed orphaned exec session ${session.processId}`
        : `dropped the unread result of finished exec session ${session.processId} (exit code ${session.exitedWith ?? 'unknown'})`;
    log.warn(
      `exec reaper: ${what} ` +
        `(pid ${session.pid}, idle ${seconds(session.idleMs)} > lifetime ${seconds(lifetimeMs)}, ` +
        `tty=${session.tty}, cwd ${session.cwd}, command: ${session.command})`
    );
  }

  for (const escapee of await scanMarkedProcesses()) {
    const { pid, marker, commandLine } = escapee;
    const age = escapee.ageSeconds === null ? 'unknown age' : `age ${Math.round(escapee.ageSeconds)}s`;
    if (marker.runId !== EXEC_RUN_ID || marker.ownerPid !== process.pid) {
      if (ownerAlive(marker.ownerPid)) {
        result.skipped += 1;
        if (!reportedForeignSkips.has(pid)) {
          reportedForeignSkips.add(pid);
          log.info(
            `exec reaper: leaving pid ${pid} alone — owned by live app process ${marker.ownerPid} (command: ${commandLine})`
          );
        }
        continue;
      }
      await killEscapee(pid, escapee.pgid);
      result.reapedEscapees += 1;
      log.warn(
        `exec reaper: killed leftover exec descendant pid ${pid} from a previous run ` +
          `(owner pid ${marker.ownerPid} is gone, session ${marker.processId}, ${age}, command: ${commandLine})`
      );
      continue;
    }
    const disposition = manager.sessionDisposition(marker.processId);
    if (disposition.kind === 'active') continue;
    if (disposition.kind === 'ended' && now - disposition.endedAt <= lifetimeMs) continue;
    const endedNote =
      disposition.kind === 'ended'
        ? `session ${marker.processId} ended ${seconds(now - disposition.endedAt)} ago`
        : `session ${marker.processId} ended beyond the ledger`;
    await killEscapee(pid, escapee.pgid);
    result.reapedEscapees += 1;
    log.warn(
      `exec reaper: killed escaped exec descendant pid ${pid} (${endedNote} > lifetime ${seconds(lifetimeMs)}, ` +
        `${age}, command: ${commandLine})`
    );
  }

  return result;
}

export async function startupExecOrphanSweep(
  manager: UnifiedExecProcessManager,
  options: SweepOptions = {}
): Promise<SweepResult> {
  const log = options.log ?? defaultLog;
  const result = await sweepExecOrphans(manager, { ...options, lifetimeMs: 0 });
  if (result.reapedEscapees > 0) {
    log.warn(`exec reaper: startup sweep reaped ${result.reapedEscapees} leftover process(es) from a previous run`);
  } else {
    log.info('exec reaper: startup sweep found no leftover exec processes');
  }
  return result;
}

let reaperTimer: NodeJS.Timeout | null = null;
let sweepInFlight = false;

export function startExecReaper(manager: UnifiedExecProcessManager): void {
  if (reaperTimer) return;
  sweepInFlight = true;
  void startupExecOrphanSweep(manager)
    .catch((error) => {
      logWarn(`exec reaper: startup sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    })
    .finally(() => {
      sweepInFlight = false;
    });
  const intervalMs = configuredReapIntervalMs();
  if (intervalMs === 0) {
    logInfo('exec reaper: periodic sweep disabled (COS_EXEC_REAP_INTERVAL_MS=0)');
    return;
  }
  const lifetimeMs = configuredOrphanLifetimeMs();
  reaperTimer = setInterval(() => {
    if (sweepInFlight) return;
    sweepInFlight = true;
    void sweepExecOrphans(manager, { lifetimeMs })
      .catch((error) => {
        logWarn(`exec reaper: sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        sweepInFlight = false;
      });
  }, intervalMs);
  reaperTimer.unref?.();
  logInfo(`exec reaper: sweeping every ${seconds(intervalMs)}, orphan lifetime ${seconds(lifetimeMs)}`);
}

export function stopExecReaper(): void {
  if (reaperTimer) clearInterval(reaperTimer);
  reaperTimer = null;
}
