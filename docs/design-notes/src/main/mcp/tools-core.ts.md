# Design notes: `src/main/mcp/tools-core.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The Core connector: reading, changing and running code on this PC.

Seven tools at the absolute maximum, and usually five. That number is the design (see
`docs/tool-surface.md` §3): a no-query discovery pull against this connector returns
every schema here at once, so the surface is sized for the worst case rather than for
the case where the harness happens to ask a narrow question.

What used to be forty-five tools did not become seven by dropping capability. It became
seven by separating *primitives* from *procedures*: `exec_command` can run git, so `git`
is a skill rather than a tool; `read` can open a directory, a text file or an image,
because those are three shapes of one question. Anything that reads as "and also, for
this special case…" belongs in a skill over these primitives, not in a schema every
conversation pays for.

## `REUSE_SEARCH_SCHEMA`

A reuse record: for each new name, the searches run, what they found and why none is reused.

## `MAX_DIR_ENTRIES`

Entries one `read` of a directory returns before it says it stopped.

## `MAX_GLOB_MATCHES`

Files one glob may expand to. A pattern is a convenience, not a way to bulk-read a repo.

## `MAX_READ_TARGETS`

Files a single `read` call may touch after every path and glob is expanded.

## `GLOB_SCAN_LIMIT`

Entries a glob walk will look at before giving up on the pattern.

## `int32Number`

Codex advertises these as JSON Schema `number`, but serde still deserializes them into

integer Rust types. Refinements preserve the model-visible number schema while rejecting

values Rust would reject before the handler runs.

## `toolchainLogged`

Whether the one-time note about a discovered toolchain has already been logged.

## `execChildEnvironment`

The environment `exec_command` hands its child.

Built through `normalizeEnvironment` rather than by spreading `process.env`, because
`ensureDevToolchain` has to edit PATH and env.ts exists precisely to stop a second
spelling of it appearing beside the first. `applyUnifiedExecEnv` stays last so the Codex
pager/colour contract is still the final word, exactly as it was before.

## `execChildEnvironment > env`

Start from the one shared child-process environment contract. Rebuilding only the PATH

casing fix here looked equivalent but quietly dropped two security/correctness guarantees

that `childEnv()` already owns: connector secrets are stripped before the child can read

them, and the bundled ripgrep directory is put on PATH (plus Windows' irreducible system

paths are repaired when the parent environment is sparse). Unified exec used to bypass

all three, so `exec_command` was the one launcher that could leak OPENAI_API_KEY and could

fail to find the very rg binary the app ships. Extend the shared environment only with the

dev-toolchain discovery that is specific to this surface.

## `registerCoreTools`

Each occurrence uses the operating system's actual cron service to start

a wholly NEW ChatGPT conversation with its own workstream claim. This is

independent of the preceding same-chat cron mode.

User-directed cron mode is an alternative to automatic workstream continuation.

The normal workstream claim authenticates management; the pinned browser route

is separately proven by the recorded CURRENT claim line before any timer is set.

------------------------------------------------------------------- read

Registered whenever any of the three reading permissions is on, because one tool now

answers all three questions. Which of them a given path actually gets is decided per

path below, so a user who granted metadata but not content still gets exactly that.

A line range asked for once and quietly dropped is worse than a refusal: the

reply looks like an answer, every file arrives from line 1 whether or not that

was asked for, and nothing says the range went away. That objection is about *silence*, not

about the range itself — so the range is now honoured for every file and said

out loud, which was the only outcome that discarded neither the caller's intent

nor the truth. Each section header already states `lines X-Y of Z`, so a file

shorter than the range cannot be mistaken for a complete read.

Refusing instead was the single largest source of rejected calls in the recorded

sessions, and every one of them was a caller that had already said what it

wanted. Globs are still resolved first, since one pattern is what usually turns

a single-path call into a multi-path one.

One stale or missing path must not destroy the useful reads. The requested

virtual path is safe to echo; friendlyError never exposes real paths.

Count what was actually read, not every target that merely was not observed to

fail. Once the aggregate output cap is exhausted the remaining targets are never

attempted; `targets.length - failures` therefore counted those unread paths as

successful results. That made session evidence claim more files than the response

contained, which is especially misleading in the telemetry used to audit tool

reliability. `successes` advances only after readOne returned a real section.

Partial multi-read is intentionally useful: one stale path must not discard the

files that did resolve. But zero successful explicit targets is not a successful

read. Returning ok(text) in that case made Activity record the call as healthy

even though the model received nothing except ERROR sections, biasing the very

error-rate telemetry used to find tool problems.

-------------------------------------------------------------- view_image

------------------------------------------------------------------- find

Only when commands are unavailable. With `exec_command` present, ripgrep through the

shell is strictly better than anything this can offer, and a seventh Core schema that

duplicates a capability the model already has is exactly the kind of weight this

surface exists to refuse.

`reg.findExposed` rather than `!exposedCaps.command && exposedCaps.search`: the second

form reads a monotonically widening value, so switching command execution on mid-run

would delete `find` from under a cached tool list. The decision is frozen for the life

of the endpoint instead, which is the same rule every other tool here follows.

------------------------------------------------------------- apply_patch

This connector exposes one local environment. Current Codex accepts the hidden

`*** Environment ID:` preamble only when spec_plan enabled multi-environment

selection; in the single-environment case the handler rejects it verbatim.

------------------------------------------------------- exec / write_stdin

## `registerCoreTools > commandNotes`

Does only what the shell itself would have done — today, expanding a bare filename

glob PowerShell hands to a native program uninterpreted. Anything it does not

understand reaches the shell exactly as the model wrote it. A listing is read

lazily from the resolved workdir or one validated relative child directory, so a

command with no eligible glob in it never touches the disk here.

Normalize first, bind second, and the order is load-bearing. The normalizer

recognises ripgrep by its leading program token; binding rewrites that token into

`& '<path>\rg.exe'`, which the normalizer does not read as ripgrep at all. Running

the bind first therefore silently switched off glob and brace expansion for every

ordinary `rg` call — the single failure this file exists to prevent — while looking

entirely correct. Binding only ever replaces the program token, so it composes

cleanly on top of an already-expanded argument list.

Repair before normalising, because everything downstream reads this line by its

quotes. A command carrying a bash-style backslash-quote has no coherent quoting

to read: the normalizer would tokenize past the end of an argument the shell was

going to reject outright. Repairing first means the rest of the pipeline sees a

line PowerShell can actually parse, and a line it cannot repair is left exactly

as written for the shell to refuse and the hint to explain.

## `registerCoreTools > boundCommand`

Shell functions/aliases can resolve before applications on PATH. The app deliberately

ships ripgrep, parses rg's flags against that exact version, and puts it first on child

PATH, so a shadowing `rg` is not a harmless customization: it breaks the normalizer's

assumptions and makes exit-code attribution unknowable. Bind ordinary bare rg/ripgrep

invocations to the shipped executable on PowerShell and POSIX shells.

## `registerCoreTools > useLoginShell`

PowerShell profiles are user-custom startup programs. Loading them for every

connector command adds arbitrary output/aliases and can spend seconds on network

profile work before the requested command even begins. Keep explicit login=true,

but make the deterministic/no-profile path the Windows default.

## `registerCoreTools`

Process ids are deliberately small/reusable, while chat ownership lives in a

separate registry from the Codex process manager. An exited session may be

evicted by the manager without passing through write_stdin, so its old owner row

can outlive the reservation. Clear that row at the *new allocation boundary*,

before the child is inserted into the manager. Otherwise a recycled numeric id

briefly authorizes the old chat to write/interrupt the new chat's process during

this exec_command's initial yield, before noteExecOwner below publishes the new

owner. No caller should own a brand-new id until this call actually returns it.

Current Codex intercepts an explicit `apply_patch` shell invocation before spawning

the shell process. The parser is the port of apply-patch/src/invocation.rs and uses

the same tree-sitter-bash grammar/query as upstream.

## `registerCoreTools > output`

`exec_command.rs` converts a successful intercepted patch into an

ExecCommandToolOutput with zero wall time and no process/exit/chunk metadata.

## `registerCoreTools`

The admitted workstream claim owns every continuing process. Browser/request

correlation is recorder metadata only and does not participate in process authority.

## `registerCoreTools > batchSections`

A search that found nothing exits 1 and has not failed. Recording it as an

error made a session's error count meaningless; see exec-hints.ts for why this

cannot launder a real failure. `benign` only ever *withholds* the error mark —

it never turns a genuine non-zero exit into a success.

A batch has one exit code and several commands, so the single-command classifier

cannot be handed the wrapper script — it would be asking whether a `for` loop is a

search. Classify each section on its own command and its own output instead. This

matters most for the case batching exists to serve: several ripgrep searches, where

"no matches" is exit 1 and reporting the batch as failed is what makes a model run

the whole thing again. Require a complete set of sections, so a truncated tail

cannot let an unseen real failure pass as benign.

## `registerCoreTools > notes`

`benign` was previously spent only on the error count, leaving the model to read

`Process exited with code 1` under an empty body and re-run a search that had

already answered. It is the same classification, now also said out loud.

## `registerCoreTools`

Persistence is declared, never inferred (the reaper's contract; see

exec-reaper.ts). Declared before the write so a call that also observes the

exit still made its declaration while the session was live, and failed loudly

for a dead or unknown id instead of silently "declaring" nothing.

## `registerCoreTools > notes`

Said out loud, because the reaper the declaration protects against is

otherwise invisible from the tool surface.

## `registerCoreTools`

---------------------------------------------------------------- session

----------------------------------------------------------------- agents

## `measureSleepingWorkers`

---------------------------------------------------------------------------

agents

---------------------------------------------------------------------------

One tool, four actions, registered only while multi-agent mode is on. Fresh installs enable
it; existing configs keep their stored choice, so a user who has it off never sees this schema.

The identity model is the whole design, and it is the same one for every role: an agent *is*
the ChatGPT conversation it runs in. A chat becomes the prime by spawning from its own proven
conversation; a worker is the chat the app opened for its slot, bound and activated by the
extension's report before the model there reads its task. Neither is anything the model can
assert, so there is no key to carry, no takeover, no promotion and no inference — a call this
app cannot place is refused rather than guessed at, and a chat that is not in the run learns
only that a run exists.

There is no `join`, and no key field anywhere in this schema. There used to be one manual
recovery action for the case where the extension's binding report was lost: it was a second
way to become a worker, it was the only thing in the app that put a credential into a model's
hands, and a run whose binding report never arrived is better restarted than repaired.

Every result here also carries `structuredContent`. The text half is what the model should
act on and is kept to a sentence or two; ids, states and counts are machine state and belong
in a shape the caller can read without parsing English.

Re-measures how full each sleeping worker's chat is, before the prime may wake one.

The context ceiling is what makes a stop final, and it is measured from the app's own
durable session for that conversation rather than from anything a model reported. The
broker keeps the figure in memory and in its snapshot, but a chat that grew while this app
was not running — or one whose snapshot predates the measurement entirely — would otherwise
be woken into a conversation with no room left in it. Reading it here, on the one call that
can wake a worker, is what makes the ceiling survive a crash rather than a restart quietly
handing back a worker the prime was already told was finished.

Measurement is usually telemetry, but crossing the worker ceiling revokes durable revival

authority and can terminalize a parked worker. `status` also calls this helper, so there is

no later message/spawn acceptance barrier we can rely on: make every critical revision seen

through the end of measurement durable before publishing the resulting state to the model.

## `registerAgentsTool > staged`

One atomic operation: it either claims this exact admitted workstream as prime and

creates the workers, or it creates nothing at all. There is no "create the

workers and find out who the prime was later" — that ordering is what produced a

run whose workers could talk to a prime nobody could authenticate as.

The connector has already authenticated that workstream before this handler runs;

browser/request correlation cannot replace or override it.

## `registerAgentsTool`

Browser tabs are a publication side effect, never part of planning. They become

visible only after the exact broker revision above is durable.

## `registerAgentsTool > batch`

Two spellings of one operation. A single message is the common case and stays a

pair of scalars; `messages` is the same thing in bulk. Both in one call is a

request whose intended order nobody can read, so it is refused rather than

guessed at.

## `registerAgentsTool > caller`

Before any slot is reserved: a sleeping worker whose chat has since crossed the

context ceiling is not revivable, and this is the call that would otherwise wake it.

## `registerAgentsTool > staged`

One call, one identity resolution, one all-or-nothing delivery: a prime

redirecting its whole run cannot end up with two of its three messages sent.

## `registerAgentsTool`

Reopening a sleeping worker's chat is a browser side effect, so it happens only

after the broker revision that reserved its slot is durable — exactly as a spawn's

tabs do. Nothing has been typed into that chat yet at this point.

A retry is answered as a retry. Repeating "marked finished" would read as a

second finish and invite the model to keep going until it gets a different

answer, which is how one lost result became a queue of identical reports.

## `registerAgentsTool > caller`

status. Read-only, and deliberately small: it is the run as its own members see it,

and `identify` is what decides whether this caller is one of them. An unrelated

workstream is told it has no run of its own and nothing else — not who any other prime

is, how many workers it has, or what any of them are doing.

## `registerAgentsTool > shown`

The word the model reads here is the whole answer to "may I use this worker again".

A sleeping worker is not a spent one, and calling it finished in this table is what

sends a prime off to spawn a fourth chat for work its first worker already knows the

background to.

## `registerAgentsTool > text`

Said in words as well as in the table: a failed worker will not report, and

waiting for it is the mistake this line prevents.

## `callerNow`

Who is making this `agents` call.

The ordinary connector already admitted exactly one logical workstream before the handler
runs. That workstream is caller identity. Browser/request correlation is not consulted.
The current ChatGPT conversation is looked up only as optional routing metadata for the
broker's tab/revival lifecycle.

## `applyPatchErrorText`

---------------------------------------------------------------------------

apply_patch adapter helpers

---------------------------------------------------------------------------

## `PatchRollbackSnapshot`

Existing bytes kept so a failed model-facing patch can restore its pre-call state.

## `MAX_PATCH_ROLLBACK_BYTES`

Keep the connector's atomicity promise bounded even when many large files are patched.

## `rollbackFailedPatch`

Best-effort transaction rollback for the connector's stronger contract around raw Codex.

Only a path still equal to the state recorded in the runtime delta is rewritten. If another
process changed it concurrently, leave that user's newer data alone and report rollback as
incomplete instead of "restoring" over an identity we can no longer prove belongs to us.

Prove the final state rather than assuming successful write/remove calls meant restoration.

## `runParsedPatch`

Shared execution path for the standalone tool and exec_command's upstream apply_patch intercept.

## `runParsedPatch > denial`

Product permission gates around the otherwise ported Codex patch runtime. exec_command's

interception deliberately omits this extra gate because command execution already grants

shell-equivalent mutation ability, matching Codex's shell-tool interception path.

## `runParsedPatch > effectiveBase`

`invocation.rs` turns `cd foo && apply_patch ...` into `args.workdir = "foo"`. Resolve that

once against the selected exec environment, then clear it before handing the already-effective

cwd to the verifier/runtime. The patch text itself never contains this shell-level workdir.

## `runParsedPatch`

Preserve the shell gate from `cd dir && apply_patch`: interception must not execute a

patch that the submitted shell command would never have reached. The cwd must already

exist and be a directory; patch-created parents apply only to paths *inside* it.

## `runParsedPatch > resolution`

Every path the patch names is resolved through the connector environment up front, and the

synchronous resolver handed into the Codex port reads that table back.

## `runParsedPatch > patchUpdateMode`

Move-only is a separate permission from Edit. Upstream's default update mode normalizes

even context-only moves to LF, so a CRLF file would be byte-rewritten under Move alone.

Preserve line endings whenever Edit is unavailable; any real content change was already

rejected by patchCapabilityDenial before resolution.

## `patchCapabilityDenial`

Product permission gates around the otherwise ported Codex patch runtime.

## `patchCapabilityDenial > contentChange`

Current Codex rejects an entirely empty Update hunk, including a move-only one. A rename

can still be expressed with a context-only chunk (` old` == `new`), so distinguish that

no-op content check from a real rewrite and preserve this app's separate Move permission.

## `patchEffectCapabilityDenial`

Permission checks whose answer depends on the filesystem effect rather than patch syntax.

Codex intentionally lets `Add File` replace an existing regular file and lets a move replace
an occupied destination. Those are useful patch semantics, but in this product they are edits
to existing data, not "create" or pure "move" effects. Require Edit in addition to the syntax
permission before handing such a patch to the runtime.

## `PatchResolution > virtualPaths`

Real path -> safe virtual path, used only for recorder change evidence.

## `PatchResolution > displayRewrites`

Exact model-visible/real spellings that must never be echoed back as native paths.

## `resolvePatchPaths`

Resolves every spelling before the Codex verifier/runtime sees it.

Codex normally does `cwd.join(path)`. This connector must retain its approved-root boundary,
so the synchronous resolver handed into the port reads a table that was produced by the same
sandbox path resolver every other filesystem tool uses.

## `resolvePatchPaths > pendingPresence`

The Codex verifier/runtime is sequential: a later hunk may legally read a path an earlier

Add/Move created, or may deliberately fail because an earlier Delete/Move removed it. Path

resolution has to model that same presence state instead of consulting only pre-patch disk.

## `resolvePatchPaths > resolved`

First resolve the sandbox identity without requiring the leaf to exist. This gives later

hunks a stable real key even when the path exists only in the patch's simulated state.

## `resolvePatchPaths > add`

An untouched initial Update/Delete keeps the old strict Not-found behaviour. Once an

earlier hunk has established presence/absence, the verifier owns the sequential verdict.

## `hasGlob`

---------------------------------------------------------------------------

read helpers

---------------------------------------------------------------------------

## `expandGlob`

Expands a glob to real virtual paths, bounded twice over.

Bounded on the walk (`GLOB_SCAN_LIMIT`) so a pattern rooted at a huge tree cannot spend
minutes, and bounded on the result (`MAX_GLOB_MATCHES`) so a pattern cannot quietly turn
one call into a bulk read of a repository. Both bounds are reported rather than silently
applied — a truncated expansion the model does not know about is worse than no expansion.

## `expandGlob > base`

A leading wildcard is workspace-relative. Substituting `/` here silently changed

`*.ts` into an absolute virtual-root lookup and made every learned workspace useless.

## `expandGlob > candidates`

`**` walks with Codex's bounded breadth-first walk; a single-level pattern needs one

directory read and nothing more.

## `expandGlob`

Truncation means there is an actual omitted match, not merely that the result landed

exactly on the cap. Returning `matches` as soon as the 20th item was added made a folder

with exactly 20 matches claim "more than 20 matches" and sent the model narrowing a query

that had already been answered completely.

## `readOne`

One path, one section of output, and the byte cost of producing it.

The three result shapes are decided here rather than by an action argument, because from
the caller's side they are one question — what is at this path — and asking a model to
pick the right verb for a path it has not looked at yet is how `read_file` on a directory
became a routine error.

## `readOne > lines`

For a text file: its real path and the lines actually returned.

## `readOne > text`

Metadata without content is a real answer when the user granted exactly that, and it

is strictly better than refusing the path outright.

## `readOne > image`

The same loader `view_image` uses, so an image opened through either tool is validated and

decoded identically. `view_image` still exists in its own right: it is Codex's tool, with

Codex's name, schema and errors, and this branch is only `read` continuing to answer "what

is at this path" for a path that happens to be a picture.

Do not inherit the 64 KiB text-section default: ordinary screenshots are not text.

The enclosing read call still has a 512 KiB aggregate wire budget, and the base64

representation—not merely the smaller compressed file—is what consumes it.

## `readOne > text`

Never dumped as base64. A model that asked to read a .dll wanted to know what it is,

and several megabytes of base64 answers a question nobody asked at ruinous cost.

## `readOne > numbered`

How long is this file?

That is the question the header's line count exists to answer, and it used to go unanswered
on exactly the reads that needed it: a range read stopped at `end_line`, so `totalLines` was
null and the header said `lines 600-750` with no denominator. The caller could see what it
had and not what it was a part of — which is how "600-750" gets mistaken for a whole file,
and how a follow-up read gets aimed at a line that does not exist.

`info.lines` is no help here: `readOne` calls `statInfo` with `scanContent: !canRead`, so in
the ordinary read path the content scan is skipped and `info.lines` is null. The total now
comes from the read itself, which counts on past the range (see `MAX_LINE_COUNT_BYTES`).

So a total is missing in one case only — a range inside a file too big to be worth counting —
and the header then states the range plainly rather than inventing a denominator.

## `readOne > bytes`

Charge the aggregate call budget for what is actually serialized, including headers and

line-number prefixes. Counting only raw file bytes let thousands of short lines amplify a

nominal 512 KiB cap into a multi-megabyte MCP response.

## `boundedNumberedRead`

Adds the model-visible line-number prefix without letting that metadata amplify a bounded
file slice into an unbounded MCP result. `readTextFile` caps raw decoded bytes; a file made of
hundreds of thousands of empty/tiny lines can add several extra megabytes of decimal prefixes
afterwards. Spend the same budget on the numbered representation too. A real empty logical
line is represented by `N\t`; `hasLine=false` is the only case that renders no row.

Always return the first logical line. The backend already guaranteed that raw line fits

the requested budget; the small line-number prefix must not turn that into an empty-page

retry loop.
