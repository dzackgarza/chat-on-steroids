# Implementation Plan: Scheduled Work

**Branch**: `main` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-scheduled-work/spec.md`

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/001-scheduled-work/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

The [execution contract](../../docs/workstream-execution-contract.md) governs current recovery. The earlier browser and connector checks record the original behaviour. Apply the amended contract when interpreting them. Keep the same invocation through deep recovery and reserve schedule changes for the local control plane.

T048 combines the temporary-run paths with case 4 and the full report. The [existing V16 probe](https://github.com/dzackgarza/chat-on-steroids/issues/29#issuecomment-8039392208) proved only a refusal before creation. V16 still needs the real application. For each story, run the live checks of [quickstart.md](quickstart.md) on the deployed host and require zero differences from `just schedule-audit 1`. First observe each new check fail for the intended reason. Limit every scheduled wait to one minute and retain the archive on failure.

## Summary

A scheduled occurrence authorizes one logical invocation, not exactly one provider
message or conversation. The [execution contract](../../docs/workstream-execution-contract.md),
with its "Native service boundary", and constitution 3.0.0 govern normal delivery and shared
failure recovery. The Rust service owns claims, execution, delivery and recovery of
conversations. The scheduled callers move to that owner with
[#11](https://github.com/dzackgarza/chat-on-steroids/issues/11) T010, and recovery in a
replacement conversation comes with #11 T011. Preserve the schedule, the task store and the
durable run records. Separate the occurrence's lifetime from each attempt's acceptance and
terminal result. A failed accepted request is recovered within that occurrence; a healthy
answer returns control to the local caller. The same recovery authority serves interactive,
one-shot and continually driven work.

A `new_chat` one-shot runs in a Personalized Temporary Chat
([spec.md, Temporary runs](./spec.md#temporary-runs); research D33). ChatGPT gives no record of it, so
the response stream and the connector records are its evidence.

[research.md](./research.md) retains historical evidence. Its D31 lists the decisions that
the change of owner supersedes.

## Technical Context

**Language/Version**: Rust 2024 in `service/` for execution, delivery and recovery; Node for
the commands and the live checks in `scripts/`. The TypeScript scheduler in
`src/main/scheduled` is the behaviour to move, and #11 T006 retires it.

**Primary Dependencies**: the direct sender, receipts and recovery of `service/src/chat/send`,
the request budget of `service/src/chat/budget.rs` and the claims of `service/src/store.rs`.
`croner` does the schedule arithmetic of the present implementation.

**Storage**: the service's durable store. A run refers to the send receipt of each action; it
does not copy it. The present implementation has named JSON state files and one append-only
evidence file for each run.

**Testing**: `just test-chat-recovery` for the recovery cases; live check tasks and the truth
audit against ChatGPT; local checks only where the oracle is independent (the real crontab,
`croner`'s published schedule rules); the type check; the privacy gate. No simulated ChatGPT.

**Target Platform**: the owner's Linux host (the rack), with no display

**Project Type**: service with local routes, connector tools and commands

**Performance Goals**: one live check completes in less than two minutes (SC-007)

**Constraints**: no open conversation page; one stream for each active send; the shared
request budget of ChatGPT, with holds that survive a restart; tool schema changes only with a
connector refresh

**Scale/Scope**: tens of tasks; the measured load is four hourly tasks and one task each 15
minutes

## Constitution Check

| Principle (3.0.0) | Check |
| --- | --- |
| I. Instrument, not policy engine | The owner configures the task. The prompt and the continuation prompt are opaque text. The app gives the facts of a run and does not judge its substance. Tool counts and answer text establish neither failure nor completion. |
| II. Evidence rank | Acceptance, the end of a turn and a failure come from the answer to the send request, the receipt and ChatGPT's records. No page is read. An uncertain send is reconciled before another send. ChatGPT has no readable record of a temporary run: its stream and the connector records decide, and a send whose acceptance is unknown (case 1) is not repeated. |
| III. Explicit states | The statuses, wait reasons and turn results are closed lists ([data-model.md](./data-model.md)). A state with no live observation is recorded as `unknown_state`. `temporary_chat_unavailable` is a check of the app before the send. The end of a temporary turn from `stream_status` has no handling before V35 establishes its three facts. |
| IV. Live acceptance and short loops | Each story and each recovery case has a live check with its command and expected record ([quickstart.md](./quickstart.md)). |
| V. Theory of mind | A normal occurrence sends the configured prompt. A new chat gets the workspace and the connector setup before it ([data-model.md](./data-model.md#message-of-a-run)). A recovery message in the same conversation gives only the instruction to continue. The first message of a replacement conversation is the external bootstrap of [Feature 012, FR-08](../012-direct-conversations/spec.md). A recovery message of a temporary run also says not to repeat completed effects. The cause of a recovery stays in the run record. |
| VI. Shared resources | A run holds an isolated browser process only until request preparation ends, and no conversation page. While a page is the sender, a temporary run holds its tab until the answer is saved or observation ends. Requests use the shared budget of the service. On disk, the run state keeps the newest 100 terminal runs of each task; the evidence file and the answer file of each run stay ([data-model.md](./data-model.md#retention)). |
| VII. Durable evidence and timing | The run record is durable before the first action. Each action has its receipt with stage times. |
| VIII. Existing owners | The service owns the claim, the receipt and the recovery. Scheduled work adds the task, the occurrence and the overlap rule. |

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
├── tasks.md
└── debt.md
```

### Source Code (repository root)

```text
service/src/chat/send, service/src/chat/send.rs   delivery, receipts, reconciliation, recovery
service/src/chat/budget.rs        the shared request budget and its holds
service/src/store.rs              claims and durable identities
service/src/control.rs            the authenticated local operations
service/src/mcp.rs                the worker connector; no schedule administration
service/tests/chat_recovery.rs    recovery cases of scheduled runs

scripts/scheduled-work.mjs        the local command: report, runs, immediate run, audit
scripts/live-scheduled-work.mjs   the live checks of quickstart.md
justfile                          `tasks`, `runs`, `task-run`, `schedule-audit`
docs/scheduled-work-states.md     the state table with its evidence, kept current

src/main/scheduled/               the present implementation; source of the behaviour to move
src/main/bridge.ts, src/main/workstreams.ts   the present routes, claims and duplicate recovery decisions
```

**Structure Decision**: a schedule is a policy that supplies authorized normal requests to the
execution owner in the Rust service. That owner also serves ordinary, one-shot and driven work.
Scheduled work has no recovery state machine of its own. A stop of a turn is the stop operation
of that owner (`POST /api/operation`, #11 FR-07). The present sender has no local operation that ends a run,
so T048 adds the [stop route](./contracts/interfaces.md#2-local-routes-a-local-program-with-the-local-credential).

**Order**: T039 after #8 T002, which supplies the connector. T048 changes the present sender in
`src/main/scheduled`. T049 changes the Rust service after #11 T010, and it follows the live evidence of T048. If that evidence contradicts one of the first
three facts that the specification calls not established, or does not establish it, this is a planning
defect: T049 does not start, and the plan returns to planning. T049 does not choose a different rule. T041 after T039, T048 and #11 T011; T043 after
T041, T049 and #11 T010. #11 T010 moves the behaviour of the checked tasks and keeps it. Their
evidence is valid for the present implementation only.

**Proof of recovery**: each case has one owner. A later task uses the evidence of an earlier task
while its inputs are unchanged.

| Case | Owner of the proof |
| --- | --- |
| Administration of both targets through the local control plane, with no schedule action for a worker | T039 (V32) |
| An interrupted occurrence recovers as the original invocation, with the conversation intact, across a competing tick and a restart | #11 T010 |
| Replacement of an exhausted conversation in the common owner: one bootstrap, the old holder fenced | #11 T011 |
| Deep recovery of a run of each scheduled target, and of a send that ChatGPT refuses as too long, with restart, overlap, exact attempt receipts and the later same-chat route | T041 (V25 to V28) |
| Temporary runs in the present sender: the check before the send, cases 1, 2 and 4, a task change after acceptance, and the live facts about `stream_status` | T048 (V1, V33 to V37) |
| The end of a temporary turn from `stream_status`, on the service | T049 (V38) |
| Ordinary same-chat delivery through the local control plane, and recovery of a failed accepted one-shot that the next tick does not displace; the temporary runs on the service | T043 (V16, V23, V24, V29 to V31, V39, and each of V33 to V38 whose code T041 changed) |

**Specification text**: the Terms of the specification state how its browser and tab wording
applies to the service. #11 T006 changes that wording.

## Design

### Shared request admission

The service has one request budget for all callers, with the pacing of each request class and
the holds that ChatGPT gives (#11 FR-11). Both survive a restart. Scheduled work adds no second
queue, clock or hold. The behaviour of the present admission stays:

- Fresh execution, explicit routes, send checks, reconciliation and the confirmation of a
  result go before periodic reads. A periodic read still gets its turn.
- Identical reads that have not started share one request. The identity of each accepted
  request stays exact.
- A full read of a conversation obeys the hold of the account, also when a recovery needs it.
- The identity of the task, run and workstream is checked again after a delayed read and
  before an action on its result. The age of a run changes the priority of its reads, not its
  status.

### Invocation and delivery

The scheduled run ID is a stable occurrence/invocation key. Retain the task
revision, instant, workstream, original prompt and power configuration across
attempts. Use the common identity and recovery transitions in the execution
contract and [data model](./data-model.md).

- The timer or immediate-run request authorizes initial delivery. Independent
  new-chat invocations may coexist. Same-chat overlap policy applies while
  an earlier invocation of the same task is active, `unresolved` or recovering; never displace
  its recovery.
- The service persists the action identity before dispatch. It finishes the
  isolated preparation before the direct send. It refuses a request whose text,
  target or model/effort differs from the run, before the request is sent. It
  reconciles ambiguous acceptance and records the accepted conversation and
  message IDs in the receipt.
- Track accepted execution even before the first connector call. The tracker
  supplies exact provider facts about each attempt. A healthy response ends a
  one-shot; it does not imply the objective was substantively achieved.
- A failed accepted turn supplies failure evidence to shared recovery. Recover
  in the same chat when possible; use deep recovery for exhaustion or
  irrecoverability. The new conversation gets what step 4 of the
  [recovery protocol](../../docs/workstream-execution-contract.md#4-recovery-protocol-shared-by-both-modes)
  lists; the saved brief is the continuation prompt, or the prompt where the task has none. Keep the same
  run and workstream. Record every recovery
  action, including old/new route and claim. Do not release the workstream or
  delete a once-only task on a failed attempt. A scheduled start window does
  not limit recovery of an already accepted invocation or a hand-over that started.
- A temporary run goes to a new Personalized Temporary Chat. The sender checks the two Temporary Chat
  fields before the request leaves and never uses an ordinary chat instead. Acceptance, the
  conversation, the message IDs and the answer come from the stream. An interrupted run has the result
  of its [case](./spec.md#result-of-each-interrupted-temporary-run). Recovery uses the same protocol as
  above, and its replacement is a new Personalized Temporary Chat. Same-chat runs, hand-overs and
  driven work do not change.
- Update future same-chat delivery routes only on verified replacement
  acceptance. Replacement is not a separate scheduled run.
- On restart, restore and reconcile outstanding action/acceptance and recovery
  state before processing due occurrences. Owner stop and explicit completion
  suppress automatic activity. Preserve durable identity/history at normal end.

### Removed code

The path in `src/main/scheduled/` replaced these. #11 T006 retires that path in turn.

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
| 2 | Faults that can be caused: request preparation not available at the due time; answer stream dropped after acceptance; service restarted in `sending`, in `sent` and in `working`; wrong model named; task disabled in `waiting`; two timer signals for one minute; disk quota full for the state directory | ChatGPT's records and the run record |
| 2 | Isolated browser processes, streams and live work before and after five runs | The host's process list and the service's own state |
| 2 | Recovery of an accepted run that failed, for each target (V23 to V31), and of an accepted same-chat run after a change of its task (V39) | ChatGPT's records, the send receipts and the run record |
| 2 | Interrupted temporary runs (V33 to V38), with and without a restart of the app | The send requests, the response stream, `stream_status`, the connector records and the run record |
| 2 | Burst: one new-chat check task and one same-chat check task, each one minute, for ten minutes (about 20 short conversations on the fastest model), then the audit | ChatGPT's records for each occurrence |
| Audit | No added run. The audit reads the runs that the owner's real tasks made on their normal schedule, at any time. | ChatGPT's records for each occurrence |

In each row, the oracle of a temporary run is the evidence that quickstart.md gives in place of ChatGPT's
records.

The cross-mode live cases in the execution contract are mandatory. Checks V23 to V31 and V39 are those
cases for scheduled work. Historical initial-delivery checks do not establish this behavior.

A state of ChatGPT that cannot be caused on demand (a verification page, a usage limit, a
server refusal) is not simulated. The evidence file of each run keeps the raw code of each
such state when it occurs, and the state table gets its date. Until then the state has no
handling of its own and goes through FR-017.

No dated source in this repository shows an account to which ChatGPT did not give a Personalized
Temporary Chat, and no check can cause it. V33 proves only the decision before the send: a request without
the two Temporary Chat fields does not leave, and no ordinary chat is used.

The live checks use the owner's ChatGPT account. A check makes real conversations with a
title prefix that marks them as checks, and archives the same-chat ones when it ends. Temporary Chats do
not enter the history.

## Complexity Tracking

Not used. The constitution check has no violation.
