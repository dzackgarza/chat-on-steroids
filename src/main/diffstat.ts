/**
 * Logical line add/remove counts for the activity timeline.
 * Trim equal ends, then delegate the shortest insert/delete script to jsdiff.
 * The residual-size and edit-distance limits preserve the existing exactness policy.
 */
import { diffArrays } from 'diff';

const EXACT_BLOCK_LINE_LIMIT = 1500;
const LARGE_BLOCK_EDIT_LIMIT = 512;

export interface LineDelta {
  added: number;
  removed: number;
  /** False when the numbers came from a real diff, true when they were bounded. */
  approximate: boolean;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r\n|\n|\r/);
  // A trailing newline produces one empty element that is not a real line.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Added and removed line counts between two versions of the same text. */
export function lineDelta(before: string, after: string): LineDelta {
  if (before === after) return { added: 0, removed: 0, approximate: false };

  const oldLines = splitLines(before);
  const newLines = splitLines(after);

  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }
  let end = 0;
  while (
    end < oldLines.length - start &&
    end < newLines.length - start &&
    oldLines[oldLines.length - 1 - end] === newLines[newLines.length - 1 - end]
  ) {
    end++;
  }

  const oldBlock = oldLines.slice(start, oldLines.length - end);
  const newBlock = newLines.slice(start, newLines.length - end);

  // One side empty means a pure insertion or deletion, which needs no diff at all.
  if (oldBlock.length === 0 || newBlock.length === 0) {
    return { added: newBlock.length, removed: oldBlock.length, approximate: false };
  }
  // Small residual blocks are always exact; their maximum possible edit distance
  // is the sum of their lengths. For large blocks retain the sparse-edit bound.
  const maxEditLength =
    oldBlock.length > EXACT_BLOCK_LINE_LIMIT || newBlock.length > EXACT_BLOCK_LINE_LIMIT
      ? LARGE_BLOCK_EDIT_LIMIT
      : oldBlock.length + newBlock.length;
  // diffArrays compares the existing logical-line tokens without treating an
  // added final newline or a change of line-ending convention as a content edit.
  const changes = diffArrays(oldBlock, newBlock, { maxEditLength });
  if (!changes) return { added: newBlock.length, removed: oldBlock.length, approximate: true };

  let added = 0;
  let removed = 0;
  for (const change of changes) {
    if (change.added) added += change.count;
    if (change.removed) removed += change.count;
  }
  return { added, removed, approximate: false };
}

/** "+18 −4", "+214", "−83", or null when nothing changed. */
export function formatDelta(delta: { added: number; removed: number }): string | null {
  const parts: string[] = [];
  if (delta.added > 0) parts.push(`+${delta.added}`);
  if (delta.removed > 0) parts.push(`−${delta.removed}`);
  return parts.length === 0 ? null : parts.join(' ');
}
