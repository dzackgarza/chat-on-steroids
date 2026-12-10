import { AsyncLocalStorage } from 'node:async_hooks';
import { logInfo, logWarn } from '../logger.js';

export interface InboundIdentity {
  history?: { label: string; tool: string | null; failed: boolean };
  requestId: string | null;
  sessionKey: string | null;
}

const store = new AsyncLocalStorage<InboundIdentity>();

export function recordBaselinePhase(position: 'before' | 'after' | undefined, phase: 'tracked' | 'untracked' | 'enumerated'): void {
  const history = store.getStore()?.history;
  if (position && history) logInfo(`MCP ${history.label} baseline=${position} phase=${phase}`);
}

export function recordInboundFailure(code: string, tool?: string, error?: Error): void {
  const history = store.getStore()?.history;
  if (!history) return;
  history.failed = true;
  const name = tool ?? history.tool;
  const frame = error?.stack?.split('\n').find(line => /^\s+at /.test(line) && /[\\/][\w.-]+\.[cm]?[jt]s:\d+:\d+\)?$/.test(line));
  const source = frame?.match(/([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/)?.[1];
  logWarn(`MCP ${history.label}${name ? ` tool=${name}` : ''} error=${code}${source ? ` source=${source}` : ''}`);
}

export function withInboundIdentity<T>(identity: InboundIdentity, body: () => T): T {
  return store.run(identity, body);
}

export function withInboundRequestId<T>(requestId: string | null, body: () => T): T {
  return withInboundIdentity({ requestId, sessionKey: null }, body);
}

export function inboundRequestId(): string | null {
  return store.getStore()?.requestId ?? null;
}

export function hasInboundIdentity(): boolean {
  return store.getStore() !== undefined;
}

export function inboundConnectorSession(): string | null {
  return store.getStore()?.sessionKey ?? null;
}

export function requestIdFromHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value) && value.length !== 1) return null;
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const id = raw.split('/')[0]!.trim();
  return id.length > 0 && id.length <= 100 && /^[a-z0-9_-]+$/i.test(id) ? id : null;
}

export function connectorSessionFromHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value) && value.length !== 1) return null;
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  return key.length >= 8 && key.length <= 300 && /^[\x21-\x7e]+$/.test(key) ? key : null;
}
