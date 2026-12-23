import { rawPromises as fs, rawRealpathNative } from './rawfs.js';
import path from 'node:path';
import { isPathInside as isContained } from '@openclaw/fs-safe/path';
import { resolveLocalPathFromRootsSync } from '@openclaw/fs-safe/advanced';
import type { Root } from '../shared/types.js';

const IS_WINDOWS = process.platform === 'win32';

async function canonicalRealpath(target: string): Promise<string> {
  return IS_WINDOWS ? rawRealpathNative(target) : fs.realpath(target);
}

const RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul', 'conin$', 'conout$',
  'com0', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt0', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
]);

export const RESERVED_ROOT_NAMES = new Set(['skills']);

export class SandboxError extends Error {}

export interface Granted {
  grant: string;
  real: string;
}

export interface Resolved extends Granted {
  virtual: string;
  root: Root;
}

export function normaliseRootName(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 32);
  return slug || 'folder';
}

export function uniqueRootName(folderPath: string, existing: readonly Root[]): string {
  const base = normaliseRootName(path.basename(folderPath) || 'folder');
  const taken = new Set([...RESERVED_ROOT_NAMES, ...existing.map((r) => r.name)]);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new SandboxError('Could not find a free root name');
}

function checkSegment(segment: string): void {
  if (segment === '' || segment === '.') {
    throw new SandboxError('Path contains an empty segment');
  }
  if (segment === '..') {
    throw new SandboxError('Path traversal ("..") is not allowed');
  }
  if (segment.includes('\0')) {
    throw new SandboxError('Path contains a null byte');
  }
  if (/[\x00-\x1f]/.test(segment)) {
    throw new SandboxError('Path contains a control character');
  }
  if (IS_WINDOWS) {
    if (segment.includes(':')) {
      throw new SandboxError('Path contains ":", which is not allowed');
    }
    if (/[<>"|?*]/.test(segment)) {
      throw new SandboxError('Path contains a character Windows does not allow');
    }
    if (/[. ]$/.test(segment)) {
      throw new SandboxError('Path segment ends with a dot or space');
    }
    const stem = segment.split('.')[0]!.toLowerCase();
    if (RESERVED_NAMES.has(stem)) {
      throw new SandboxError(`"${segment}" is a reserved Windows device name`);
    }
  }
  if (segment.length > 255) {
    throw new SandboxError('Path segment is too long');
  }
}

export function splitVirtualPath(input: string): string[] {
  if (typeof input !== 'string') {
    throw new SandboxError('Path must be a string');
  }
  if (input.includes('\0')) {
    throw new SandboxError('Path contains a null byte');
  }
  if (input.length > 4096) {
    throw new SandboxError('Path is too long');
  }
  const segments = (IS_WINDOWS ? input.split(/[/\\]+/) : input.split(/\/+/)).filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new SandboxError('Path is empty. Use /<root> — call list_roots to see the roots.');
  }
  for (const segment of segments) checkSegment(segment);
  return segments;
}

export { isContained };

async function approvedRoots(roots: readonly Root[]): Promise<string[]> {
  const checked = await Promise.all(roots.map(async ({ path: stored }) => {
    try {
      const real = await canonicalRealpath(stored);
      return isContained(stored, real) && isContained(real, stored) && (await fs.stat(real)).isDirectory()
        ? real : null;
    } catch {
      return null;
    }
  }));
  return checked.filter((entry): entry is string => entry !== null);
}

function coveredPath(candidate: string, grants: readonly string[], allowMissing: boolean) {
  try {
    const resolved = resolveLocalPathFromRootsSync({ filePath: candidate, roots: grants, allowMissing });
    return resolved && grants.some((grant) => isContained(grant, resolved.root) && isContained(resolved.root, grant)) ? resolved : null;
  } catch {
    return null;
  }
}

function authorizedPath(candidate: string, grants: readonly string[], shown: string, allowMissing = false) {
  const resolved = coveredPath(candidate, grants, allowMissing);
  if (resolved) return resolved;
  throw new SandboxError(
    coveredPath(candidate, grants, true)
      ? `Not found: ${shown}`
      : `Path is unavailable or outside the approved folders: ${shown}`
  );
}

export function assertStartingDirectory({ grant, real }: Granted, shown: string): void {
  if (authorizedPath(real, [grant], shown).path !== real) {
    throw new SandboxError(`The starting directory changed before the command ran: ${shown}`);
  }
}

async function realRoot(root: Root, roots: readonly Root[]): Promise<string> {
  try {
    return authorizedPath(root.path, await approvedRoots(roots), `/${root.name}`).path;
  } catch {
    throw new SandboxError(`Root "/${root.name}" is not available or changed on disk. Its destination must be covered by an approved folder.`);
  }
}

export interface ResolveOptions {
  allowMissing?: boolean;
  base?: string | null;
}

export function isAbsoluteVirtualPath(input: string): boolean {
  if (typeof input !== 'string') return false;
  const trimmed = input.trim();
  return IS_WINDOWS ? /^[/\\]/.test(trimmed) : trimmed.startsWith('/');
}

const NATIVE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

export function isNativeWindowsPath(input: unknown): input is string {
  return IS_WINDOWS && typeof input === 'string' && NATIVE_PATH.test(input.trim());
}

function isNativePosixPath(roots: readonly Root[], input: unknown): input is string {
  if (IS_WINDOWS || typeof input !== 'string') return false;
  const trimmed = input.trim();
  if (!path.posix.isAbsolute(trimmed)) return false;
  const first = trimmed.split('/').find((part) => part.length > 0)?.toLowerCase();
  if (first === undefined) return false;
  if (!roots.some((root) => root.name.toLowerCase() === first)) return true;
  return roots.some((root) => {
    if (!path.posix.isAbsolute(root.path)) return false;
    const nativeRoot = path.resolve(root.path);
    return isContained(nativeRoot, trimmed);
  });
}

export async function resolvePath(
  roots: readonly Root[],
  requestedPath: string,
  options: ResolveOptions = {}
): Promise<Resolved> {
  const nativeWindows = isNativeWindowsPath(requestedPath);
  const native = nativeWindows || isNativePosixPath(roots, requestedPath);
  const grants = await approvedRoots(roots);
  const names = roots.map((r) => `/${r.name}`).join(', ') || '(none approved)';
  if (native) {
    const spelling = requestedPath.trim();
    if (nativeWindows && spelling.startsWith('\\\\')) throw new SandboxError('Network (UNC) paths are not supported.');
    splitVirtualPath(nativeWindows ? spelling.slice(2) : spelling);
    const resolved = authorizedPath(spelling, grants, spelling, options.allowMissing);
    const logical = roots.filter((r) => isContained(r.path, spelling)).sort((a, b) => b.path.length - a.path.length)[0];
    if (logical) {
      await realRoot(logical, roots);
      return { grant: resolved.root, real: resolved.path, virtual: toVirtualPath(logical, logical.path, spelling), root: logical };
    }
    const owner = roots.find((r) => isContained(r.path, resolved.root) && isContained(resolved.root, r.path));
    if (!owner) throw new SandboxError(`No approved root covers the destination. Approved roots: ${names}`);
    return { grant: resolved.root, real: resolved.path, virtual: toVirtualPath(owner, resolved.root, resolved.path), root: owner };
  }
  const requested = isAbsoluteVirtualPath(requestedPath) || !options.base
    ? requestedPath : `${options.base.replace(/[/\\]+$/, '')}/${requestedPath}`;
  if (!isAbsoluteVirtualPath(requested)) throw new SandboxError(`Relative path without an active folder. Use a full path: ${names}`);
  const [name, ...rest] = splitVirtualPath(requested);
  const root = roots.find((r) => r.name.toLowerCase() === name!.toLowerCase());
  if (!root) throw new SandboxError(`Unknown root "/${name}". Approved roots: ${names}`);
  const rootReal = await realRoot(root, roots);
  const resolved = authorizedPath(path.join(rootReal, ...rest), grants, requested, options.allowMissing);
  return { grant: resolved.root, real: resolved.path, virtual: `/${[root.name, ...rest].join('/')}`, root };
}

export function toVirtualPath(root: Root, rootReal: string, realPath: string): string {
  const rel = path.relative(rootReal, realPath);
  if (rel === '') return `/${root.name}`;
  return `/${root.name}/${rel.split(path.sep).join('/')}`;
}

export async function resolveRoot(roots: readonly Root[], name: string): Promise<{ root: Root; real: string }> {
  const root = roots.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!root) throw new SandboxError(`Unknown root "/${name}"`);
  return { root, real: await realRoot(root, roots) };
}

export async function validateNewRoot(folderPath: string, existing: readonly Root[]): Promise<string> {
  if (!path.isAbsolute(folderPath)) {
    throw new SandboxError('Folder path must be absolute');
  }
  if (IS_WINDOWS && folderPath.startsWith('\\\\')) {
    throw new SandboxError('Network (UNC) paths are not supported. Map it to a drive letter first.');
  }
  const real = await canonicalRealpath(folderPath);
  const stat = await fs.stat(real);
  if (!stat.isDirectory()) {
    throw new SandboxError('That is not a folder');
  }
  const parsed = path.parse(real);
  const sameRoot = IS_WINDOWS ? parsed.root.toLowerCase() === real.toLowerCase() : parsed.root === real;
  if (sameRoot) {
    throw new SandboxError(
      IS_WINDOWS
        ? 'Approving an entire drive is not allowed. Pick a folder inside it.'
        : 'Approving the entire filesystem root is not allowed. Pick a folder inside it.'
    );
  }
  for (const other of existing) {
    let otherReal: string;
    try {
      otherReal = await canonicalRealpath(other.path);
    } catch {
      continue;
    }
    if (isContained(otherReal, real) && isContained(real, otherReal)) {
      throw new SandboxError(`That folder is already approved as "/${other.name}"`);
    }
  }
  return real;
}

export function strayVirtualPath(text: string, roots: readonly Root[]): string | null {
  if (typeof text !== 'string' || roots.length === 0) return null;
  const names = new Set(roots.map((root) => root.name.toLowerCase()));
  const candidate = /(^|[\s'"`(,=[{])(\/[A-Za-z0-9._-]+(?:\/[^\s'"`;|)\]}]*)?)/g;
  for (let match = candidate.exec(text); match; match = candidate.exec(text)) {
    const found = match[2]!;
    const first = found.slice(1).split('/')[0]!.toLowerCase();
    if (names.has(first) && !isNativePosixPath(roots, found)) return found;
  }
  return null;
}
