import type { LogEntry } from '../shared/types.js';
import { currentAgent } from './mcp/call-context.js';

const MAX_ENTRIES = 500;

const entries: LogEntry[] = [];
const listeners = new Set<(entry: LogEntry) => void>();

export function redact(message: string): string {
  return message
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/\bct_[A-Za-z0-9_-]{43}\b/g, 'ct_***')
    .replace(/\b(ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, '***jwt***')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, (match) =>
      /^[A-Za-z0-9_-]+$/.test(match) ? '***' : match
    );
}

const ECHO_TO_CONSOLE = process.env['CLF_DEBUG'] === '1';

let echoFailuresToStderr = false;

export function enableConsoleFailureEcho(): void {
  echoFailuresToStderr = true;
}

export function log(level: LogEntry['level'], message: string): void {
  const agent = currentAgent();
  const entry: LogEntry = {
    time: Date.now(),
    level,
    message: redact(message),
    ...(agent ? { agent } : {})
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  if (ECHO_TO_CONSOLE || (echoFailuresToStderr && (level === 'error' || level === 'warn'))) {
    process.stderr.write(`[${level}] ${entry.message}\n`);
  }
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
    }
  }
}

export const logInfo = (message: string): void => log('info', message);
export const logWarn = (message: string): void => log('warn', message);
export const logError = (message: string): void => log('error', message);

export function getLog(): LogEntry[] {
  return [...entries];
}

export function onLog(listener: (entry: LogEntry) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function formatLogForClipboard(): string {
  return entries
    .map((e) => `${new Date(e.time).toISOString()}  ${e.level.padEnd(5)}  ${e.message}`)
    .join('\n');
}

export function formatLogAsJson(): string {
  return JSON.stringify(
    entries.map((e) => ({
      time: new Date(e.time).toISOString(),
      level: e.level,
      message: e.message
    })),
    null,
    2
  );
}
