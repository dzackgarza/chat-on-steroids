# Contributing

Chat On Steroids is a Windows/macOS/Linux beta maintained by one person. Bug reports, focused fixes and concrete improvements are welcome.

## Repository-local agent work

Agents working in the maintained checkout follow [Workflow-owned Git
checkpoints](AGENTS.md#workflow-owned-git-checkpoints): plan committable work
units, stage their attributable changes, and advance the native Spec Kit
workflow. The workflow commits and pushes to main. The pull-request guidance
below is for external contributions, not this agent delivery path.

**REUSE001.** At independent Spec Kit contribution review, compare the full
change with the starting revision. For each new production source file or
definition, record in the run's `work.md` the actual searches, the relevant
results and why the existing code cannot serve or extend to the new use.
One search may cover several additions. Search for the operation or existing
owner. A search for only the proposed names gives insufficient evidence.
Tests and overrides of existing definitions are exempt.

Search outside this repository also: maintained tools and libraries that do
the operation, and the issues of the owner's repositories, `dzackgarza/ai`
included, for a recorded choice. A recorded choice decides. Do this search
when a task that names a mechanism is planned, and again before a port of
existing code: that the old code did it is not a reason to write it again.

The reviewer checks the search evidence against the repository and holds
the contribution if evidence is missing or irrelevant. Identify each
uncovered addition and reassess it with the supplied evidence. Apply the
same rule to the complete change regardless of how the files were edited.

## Before a pull request

For anything non-trivial, open an issue first so the intended behavior is clear. Security problems must be reported privately through [`SECURITY.md`](SECURITY.md), not as an issue or PR.

Keep changes narrow. Preserve existing permission, identity and recovery behavior unless the issue specifically requires changing it. Avoid unrelated formatting, generated output, local debugging material and private data. In screenshots, logs and examples, replace real usernames, local paths, chat text, IDs and credentials with obvious placeholders such as `C:\Users\you\project` or `/home/you/project`.

## Development setup

Development requires Node 22+ and is supported on Windows, macOS and Linux. Desktop/computer-use implementation and tests remain Windows-specific; Core, extension, sessions, agents and tunnel behavior must stay portable.

```sh
bun install --frozen-lockfile
bun run verify     # local CI checks; not ChatGPT integration acceptance
bun run dev        # Electron development build
```

Validate a behavior change against an oracle independent of the code being changed. There is no
internal unit-test suite. If a change depends on ChatGPT, Chrome, the extension, conversation
lifecycle, or bridge behavior, run `bun run verify:live` against a real authenticated ChatGPT
session; a mocked external service is not acceptance evidence. Run `bun run verify` for the local
compiler/privacy checks before submitting, plus packaged/native smoke where the changed layer needs it.

## Lessons from past mistakes

Each lesson has an identifier, a contribution that was wrong, and what replaces it. The
constitution (`.specify/memory/constitution.md`) has the principles behind them.

| Id | Wrong | Right |
| --- | --- | --- |
| `EVID001` | Decide that a message was sent because the page shows a message with equal text. ChatGPT cuts the displayed message at 10,240 characters and shows Markdown as formatted text. | Read the answer of ChatGPT's server to the page's own send request, and confirm the message by its identifier in ChatGPT's record. |
| `EVID002` | Treat a wait that ran out as "the send failed" and act on it. | A wait that ran out means "not known". Ask ChatGPT's records, then act. |
| `EVID003` | Keep a fact that the app already owns out of a decision. A model that claimed a run's unique workstream was overruled by a page check that said "not sent". | A record that the app owns ranks above a record of the page. |
| `STATE001` | Match the text of an error and class it as a different state. "Did not accept the send" was classed as throttling and held every new chat. | Give each state a name and its own evidence: a status, a code, a header. A result with no name is recorded raw and holds only its own run. |
| `STATE002` | Add handling for a state of ChatGPT that nobody saw. | Add the state to `docs/scheduled-work-states.md` with the date it was seen, then add the handling. |
| `TEST001` | A test in which the test code plays the extension or ChatGPT, or a page function that runs against an invented page. | A live check with ChatGPT's own record as the oracle (`scripts/live-scheduled-work.mjs`). |
| `LOAD001` | A check that waits for a schedule, or that runs for hours and makes hundreds of conversations. | An immediate run on the Instant setting, a burst of some minutes, and an audit of the runs that real use already made. |
| `TEST002` | Examine a defect in a stage before the send (the page, the prompt box, the read limit, the power control) with a whole run, or wait for the next occurrence of a real task to see it. | Run `just task-probe <task id>`. It drives the real page up to the power setting in under one minute and sends nothing. Run a whole check after the probe says "Ready". |
| `TEST003` | A live check of the send path waits for the end of the turn, or for a read of the whole conversation, to learn whether the message went out. | The check passes on the first sign that the message took: the server accepted it and the first reply of the model, with the token, is in the run record (`firstReply`). That is about 30 seconds after the try starts. Only a check about the end of the turn waits for `finished`. |
| `TEST004` | A script outside the app drives the owner's automation browser: it opens ChatGPT pages, types, or sends. On 2026-11-25 such a script typed a check prompt that did not go out. ChatGPT kept it as the draft of a new chat, and three runs of the app waited with `foreign_draft` for 2 to 16 minutes, one of them a real hourly task. | Drive the browser only through the app: `just task-probe`, `just task-run`, or the live checks, which use the app's routes. The app knows the drafts that it typed and removes them. |
| `MIND001` | Prefix an existing task continuation with an explanation of why the application sent it, how future messages will be produced, or how the conversation will be replaced. | Send the actual continuation, for example “Continue.” Retain the delivery mechanism in app state. On lost context, restore the task and execution facts that the recipient needs. Apply Constitution §V to every model-facing message. |
| `LEAK001` | Keep a tab, a claim or a live row for work that ended. | State what each unit of work holds and when it gives it back, and check the count after the work. |

## Packaging

Release packages are platform/architecture-specific:

```sh
bun run dist:x64
bun run dist:arm64
bun run dist:mac:x64
bun run dist:mac:arm64
bun run dist:linux:x64
bun run dist:linux:arm64
```

Release CI builds and smoke-tests every platform/architecture on a native runner. Packaging downloads/stages pinned external assets and verifies their checksums, so the first packaging run needs network access. Do not claim a cross-OS package is validated merely because electron-builder can sometimes emit it from another host.

## Pull requests

Explain the root cause, the smallest behavior change that fixes it, and exactly how you validated it. Packaging/runtime changes should include a packaged-runtime smoke check where relevant.

Contributions are accepted under the MIT licence in [`LICENSE`](LICENSE).
