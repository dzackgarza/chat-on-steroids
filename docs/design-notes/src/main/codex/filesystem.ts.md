# Design notes: `src/main/codex/filesystem.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Codex's filesystem primitives.

Ported from `codex-rs/exec-server/src/local_file_system.rs` (`DirectFileSystem`, the
unsandboxed backend behind every `fs/*` JSON-RPC method), `codex-rs/exec-server/src/
regular_file.rs`, and the bounded walk plus its limits from `codex-rs/file-system/src/lib.rs`.

Substitutions:

- Codex addresses files by `PathUri` and converts to an absolute path at every call. Here a
  path comes as `Granted`: the approved folder and the absolute path in it. `pathByteLength`
  stands in for `PathUri::to_string().len()` in the walk's response-size accounting.
- Every operation runs in a root of `@openclaw/fs-safe` that is opened on the approved folder.
  The library refuses a target that changed or that leads out of the folder at the time of use.
  Its size limit is off and hard links are allowed, because Core reads both kinds of file.
- The native part of the library is required: without it the library uses weaker path checks.

## `MAX_READ_FILE_BYTES`

Codex's `MAX_READ_FILE_BYTES`, used only by the primitive that materializes a whole file.

Keep this distinct from model-visible output budgets. `readFile` really does allocate the
complete byte buffer, so it keeps Codex's 512 MiB ceiling. Callers that only need part of a
large file use `readFileStream`, which never materializes the whole file and is bounded by the
caller's own output/work budget instead. Lowering this primitive to 64 MiB silently broke
otherwise valid Codex-style reads and every adapter built on `readFileText`.

## `FILE_READ_CHUNK_SIZE`

`FILE_READ_CHUNK_SIZE`.

## `invalidInput`

`io::Error::new(ErrorKind::InvalidInput, ...)`, carrying the errno our callers expect.

## `FileMetadata`

`FileMetadata`.

## `FileMetadata > size`

Size in bytes.

## `ReadDirectoryEntry`

`ReadDirectoryEntry`.

## `WalkOptions`

`WalkOptions`: bounds for a recursive filesystem walk.

## `WalkOptions > maxDepth`

Maximum directory depth below the root that may be traversed.

## `WalkOptions > maxDirectories`

Maximum number of directories that may be traversed, including the root.

## `WalkOptions > maxEntries`

Maximum number of directory entries that may be examined.

## `WalkOptions > pruneHiddenDirectories`

Whether directories whose names start with `.` should be returned but not traversed.

## `WalkOptions > pruneDirectory`

Returns true for a directory that should be reported but not descended into.

The one addition to Codex's `WalkOptions`. Codex only ever walks with a specific job in
mind, so it never needed a general skip list; `read` has always skipped build and
dependency folders when expanding a glob, and without this the entry budget would be spent
inside `node_modules` before reaching the files the caller asked for.

## `WalkEntry`

`WalkEntry`.

## `WalkError`

`WalkError`: a descendant that could not be inspected during a walk.

## `WalkOutcome`

`WalkOutcome`: entries and recoverable errors collected by a bounded walk.

## `systemTimeToUnixMs`

`system_time_to_unix_ms`, including its "unrepresentable means zero" fallback.

## `pathByteLength`

`PathUri::to_string().len()`, measured the way Rust measures a `String`.

## `openFileForRead`

`regular_file::open`: opens a path for reading and refuses anything that is not a real file.

## `readFile`

`DirectFileSystem::read_file`, with the same size check on both sides of the read.

`maxBytes` lets a narrower transport impose its own ceiling on the *opened handle* instead of
doing a racy metadata check and then falling back to this primitive's much larger 512 MiB cap.

## `readFile > limit`

`take(MAX + 1)`: one byte past the cap is read so a file that grew since the stat is

caught by the second check rather than silently truncated.

## `readFileStream`

`DirectFileSystem::read_file_stream`: the same gated open, delivered in bounded chunks.

This is the primitive for reading part of a file. `readFile` has no partial form -- it reads
to the end or fails -- so anything with a byte budget streams instead and stops when it is
spent.

## `readFileText`

`ExecutorFileSystem::read_file_text`: `read_file` plus a strict UTF-8 decode.

## `writeFile`

`DirectFileSystem::write_file`.

The root operation creates a new file and its folders. It replaces an existing file with a new
one, which breaks hard links, permissions and open watchers. An existing file is therefore opened
in place, and its identity is compared with the file that the root operation admitted before the
first byte changes.

## `getMetadata`

`DirectFileSystem::get_metadata`. Links were followed when the path was resolved.

## `readDirectory`

`DirectFileSystem::read_directory`, with one sandbox-facing hardening at the directory edge.

Following a child symlink here merely to classify it lets a directory listing learn metadata about
a target outside the approved root. Links stay opaque at enumeration time; explicit access to one
is resolved and checked separately.

## `remove`

`DirectFileSystem::remove`.

## `reserveWalkResponseBytes`

`reserve_walk_response_bytes`.

## `pushWalkError`

`push_walk_error`.

## `walk`

`walk_via_directory_reads`: a breadth-first walk built only from `read_directory` and
`get_metadata`.

Every limit is a stopping condition rather than an error. Hitting one sets `truncated` and
returns what was collected so far, so a caller always gets a usable partial answer.

The directory itself is a valid result at the depth boundary, but its children were

deliberately not inspected. Returning truncated=false here made recursive `read` globs

silently claim "no matches" for files deeper than MAX_WALK_DEPTH. We cannot know that

the skipped subtree is empty without traversing it, so reaching the boundary is a

conservative truncation signal.
