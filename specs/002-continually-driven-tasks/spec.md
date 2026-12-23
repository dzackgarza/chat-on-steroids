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
| Carry-over message | The first message of a new conversation when the work moves to it. FR-012 gives its content. |
| Driver | The part of the app that sends the messages of one driven task and watches its chat. One conversation has one driver. |
| Drive | One recorded action that sends a message of a driven task: an opening, a continuation, a rescue, a carry-over or a reset. The driver decides an opening, a continuation and a reset. The shared recovery authority decides a rescue and a carry-over. |
| Rescue | A drive that the shared recovery authority makes because the chat does not work although it should: it stalled, it is wedged, its turn was lost, or a message did not reach it. The driver records it. |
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

### User Story 2 - An interrupted invocation is recovered (Priority: P1)

A continually driven task uses the application's shared automatic failure recovery,
as do locally scheduled one-shots and interactive user-started work. The normal
driver is not a second recovery authority.

**Independent Test**: Exercise verified interruption and persistent wedging in
actual ChatGPT executions. Confirm recovery under the same invocation, exact
delivery reconciliation, and preservation across restart. Exercise a healthy
reasoning-only turn separately: the continual driver sends its ordinary next
message, while an interactive or one-shot execution does not.

**Acceptance Scenarios**:

1. A timeout or missing observation triggers reconciliation of the exact active
   request. An unchanged record or long thinking interval alone does not prove
   the turn failed.
2. When a verified failure interrupts an accepted request, recover the same
   invocation in its conversation if possible. Preserve the original objective.
3. A persistent wedge that cannot be salvaged, or known context exhaustion,
   requires deep recovery of the same invocation and workstream.
4. An unacknowledged send is reconciled against provider records before another
   attempt. An accepted request is never duplicated as a new occurrence.
5. The app or the host may restart, or the answer stream may be lost, during execution. Restore observation,
   delivery authorization and recovery obligations from durable state.
6. A genuine owner stop or completion suppresses recovery. A controller stop
   performed during recovery does not cancel the invocation.

---

### User Story 3 - The work moves to a new conversation when the old one is too long (Priority: P1)

When ChatGPT says that the conversation takes no more messages, the shared recovery starts a new
conversation of the same workstream with the carry-over message. The driver then drives the new one.

**Why this priority**: Long work always reaches ChatGPT's length limit; the OpenMath
orchestrator has needed four conversations in four days.

**Independent Test**: Adopt, as a driven task, a conversation that ChatGPT refuses as too long
(a Pro conversation of 7.4 MB was refused on 2026-11-25). The next drive is refused; the shared
recovery opens a new conversation with the carry-over message; the model claims the same workstream;
the next continuation goes to the new conversation.

**Acceptance Scenarios**:

1. **Given** a drive that ChatGPT refuses as too long, **When** the refusal is known, **Then** the shared recovery starts one new conversation with the carry-over message within five minutes, and the old conversation gets nothing more.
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
2. **Given** a rescue, **When** the owner reads the report, **Then** it says what the evidence was (with the source) and what the shared recovery authority did.

---

### User Story 5 - The work-arounds move to driven tasks (Priority: P2)

Only the rack tasks that the owner explicitly chooses to turn into continually
driven work are migrated. Existing one-shot schedules and interactive work retain
their ordinary-message policies. Their automatic failure recovery does not depend
on migration.

**Why this priority**: The feature is worth nothing until the real work uses it.

**Independent Test**: Verify the explicitly migrated OpenMath orchestrator's
continual policy without a competing same-chat schedule. Verify that independent
one-shot and interactive work retain their original policies and share recovery.
Other migrations require the owner's decision, not an architectural requirement.

**Acceptance Scenarios**:

1. **Given** the OpenMath orchestrator's rack task, **When** it moves, **Then** a driven task adopts its conversation and workstream, and the rack task is deleted.
2. **Given** a recurring web task that stands in for a driven task, **When** the owner moves it, **Then** the owner disables the web task in ChatGPT; this app makes no change to web tasks.

---

### Edge Cases

- The model's turn ends while it waits for a connector call that runs long: the call is progress in flight, and no rescue occurs while it runs. When the call's own limit passes, the app reads the result of the call from the connector log. The passed limit alone does not permit a stop.
- ChatGPT's usage limit blocks sends until a time: the driver waits until that time and records it; it does not count it as a stall.
- ChatGPT's read limit (429) blocks reads: the driver waits for the time that ChatGPT gives, and sends before it reads results ([001, D30](../001-scheduled-work/research.md)).
- A verification page: the driver waits and tries again; it does not count it as a stall.
- Two drivers for one conversation (a rack task and a driven task, or two driven tasks): the app refuses to set up the second one and says which one holds it.
- The owner sends a message by hand into a driven chat: the driver sees the owner's turn and does not send while it runs.
- The model asks the owner a question and ends its turn: the driver sends the configured continuation, unchanged. The question stays in the chat for the owner.
- The workstream's claim is held by another chat: the driver does not open a second chat; it reports the holder.
- A wait state ends: the driver examines the task again and sends the message that is due, one time. The [data model](./data-model.md#wait-states) lists the wait states and the event that ends each one.
- The app is down for an hour: on start, the driver reads the state and drives once, not once for each missed minute.

## Requirements *(mandatory)*

### Functional Requirements

**Set-up**

- **FR-001**: The owner and authorized local orchestrators MUST be able to set up,
  change, enable, disable and delete a driven task through the local control
  plane. A driven task has a title, brief, continuation, workspace, power
  setting and operational limits. Claiming a workstream does not configure it.
- **FR-002**: A driven task MUST be able to adopt an existing conversation and its workstream, instead of opening a new one. The first message to the adopted conversation MUST be the brief, unchanged.
- **FR-003**: One conversation MUST have at most one driver. The app MUST refuse a rack task or a second driven task for a conversation that a driven task holds, with a sentence that names the holder and the next step.
- **FR-004**: A driven task MUST survive a restart of the app and the host.

**Driving**

- **FR-005**: The driver MUST learn each turn end from ChatGPT's records or its network answers, not from page text.
- **FR-006**: After a verified healthy turn end, the enabled continual policy
  MUST authorize its configured next normal message within one minute unless
  stopped, completed, or prevented by a recorded [wait state](./data-model.md#wait-states). No tool-count
  or textual completion heuristic may impose or suppress this authorization.
  Failed turns follow FR-010 instead.
- **FR-007**: The driver MUST never send while a turn runs in the conversation, except that the shared recovery authority can stop a turn before a rescue (FR-010). A reset (FR-011) waits for the end of the turn.
- **FR-008**: The model MUST be able to declare the work finished through the connector, with a statement. The driver then MUST stop and record the statement.
- **FR-009**: A retry of an uncertain delivery requires evidence that the exact
  action was not accepted. Recovery of a failed accepted turn is a separate
  action under the same invocation, not duplicate delivery.

**Rescue**

- **FR-010**: Use the shared failure-recovery protocol in the
  [execution contract](../../docs/workstream-execution-contract.md). This
  applies to every observable active invocation, not only continually driven
  tasks. Record evidence and authorization before acting.

  | State | Evidence | Action |
  | --- | --- | --- |
  | Missing observation or unknown acceptance | Observer/acknowledgement lost, or the default stall limit expired; exact request identity available | Reconcile with ChatGPT; repair observation or route; do not guess |
  | Accepted execution interrupted | Verified failure of the current turn | Recover the same invocation in the same conversation when possible |
  | Persistent wedge | Reconciled state establishes a wedge, or a stall limit that the owner set for the task expired without progress | Stop with controller-recovery cause, then recover; deepen only when the chat cannot be salvaged |
  | Undelivered request | Provider evidence shows the exact request was not accepted | Retry that action, not a new occurrence |
  | Healthy normal end | Provider records a normal response | Continual policy may issue next normal message; this is not rescue and does not depend on connector call count |
  | Irrecoverable or too-long conversation | Verified exhaustion or failed same-chat recovery | Deep recovery retaining invocation and workstream |
  | Owner stop or done | Verified owner stop/pause or current claimant's explicit completion | Suppress automatic activity for the relevant invocation |

  A default stall limit is not an authorization. Its expiry causes only a check of the
  actual execution. A limit that the owner set for the task authorizes a stop.

- **FR-011**: A driven task MAY name a periodic reset. When the interval has passed since
  the acceptance of the last brief in the current conversation, the driver waits for the end of the running turn.
  It then sends the brief again, unchanged, in the same conversation, in place of the next
  continuation. A reset MUST NOT stop a turn or replace a conversation. Record a
  reset distinctly from owner stop and failure recovery. The default is no periodic reset.

**Carry-over**

- **FR-012**: Deep recovery MUST be shared with interactive and one-shot work.
  An irrecoverable or exhausted conversation is replaced while retaining the
  invocation, workstream, model settings and workspace. The continual policy then
  resumes; the replacement is not another driver or invocation. The first message of the
  replacement is the external bootstrap of
  [Feature 012, FR-08](../012-direct-conversations/spec.md). It has these parts only:

  1. The claim instruction for the workstream.
  2. The saved brief, unchanged. For interactive and one-shot work, this is the original request.
  3. The command or link with which the worker reads its workflow and execution state, for
     example its Spec Kit run. A driven task gives it as its state command or state files. If a
     task has none, the message has parts 1 and 2 only. The command or files supply the execution
     facts that the replacement receives.

  The app MUST NOT write a summary of the earlier work. The execution history stays in
  the app's records.

**Records and report**

- **FR-013**: Each drive MUST have a record: the task, the conversation, the kind (opening, continuation, rescue and its state, carry-over, reset), the evidence, the time the server accepted it, and the first reply of the model.
- **FR-014**: The app MUST print a report of the driven tasks as in User Story 4, and a steward MUST be able to read the same facts through a local route.
- **FR-015**: Each refusal and each report line MUST say what is true, whether anything was done, and the next step.

**Migration**

- **FR-016**: The OpenMath orchestrator (the 15-minute one-shot work-around that the owner named) MUST move from its rack task to a driven task that adopts its conversation and workstream, and its rack task MUST be deleted. Other work moves when the owner decides it (see "Open decisions").
- **FR-017**: Auto-continuation and deep recovery MUST remain available to all
  active invocations, including interactive and one-shot work. Consolidate
  duplicate recovery decision paths rather than deleting the capability or
  making every workstream continually driven. Retain the owner's configured
  schedules, ordinary driving policies and operational limits.

### Key Entities

- **Driven task**: the work that the owner set up: title, brief, continuation, workspace, power, stall limit, state files, state command, optional periodic reset, enabled, finished (with the model's statement), the workstream, the current conversation and the earlier ones.
- **Drive record**: one drive: task, conversation, kind, state and evidence, times (decided, sent, accepted), first reply, result.
- **Workstream**: the existing durable identity of the work in this app (claims, recording, workspace); one driven task has one workstream.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After a turn end in ChatGPT's record, the next continuation reaches the chat within one minute when no wait state is recorded.
- **SC-002**: A chat with an interrupted execution, a persistent wedge, an undelivered request or an irrecoverable conversation (FR-010) works again (a new model message and progress) within the stall limit plus five minutes.
- **SC-003**: A too-long refusal leads to work in a new conversation within five minutes.
- **SC-004**: Over one day of real use of the migrated tasks, no driven task is without a running turn and without a recorded reason for longer than its stall limit.
- **SC-005**: Zero cases of two drivers for one conversation, and zero duplicate continuations that ChatGPT's record shows as arrived.
- **SC-006**: Each drive in the report agrees with ChatGPT's records (conversation, message, time).
- **SC-007**: The owner sets up a driven task with one request to the local control plane ([interfaces, section 2](./contracts/interfaces.md)) and makes no further action for its work to continue.

## Open decisions (the owner's)

| Work | Now | If it becomes a driven task |
| --- | --- | --- |
| GitHub Issue Specification Audit, Research Mathematical Integrity Watch | hourly one-shots in new chats; their prompts ask to resume earlier progress | they run turn after turn, about six times the present volume of Extra High turns and GitHub calls |
| Workstreams `research` and `sage-indefinite-port` | auto-continuation stopped on 2026-11-18 and 2026-11-20 and nothing restarted them | the work starts again and runs continuously |
| Auto-continuation and watchdog | existing recovery mechanisms | one shared recovery authority for all active invocations; independent of continual-driving adoption |

## Assumptions

- Principle I authorizes failure recovery across both usage modes, not just
  continual driving. Timers trigger reconciliation or explicitly authorized
  operational budgets; they do not infer substantive success or failure.
- The stall limit has a default for each power position; the owner can change it for a task. The [data model](./data-model.md) gives the defaults, which come from measured turn lengths.
- Healthy turns without connector calls are not transport failures.
- The continuation is the configured ordinary message, not a requirement for
  the worker to report progress through a management tool.
- The app does not make, change or read recurring web tasks; the owner disables a web task that a driven task replaces.
- The supported platform is the owner's Linux host, with no display. The live checks run there.
- The live checks run on the Instant setting with short briefs, as in 001; no check waits for longer than a stall limit chosen for the check, or the 3-minute default of that setting where the check tests the default.
- The external watchdog's competing recovery duties are consolidated into the shared invocation and
  action recovery authority that interactive, one-shot and continually driven work must use. The
  watchdog may supply evidence to that authority. It is removed only after the authority has
  equivalent durable reconciliation and recovery coverage for all three kinds of work.
