# Design notes: `src/main/sandbox.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Path sandbox. Every filesystem tool goes through here.

Model-facing filesystem results use virtual paths like "/project/src/main.ts". This module
maps them onto real filesystem paths and also accepts native absolute input copied from command
output when it names the same approved tree. Anything outside every approved folder is refused.
The destination decides, not the spelling: a link in one approved folder can lead into another
approved folder, and a native path, a virtual path and the path of the target get one decision
for every order of the approved folders.

This module names the approved folder that covers the destination (`Granted`). It does not make
the later file call safe, because the target can change after the check. Each model-facing file
operation therefore goes through the root operations of `@openclaw/fs-safe` in
`codex/filesystem.ts`, which hold the approved folder open and check the target at use.

Enforcement lives here and there, in code. It is never delegated to prompt text.

## `canonicalRealpath`

Final-path identity, using Windows' native canonicalizer when path spelling is ambiguous.

## `RESERVED_NAMES`

Windows treats these as devices no matter which directory they appear in.

## `RESERVED_ROOT_NAMES`

Root names this app keeps for itself.

`/skills` is the virtual namespace the design reserves for progressive-disclosure skill
files reachable through `read` (`docs/tool-surface.md` §5). Reserving it here rather
than inside `read` is the point: once a user has an approved folder called `skills`,
`/skills/x/SKILL.md` is ambiguous between their disk and ours, and no amount of care in
the reader can undo that. Cheap to reserve now, impossible to reclaim later.

## `Granted`

The approved folder that covers a path, and the path that the operation uses inside it. A caller
passes both, so no operation can receive a path without the folder that permits it.

## `Granted > grant`

Canonical path of the approved folder.

## `Granted > real`

Canonical absolute path on disk.

## `Resolved > virtual`

Normalised virtual path, always "/root/..." with forward slashes.

## `Resolved > root`

The root this path belongs to.

## `normaliseRootName`

Normalises a user-supplied root name into the slug used in virtual paths.

## `uniqueRootName`

Picks a root name derived from a folder that does not collide with existing ones.

## `checkSegment`

Validates one path segment. Traversal/control constraints apply everywhere; Windows also
rejects drive/ADS syntax, reserved device names and names Win32 silently aliases.

":" would open an alternate data stream or a drive-relative path.

## `splitVirtualPath`

Splits a virtual path into validated segments. Windows accepts both native separators.

## `approvedRoots`

An approved folder that is absent, or that now leads to a different place, grants no access.

## `coveredPath`

Invalid filesystem spellings and unavailable roots grant no access.

## `authorizedPath`

"Not found" is told only for a path that an approved folder covers. Every other refusal has one
text, so it does not tell if a path outside the approved folders exists.

## `assertStartingDirectory`

A command has no root operation: the operating system opens its starting directory by path. The
check is therefore made immediately before each spawn.

## `ResolveOptions > allowMissing`

Allow the final path to not exist yet (for create/write). Defaults to false.

## `ResolveOptions > base`

Virtual folder a path without a leading slash is taken to start from — the calling
chat's workspace. Absent means relative paths have nowhere to start and are refused.

Applied by textual prefixing *before* any validation, so a relative path is checked by
exactly the same rules as the absolute path it is shorthand for. In particular `..` is
still refused segment by segment: this cannot climb out of the workspace, let alone out
of the root, because there is no point at which a traversal is normalised away first.

## `isAbsoluteVirtualPath`

True for a path that names its root, rather than starting from somewhere already known.

## `NATIVE_PATH`

A drive-letter path or a UNC share — what Windows itself prints and the model copies.

## `isNativeWindowsPath`

True when a model-supplied path is an absolute native Windows path.

## `isNativePosixPath`

POSIX absolute paths and virtual paths both begin with `/`. A first segment that
names an approved root ordinarily denotes the virtual namespace. Exception: a
pathname lying under the approved root's *native* absolute path is native, even
when that path starts with the same segment. For example, with root `home` at
`/home/dzack`, `/home/gitclones/...` is virtual but `/home/dzack/gitclones/...`
is native. Without this distinction, adding the `home` root makes existing
native paths in shell output silently resolve to `/home/dzack/dzack/...`.

## `toVirtualPath`

Converts a real path back into the virtual path the model sees.

## `resolveRoot`

Resolves a root by name only, for tools that operate on a whole root.
Returns the canonical root path.

## `validateNewRoot`

Validates a folder the user picked in the UI before it becomes a root.
Rejects network paths, a whole drive or filesystem, and a folder that is already approved. A folder
that contains or lies in an approved folder is accepted.

UNC paths bring credential-delegation and latency surprises we do not want to

reason about; a mapped drive letter works and is explicit.

## `strayVirtualPath`

A virtual path written inside a shell command, which nothing will translate.

`exec_command` resolves `cwd` and hands `cmd` to PowerShell verbatim — it has to, since
a command is a program and not a path, and rewriting text inside one would corrupt
quoting, regexes and URLs the moment it guessed wrong. But every other field of every
other tool takes virtual paths, and the sandbox refuses native ones outright, so the
model is taught exactly one path dialect and then meets one field that does not speak
it. Path-taking fields can normalize a native path, but command text is an opaque program
and cannot be rewritten safely. What the model wrote was `/project/example/...`, and PowerShell reads a leading
slash as the root of the current drive: the command ran against `C:\project\...`, did not
exist, and failed in a way that looks like a missing folder rather than a wrong dialect.

So the one field that cannot translate says so instead of running. Only a `/name/…`
whose first segment is an approved root is claimed — that is the form that is certainly
a virtual path and certainly wrong here, while `de/example/doppel` inside a regex or
`https://host/example` are left alone because neither starts at a boundary a virtual path
can start at.

## `strayVirtualPath > candidate`

A candidate must start the string or follow whitespace or an opening quote/bracket:

anything else in front of it means it is part of a longer token, not a path.

## `strayVirtualPath`

An approved root named `home` is also the first component of native

paths such as /home/dzack/.... Those commands must not be refused as

virtual-path mistakes: the command tool receives native paths verbatim.

Apply exactly the same native/virtual disambiguation as resolvePath().
