# Design notes: `src/main/codex/apply-patch/file-update.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Port of `codex-rs/apply-patch/src/file_update.rs`.

Codex also derives a unified diff here (via the `similar` crate) for its approval UI and patch
events. Nothing in that path is model-visible and neither system is in scope, so this port
keeps only `derive_new_contents_from_chunks` — the half that decides what the file becomes and
produces every content-related error the model sees.

## `AppliedPatch`

`AppliedPatch`.

## `deriveNewContentsFromChunks`

Return *only* the new file contents (joined into a single string) after applying the chunks to
the file at `path`.

`baseContents` is a deviation from upstream, which always reads the file. Upstream's applier
calls this once per hunk and writes in between, so a second `*** Update File:` hunk for one
path reads back what the first one wrote. `verifyApplyPatchArgs` dry-runs the same hunks
without writing anything, and passes that intermediate text here instead so the two agree; see
the comment on the repeat in `index.ts`. Every other caller omits it and reads from disk.

Drop the trailing empty element that results from the final newline so that line counts

match the behaviour of standard `diff`.

## `computeReplacements`

Compute a list of replacements needed to transform `originalLines` into the new lines, given
the patch `chunks`. Each replacement is returned as `[startIndex, oldLength, newLines]`.

If a chunk has a `changeContext`, we use seekSequence to find it, then adjust our

`lineIndex` to continue from there.

## `computeReplacements > insertionIndex`

Preserve the legacy split representation's handling of a final empty line. `SourceFile`

only exposes real source lines, so its insertion point is always after the final line.

## `computeReplacements > pattern`

Otherwise, try to match the existing lines in the file with the old lines from the chunk.

In many real-world diffs the last element of `oldLines` is an *empty* string representing

the terminating newline of the region being replaced. That sentinel is not present in

`originalLines`, so if a direct search fails and the pattern ends with an empty string,

retry without that final element.

## `computeReplacements > oldStart`

Context lines occur in both sides of a patch chunk. Keep those original lines in place so

their exact contents and terminators survive, especially when the file has mixed line

endings.

## `computeReplacements`

A trailing empty context line can be removed from `pattern` and `newSlice` above when

it represents the final newline.

Rust's `sort_by_key` is stable, as is `Array.prototype.sort`.

## `applyReplacements`

Apply the `[startIndex, oldLength, newLines]` replacements to `lines`, returning the modified
file contents as an array of lines.

We must apply replacements in descending order so that earlier replacements don't shift the

positions of later ones.

Remove old lines.

Insert new lines.
