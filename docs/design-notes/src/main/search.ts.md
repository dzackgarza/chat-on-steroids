# Design notes: `src/main/search.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Filename and content search.

Deliberately no index: a bounded walk with sensible
exclusions, an early exit at maxResults and a wall-clock budget keeps real source
trees fast enough while leaving the app a single self-contained download. Every
search reports whether it stopped early so the model knows to narrow the scope.

## `DEFAULT_EXCLUDES`

Skipped by default because they are large and rarely what anyone means. The model
can search them by passing an explicit exclude list (including an empty one), so
nothing is permanently unreachable.

User-profile/tooling trees that are useful when explicitly opened, but extremely

noisy when a model recursively searches a broad root such as a home directory.

Because exclusions apply only to child folders, explicitly searching inside one

of these paths still works normally.

Packaged application output is generated and routinely contains hundreds of

Electron/runtime files. Source lives elsewhere and should win the default budget.

## `MAX_CONTENT_FILE_BYTES`

Files above this are deliberately not fed into content matching; callers must be told.

## `SearchHit > real`

Identifies one file that two approved folders reach by different virtual names.

## `SearchHit > line`

Present for content matches only.

## `SearchHit > text`

Trimmed matching line, for content matches only.

## `SearchOutcome > stoppedBecause`

Why the search stopped early, if it did.

## `SearchRequest > deadline`

Absolute whole-tool deadline shared by every approved root.

## `globToRegExp`

Translates a glob into a regex. Supports *, ?, ** and nothing else, on purpose.

"**/" spans zero or more directories; a bare "**" spans anything.

## `compileIncludeMatcher`

A pattern with no slash is conventionally matched against the file name alone.

## `ripgrepIncludeGlob`

Translate the connector's deliberately small glob grammar into ripgrep's richer grammar.

These are the only metacharacters the connector itself promises.

Ripgrep assigns extra meaning to these; the connector treats them literally.

## `ripgrepExcludeGlob`

Converts the connector's folder-name exclude syntax to ripgrep's glob syntax.

Excludes are deliberately much simpler than globs: a folder name is literal, except for one
optional trailing `*` meaning "this name prefix". The JS fallback enforces exactly that and is
case-insensitive, so passing the raw text to `rg --glob` was wrong in two ways: stored casing
such as `BUILD` bypassed `build`, and characters such as `[` acquired glob semantics. Escape
every glob metacharacter in the literal part and use `--iglob` for parity.

## `confirmHits`

Ripgrep is a separate process that opens files by path, so its input can change during the
search. A hit is shown only when the same line is read again through the approved folder.

## `searchWithRipgrep > searches`

`begin` is emitted once per file that *has* a match, so counting it reported

matches, not coverage. The summary is the only event that knows how many files

were actually searched.

## `searchWithRipgrep > consider`

Killing the child does not stop this. The pipe already holds whatever ripgrep

wrote before the signal landed, and every buffered line still arrives here, so

without this guard a maxResults of 3 could return 9.

## `searchWithRipgrep > rawPath`

With a target of "." and cwd set, ripgrep reports paths as ".\README.md". Left

alone that becomes "/root/./README.md" and no caller can match it against the

path it asked about.

## `searchWithRipgrep`

rg uses 1 for "no matches". A deliberate limit/time kill can return any code.

Never surface rg's raw stderr here. For an exact file it can echo the hidden native

approved-root path after a rename/ACL race; the model only needs the backend verdict.

## `search > directoryHead`

Queue head cursor rather than Array.shift(): a broad tree can enqueue thousands of

directories, and shifting the front reindexes the whole remaining array on every BFS

step. Keeping the same append-only breadth-first order makes traversal O(n) instead of

adding an avoidable O(n²) queue-management term.

## `searchOneFile`

Ripgrep deliberately ignores glob filters when the search target is one explicit file.

Apply the connector's include contract before selecting either backend so both paths agree.

Both the bundled-rg path (`--max-filesize`) and the JS fallback intentionally skip files

above this ceiling. For an explicitly named file, returning plain "No matches" is false:

the file was never searched. Surface the stop reason before either backend can hide it.

## `decodedLines`

A file with no newlines would otherwise grow `carry` without bound.
