import { ApplyPatchError } from './errors.js';
import type { UpdateFileChunk } from './hunk.js';
import type { ApplyPatchFileUpdateMode } from './mode.js';
import { seekSequence } from './seek-sequence.js';
import { SourceFile, type Replacement } from './text-file.js';
import { readFileText } from '../filesystem.js';
import type { Granted } from '../../sandbox.js';

export interface AppliedPatch {
  originalContents: string;
  newContents: string;
}

export async function deriveNewContentsFromChunks(
  target: Granted,
  chunks: readonly UpdateFileChunk[],
  updateFileMode: ApplyPatchFileUpdateMode,
  baseContents?: string
): Promise<AppliedPatch> {
  let originalContents: string;
  if (baseContents !== undefined) {
    originalContents = baseContents;
  } else {
    try {
      originalContents = await readFileText(target);
    } catch (error) {
      throw ApplyPatchError.io(`Failed to read file to update ${target.real}`, error);
    }
  }

  let newContents: string;
  if (updateFileMode === 'normalize_to_lf') {
    const originalLines = originalContents.split('\n');

    if (originalLines.at(-1) === '') originalLines.pop();

    const replacements = computeReplacements(originalLines, target.real, chunks, updateFileMode);
    const newLines = applyReplacements(originalLines, replacements);
    if (newLines.at(-1) !== '') newLines.push('');
    newContents = newLines.join('\n');
  } else {
    const sourceFile = SourceFile.parse(originalContents);
    const originalLines = sourceFile.lineTexts();
    const replacements = computeReplacements(originalLines, target.real, chunks, updateFileMode);
    sourceFile.applyReplacements(replacements);
    newContents = sourceFile.intoContents();
  }

  return { originalContents, newContents };
}

function computeReplacements(
  originalLines: readonly string[],
  path: string,
  chunks: readonly UpdateFileChunk[],
  updateFileMode: ApplyPatchFileUpdateMode
): Replacement[] {
  const replacements: Replacement[] = [];
  let lineIndex = 0;

  for (const chunk of chunks) {
    if (chunk.changeContext !== null) {
      const contextLine = chunk.changeContext;
      const index = seekSequence(originalLines, [contextLine], lineIndex, false, updateFileMode);
      if (index === null) {
        throw ApplyPatchError.computeReplacements(`Failed to find context '${contextLine}' in ${path}`);
      }
      lineIndex = index + 1;
    }

    if (chunk.oldLines.length === 0) {
      let insertionIndex: number;
      if (updateFileMode === 'normalize_to_lf') {
        insertionIndex = originalLines.at(-1) === '' ? originalLines.length - 1 : originalLines.length;
      } else {
        insertionIndex = originalLines.length;
      }
      replacements.push([insertionIndex, 0, [...chunk.newLines]]);
      continue;
    }

    let pattern: readonly string[] = chunk.oldLines;
    let newSlice: readonly string[] = chunk.newLines;
    let found = seekSequence(originalLines, pattern, lineIndex, chunk.isEndOfFile, updateFileMode);

    if (found === null && pattern.at(-1) === '') {
      pattern = pattern.slice(0, pattern.length - 1);
      if (newSlice.at(-1) === '') newSlice = newSlice.slice(0, newSlice.length - 1);
      found = seekSequence(originalLines, pattern, lineIndex, chunk.isEndOfFile, updateFileMode);
    }

    if (found === null) {
      throw ApplyPatchError.computeReplacements(
        `Failed to find expected lines in ${path}:\n${chunk.oldLines.join('\n')}`
      );
    }

    const startIndex = found;
    if (updateFileMode === 'normalize_to_lf') {
      replacements.push([startIndex, pattern.length, [...newSlice]]);
    } else {
      let oldStart = 0;
      let newStart = 0;
      for (const [oldContext, newContext] of chunk.contextLineIndices) {
        if (oldContext >= pattern.length || newContext >= newSlice.length) break;
        if (oldStart !== oldContext || newStart !== newContext) {
          replacements.push([
            startIndex + oldStart,
            oldContext - oldStart,
            newSlice.slice(newStart, newContext)
          ]);
        }
        oldStart = oldContext + 1;
        newStart = newContext + 1;
      }
      if (oldStart !== pattern.length || newStart !== newSlice.length) {
        replacements.push([startIndex + oldStart, pattern.length - oldStart, newSlice.slice(newStart)]);
      }
    }
    lineIndex = startIndex + pattern.length;
  }

  replacements.sort((left, right) => left[0] - right[0]);

  return replacements;
}

function applyReplacements(lines: readonly string[], replacements: readonly Replacement[]): string[] {
  const result = [...lines];
  for (let index = replacements.length - 1; index >= 0; index--) {
    const [startIndex, oldLength, newSegment] = replacements[index] as Replacement;

    for (let removed = 0; removed < oldLength; removed++) {
      if (startIndex < result.length) result.splice(startIndex, 1);
    }

    result.splice(startIndex, 0, ...newSegment);
  }

  return result;
}
