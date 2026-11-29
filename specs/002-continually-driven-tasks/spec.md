# Feature Specification: Continually Driven Tasks

**Feature Branch**: `main` (this repository does not use feature branches)

**Created**: 2026-11-25

**Status**: Draft

**Input**: User description: "Continually driven tasks for Chat On Steroids: work that the owner sets up one time and that this app keeps working. The app watches the real state of the ChatGPT chat (from ChatGPT's network and back-end records), continues the work when a turn ends, detects stalls and wedging and rescues the chat with its own timers, checks and watches (including a stop and a new prompt when that is the necessary action, and periodic checks or resets), and carries the work over to a new conversation of the same workstream when ChatGPT says the conversation is too long. The monitoring is inside the app; the owner does not schedule it. It replaces the work-arounds that use frequent scheduled one-shots (the OpenMath orchestrator every 15 minutes, the OpenMath web auditor, the hourly specification audit and integrity watch). It builds on the existing workstream controller (auto-continuation, recovery, replacement), not on scheduled one-shot tasks."

## Terms

The terms "recurring web task", "recurring rack task", "one-shot task" and "continually driven
task" have the meanings of [001, "Terms"](../001-scheduled-work/spec.md). In short: every
scheduled task, web or rack, is a sequence of one-shot tasks. A continually driven task is work
that the owner sets up one time and that this app keeps working by itself.

| Term | Meaning |
| --- | --- |
| Driven task | A continually driven task. |
| Brief | The full text that starts the work: what to do, where, and how to report. |
| Continuation | The message that the app sends to make the chat continue the work after a turn ended. |
| Carry-over message | The first message of a new conversation when the work moves to it. It holds the brief and the latest state of the work. |
| Driver | The part of the app that sends the messages of one driven task and watches its chat. One conversation has one driver. |
| Drive | One action of the driver: a continuation, a rescue or a carry-over. |
| Rescue | A drive that the driver makes because the chat does not work although it should: it stalled, it is wedged, its turn was lost, or a message did not reach it. |
| Progress | Evidence that the work advanced: a connector call of the task's workstream that succeeded, or a new message of the model in ChatGPT's record. |

## Why this feature (measured on 2026-11-25)

| Fact | Evidence |
| --- | --- |
| Work that must continue is set up as frequent one-shots | The OpenMath orchestrator gets "Run one OpenMath orchestration cycle …" every 15 minutes; an OpenMath auditor is an hourly web task in one chat; the hourly specification audit asks each new chat to "resume … where prior progress is accessible", with no history ([001 research, 4b](../001-scheduled-work/research.md)). |
| A lost turn stopped the orchestrator for 3 h 24 min | Its 10:00 turn stopped at 10:32 on a tool result; ChatGPT answered "streaming" for hours; no message reached the chat until 13:24 ([001 research, L24](../001-scheduled-work/research.md)). |
| The orchestrator's cycles do not finish their work | Its own answers at 13:33 and 14:02: "The orchestration cycle remains incomplete. All thirteen OpenMath chats were idle", "No additional mathematical result … was completed". |
| Auto-continuation stops for good after one turn with no tool call | The workstreams `research` and `sage-indefinite-port` have auto-continuation on, are "active", and stopped on 2026-11-18 and 2026-11-20 with `auto_continue_without_successful_tool`. Nothing restarted them in five to seven days. |
| The stall checks run outside the app | An external watchdog runs each 30 minutes from the system timer (`scripts/workstream_watchdog.py`). |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Set up work one time, and it keeps going (Priority: P1)

The owner, or a model explicitly assigned lifecycle configuration, sets up a driven task: a title, the
brief, the workspace, and the power setting. Claiming a workstream is not driver setup. The worker
executes its assignment, without configuring its own continuation, and signals completion only
when the existing driven assignment is finished. The app opens a conversation, sends the brief,
and from then on, each time the model's turn ends with the work not finished, sends the
continuation. The owner does nothing more. The work goes on through many turns in one
conversation and one workstream.

**Why this priority**: This is the function. Without it the owner schedules one-shots to fake
it, and each gap between them is idle time.

**Independent Test**: Set up a driven task on the Instant setting whose brief asks for ten
numbered steps, one step for each turn, each step written to a file in the workspace with one
connector call. With no further action, the chat reaches step ten. Each continuation reaches
the chat within one minute of the turn end in ChatGPT's record.

**Acceptance Scenarios**:

1. **Given** a new driven task, **When** it is enabled, **Then** the app opens one conversation, sends the brief, and the record names the conversation and the time ChatGPT's server accepted the message.
2. **Given** a driven task whose turn ended in ChatGPT's record and whose work is not finished, **When** the turn end is known, **Then** the app sends the continuation into the same conversation within one minute and records it.
3. **Given** a driven task, **When** the model declares through the connector that the work is finished, **Then** the app sends no more messages and records the task as finished with the model's statement.
4. **Given** a driven task, **When** the owner disables it, **Then** the app sends no more messages; a turn that runs ends by itself.
5. **Given** an existing conversation that already holds the work (for example the OpenMath orchestrator), **When** the owner sets up a driven task that adopts it, **Then** the app drives that conversation and its workstream, and no other driver sends to it.

---

### User Story 2 - A chat that stopped working is rescued (Priority: P1)

The driver watches the chat. When the chat does not work although it should, the driver acts,
without the owner, and records what it saw and what it did.

**Why this priority**: A driven task that stops for hours is the failure that the owner sees
today. Continuation alone does not help when the turn never ends, or ends with no work.

**Independent Test**: For each state in the table of FR-010, make the state happen live (or
use the live conversations that are in it), and check that the driver detects it and that the
chat works again: a message of the model and progress after the rescue.

**Acceptance Scenarios**:

1. **Given** ChatGPT reports the turn as streaming but its record has not changed for longer than ChatGPT's own page waits, **When** the driver reads that, **Then** it treats the turn as lost and sends the continuation.
2. **Given** a turn ended with no progress, **When** the driver reads the turn end, **Then** it sends the continuation again with a statement that the last turn made no progress, up to a limit of such turns in a row, and then it stops the task and reports it; it does not stop for good after one such turn.
3. **Given** a turn that runs but makes no progress for longer than the stall limit of the task, **When** the limit passes, **Then** the driver stops the turn and sends the continuation.
4. **Given** a continuation that did not reach the chat (no acceptance by the server), **When** the driver checks, **Then** it sends it again, and never sends the same continuation twice when ChatGPT's record shows that the first one arrived.
5. **Given** the browser, the page or the app restarted while the task ran, **When** the app runs again, **Then** the driver reads the chat's state from ChatGPT's records and continues from it.

---

### User Story 3 - The work moves to a new conversation when the old one is too long (Priority: P1)

When ChatGPT says that the conversation takes no more messages, the driver starts a new
conversation of the same workstream with the carry-over message, and drives the new one.

**Why this priority**: Long work always reaches ChatGPT's length limit; the OpenMath
orchestrator has needed four conversations in four days.

**Independent Test**: Adopt, as a driven task, a conversation that ChatGPT refuses as too long
(a Pro conversation of 7.4 MB was refused on 2026-11-25). The next drive is refused; the driver
opens a new conversation with the carry-over message; the model claims the same workstream;
the next continuation goes to the new conversation.

**Acceptance Scenarios**:

1. **Given** a drive that ChatGPT refuses as too long, **When** the refusal is known, **Then** the driver starts one new conversation with the carry-over message within five minutes, and the old conversation gets nothing more.
2. **Given** the new conversation, **When** its model claims the workstream, **Then** the task's record names the new conversation and the old one.

---

### User Story 4 - The owner sees what each driven task does (Priority: P2)

A report lists each driven task: its conversation, whether a turn runs, the last progress,
the last drive and why, the rescues of the last day with their reasons, and the carry-overs.
Each line is a plain sentence. A steward agent reads the same report.

**Why this priority**: The owner must know that work goes on without reading the chats.

**Independent Test**: After the checks of stories 1 to 3, the report shows each drive, rescue
and carry-over with the evidence that caused it, and the times agree with ChatGPT's records.

**Acceptance Scenarios**:

1. **Given** driven tasks, **When** the owner reads the report, **Then** each task shows its state in one sentence and its next automatic action.
2. **Given** a rescue, **When** the owner reads the report, **Then** it says what the driver saw (with the source) and what it did.

---

### User Story 5 - The work-arounds move to driven tasks (Priority: P2)

The rack tasks that stand in for continual driving become driven tasks, and their one-shot
schedules go. The workstreams that auto-continuation stopped are driven again.

**Why this priority**: The feature is worth nothing until the real work uses it.

**Independent Test**: The OpenMath orchestrator, the specification audit, the integrity watch
and the workstreams `research` and `sage-indefinite-port` are driven tasks; no rack task sends
to their conversations; over one day of real use, no driven task is idle for longer than its
stall limit with no recorded reason.

**Acceptance Scenarios**:

1. **Given** the OpenMath orchestrator's rack task, **When** it moves, **Then** a driven task adopts its conversation and workstream, and the rack task is deleted.
2. **Given** a recurring web task that stands in for a driven task, **When** the owner moves it, **Then** the owner disables the web task in ChatGPT; this app makes no change to web tasks.

---

### Edge Cases

- The model's turn ends while it waits for a connector call that runs long: the call is progress in flight; the driver does not rescue a turn whose call runs, until the call's own limit.
- ChatGPT's usage limit blocks sends until a time: the driver waits until that time and records it; it does not count it as a stall.
- ChatGPT's read limit (429) blocks reads: the driver waits for the time that ChatGPT gives, and sends before it reads results ([001, D30](../001-scheduled-work/research.md)).
- A verification page: the driver waits and tries again; it does not count it as a stall.
- Two drivers for one conversation (a rack task and a driven task, or two driven tasks): the app refuses to set up the second one and says which one holds it.
- The owner sends a message by hand into a driven chat: the driver sees the owner's turn and does not send while it runs.
- The model asks the owner a question and ends its turn: the driver sends the continuation, which says to continue without the owner where it can and to record the question in the workspace.
- The workstream's claim is held by another chat: the driver does not open a second chat; it reports the holder.
- The app is down for an hour: on start, the driver reads the state and drives once, not once for each missed minute.

## Requirements *(mandatory)*

### Functional Requirements

**Set-up**

- **FR-001**: The owner MUST be able to set up, change, enable, disable and delete a driven task through a local command and through the connector. A driven task has a title, the brief, the continuation, the workspace, the power setting, and its stall limit.
- **FR-002**: A driven task MUST be able to adopt an existing conversation and its workstream, instead of opening a new one.
- **FR-003**: One conversation MUST have at most one driver. The app MUST refuse a rack task or a second driven task for a conversation that a driven task holds, with a sentence that names the holder and the next step.
- **FR-004**: A driven task MUST survive a restart of the app, the browser and the host.

**Driving**

- **FR-005**: The driver MUST learn each turn end from ChatGPT's records or its network answers, not from page text.
- **FR-006**: After a turn end with the work not finished, the driver MUST send the continuation into the same conversation within one minute, unless a state of FR-010 says to wait.
- **FR-007**: The driver MUST never send while a turn runs in the conversation, except the rescue of FR-010 that stops it first.
- **FR-008**: The model MUST be able to declare the work finished through the connector, with a statement. The driver then MUST stop and record the statement.
- **FR-009**: The driver MUST send a message again only when ChatGPT's records show that the last one did not arrive (as in 001, FR on unresolved sends).

**Rescue**

- **FR-010**: The driver MUST detect each of these states from the stated evidence and act as stated, and record the state, the evidence and the action:

  | State | Evidence | Action |
  | --- | --- | --- |
  | Lost turn | Stream status "streaming", and the record unchanged for longer than ChatGPT's own page waits (10 minutes; 20 for Pro) | Send the continuation; in the page, wait for ChatGPT to end the lost turn first |
  | Turn ended with no progress | Turn end in the record, and no progress since the last drive | Send the continuation with a statement of that fact; after the limit of such turns in a row, stop the task and report |
  | Stalled turn | A turn runs, no progress, and no connector call in flight, for longer than the stall limit | Stop the turn, then send the continuation |
  | Wedged call | A connector call of the workstream runs past its own limit | Cancel the call through the app, then send the continuation |
  | Undelivered drive | No acceptance by the server for a drive in its time | Send it again (FR-009) |
  | Idle after a turn end | Turn ended, no drive sent (for example the app was down) | Send the continuation |
  | Too long | ChatGPT's too-long refusal | Carry over (FR-012) |

- **FR-011**: A driven task MAY name a periodic reset: at that interval the driver stops the work and sends the brief again in the same conversation. The default is no periodic reset.

**Carry-over**

- **FR-012**: On ChatGPT's too-long refusal the driver MUST start one new conversation with the carry-over message, keep the same workstream, and drive the new conversation. The carry-over message MUST hold the brief and the latest state of the work that the workspace records (for example its handoff or journal file), or the brief alone when there is none.

**Records and report**

- **FR-013**: Each drive MUST have a record: the task, the conversation, the kind (continuation, rescue and its state, carry-over), the evidence, the time the server accepted it, and the first reply of the model.
- **FR-014**: The app MUST print a report of the driven tasks as in User Story 4, and a steward MUST be able to read the same facts through a local route.
- **FR-015**: Each refusal and each report line MUST say what is true, whether anything was done, and the next step.

**Migration**

- **FR-016**: The OpenMath orchestrator (the 15-minute one-shot work-around that the owner named) MUST move from its rack task to a driven task that adopts its conversation and workstream, and its rack task MUST be deleted. Other work moves when the owner decides it (see "Open decisions").
- **FR-017**: When the work that auto-continuation drives today has moved to driven tasks, auto-continuation of a workstream and the external watchdog MUST be deleted: a workstream that continues by itself is a driven task. No second mechanism continues chats.

### Key Entities

- **Driven task**: the work that the owner set up: title, brief, continuation, workspace, power, stall limit, optional periodic reset, enabled, finished (with the model's statement), the workstream, the current conversation and the earlier ones.
- **Drive record**: one action of the driver: task, conversation, kind, state and evidence, times (decided, sent, accepted), first reply, result.
- **Workstream**: the existing durable identity of the work in this app (claims, recording, workspace); one driven task has one workstream.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After a turn end in ChatGPT's record, the next continuation reaches the chat within one minute in 95 of 100 cases, and within five minutes in all cases with no recorded wait state.
- **SC-002**: A chat in a state of FR-010 works again (a new model message and progress) within the stall limit plus five minutes.
- **SC-003**: A too-long refusal leads to work in a new conversation within five minutes.
- **SC-004**: Over one day of real use of the migrated tasks, no driven task is without a running turn and without a recorded reason for longer than its stall limit.
- **SC-005**: Zero cases of two drivers for one conversation, and zero duplicate continuations that ChatGPT's record shows as arrived.
- **SC-006**: Each drive in the report agrees with ChatGPT's records (conversation, message, time).
- **SC-007**: The owner sets up a driven task with one command and makes no further action for its work to continue.

## Open decisions (the owner's)

| Work | Now | If it becomes a driven task |
| --- | --- | --- |
| GitHub Issue Specification Audit, Research Mathematical Integrity Watch | hourly one-shots in new chats; their prompts ask to resume earlier progress | they run turn after turn, about six times the present volume of Extra High turns and GitHub calls |
| Workstreams `research` and `sage-indefinite-port` | auto-continuation stopped on 2026-11-18 and 2026-11-20 and nothing restarted them | the work starts again and runs continuously |
| Auto-continuation of other workstreams and the watchdog | the steward's present mechanism | deleted (FR-017) after the above move |

## Assumptions

- The owner's definition of continual driving overrides principle I of the constitution ("never act on agent behaviour by a timer or threshold") for this feature: the owner asked for the app's own timers and checks that stop and restart work. The constitution is amended in the plan; the evidence rules of principle II stay.
- The stall limit has a default for each power position; the owner can change it for a task. The defaults are set in the plan from measured turn lengths.
- The limit of turns in a row with no progress has a default of three.
- The continuation default says: continue the work of the brief, from the workspace's current state, and report progress through the connector.
- The app does not make, change or read recurring web tasks; the owner disables a web task that a driven task replaces.
- The live checks run on the Instant setting with short briefs, as in 001; no check waits for longer than a stall limit chosen for the check.
- The external watchdog's duties move into the driver; the watchdog is removed when the driver has them.
