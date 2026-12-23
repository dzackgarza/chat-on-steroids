import { constants, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import nodePath from 'node:path';

import { FsSafeError, root as openRoot, type Root } from '@openclaw/fs-safe';
import { configureFsSafeNative } from '@openclaw/fs-safe/config';

import { rawPromises } from '../rawfs.js';
import { SandboxError, isContained, type Granted } from '../sandbox.js';

configureFsSafeNative({ mode: 'require' });

type PathStat = Awaited<ReturnType<Root['stat']>>;

export const MAX_READ_FILE_BYTES = 512 * 1024 * 1024;
export const FILE_READ_CHUNK_SIZE = 1024 * 1024;

export const MAX_WALK_DEPTH = 64;
export const MAX_WALK_DIRECTORIES = 10_000;
export const MAX_WALK_ENTRIES = 50_000;
export const MAX_WALK_RESPONSE_BYTES = 4 * 1024 * 1024;
export const WALK_RESPONSE_ITEM_OVERHEAD_BYTES = 64;

export function invalidInput(message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = 'EINVAL';
  return error;
}

function fileTooLargeError(limitBytes: number = MAX_READ_FILE_BYTES): NodeJS.ErrnoException {
  return invalidInput(`file is too large to read: limit is ${limitBytes} bytes`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface FileMetadata {
  isDirectory: boolean;
  isFile: boolean;
  size: number;
  createdAtMs: number;
  modifiedAtMs: number;
}

export interface ReadDirectoryEntry {
  fileName: string;
  isDirectory: boolean;
  isFile: boolean;
  size: number;
}

export interface WalkOptions {
  maxDepth: number;
  maxDirectories: number;
  maxEntries: number;
  pruneHiddenDirectories?: boolean;
  pruneDirectory?: (entry: ReadDirectoryEntry) => boolean;
}

export type WalkEntryKind = 'directory' | 'file';

export interface WalkEntry {
  path: string;
  kind: WalkEntryKind;
}

export interface WalkError {
  path: string;
  message: string;
}

export interface WalkOutcome {
  entries: WalkEntry[];
  errors: WalkError[];
  truncated: boolean;
}

function systemTimeToUnixMs(milliseconds: number): number {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return 0;
  return Math.trunc(milliseconds);
}

function pathByteLength(path: string): number {
  return Buffer.byteLength(path, 'utf8');
}

const ERRNO_BY_CODE = new Map<string, string>([
  ['not-found', 'ENOENT'],
  ['not-empty', 'ENOTEMPTY'],
  ['already-exists', 'EEXIST'],
  ['permission-denied', 'EACCES']
]);

const LEFT_THE_GRANT = new Set<string>(['outside-workspace', 'path-alias', 'path-mismatch', 'symlink']);

function movedDuringUse(cause?: FsSafeError): SandboxError {
  return new SandboxError('The path changed during use or leads outside the approved folders', { cause });
}

function translated(error: FsSafeError): Error {
  if (LEFT_THE_GRANT.has(error.code)) return movedDuringUse(error);
  if (error.code === 'not-file') return invalidInput('path is not a file');
  const errno = ERRNO_BY_CODE.get(error.code);
  return errno === undefined ? error : Object.assign(new Error(error.message, { cause: error }), { code: errno });
}

async function withinGrant<T>(
  { grant, real }: Granted,
  operation: (root: Root, relative: string) => Promise<T>
): Promise<T> {
  try {
    const root = await openRoot(grant, { hardlinks: 'allow', maxBytes: Infinity, durable: false });
    if (!isContained(grant, root.rootReal) || !isContained(root.rootReal, grant)) throw movedDuringUse();
    return await operation(root, `./${nodePath.relative(grant, real)}`);
  } catch (error) {
    throw error instanceof FsSafeError ? translated(error) : error;
  }
}

function assertAdmitted(admitted: PathStat, observed: BigIntStats): void {
  const identity = admitted.exactIdentity;
  if (identity?.dev !== observed.dev || identity.ino !== observed.ino) throw movedDuringUse();
}

export function childOf(directory: Granted, name: string): Granted {
  return { grant: directory.grant, real: nodePath.join(directory.real, name) };
}

async function openFileForRead(target: Granted): Promise<{ handle: FileHandle; size: number }> {
  const { handle, stat } = await withinGrant(target, (root, relative) => root.open(relative));
  return { handle, size: stat.size };
}

export async function readFile(target: Granted, maxBytes: number = MAX_READ_FILE_BYTES): Promise<Buffer> {
  const limitBytes = Number.isFinite(maxBytes)
    ? Math.max(1, Math.min(MAX_READ_FILE_BYTES, Math.floor(maxBytes)))
    : MAX_READ_FILE_BYTES;
  const { handle, size } = await openFileForRead(target);
  try {
    if (size > limitBytes) throw fileTooLargeError(limitBytes);
    const limit = limitBytes + 1;
    const buffer = Buffer.allocUnsafe(Math.min(FILE_READ_CHUNK_SIZE, limit));
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const remaining = limit - total;
      if (remaining <= 0) break;
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, remaining), null);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      total += bytesRead;
    }
    const bytes = Buffer.concat(chunks, total);
    if (bytes.length > limitBytes) throw fileTooLargeError(limitBytes);
    return bytes;
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function* readFileStream(target: Granted): AsyncGenerator<Buffer, void, undefined> {
  const { handle } = await openFileForRead(target);
  try {
    const buffer = Buffer.allocUnsafe(FILE_READ_CHUNK_SIZE);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return;
      yield Buffer.from(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function readFileText(target: Granted): Promise<string> {
  const bytes = await readFile(target);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const error = new Error('stream did not contain valid UTF-8') as NodeJS.ErrnoException;
    error.code = 'EILSEQ';
    throw error;
  }
}

export async function writeFile(target: Granted, contents: Buffer | string): Promise<void> {
  await withinGrant(target, async (root, relative) => {
    let admitted: PathStat;
    try {
      admitted = await root.stat(relative);
    } catch (error) {
      if (!(error instanceof FsSafeError) || error.code !== 'not-found') throw error;
      await root.create(relative, contents, { mode: 0o666 & ~process.umask() });
      return;
    }
    if (!admitted.isFile) throw invalidInput('path is not a file');
    const handle = await rawPromises.open(target.real, constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      assertAdmitted(admitted, await handle.stat({ bigint: true }));
      await handle.truncate(0);
      await handle.writeFile(contents);
    } finally {
      await handle.close();
    }
  });
}

export async function getMetadata(target: Granted): Promise<FileMetadata> {
  return await withinGrant(target, async (root, relative) => {
    const admitted = await root.stat(relative);
    const observed = await rawPromises.lstat(target.real, { bigint: true });
    assertAdmitted(admitted, observed);
    return {
      isDirectory: admitted.isDirectory,
      isFile: admitted.isFile,
      size: admitted.size,
      createdAtMs: systemTimeToUnixMs(Number(observed.birthtimeMs)),
      modifiedAtMs: systemTimeToUnixMs(admitted.mtimeMs)
    };
  });
}

export async function readDirectoryNames(target: Granted): Promise<string[]> {
  return await withinGrant(target, (root, relative) => root.list(relative));
}

export async function readDirectory(target: Granted): Promise<ReadDirectoryEntry[]> {
  const entries = await withinGrant(target, (root, relative) => root.list(relative, { withFileTypes: true }));
  return entries.map(({ name, isDirectory, isFile, size }) => ({ fileName: name, isDirectory, isFile, size }));
}

export async function remove(target: Granted): Promise<void> {
  await withinGrant(target, (root, relative) => root.remove(relative));
}

function reserveWalkResponseBytes(
  outcome: WalkOutcome,
  state: { responseBytes: number },
  contentBytes: number
): boolean {
  const totalBytes = state.responseBytes + contentBytes + WALK_RESPONSE_ITEM_OVERHEAD_BYTES;
  if (totalBytes > MAX_WALK_RESPONSE_BYTES) {
    outcome.truncated = true;
    return false;
  }
  state.responseBytes = totalBytes;
  return true;
}

function pushWalkError(
  outcome: WalkOutcome,
  state: { responseBytes: number },
  path: string,
  message: string
): boolean {
  const itemBytes = pathByteLength(path) + Buffer.byteLength(message, 'utf8');
  if (!reserveWalkResponseBytes(outcome, state, itemBytes)) return false;
  outcome.errors.push({ path, message });
  return true;
}

export async function walk(root: Granted, options: WalkOptions): Promise<WalkOutcome> {
  if (options.maxDirectories === 0 || options.maxEntries === 0) {
    throw invalidInput('filesystem walk limits must be greater than zero');
  }
  if (
    options.maxDepth > MAX_WALK_DEPTH ||
    options.maxDirectories > MAX_WALK_DIRECTORIES ||
    options.maxEntries > MAX_WALK_ENTRIES
  ) {
    throw invalidInput(
      `filesystem walk limits exceed maximums: depth=${MAX_WALK_DEPTH}, directories=${MAX_WALK_DIRECTORIES}, entries=${MAX_WALK_ENTRIES}`
    );
  }

  const outcome: WalkOutcome = { entries: [], errors: [], truncated: false };
  if (!(await getMetadata(root)).isDirectory) return outcome;

  const queue: Array<[Granted, number]> = [[root, 0]];
  let queueHead = 0;
  const state = { responseBytes: 0 };
  let directoryCount = 1;
  let entryCount = 0;

  for (;;) {
    const next = queue[queueHead++];
    if (next === undefined) break;
    const [directory, depth] = next;

    let entries: ReadDirectoryEntry[];
    try {
      entries = await readDirectory(directory);
    } catch (error) {
      if (!pushWalkError(outcome, state, directory.real, errorMessage(error))) return outcome;
      continue;
    }
    entries.sort((left, right) => (left.fileName < right.fileName ? -1 : left.fileName > right.fileName ? 1 : 0));

    for (const entry of entries) {
      if (entryCount === options.maxEntries) {
        outcome.truncated = true;
        return outcome;
      }
      entryCount += 1;
      if (!entry.isDirectory && !entry.isFile) continue;

      const child = childOf(directory, entry.fileName);
      if (!reserveWalkResponseBytes(outcome, state, pathByteLength(child.real))) return outcome;
      outcome.entries.push({ path: child.real, kind: entry.isDirectory ? 'directory' : 'file' });

      if (!entry.isDirectory) continue;
      if (options.pruneHiddenDirectories === true && entry.fileName.startsWith('.')) continue;
      if (options.pruneDirectory?.(entry) === true) continue;
      if (depth >= options.maxDepth || directoryCount === options.maxDirectories) {
        outcome.truncated = true;
        continue;
      }
      directoryCount += 1;
      queue.push([child, depth + 1]);
    }
  }

  return outcome;
}
