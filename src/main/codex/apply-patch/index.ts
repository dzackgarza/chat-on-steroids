import nodePath from 'node:path';

import { getMetadata, invalidInput, readFileText, remove, writeFile } from '../filesystem.js';
import type { Granted } from '../../sandbox.js';
import { ApplyPatchError, PatchParseError } from './errors.js';
import { deriveNewContentsFromChunks } from './file-update.js';
import { hunkPath, type Hunk } from './hunk.js';
import { DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE, type ApplyPatchFileUpdateMode } from './mode.js';
import { parsePatch } from './parser.js';

export { ApplyPatchError, PatchParseError } from './errors.js';
export { parsePatch, parsePatchText, type ApplyPatchArgs } from './parser.js';
export { StreamingPatchParser } from './streaming-parser.js';
export type { Hunk, UpdateFileChunk } from './hunk.js';
export {
  DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE,
  type ApplyPatchFileUpdateMode
} from './mode.js';

export interface AffectedPaths {
  added: string[];
  modified: string[];
  deleted: string[];
}

export type PatchPathResolver = (spelledPath: string, cwd: string) => Granted;

export const MAX_PATCH_SOURCE_BYTES = 16 * 1024 * 1024;

async function ensurePatchSourceWithinBudget(target: Granted, allowMissing = false): Promise<void> {
  try {
    const metadata = await getMetadata(target);
    if (metadata.isFile && metadata.size > MAX_PATCH_SOURCE_BYTES) {
      throw invalidInput(`file is too large to patch safely: limit is ${MAX_PATCH_SOURCE_BYTES} bytes`);
    }
  } catch (error) {
    if (allowMissing && errorCode(error) === 'ENOENT') return;
    throw error;
  }
}

async function verifyPatchFileTarget(target: Granted, allowMissing: boolean): Promise<void> {
  try {
    const metadata = await getMetadata(target);
    if (!metadata.isFile) throw invalidInput('patch target is not a regular file');
    if (metadata.size > MAX_PATCH_SOURCE_BYTES) {
      throw invalidInput(`file is too large to patch safely: limit is ${MAX_PATCH_SOURCE_BYTES} bytes`);
    }
  } catch (error) {
    if (allowMissing && errorCode(error) === 'ENOENT') return;
    throw error;
  }
}

function sameResolvedPath(left: string, right: string): boolean {
  const a = nodePath.resolve(left);
  const b = nodePath.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export type AppliedPatchFileChange =
  | { kind: 'add'; content: string; overwrittenContent: string | null }
  | { kind: 'delete'; content: string }
  | {
      kind: 'update';
      movePath: string | null;
      oldContent: string;
      overwrittenMoveContent: string | null;
      newContent: string;
    };

export interface AppliedPatchChange {
  path: string;
  change: AppliedPatchFileChange;
}

export interface AppliedPatchDelta {
  changes: AppliedPatchChange[];
  exact: boolean;
}

function emptyDelta(): AppliedPatchDelta {
  return { changes: [], exact: true };
}

export class ApplyPatchFailure extends Error {
  readonly error: ApplyPatchError;
  readonly delta: AppliedPatchDelta;

  constructor(error: ApplyPatchError, delta: AppliedPatchDelta) {
    super(error.message, { cause: error });
    this.name = 'ApplyPatchFailure';
    this.error = error;
    this.delta = delta;
  }
}

export interface Writer {
  text: string;
}

function writeLine(out: Writer, line: string): void {
  out.text += `${line}\n`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withContext<T>(work: Promise<T>, context: () => string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new Error(context(), { cause: error });
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

export async function applyPatch(
  patch: string,
  cwd: string,
  stdout: Writer,
  stderr: Writer,
  resolvePath: PatchPathResolver
): Promise<AppliedPatchDelta> {
  return await applyPatchWithMode(
    patch,
    DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE,
    cwd,
    stdout,
    stderr,
    resolvePath
  );
}

export async function applyPatchWithMode(
  patch: string,
  updateFileMode: ApplyPatchFileUpdateMode,
  cwd: string,
  stdout: Writer,
  stderr: Writer,
  resolvePath: PatchPathResolver
): Promise<AppliedPatchDelta> {
  let hunks: Hunk[];
  try {
    hunks = parsePatch(patch).hunks;
  } catch (error) {
    if (!(error instanceof PatchParseError)) throw error;
    if (error.kind === 'invalid_patch') {
      writeLine(stderr, `Invalid patch: ${error.detail}`);
    } else {
      writeLine(stderr, `Invalid patch hunk on line ${error.lineNumber}: ${error.detail}`);
    }
    throw new ApplyPatchFailure(ApplyPatchError.fromParseError(error), emptyDelta());
  }

  return await applyHunksWithMode(hunks, updateFileMode, cwd, stdout, stderr, resolvePath);
}

export async function applyHunksWithMode(
  hunks: readonly Hunk[],
  updateFileMode: ApplyPatchFileUpdateMode,
  cwd: string,
  stdout: Writer,
  stderr: Writer,
  resolvePath: PatchPathResolver
): Promise<AppliedPatchDelta> {
  const delta = emptyDelta();
  try {
    const affectedPaths = await applyHunksToFiles(hunks, updateFileMode, cwd, resolvePath, delta);
    printSummary(affectedPaths, stdout);
    return delta;
  } catch (error) {
    const message = messageOf(error);
    writeLine(stderr, message);
    const applyPatchError =
      error instanceof ApplyPatchError ? error : ApplyPatchError.io('I/O error', error);
    throw new ApplyPatchFailure(applyPatchError, delta);
  }
}

async function applyHunksToFiles(
  hunks: readonly Hunk[],
  updateFileMode: ApplyPatchFileUpdateMode,
  cwd: string,
  resolvePath: PatchPathResolver,
  delta: AppliedPatchDelta
): Promise<AffectedPaths> {
  if (hunks.length === 0) throw new Error('No files were modified.');

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  const tryWrite = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      delta.exact = false;
      throw error;
    }
  };

  for (const hunk of hunks) {
    const affectedPath = hunkPath(hunk);
    const resolved = resolveHunkPath(hunk, cwd, resolvePath);

    if (hunk.kind === 'add_file') {
      await ensurePatchSourceWithinBudget(resolved, true);
      const overwrittenContent = await readOptionalFileTextForDelta(resolved, delta);
      await tryWrite(writeNamed(resolved, hunk.contents));
      delta.changes.push({
        path: resolved.real,
        change: { kind: 'add', content: hunk.contents, overwrittenContent }
      });
      added.push(affectedPath);
      continue;
    }

    if (hunk.kind === 'delete_file') {
      await ensurePatchSourceWithinBudget(resolved);
      await noteExistingPathDeltaSupport(resolved, delta);
      let deletedContent: string | null = null;
      try {
        deletedContent = await readFileText(resolved);
      } catch {
        delta.exact = false;
      }
      await withContext(ensureNotDirectory(resolved), () => `Failed to delete file ${resolved.real}`);
      try {
        await withContext(
          remove(resolved),
          () => `Failed to delete file ${resolved.real}`
        );
      } catch (error) {
        const sideEffectFree = await removeFailureWasSideEffectFree(resolved, deletedContent);
        delta.exact = delta.exact && sideEffectFree;
        throw error;
      }
      if (deletedContent !== null) {
        delta.changes.push({ path: resolved.real, change: { kind: 'delete', content: deletedContent } });
      }
      deleted.push(affectedPath);
      continue;
    }

    await ensurePatchSourceWithinBudget(resolved);
    await noteExistingPathDeltaSupport(resolved, delta);
    const { originalContents, newContents } = await deriveNewContentsFromChunks(
      resolved,
      hunk.chunks,
      updateFileMode
    );

    if (hunk.movePath !== null) {
      const destination = resolvePath(hunk.movePath, cwd);
      const overwrittenMoveContent = await readOptionalFileTextForDelta(destination, delta);
      await tryWrite(writeNamed(destination, newContents));
      const destinationChangeIndex = delta.changes.length;
      delta.changes.push({
        path: destination.real,
        change: { kind: 'add', content: newContents, overwrittenContent: overwrittenMoveContent }
      });
      try {
        await withContext(ensureNotDirectory(resolved), () => `Failed to remove original ${resolved.real}`);
        await withContext(
          remove(resolved),
          () => `Failed to remove original ${resolved.real}`
        );
      } catch (error) {
        const sideEffectFree = await removeFailureWasSideEffectFree(resolved, originalContents);
        delta.exact = delta.exact && sideEffectFree;
        if (sideEffectFree) {
          let destinationStillOurs = false;
          try {
            destinationStillOurs = (await readFileText(destination)) === newContents;
          } catch {
            destinationStillOurs = false;
          }
          if (!destinationStillOurs) {
            delta.exact = false;
            throw error;
          }
          try {
            if (overwrittenMoveContent === null) {
              await remove(destination);
            } else {
              await writeFile(destination, overwrittenMoveContent);
            }
            delta.changes.splice(destinationChangeIndex, 1);
          } catch {
            delta.exact = false;
          }
        }
        throw error;
      }
      delta.changes[destinationChangeIndex] = {
        path: resolved.real,
        change: {
          kind: 'update',
          movePath: destination.real,
          oldContent: originalContents,
          overwrittenMoveContent,
          newContent: newContents
        }
      };
      modified.push(affectedPath);
      continue;
    }

    await tryWrite(
      writeNamed(resolved, newContents)
    );
    delta.changes.push({
      path: resolved.real,
      change: {
        kind: 'update',
        movePath: null,
        oldContent: originalContents,
        overwrittenMoveContent: null,
        newContent: newContents
      }
    });
    modified.push(affectedPath);
  }

  return { added, modified, deleted };
}

function resolveHunkPath(hunk: Hunk, cwd: string, resolvePath: PatchPathResolver): Granted {
  const spelled = hunk.kind === 'update_file' ? hunk.path : hunkPath(hunk);
  return resolvePath(spelled, cwd);
}

async function ensureNotDirectory(target: Granted): Promise<void> {
  const metadata = await getMetadata(target);
  if (metadata.isDirectory) throw invalidInput('path is a directory');
}

async function removeFailureWasSideEffectFree(
  target: Granted,
  expectedContent: string | null
): Promise<boolean> {
  if (expectedContent === null) return false;
  try {
    return (await readFileText(target)) === expectedContent;
  } catch {
    return false;
  }
}

async function readOptionalFileTextForDelta(target: Granted, delta: AppliedPatchDelta): Promise<string | null> {
  await noteExistingPathDeltaSupport(target, delta);
  try {
    return await readFileText(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    delta.exact = false;
    return null;
  }
}

async function noteExistingPathDeltaSupport(target: Granted, delta: AppliedPatchDelta): Promise<void> {
  try {
    const metadata = await getMetadata(target);
    if (!metadata.isFile) delta.exact = false;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') delta.exact = false;
  }
}

async function writeNamed(target: Granted, contents: string): Promise<void> {
  await withContext(writeFile(target, contents), () => `Failed to write file ${target.real}`);
}

export function printSummary(affected: AffectedPaths, out: Writer): void {
  writeLine(out, 'Success. Updated the following files:');
  for (const path of affected.added) writeLine(out, `A ${path}`);
  for (const path of affected.modified) writeLine(out, `M ${path}`);
  for (const path of affected.deleted) writeLine(out, `D ${path}`);
}

export interface ApplyPatchExecution {
  exitCode: number;
  stdout: string;
  stderr: string;
  aggregatedOutput: string;
  durationMs: number;
  delta: AppliedPatchDelta;
}

export async function executeApplyPatch(options: {
  patch: string;
  cwd: string;
  updateFileMode?: ApplyPatchFileUpdateMode;
  resolvePath: PatchPathResolver;
}): Promise<ApplyPatchExecution> {
  const startedAt = performance.now();
  const stdout: Writer = { text: '' };
  const stderr: Writer = { text: '' };
  let delta: AppliedPatchDelta;
  let failed = false;
  try {
    delta = await applyPatchWithMode(
      options.patch,
      options.updateFileMode ?? DEFAULT_APPLY_PATCH_FILE_UPDATE_MODE,
      options.cwd,
      stdout,
      stderr,
      options.resolvePath
    );
  } catch (error) {
    failed = true;
    if (error instanceof ApplyPatchFailure) {
      delta = error.delta;
    } else {
      delta = emptyDelta();
      writeLine(stderr, messageOf(error));
    }
  }
  return {
    exitCode: failed ? 1 : 0,
    stdout: stdout.text,
    stderr: stderr.text,
    aggregatedOutput: `${stdout.text}${stderr.text}`,
    durationMs: performance.now() - startedAt,
    delta
  };
}

export type ApplyPatchFileChange =
  | { kind: 'add'; content: string }
  | { kind: 'delete'; content: string }
  | { kind: 'update'; movePath: string | null; newContent: string };

export interface ApplyPatchAction {
  changes: Map<string, ApplyPatchFileChange>;
  updateFileMode: ApplyPatchFileUpdateMode;
  patch: string;
  cwd: string;
}

type PendingFile = { readonly present: true; readonly content: string } | { readonly present: false };

function readingWhatThePatchAlreadyRemoved(context: string): ApplyPatchError {
  return ApplyPatchError.io(context, new Error('an earlier hunk in this patch removed it'));
}

export async function verifyApplyPatchArgs(
  args: { patch: string; hunks: readonly Hunk[]; workdir: string | null },
  cwd: string,
  updateFileMode: ApplyPatchFileUpdateMode,
  resolvePath: PatchPathResolver
): Promise<ApplyPatchAction> {
  const effectiveCwd = args.workdir === null ? cwd : resolvePath(args.workdir, cwd).real;
  const changes = new Map<string, ApplyPatchFileChange>();
  const pending = new Map<string, PendingFile>();

  for (const hunk of args.hunks) {
    const target = resolveHunkPath(hunk, effectiveCwd, resolvePath);
    const path = target.real;
    const before = pending.get(path);
    if (before === undefined) await verifyPatchFileTarget(target, hunk.kind === 'add_file');

    if (hunk.kind === 'add_file') {
      changes.set(path, { kind: 'add', content: hunk.contents });
      pending.set(path, { present: true, content: hunk.contents });
      continue;
    }
    if (hunk.kind === 'delete_file') {
      let content: string;
      if (before === undefined) {
        try {
          content = await readFileText(target);
        } catch (error) {
          throw ApplyPatchError.io(`Failed to read ${path}`, error);
        }
      } else if (before.present) {
        content = before.content;
      } else {
        throw readingWhatThePatchAlreadyRemoved(`Failed to read ${path}`);
      }
      changes.set(path, { kind: 'delete', content });
      pending.set(path, { present: false });
      continue;
    }
    if (before !== undefined && !before.present) {
      throw readingWhatThePatchAlreadyRemoved(`Failed to read file to update ${path}`);
    }
    const { newContents } = await deriveNewContentsFromChunks(
      target,
      hunk.chunks,
      updateFileMode,
      before?.present === true ? before.content : undefined
    );
    const destination = hunk.movePath === null ? null : resolvePath(hunk.movePath, effectiveCwd);
    const movePath = destination === null ? null : destination.real;
    if (movePath !== null && sameResolvedPath(path, movePath)) {
      throw invalidInput('move source and destination resolve to the same file');
    }
    if (destination !== null && !pending.has(destination.real)) await verifyPatchFileTarget(destination, true);
    changes.set(path, { kind: 'update', movePath, newContent: newContents });
    if (movePath === null) {
      pending.set(path, { present: true, content: newContents });
    } else {
      pending.set(path, { present: false });
      pending.set(movePath, { present: true, content: newContents });
    }
  }

  return { changes, updateFileMode, patch: args.patch, cwd: effectiveCwd };
}
