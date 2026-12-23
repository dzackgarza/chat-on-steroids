# Research: Continually Driven Tasks

**Historical snapshot.** Retain the measured facts and old decisions as evidence.
The owner's 2026-11-30 clarification in the [execution contract](../../docs/workstream-execution-contract.md)
supersedes decisions that deleted general auto-continuation, inferred failure from
healthy turns without tools, or made the continually driven subsystem the exclusive
recovery authority. A superseded decision has a mark that names its replacement.

Each fact has a source: CODE (a file and line of this repository at commit `ae41f67f`), LIVE
(measured on the deployed host on 2026-11-25), or 001 (the research of scheduled work).

## 1. What the app has now

### 1.1 Auto-continuation of a workstream

| Fact | Source |
| --- | --- |
| The turn end comes from the page: the Stop control goes away, then 4 seconds with no change (`TURN_SETTLE_MS`), and `endOutcome()` names the outcome. ChatGPT's records are not read for it. | CODE `extension/content.js:94`, `:1548-1597`, `:2278-2362` |
| The page posts the turn end to `/events`; the bridge calls `scheduleWorkstreamAfterTurn`. | CODE `src/main/bridge.ts:1968-1996`, `src/main/workstreams.ts:724-816` |
| A turn that ended `completed` with no successful connector call since the last advance sets `auto_continue_without_successful_tool` and sends nothing more, for good. The external watchdog skips such a row on purpose. | CODE `workstreams.ts:784-812`; `scripts/workstream_watchdog.py` `action_allowed` |
| The outcomes `stalled`, `observer_lost` and `unknown` are ignored. | CODE `workstreams.ts:760` |
| Every automatic send needs the global switch `autoContinue`, which defaults to off. | CODE `bridge.ts:4808`, `src/main/config.ts:295` |
| The continuation is the long `STEWARD_CONTINUATION` text with the brief; it is delivered by the bridge command queue to a page that the extension opens. | CODE `workstreams.ts:1077-1099`, `bridge.ts:4974-4984`, `content.js:8811` |
| The workstreams `research` and `sage-indefinite-port` stopped with `auto_continue_without_successful_tool` on 2026-11-18 and 2026-11-20 and were still stopped on 2026-11-25. | LIVE |

### 1.2 Recovery and replacement

| Fact | Source |
| --- | --- |
| One revive attempt (`RECOVERY_BACKOFF_MS = [30_000]`): a same-chat send with Stop first; success only when a connector call of the workstream arrives within 2 minutes; otherwise archive and replace. | CODE `workstreams.ts:22-25`, `:1153-1188`, `:1273-1295` |
| Replacement archives the old chat and opens a new one with the brief and an inherited record of the last 40 calls and 2 final messages (24k characters). | CODE `workstreams.ts:1363-1399`, `src/main/workstream-inheritance.ts:59-125` |
| Too-long detection reads two codes in the page's fetch (`conversation_too_large` in an event stream; 413 `conversation_length_exceeds_limit` on the history read). A JSON 413 `conversation_too_large` to the send request is not read. | CODE `extension/fiber.js:148-219`; LIVE 001 (the 413 to the send) |
| Stop is a click on ChatGPT's Stop control in the page, through the content script. | CODE `content.js:5353-5391`, `extension/chatgpt-dom.js:327` |
| A turn that runs and makes no progress has no rescue inside the app. The page-local restart is off for managed chats; only the external watchdog (each 30 minutes, outside the app) acts. | CODE `content.js:2260`, `bridge.ts:839-842`, `scripts/workstream_watchdog.py` |
| A page-local "Continue" on the banner "message delivery timed out" does not check whether the chat is managed. | CODE `content.js:2216-2238` |

### 1.3 What scheduled work built that this feature uses

| Part | Use here |
| --- | --- |
| `src/main/scheduled/deliver.ts` `trySend`: one page for one try, the send gate on `POST /backend-api/f/conversation`, acceptance by status 200, the message-existence confirmation, the first reply from the answer stream, the too-long refusal (event stream and 413), the lost-turn wait, `page_lost`, bounded calls | Every drive of the driver |
| `src/main/scheduled/reader.ts`: stream status, batch facts (`update_time`, `async_status`), full turn read, one clock for the read limit | Turn end, progress in the record, lost turn |
| The connector log of the workstream (`noteSuccessfulWorkstreamTool`, in-flight calls) | Progress, wedged calls |
| The state catalogue `docs/scheduled-work-states.md` | The states of ChatGPT that a drive meets |

## 2. Measured turn shapes (LIVE, 2026-11-25, 29 Extra High runs of rack tasks)

| Measure | Value |
| --- | --- |
| Time from acceptance to the first connector call | 5 to 25 seconds (one run: 145 seconds) |
| Longest time between two connector calls in one turn | 11 to 86 seconds |
| Time from the last connector call to the end of the turn | 11 to 109 seconds |
| First reply of the model after acceptance | 5 to 10 seconds |
| The OpenMath orchestrator's turn of 14:30 | more than 40 minutes, 126 calls |

## 2b. Measured while building (LIVE, 2026-11-25)

| # | Fact |
| --- | --- |
| M1 | Each page load of a conversation is a full read under ChatGPT's account-wide read limit. With a new page for each drive, continuations waited 30 to 60 s for the limit, and the time from a turn end to the next accepted drive was 97 to 130 s. Through a page kept from the last drive: 17 to 23 s. |
| M2 | The page of a new chat whose route then changed to the conversation refused text in its composer each time (`native-insert-no-text`); a page loaded at the conversation took text each time. |
| M3 | A page opened while a turn streams in another page shows no Stop control; the page that sent the turn shows it, and a click there ended the turn in 1.5 s (stream status `COMPLETE`). |
| M4 | With the try's page attached, the stream status is `IS_STREAMING` while the turn streams, and `update_time` of the batch call changes about every 40 s. |
| M5 | A turn that writes text and calls no tool changes the record, so it is progress by the definition of the spec; a stalled turn with a frozen record could not be caused on purpose. |
| M6 | The driver adopted the OpenMath conversation while its last turn was lost: the page waited 12 minutes for ChatGPT to end the lost turn, then the drive was accepted and the orchestrator worked again. |

**D12. (Superseded by plan, principle VI: no conversation page is kept)** **A driven task keeps the page of its conversation between drives**, and stops a turn
through that page. Rationale: M1, M3. Only a page loaded at the conversation is kept (M2).

## 3. Decisions

**D1. (Superseded by plan, Structure Decision, and spec FR-017)** **The driver is a new module, `src/main/driven/`, and the workstream row stays the identity
of the work.** The row keeps the claim, the workspace, the recording and the conversation
binding. The driver owns the decision to send and every send. The controller's driving parts
(advance, revive, replace, the global switch, the page-local restart of managed chats, the
external watchdog) are deleted when the driver has their duties (FR-017). Alternatives: extend
`scheduleWorkstreamAfterTurn` (rejected: its evidence is page text and its states are the
defects of 1.1 and 1.2); extend scheduled work (rejected: a schedule of one-shots is the
work-around that this feature replaces).

**D2. Evidence.** Turn end: stream status `COMPLETE` and one full read of the turn (reader), or
the end of the turn in the answer stream of the drive. Turn runs: stream status `IS_STREAMING`
with a record that changes within ChatGPT's own limit (001, D28). Progress: a successful
connector call of the workstream (connector log), or a new `update_time` in the batch facts.
A drive took: acceptance and the existence call (deliver). Page text decides nothing.

**D3. The driver has its own loop in the app.** Each driven task is examined every 30 seconds,
and at once when the connector log or a drive reports a change. No system timer is used.

**D4. (The defaults stay; the action at expiry is superseded by spec FR-010)** **Stall limits.** A turn is stalled when it runs, no connector call is in flight, and no
progress came for longer than the stall limit of the task. Defaults by power position: Instant
3 minutes; Medium, High and Extra High 10 minutes; Pro 30 minutes. The Extra High default is
seven times the longest gap measured in 2. The owner changes it for a task.

**D5. (Superseded by plan, Structure Decision: the stop operation of #11 FR-07)** **Stop.** The driver stops a turn with ChatGPT's Stop control in a page of the conversation
that it opens, through the selector library, and confirms the stop by the stream status
`COMPLETE` (or a record that stops changing). Then it sends. If the stop is not confirmed in 2
minutes, the drive waits with `stop_not_confirmed` and the next examination tries again.

**D6. (Superseded by spec FR-006: a healthy turn without tools gets the ordinary continuation)** **A turn with no progress.** The driver sends the continuation with one sentence that
states the fact: "The last turn ended with no connector call; continue the work". After three
such turns in a row it stops the task with the reason `no_progress` and reports it; the owner
or a steward enables it again.

**D7. (Superseded by spec FR-012)** **Carry-over message.** The brief, then the text of the state files that the task names
(for example `HANDOFF.md` and the newest journal file of the workspace), each cut to 12,000
characters, then the instruction to claim the same workstream. With no state files: the brief
and the inherited record that replacement builds today (`workstream-inheritance.ts`).

**D8. (The connector action `drive` is superseded by contracts/interfaces.md, sections 1 and 2; `done` stays)** **Set-up surface.** Local: routes `/driven-tasks` and `just driven`. Connector: the
existing `workstream` tool gets the actions `drive` (set up or change the driven task of the
claimed workstream: brief, continuation, power, stall limit, state files, periodic reset) and
`done` (declare the work finished, with a statement). No new tool. The schema change ships
with a connector refresh.

**D9. One driver per conversation.** A rack task in an existing chat and a driven task cannot
hold one conversation; `setTask` and the driver refuse each other with a sentence that names
the holder (FR-003).

**D10. (Step 5 is superseded by spec FR-017; steps 3 and 4 wait for the owner, spec "Open decisions")** **Migration order.** (1) The driver drives new driven tasks and checks pass. (2) The
OpenMath orchestrator moves: its rack task is deleted, and a driven task adopts its
conversation and workstream with state files `HANDOFF.md` and the newest file of `journal/`.
(3) The specification audit and the integrity watch move: one driven task each, in a new
conversation, with their prompts as briefs. (4) `research` and `sage-indefinite-port` become
driven tasks with their stored context as the brief. (5) The controller's driving parts and
the watchdog are deleted.

**D11. (Superseded by plan, Storage and Structure Decision)** **A drive is a run of the run machine of scheduled work, and a driven task is a record of
its task store.** The driver decides each drive; the run machine sends it (`trySend`), resolves
an unknown send, follows its turn to the end, and moves the conversation on a too-long refusal
(the hand-over of 001, verified live on 2026-11-25). A driven task has the block `driven` and no
schedule; the timer signal makes no occurrence for it. A drive has the block `drive` with its
kind and its text. Rationale: the run machine has the evidence model and the live checks that
this feature needs; a second send path is the duplicate of AGENTS.md's rule against two
mechanisms. Alternative: a separate store and send path for drives (rejected for that reason).
