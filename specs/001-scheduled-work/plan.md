# Implementation Plan: Scheduled Work

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-scheduled-work/spec.md`

## Summary

Scheduled work becomes one durable run state machine. Each change of status names its
evidence. The evidence comes from three places that are authorities: the send request of the
ChatGPT page, ChatGPT's server records, and the app's connector log. The page script
operates the controls and gives no verdict. A new-chat run holds a browser tab only until
ChatGPT's server accepts the message. One timer source drives the two targets. The checks
are live probe tasks on the fastest model and an audit of the run records against ChatGPT's
records.

[research.md](./research.md) has the measurements and the decisions D1 to D17.

## Technical Context

**Language/Version**: TypeScript on Node 22 or later for the main process; plain JavaScript
for the MV3 extension, with no build step

**Primary Dependencies**: `croner` (schedule arithmetic), `zod` (state schemas), the MCP
SDK. All three are in the project now. No new dependency.

**Storage**: named JSON state files through `src/main/durable.ts`; one append-only JSON-lines
evidence file for each run under the app's state directory

**Testing**: live probe tasks and the truth audit against ChatGPT; local checks only where
the oracle is independent (the real crontab, `croner`'s published schedule rules); the type
check; the privacy gate

**Target Platform**: Linux headless daemon with its automation Chrome

**Project Type**: desktop daemon with a browser extension

**Performance Goals**: none in this feature. Function comes first.

**Constraints**: the smallest live check completes in less than two minutes; a new-chat run
holds a tab only from `sending` to `sent`; full conversation reads go through one reader

**Scale/Scope**: tens of tasks; the measured load is four hourly tasks and one task each 15
minutes

## Constitution Check

| Principle | Result | How the design obeys it |
| --- | --- | --- |
| I. Instrument, not policy engine | Pass | The app records facts of a run and makes no judgment of the work. The one automatic action is a second send of a message that no server accepted (D10). A same-chat conversation that looks stuck is reported with its facts and is not acted on (D13). |
| II. Evidence has a rank | Pass | `sent`: send request (D2) and existence call (D3). `working`: connector log (D4). `finished`: server records (D5). Page text decides nothing (D8). |
| III. Explicit states | Pass | Closed lists for the run status, the wait reason and the turn result in [data-model.md](./data-model.md). An unknown result is recorded raw and stops the try (FR-017). |
| IV. Live acceptance, short loops | Pass | [quickstart.md](./quickstart.md) has only live checks. A task names its model, and an immediate run exists, so one check takes less than two minutes. The simulated delivery tests are deleted. |
| V. Plain language | Pass | The report and the connector answers use the words of the spec ([contracts/interfaces.md](./contracts/interfaces.md)). |
| VI. Shared resources | Pass | Tab only until `sent` (D7); a tab and deadline for each run (D12); one reader for full reads (D6). |
| VII. Durable evidence and timing | Pass | One evidence file for each run; each stage time is a field of the run record. |

No violation. The complexity table is not used.

## Project Structure

### Documentation (this feature)

```text
specs/001-scheduled-work/
├── spec.md
├── research.md
├── plan.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── interfaces.md
├── checklists/
│   └── requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
src/main/scheduled/
├── tasks.ts          task definitions, schedule arithmetic, crontab entry
├── runs.ts           run record, the state machine, the evidence file
├── states.ts         closed lists: status, wait reason, turn result
├── deliver.ts        one run's browser work: open, operate, read the send report, close
├── reader.ts         requests to the extension's reader; the queue for full reads
├── finish.ts         stream status, final read, facts of the run
├── same-chat.ts      idle check, skip rule, hand-over
└── report.ts         the report text and the truth audit

src/main/bridge.ts            routes for tasks, runs, the timer, the send report, the reader
src/main/mcp/tools-core.ts    `recurring_tasks` and `cron` tool arguments and answers
src/main/workstreams.ts       run identity: reserve, claim, end

extension/fiber.js            send observer: request fields, status, stream identifiers;
                              stops a request with the wrong model or effort
extension/content.js          operates the controls for one run; reports stages
extension/chatgpt-dom.js      selectors only
extension/background.js       the reader: existence, stream status, batch, list, full read

scripts/live-scheduled-work.mjs   the live checks of quickstart.md
scripts/schedule-audit.py         the truth audit as a command
justfile                          `tasks`, `runs`, `task-run`, `schedule-audit`
docs/scheduled-work-states.md     the state table with its evidence, kept current
```

**Structure Decision**: one new directory, `src/main/scheduled/`, owns the feature. The code
for scheduled work that is now spread through `bridge.ts` (about 1,500 lines),
`recurring-tasks.ts`, `workstream-cron.ts` and the cron parts of `workstreams.ts` moves there
or is deleted. `bridge.ts` keeps only routes.

## Design

### The run state machine

| From | To | Evidence that causes the change |
| --- | --- | --- |
| (none) | `scheduled` | The timer signal names a due occurrence; the record is written. |
| `scheduled`, `waiting` | `sending` | The checks before a send pass: records can be written, the browser answers, the send quota is open (`conversation/init`), the tab limit has room. |
| `scheduled`, `sending` | `waiting` | A blocking state from the state table, with its code. |
| `sending` | `sent` | The send observer reports `200 text/event-stream` for the run's message. |
| `sending` | `waiting` | The send observer reports a stopped request (wrong model or effort) or a refused request whose code permits a second try; or the page reports that it did not reach the send control. |
| `sending` | `rejected` | The send observer reports a refusal whose code a second try cannot change. |
| `sending` | `unresolved` | The tab or the browser was lost after the send control was used and before a report came. |
| `unresolved` | `sent` | The reader finds the message in ChatGPT's records. |
| `unresolved` | `waiting` | The reader finds no conversation that ChatGPT made after the send control was used. |
| `sent` | `working` | A connector call claims the workstream of the run. |
| `sent`, `working` | `finished` | The stream status is `COMPLETE`, and the final read gives the turn result. |
| `waiting` | `not_sent` | The window ended. |
| (none) | `missed` | At start, the calendar has an occurrence with no record and its window ended. |
| (none) | `skipped` | Same chat: the turn of the last occurrence has not ended. |

### New-chat run

1. The timer signal makes the run record (`scheduled`).
2. The app checks the conditions and opens one tab for the run (`sending`).
3. The page script selects the model and effort in ChatGPT's picker, types the prompt and
   uses the send control. It reports each stage that it reaches.
4. The send observer compares the request with the task. A request with a different model or
   effort does not leave the page. For an accepted request it reports the message
   identifier, the conversation identifier, the model and the effort.
5. The app records `sent` and closes the tab.
6. The connector log gives `working`.
7. The reader polls the stream status. When it is `COMPLETE` and the connector log is quiet,
   the reader makes one full read. The app records `finished`, the facts and the final
   answer, and ends the run's workstream.

### Same-chat run

Steps 1, 4, 6 and 7 are the same. In step 2 the app first asks the reader for the stream
status of the conversation, and it opens the conversation's page only when the status is
`COMPLETE`. In step 4 the observer also compares the conversation identifier of the request
with the task. A refusal with the "too long" code starts the hand-over: a new-chat run with
the continuation prompt, and the task moves to the new conversation when that run is `sent`.

### Removed code

The new path replaces these. Each is deleted in the task that replaces it.

| Mechanism | Place |
| --- | --- |
| Acceptance by equal displayed text, and its 30-second wait | `extension/chatgpt-dom.js`, `send` |
| Acknowledgment of a send by the page as the proof of delivery | `extension/content.js`, `bridge.ts` |
| "Never acknowledged, but its tab shows ..." rescue at the deadline | `bridge.ts` |
| "did not accept the bootstrap send" classed as throttling | `bridge.ts`, `freshChatThrottled` |
| "Opening retry" for a row that a model claimed | `bridge.ts`, `workstreams.ts` |
| Blank-tab recovery timers for runs | `bridge.ts` |
| First-message digest from the recorder as the proof of delivery | `bridge.ts` |
| Re-offer of a command with ping, re-injection and reload | `extension/background.js` |
| Close of a command tab after 150 seconds | `extension/background.js` |
| The in-app timer as a second schedule source | `bridge.ts` |
| Hand-over that waits for a claim line on the page | `workstreams.ts` |
| Tab kept and opened again for the row of a finished run | `bridge.ts`, tab reaper |
| The task fields for time zone and automatic continuation | `recurring-tasks.ts` |
| The tests that play the extension or ChatGPT | `scripts/test-recurring-delivery.ts`, `scripts/test-same-chat-delivery.ts`, `scripts/test-delivery-evidence.mjs`, the delivery parts of `scripts/test-workstream-cron.ts` |

### Tool schema change

`recurring_tasks` and `cron` get new arguments and answers. ChatGPT keeps its own copy of
the schema (`AGENTS.md` §6). The tool names do not change. The schema changes in one step,
at a time when no managed chat runs, and the step includes the refresh in ChatGPT and a
check that a new chat sends the new arguments.

### Conversion of present tasks

One command converts the stored tasks: it drops the time zone and the automatic-continuation
field, and it sets the model and effort to the values that the measured runs used. The old
state file is read by that command only.

## Verification

[quickstart.md](./quickstart.md) has the commands. This is the method.

| Tier | Check | Oracle |
| --- | --- | --- |
| 1 | One immediate run of the token task on the fastest model; then the audit of that run | ChatGPT's records: one conversation, the message exists, the answer has the token; the run record agrees |
| 1 | Type check and privacy gate | Compiler; the gate script |
| 1 | Schedule arithmetic and the crontab entry | The real crontab; `croner` |
| 2 | Prompt matrix: 100 characters; 12,000 characters; Markdown with backticks, lists and a table; each on a new chat and on the same chat | As tier 1 |
| 2 | Faults that can be caused: browser stopped at the due time; tab closed after the send control is used; app restarted in `sending`, in `sent` and in `working`; wrong model named; task disabled in `waiting`; two timer signals for one minute; disk quota full for the state directory | ChatGPT's records and the run record |
| 2 | Tab count before and after five runs | The browser's own list of tabs |
| 2 | Burst: one new-chat check task and one same-chat check task, each one minute, for ten minutes (about 20 short conversations on the fastest model), then the audit | ChatGPT's records for each occurrence |
| Audit | No added run. The audit reads the runs that the owner's real tasks made on their normal schedule, at any time. | ChatGPT's records for each occurrence |

A state of ChatGPT that cannot be caused on demand (a verification page, a usage limit, a
server refusal) is not simulated. The evidence file of each run keeps the raw code of each
such state when it occurs, and the state table gets its date. Until then the state has no
handling of its own and goes through FR-017.

The live checks use the owner's ChatGPT account. A check makes real conversations with a
title prefix that marks them as checks, and archives them when it ends.

## Complexity Tracking

Not used. The constitution check has no violation.
