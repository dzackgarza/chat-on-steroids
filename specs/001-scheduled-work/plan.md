# Implementation Plan: Scheduled Work

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-scheduled-work/spec.md`

## Summary

A scheduled occurrence authorizes one logical invocation, not exactly one provider
message or conversation. The [execution contract](../../docs/workstream-execution-contract.md)
and constitution 2.0.0 govern normal delivery and shared failure recovery. Preserve
the schedule, task store, durable run records, evidence-based delivery adapter,
and backend reader. Separate the occurrence's lifetime from each attempt's
acceptance and terminal result. A failed accepted request is recovered within
that occurrence; a healthy answer returns control to the local caller. The same
recovery authority serves interactive, one-shot and continually driven work.

[research.md](./research.md) retains historical evidence; its single-turn and
scheduled-exemption assumptions are superseded.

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
holds a tab only from `sending` to `sent`; full conversation reads go through one reader.
All deliberate backend requests use the existing app-owned job and session-header owners
and global 30-second start spacing, persisted across restart. Full-history reads retain
their additional 429 hold in the backend owner. The reader's CDP page is needed only for localStorage.

**Scale/Scope**: tens of tasks; the measured load is four hourly tasks and one task each 15
minutes

## Constitution Check

Constitution 2.0.0 applies. The scheduler authorizes ordinary occurrences, not
recovery. Recover interrupted active execution irrespective of task kind; a
healthy answer or absence of connector calls is not a failure. Use exact accepted
requests, provider records and durable action identities; reconcile uncertainty.
Close an invocation only when terminal, not at the end of a failed attempt.
Preserve the shared read budget, independent schedules, model settings, and
owner stops. The app makes no judgment about substantive correctness. Live
acceptance includes cross-mode recovery and healthy completion.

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
├── states.ts         closed lists: status, wait reason, turn result, power positions
├── tasks.ts          task definitions and schedule arithmetic
├── timer.ts          the crontab entry and the tick script
├── runs.ts           run records, the permitted changes, the evidence files
├── engine.ts         the timer signal, tries, unknown sends, the end of a turn
├── deliver.ts        one try: one window, the controls, the send request and its answer
├── cdp.ts            client of the browser's debugging interface
├── reader.ts         app-owned reads of ChatGPT's records and localStorage operations
├── records.ts        stateless decoding of actual native responses and exact branch/turn projections
├── tabs.ts           the tabs that scheduled work holds now
├── report.ts         the report text and the truth audit
├── routes.ts         the local routes
└── same-chat.ts      idle check, skip rule, hand-over

src/main/bridge.ts            mounts the routes; counts the held tabs
src/main/chatgpt-backend.ts   existing jobs, authenticated responses and shared full-history hold
src/main/chatgpt-request-pacer.ts   existing global queue and durable last-start record
src/main/chatgpt-limits.ts    existing session headers and account usage limits
src/main/mcp/tools-core.ts    no worker-facing schedule administration
src/main/mcp/tools.ts, kernel.ts   tell the engine of a claim and of each completed call
src/main/workstreams.ts       shared identity, claims and recovery authority

extension/chatgpt-dom.js      selectors; setPower and sendControl for the app to call

scripts/scheduled-work.mjs        the local command: report, runs, immediate run, audit
scripts/live-scheduled-work.mjs   the live checks of quickstart.md
scripts/convert-scheduled-tasks.mjs   one-time conversion of the old state
justfile                          `tasks`, `runs`, `task-run`, `schedule-audit`
docs/scheduled-work-states.md     the state table with its evidence, kept current
```

**Structure Decision**: one new directory, `src/main/scheduled/`, owns the feature. The code
for scheduled work that is now spread through `bridge.ts` (about 1,500 lines),
`recurring-tasks.ts`, `workstream-cron.ts` and the cron parts of `workstreams.ts` moves there
or is deleted. `bridge.ts` keeps only routes.

## Design

### Shared request admission

Keep one pending array and the existing durable clock in `chatgpt-request-pacer.ts`.
Select the next request only when its start is available: foreground by default, with
a waiting background request admitted after at most two foreground grants. Preserve
FIFO order within each class and the 30-second start spacing across restart.

Only late periodic tracker reads, periodic driver examinations and tab reaping opt into
background admission. Fresh execution, explicit routes, send checks, reconciliation,
full-history result confirmation and extension requests remain foreground. Reuse an
unstarted identical internal background GET's existing job completion; do not alias or
rewrite caller-visible IDs, duplicate native history, or add another pending registry.

The tab reaper keeps one invocation in flight and rechecks native tab and workstream
identity after paced reads. Driver boundary eligibility is checked before its native
status request and again before acting on a delayed result. Age changes polling priority,
never the accepted run's terminal state.

Move the existing reader full-history hold/serialization to `chatgpt-backend.ts`, shared
by `scheduled_reader` and delegated `browser_chat` jobs. Extension jobs keep their native
HTTP/error result semantics and remain globally paced. The private browser-chat facade delegates through the
existing local-token job route and applies `records.ts` projections without loading a
request executor. Retain the extension allowlist and isolate local-client job results.
Native checks observe actual accepted job identities and real responses: the foreground
ordering check rejects three subsequent old-tracker grants ahead of an accepted foreground
job; the fresh-source sidecar check requires its real read in the running main owner.

### Invocation and delivery

The scheduled run ID is a stable occurrence/invocation key. Retain the task
revision, instant, workstream, original prompt and power configuration across
attempts. Use the common identity and recovery transitions in the execution
contract and [data model](./data-model.md).

- The timer or immediate-run request authorizes initial delivery. Independent
  new-chat invocations may coexist. Same-chat overlap policy applies while the
  preceding invocation is active or recovering; never displace its recovery.
- The existing send adapter persists action identity before dispatch, verifies
  exact text, target and model/effort, reconciles ambiguous acceptance, and
  records accepted conversation/message IDs.
- Track accepted execution even before the first connector call. The tracker
  supplies exact provider facts about each attempt. A healthy response ends a
  one-shot; it does not imply the objective was substantively achieved.
- A failed accepted turn supplies failure evidence to shared recovery. Recover
  in the same chat when possible; use deep recovery for exhaustion or
  irrecoverability. Keep the same run and workstream. Record every recovery
  action, including old/new route and claim. Do not release the workstream or
  delete a once-only task on a failed attempt. A scheduled start window does
  not limit recovery of an already accepted invocation.
- Update future same-chat delivery routes only on verified replacement
  acceptance. Replacement is not a separate scheduled run.
- On restart, restore and reconcile outstanding action/acceptance and recovery
  state before processing due occurrences. Owner stop and explicit completion
  suppress automatic activity. Preserve durable identity/history at normal end.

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

### Interfaces and migration

Authenticated local routes remain the scheduling control plane. Ordinary MCP
workers do not configure schedules or drivers. The `workstream` actions are
`start`, `continue` and `done`. Verify the actual refreshed tool schema.

Use existing records; consolidate recovery decisions without introducing another
run machine. Migrate legacy fields without discarding schedules, configured
normal driving, pauses, model/effort, resets or recovery opt-outs. Preserve
historical evidence. Do not infer continual-driving authorization from a legacy
auto-advance flag.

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

The cross-mode live cases in the execution contract are mandatory, including same-chat and deep recovery of an accepted failed one-shot, restart during recovery, overlap, and no duplicate initial or recovery sends. Historical initial-delivery checks do not establish this behavior.

A state of ChatGPT that cannot be caused on demand (a verification page, a usage limit, a
server refusal) is not simulated. The evidence file of each run keeps the raw code of each
such state when it occurs, and the state table gets its date. Until then the state has no
handling of its own and goes through FR-017.

The live checks use the owner's ChatGPT account. A check makes real conversations with a
title prefix that marks them as checks, and archives them when it ends.

## Complexity Tracking

Not used. The constitution check has no violation.
