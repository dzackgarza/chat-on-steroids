# Design notes: `src/main/reuse-gate.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

A patch that mints a new definition or code file must show the search that ruled out reuse.

The recurring failure: "I couldn't immediately find X" (often without searching at all)
becomes "I will write a custom Y", and the repository accumulates parallel classes, helpers
and files for things it already owns. Repository rules already say "search before adding";
nothing made a chat do it. So a patch that adds a new top-level name (class, function,
method, Lean declaration, …) or a new code file is refused unless it carries `reuse_search`:
for every minted name, the searches run, what they found, and why none of it is reused.

Each listed search must be one this conversation actually ran — a `read` path glob,
a `find` call, or a search command (rg, grep, git grep, fd, ast-grep, probe, …) through `exec_command`. A search for the
new name itself does not count: nothing can be found under a name that was just invented.
The app checks that the searches happened; whether they were adequate is read by whoever
reviews the record, which the session recorder keeps with the patch arguments.

Shell commands are watched too. Around every `exec_command` / `write_stdin` the workspace's
Git tree is compared with the commit from before the command, or Git's empty tree when
that repository is genuinely unborn. A commit or first reference made inside the command
hides nothing. The verified fast-forward exception is described under
`noteCommandMinted`. A name minted with no record becomes pending, and every
tool except reading ones and an `apply_patch` carrying `reuse_search` is refused until
that existing patch operation supplies the verified entries (a separate tool would change the connector's
published shape, which ChatGPT does not re-discover mid-conversation).

## `ReuseSearchEntry > names`

The new names (or new file paths) this entry accounts for.

## `ReuseSearchEntry > searched`

Searches actually run in this chat, quoted as run: a read glob, find query or search command.

## `ReuseSearchEntry > found`

Existing code the searches turned up, with paths; "nothing relevant" if they found none.

## `ReuseSearchEntry > why_new`

Why none of what was found is reused or extended instead.

## `accounted`

Per conversation: names covered by an accepted record, and names minted by a command with none.

## `noteSearch`

Records a search this conversation ran. `read` path globs and `find` arguments count;
commands count only when they search. Literal file reads do not become search receipts.
The read tool remains exposed when command capability hides find, so a pending command
can recover through a real repository search without admitting arbitrary shell execution.

## `mintedNames`

New code files and definition names a patch introduces, excluding tests and protocol methods.

## `DEFINITION_WORDS`

Words that only shape a definition search (`def\s+foo`), never a concept searched for.

## `searchTerms`

The words a search looks for. A quoted argument is the pattern; otherwise a command's first
positional argument after the search tool is, and a `find` query is its own pattern. Regex
escapes (`\s`, `\b`) and alternation are separators, so `'cokernel|elementary_divisors'`
yields both words rather than one opaque string.

For read globs, only the globbed portion and following path components supply terms;
fixed directory prefixes and file extensions do not turn an invented-name search
into a concept search. The real recovery regression verifies this refusal as well.

## `SearchVerdict`

Why one quoted search does or does not count. A search for the invented identifier itself
proves nothing, so a search counts only if it looks for at least one word that is not a new
name. A broader search that merely includes a new name among other terms counts: a helper
named `cokernel` does not make searching `cokernel|elementary_divisors` a search for itself.

## `countingSearches`

The most recent searches this chat ran that would count, quoted as recorded.

## `quotableSearches`

What the chat can quote next, or the exact call that gives it something to quote.

## `reuseGateRefusal`

Null when the patch may proceed; otherwise the refusal text.

## `settlePendingThroughPatch`

Lets an apply_patch reuse_search also settle names a shell command minted. Null on success.

## `Snapshot`

------------------------------------------------------------------ shell-made definitions

## `GitOutcome`

A git invocation's outcome as data: its exit status is the answer, not an exception.

## `runGit`

These Git commands observe the repository. Native optional locking is disabled for them
so a diff does not refresh and rewrite the user's index as a side effect of observation.
This does not change the user's command, hooks or contribution workflow.

## `git`

A git command that must succeed: every fleet workspace is a git repository.

## `gitHead`

A verified commit remains the ordinary baseline. An unborn baseline requires a valid
symbolic HEAD naming a local branch and Git's explicit missing-reference result from
[`show-ref --exists`](https://git-scm.com/docs/git-show-ref). A corrupt reference, missing
HEAD, detached missing object, or failed lookup is an error, never an empty repository.
Patch admission uses the same distinction; an unborn repository has no committed
definition to exempt from the existing search requirement.

## `alreadyDefined`

The names among `candidates` that some tracked file at `rev` already defines. Defining one of
those again is an override or extension of an existing API (Sage's one(), zero(), _repr_ …),
not a new concept, so it is not minting. New file paths are never filtered.

## `alreadyDefined > outcome`

git grep's exit status is the domain answer: 0 = some are defined, 1 = none are.

## `worktreeMinted`

Definition names and new code files in the working tree relative to `base`.

## `snapshotBeforeCommand`

Taken before a shell command runs in a workstream. Null when there is nothing to watch.

No claimed workstream (the emergency recovery path) or no workspace: nothing to watch.

A genuine unborn workspace still gets a complete snapshot. Its comparison tree is computed
by native [`hash-object -t tree --stdin`](https://git-scm.com/docs/git-hash-object) with
empty input and without `-w`; no commit, reference, object, index entry or workflow is
created. The existing Git diff and untracked-file reader retain the same definition checks.

## `noteCommandMinted`

After the command: names it minted with no record become pending for this conversation.

The baseline advances only across one new native merge/pull fast-forward reflog record,
with the prior full record still immediately behind it, verified old-to-new ancestry,
and the new revision reachable from a remote tracking branch. A commit, multiple HEAD
transitions or missing provenance retains the original baseline. Uncommitted changes
after an accepted import are still checked against the imported revision. This prevents
normal fetch/fast-forward imports from being attributed as authored definitions while
retaining enforcement for edits committed inside the command.

An unborn snapshot has no prior HEAD reflog. Establishing its first reference does not
qualify for that exception: both the final diff and existing-definition lookup retain
the original empty-tree baseline, even if the incoming commit already defines a newly
written local name.

## `reusePendingRefusal`

Refusal while shell-minted names await their record; null otherwise.

The record for shell-made names travels on the next apply_patch. A valid context-only
hunk can carry that record without introducing an unrelated source or comment edit.

## `acceptReuseRecord`

Accepts a verified record for pending names through the existing apply_patch operation.
The real MCP/Git/filesystem regression is `scripts/test-reuse-gate.ts`; it checks import
admission, authored-commit refusal, rejection of an unperformed search, and recovery
after an actual exposed read-glob search before the next real file write.

`scripts/test-native-primary-workspace.ts` uses native `node:test` reporting and a real
unborn Git workspace. It preserves the claim/rules/recorder/replacement checks, verifies
authored and index bytes, and exercises command and patch reuse enforcement. Corrupt
references and missing HEAD must reject execution. Its first-HEAD case imports an existing
immutable source commit, writes a new local definition and establishes that first reference
through Git. The imported definition must not hide the local addition from the original
snapshot. It creates no fixture commit and changes no hooks or workflow state.
