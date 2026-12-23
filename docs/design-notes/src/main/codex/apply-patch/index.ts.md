# Design notes: `src/main/codex/apply-patch/index.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Port of `codex-rs/apply-patch/src/lib.rs` plus the thin runtime wrapper in
`codex-rs/core/src/tools/runtimes/apply_patch.rs`.

Codex writes to real stdout/stderr because `apply_patch` is also a standalone executable; the
runtime hands it two in-memory buffers and reports `exit_code = failed ? 1 : 0` with
`aggregated_output = stdout + stderr`. This port keeps the buffers and drops the executable.

Codex's `anyhow` contexts are reproduced as the message of a single thrown error, because
`anyhow::Error`'s `Display` prints only the outermost context — and that string is exactly what
Codex writes to stderr, and therefore what the model reads.

## `AffectedPaths`

`AffectedPaths`: file paths affected by applying a patch, preserving the path spelling from the
patch for user-facing summaries.

## `PatchPathResolver`

Resolves a path as spelled in the patch. Throwing here rejects the whole patch.

## `MAX_PATCH_SOURCE_BYTES`

Patch matching holds old and reconstructed text together, so it needs its own budget.

## `verifyPatchFileTarget`

Verification-time file target check.

The runtime is intentionally sequential and can therefore leave earlier hunks committed when a
later filesystem operation fails. The model-facing adapter avoids that ordinary class of partial
patch by running `verifyApplyPatchArgs` first, so destinations have to be validated here too,
before anything is written. Merely checking the source file missed two cases: an Add target that
is already a directory, and a Move destination that is a directory or an oversized file. Both
used to pass verification and fail only after earlier hunks had already landed.

## `sameResolvedPath`

A move needs two distinct filesystem identities; otherwise write-then-remove deletes it.

## `AppliedPatchFileChange`

`AppliedPatchFileChange`.

## `AppliedPatchChange`

`AppliedPatchChange`: a committed file change, preserved in the order it was applied.

## `AppliedPatchDelta`

`AppliedPatchDelta`: the textual file changes actually committed while applying a patch.

## `AppliedPatchDelta > exact`

False once a partial write means the recorded changes may not describe what is on disk.

## `ApplyPatchFailure`

`ApplyPatchFailure`: a failure together with the mutations committed before it was observed.

## `Writer`

Stands in for Codex's `impl std::io::Write`; the runtime always passes in-memory buffers.

## `withContext`

Rust's `.with_context(|| ...)`: replaces the message the caller will see while keeping the
original error reachable as the cause.

## `applyPatch`

`apply_patch`: applies the patch and writes the result to the given buffers.

## `applyPatchWithMode`

`apply_patch_with_mode`.

## `applyHunksWithMode`

`apply_hunks_with_mode`.

## `applyHunksToFiles`

`apply_hunks_to_files`: applies each parsed patch hunk to the filesystem, reporting which files
were added, modified, or deleted.

## `applyHunksToFiles > tryWrite`

A failed write can still have modified the target before surfacing an error (for example by

truncating before ENOSPC), so the accumulated delta is no longer exact when a write fails.

## `applyHunksToFiles`

The destination was already committed before source removal. If the source is proven

unchanged, restore the destination to its exact pre-move state so an EPERM/sharing

violation cannot destroy an existing destination while returning an error. When the

source state is uncertain, keep the destination: removing the only surviving copy

would turn an ambiguous delete into certain data loss.

Never restore a stale preimage over somebody else's newer destination edit. The

rollback snapshot is safe to use only while the destination still contains exactly

what this move wrote.

## `resolveHunkPath`

`Hunk::resolve_path`, routed through the caller's resolver so it can reject a path.

## `printSummary`

`print_summary`: the summary of changes, in git-style format.

## `ApplyPatchExecution`

What `ApplyPatchRuntime::run` produces for the tool layer.

## `executeApplyPatch`

`ApplyPatchRuntime::run`: applies a patch and reports it as if it were an exec call.

A resolver rejection, or any other error raised outside the ported control flow.

## `ApplyPatchFileChange`

`ApplyPatchFileChange`: what verification says a hunk would do, before anything is written.

## `ApplyPatchAction`

`ApplyPatchAction`: the result of verifying a parsed patch.

Codex also carries a unified diff per update for its approval UI; see `file-update.ts` for why
this port does not compute one.

## `PendingFile`

What an earlier hunk in the same patch would have left at a path.

Only paths the patch has already touched appear here. An untouched path is not `absent`; it is
unknown, and is read from disk the way it always was.

## `readingWhatThePatchAlreadyRemoved`

The error the applier would raise on reading a file this patch has already removed.

The applier gets it from the filesystem, which is out of reach here — the file is still on disk
at verification time and reading it would answer with content the applier would never have
seen. Saying which hunk removed it is more use to the model than the ENOENT text it replaces.

## `verifyApplyPatchArgs`

`try_verify_apply_patch_args`: resolves every hunk and works out what it would do.

This is a dry run against the real filesystem, so a delete of a missing file or an update whose
context cannot be located fails here, before any file is touched. Codex reports those failures
to the model as `apply_patch verification failed: {error}` rather than as a patch that ran and
exited non-zero.

One deviation from upstream, and it is the whole of `pending`. Upstream refuses a patch whose
hunks name one path twice — `multiple operations target …` — while upstream's own applier does
no such thing: `apply_hunks_to_files` walks the hunks in order and writes each one before it
reads the next, so a file updated twice, or deleted and re-added, applies exactly as written.
The refusal exists because this verifier was built for an approval UI, where `changes` is keyed
by path and a repeat would silently drop an entry from the list shown to the user. Nothing in
this port shows that list: it runs the verifier as a pre-flight gate in front of that same
applier, so the stricter half decides and a patch the applier would have taken never reaches
it. Three recorded sessions lost a patch that way — one file updated under two `*** Update
File:` headers, and two documents rewritten as a delete followed by an add.

The gate is worth keeping. It is what makes a patch whose last hunk has stale context fail
before the earlier hunks have been written, which is the difference between a refusal and a
half-patched tree. So it stays, and instead stops disagreeing with what it is gating: `pending`
carries what each earlier hunk would have left at a path, and every later hunk on that path
reads from there rather than from disk — the dry-run equivalent of the write the applier does
in between. A repeat is now refused only when the applier would also have failed, and for the
same reason it would have failed.

Note this is sequential and not a merge of the hunks. A second update may edit a line the first
one inserted, and may sit earlier in the file than the first, both of which the single forward
cursor shared by chunks under one header would refuse.

The budget guards a file this call is about to read off disk. A path an earlier hunk in

this patch already wrote has no such read: its content is the patch's own text, which the

tool layer bounded before it ever reached the parser.

A move writes its destination before removing the source. Validate a disk-backed

destination now, while the dry run can still refuse the *whole* patch. A destination an

earlier hunk already created/removed is represented by `pending` and must use that

simulated state instead of re-reading stale disk state.

The applier writes the destination and removes the source, so a later hunk finds the new

text under the new name and nothing under the old one.
