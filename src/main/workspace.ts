import path from 'node:path';
import { getMetadata, readDirectoryNames } from './codex/filesystem.js';
import type { Root } from '../shared/types.js';
import { currentCall } from './mcp/call-context.js';
import { resolvePath, type Granted, type Resolved } from './sandbox.js';

const WORKSPACE_TTL_MS = 12 * 60 * 60 * 1000;

const MAX_WORKSPACES = 64;

const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml'];

export interface Workspace {
  virtual: string;
  real: string;
  at: number;
}

const workspaces = new Map<string, Workspace>();

export function workspaceKey(): string | null {
  const call = currentCall();
  if (call?.workstreamId) return `workstream:${call.workstreamId}`;
  if (call?.agent) return `agent:${call.agent}`;
  return null;
}

function prune(): void {
  const cutoff = Date.now() - WORKSPACE_TTL_MS;
  for (const [key, held] of workspaces) if (held.at < cutoff) workspaces.delete(key);
  while (workspaces.size > MAX_WORKSPACES) {
    let oldestKey: string | null = null;
    let oldestAt = Infinity;
    for (const [key, held] of workspaces) {
      if (held.at < oldestAt) {
        oldestAt = held.at;
        oldestKey = key;
      }
    }
    if (oldestKey === null) break;
    workspaces.delete(oldestKey);
  }
}

export function currentWorkspace(): Workspace | null {
  const key = workspaceKey();
  if (!key) return null;
  prune();
  const held = workspaces.get(key) ?? null;
  if (held) held.at = Date.now();
  return held;
}

export function setWorkspaceFor(key: string, workspace: Omit<Workspace, 'at'>): void {
  workspaces.set(key, { ...workspace, at: Date.now() });
  prune();
}

export function setCurrentWorkspace(workspace: Omit<Workspace, 'at'>): boolean {
  const key = workspaceKey();
  if (!key) return false;
  setWorkspaceFor(key, workspace);
  return true;
}

export function inheritWorkspace(
  toWorkstreamId: string,
  primeWorkstreamId: string,
): boolean {
  const held = primeWorkspace(primeWorkstreamId);
  if (!held) {
    workspaces.delete(`workstream:${toWorkstreamId}`);
    return false;
  }
  setWorkspaceFor(`workstream:${toWorkstreamId}`, {
    virtual: held.virtual,
    real: held.real,
  });
  return true;
}

export function primeWorkspace(primeWorkstreamId: string): Workspace | null {
  prune();
  return workspaces.get(`workstream:${primeWorkstreamId}`) ?? null;
}

export function releasePrimeWorkspace(primeWorkstreamId: string): boolean {
  prune();
  return workspaces.has(`workstream:${primeWorkstreamId}`);
}

export function resetWorkspaces(): void {
  workspaces.clear();
}

export function renameWorkspaceRoot(fromName: string, toName: string): number {
  if (!fromName || !toName || fromName === toName) return 0;
  const from = `/${fromName}`;
  const to = `/${toName}`;
  let changed = 0;
  for (const held of workspaces.values()) {
    if (held.virtual !== from && !held.virtual.startsWith(`${from}/`)) continue;
    held.virtual = `${to}${held.virtual.slice(from.length)}`;
    held.at = Date.now();
    changed += 1;
  }
  return changed;
}

export function forgetWorkspaceRoot(name: string): number {
  if (!name) return 0;
  const root = `/${name}`;
  let removed = 0;
  for (const [key, held] of workspaces) {
    if (held.virtual !== root && !held.virtual.startsWith(`${root}/`)) continue;
    workspaces.delete(key);
    removed += 1;
  }
  return removed;
}

export function workspaceEntries(): Array<{ key: string; virtual: string }> {
  return [...workspaces.entries()].map(([key, held]) => ({ key, virtual: held.virtual }));
}

async function isDirectory(target: Granted): Promise<boolean> {
  try {
    return (await getMetadata(target)).isDirectory;
  } catch {
    return false;
  }
}

async function hasMarker(directory: Granted): Promise<boolean> {
  try {
    return (await readDirectoryNames(directory)).some((name) => PROJECT_MARKERS.includes(name));
  } catch {
    return false;
  }
}

export async function projectFolderOf(
  resolved: Resolved,
  roots: readonly Root[]
): Promise<Resolved | null> {
  let currentVirtual = (await isDirectory(resolved))
    ? path.posix.normalize(resolved.virtual)
    : path.posix.dirname(path.posix.normalize(resolved.virtual));
  let start: Resolved | null = null;
  while (currentVirtual !== '/') {
    const current = await resolvePath(roots, currentVirtual).catch(() => null);
    if (!current) break;
    start ??= current;
    if (await hasMarker(current)) return current;
    currentVirtual = path.posix.dirname(currentVirtual);
  }
  return start;
}

export async function learnWorkspace(resolved: Resolved, roots: readonly Root[]): Promise<void> {
  if (!workspaceKey()) return;
  const folder = await projectFolderOf(resolved, roots);
  if (folder) setCurrentWorkspace(folder);
}
