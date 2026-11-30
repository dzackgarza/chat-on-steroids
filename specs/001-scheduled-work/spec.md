# Feature Specification: Scheduled Work

**Feature Branch**: `main` (this repository does not use feature branches)

**Created**: 2026-11-25

**Status**: Draft

**Input**: User description: "Scheduled work (recurring tasks and same-chat cron) for Chat On Steroids: reliable, evidence-based scheduling, delivery, verification and lifecycle of scheduled ChatGPT runs."

## Terms

Two kinds of recurring task exist. Do not mix them.

| Term | Definition |
| --- | --- |
| Recurring web task | A task of ChatGPT's own scheduled-task feature on chatgpt.com (backend `/backend-api/automations`). OpenAI's servers keep its schedule and start each run on OpenAI's side. This app does not make, change, start, observe or report a recurring web task. Its runs are not in the records of this app. |
| Recurring rack task | A locally configured task that this app keeps (durable state `scheduled-tasks`; `just tasks`). The system crontab signals the app each minute. An occurrence initially targets a new or existing conversation through the automation browser (`new_chat` or `same_chat`). Its run retains the invocation across recovery, even if the conversation must change. Configure tasks through the authenticated local control plane. |

A rack task and a web task can have the same title; they are still two tasks. On 2026-11-25
ChatGPT had 25 recurring web tasks, and one of them was enabled.

Locally orchestrated work has two normal-delivery policies, distinct from the
user's interactive ChatGPT work. All three require automatic failure recovery.
The [execution contract](../../docs/workstream-execution-contract.md) governs
these terms and supersedes any older requirement that equated one occurrence
with exactly one provider message or excluded scheduled work from recovery.

| Term | Definition |
| --- | --- |
| One-shot task | One authorized invocation, initially delivered into a new or existing conversation. A healthy answer returns control to the caller. Transport failures are recovered within that invocation, possibly using additional recovery requests or a replacement conversation. |
| Continually driven task | An authorized local policy for sending the next normal message after a healthy turn, until stopped or genuinely completed. It uses the same failure recovery as one-shot and interactive work. |
| Auto-continuation | Recovery of interrupted active execution, not a policy to send ordinary follow-up messages. |
| Deep recovery | Replacement of an irrecoverable or context-exhausted conversation while retaining the same invocation and workstream. |

A recurring schedule authorizes a sequence of one-shots, not a continual driver
and not a recovery mechanism. Recovery attempts must remain in the original run
record. The start window of a scheduled occurrence does not expire the recovery
obligation of an already accepted invocation.

In this specification, "task" means a recurring rack task.

| Term | Meaning |
| --- | --- |
| Task | A recurring rack task: a saved definition with a prompt, a schedule, a target and a power setting. |
| Power | The position of ChatGPT's own power control: Instant, Medium, High, Extra High or Pro. It selects the model and the thinking effort. |
| Target | Where the prompt goes. `new chat`: each occurrence starts a new ChatGPT conversation. `same chat`: each occurrence sends the prompt into one named conversation. |
| Occurrence | One instant that the schedule of a task names. |
| Run | The invocation authorized by one occurrence, including every delivery and recovery attempt until its terminal result. |
| Window | The time in which an occurrence can still start. It ends when the next occurrence of the same task is due. |
| Run record | The durable record of one run: its status, its facts and the evidence for each change of status. |
| Authority | The source that decides a fact. The constitution, principle II, gives the rank. |

The measured state of the present feature is in [research.md](./research.md). That file is the
reason for each requirement below.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A new-chat task starts on time and its record is true (Priority: P1)

The owner moved hourly workers out of recurring web tasks and into recurring rack tasks. Each
hour the app must start a new ChatGPT chat with the prompt of the task. The owner or a steward
agent then reads the run record and must be able to trust it: if the record says that a chat
started, ChatGPT has that chat, and if ChatGPT has a chat for the occurrence, the record names
it.

**Why this priority**: This is the function. In the measured day, ChatGPT started 42 chats
and the records named 20 of them. A record that is wrong makes each later function wrong.

**Independent Test**: Make a task with a short prompt that contains a random token and that
tells the model to reply with that token. Start one run immediately. Then compare the run
record with ChatGPT's own list of conversations: the record names one conversation, ChatGPT
has that conversation, its first message is the prompt, and no second conversation has that
token.

**Acceptance Scenarios**:

1. **Given** an enabled task and a signed-in browser, **When** an occurrence is due, **Then**
   one new ChatGPT conversation starts with the full prompt, and the run record shows `sent`
   with that conversation not later than 10 seconds after ChatGPT accepted the message.
2. **Given** a prompt that is longer than 10,240 characters, **When** its occurrence is due,
   **Then** the result is the same as in scenario 1.
3. **Given** a prompt that contains Markdown, for example text in backticks, **When** its
   occurrence is due, **Then** the result is the same as in scenario 1.
4. **Given** that the page closes or reloads after the send control is used and before the
   app reads the answer of ChatGPT's server, **When** the app has contact again, **Then** the
   app asks ChatGPT's records, and the run record becomes `sent` with the conversation or goes
   back to `waiting`. No second chat starts while the status is `unresolved`.
5. **Given** two timer signals for the same minute, or a restart of the app in that minute,
   **When** the occurrence is done, **Then** ChatGPT has one conversation for it.
6. **Given** the runs that the owner's tasks already made, **When** the truth audit reads any
   period of them, **Then** each run record agrees with ChatGPT's records.

---

### User Story 2 - The owner sees what each run did (Priority: P1)

The owner asked if the runs did substantive work. The answer must come from the run record
and not from a search through chats. For each run the record gives the facts: the model and
effort that ChatGPT used, when the model made its first connector call, how many connector
calls it made, when the turn ended, how the turn ended, and the final answer. The app gives
facts. The owner or the steward makes the judgment.

**Why this priority**: A run whose first message arrived and whose model stopped after 14
seconds with no work was recorded as `verified`. Delivery is not the result.

**Independent Test**: Run the token task from story 1. When the turn ends, the run record
shows `finished`, a turn result of `completed`, the duration, the count of connector calls,
and a final answer that contains the token. Each value agrees with ChatGPT's record of that
conversation.

**Acceptance Scenarios**:

1. **Given** a run that is `sent`, **When** the model makes its first connector call with the
   identity of the run, **Then** the record shows `working` and the time of that call.
2. **Given** a run whose turn ended, **When** the app reads ChatGPT's record, **Then** the
   record shows `finished`, the turn result, the end time and the final answer.
3. **Given** a turn that ChatGPT ended early or ended with an error, **When** the app reads
   ChatGPT's record, **Then** the turn result names that end, with ChatGPT's code where one
   exists. A failed accepted attempt enters shared recovery; only a terminal
   invocation receives a terminal run status.
4. **Given** a run that is `sent` and a model that made no connector call, **When** the turn
   ends, **Then** the record shows `finished` and zero connector calls.

---

### User Story 3 - A finished run holds nothing (Priority: P1)

Each hour adds a run. A terminal invocation must not retain unnecessary execution
resources or be treated as live work. A failed attempt under recovery is not a
terminal invocation. Preserve the workstream identity and history. The number
of open tabs must not grow with the number of completed invocations.

**Why this priority**: In the measured day 56 runs left 56 live rows and 22 open tabs on a
host with 8 GB of memory. 14 of 56 occurrences did not start. 7 of the 14 had the reasons of
a loaded browser: no answer in 10 seconds, a prompt box that did not become ready, no report
in time. The link between the tab count and those 7 is probable. It was not measured.

**Independent Test**: Count the open ChatGPT tabs. Run the token task five times. Not later
than two minutes after the fifth run is `finished`, the count of open tabs equals the first
count, and the app lists no live work for those five runs.

**Acceptance Scenarios**:

1. **Given** a new-chat run that is `sent`, **When** ChatGPT has accepted the message and the
   conversation is known, **Then** the app closes the tab that it opened for that run.
2. **Given** a run that is `finished`, `not_sent`, `rejected`, `missed` or `skipped`, **When**
   the app lists live work, **Then** the run is absent, and the app does not open a tab for it.
3. **Given** a finished run, **When** the owner opens its conversation in ChatGPT, **Then**
   the full conversation is there.

---

### User Story 4 - An occurrence that cannot start is not lost (Priority: P2)

The browser can be down. ChatGPT can show a verification page, a sign-in page or a usage
limit. The owner said that a failure before the send must not use up the occurrence in
silence. The app must record the exact reason, must try again while the message provably was
not accepted, and must keep a row for each occurrence that did not run.

**Why this priority**: 14 of 56 measured occurrences did not start. None was tried again and
no person was told. One same-chat schedule was silent for 12 hours.

**Independent Test**: Stop the automation browser. Let an occurrence of a one-minute task
become due. The record shows `waiting` with the reason "browser not reachable". Start the
browser. The same occurrence starts one chat and the record shows `sent`. ChatGPT has one
conversation for it.

**Acceptance Scenarios**:

1. **Given** a blocking state from the state table, **When** an occurrence is due, **Then**
   the record shows `waiting` and names that state in plain language.
2. **Given** a run that is `waiting`, **When** the blocking state ends inside the window,
   **Then** the app sends the message once.
3. **Given** a run that is `waiting`, **When** the window ends, **Then** the record shows
   `not_sent` with the last reason, and the next occurrence starts normally.
4. **Given** that the app was not running at the time of an occurrence, **When** the app
   starts inside the window, **Then** the occurrence starts late. **When** the app starts
   after the window, **Then** the record shows `missed`.
5. **Given** a usage limit for which ChatGPT publishes a reset time, **When** an occurrence
   is due, **Then** the record shows `waiting` with that reset time, and the app does not
   open a tab for the run before that time.

---

### User Story 5 - The owner selects the power of a task (Priority: P2)

A task names a position of ChatGPT's power control. A task can also name one exact model. A
hard task uses a strong position. A check task uses Instant, so that a live check of the
feature completes in less than two minutes. The record of each run shows the model and the
effort that ChatGPT used. The task names the position and not a model, because the positions
stay while ChatGPT replaces its models.

**Why this priority**: Today each run uses one fixed effort on the model family that the
page shows at that time. A fast check is not possible and the model of a run is not known.

**Independent Test**: Make token tasks on Instant, Medium, High and Extra High. Run each once.
The request of each run names the effort of its position, and ChatGPT's record of each
conversation shows the same model and effort as the run record.

**Acceptance Scenarios**:

1. **Given** a task with a power position, **When** a run is `sent`, **Then** the send request
   named the effort of that position, and ChatGPT's record of the answer shows it.
2. **Given** that ChatGPT's page is about to send with a different effort or a different
   model from the task, **When** the request is made, **Then** the request does not leave the
   browser, and the record shows `waiting` with the two settings.
3. **Given** that ChatGPT does not offer the position of the task, **When** an occurrence is
   due, **Then** no message is sent and the record shows `waiting` with the positions that
   ChatGPT offered.
4. **Given** the token task on Instant, **When** one run is started immediately, **Then** the
   run is `finished` in less than two minutes.

---

### User Story 6 - A same-chat schedule wakes one long conversation (Priority: P2)

A steward chat or an orchestrator chat works for days in one conversation. A schedule sends
it a short message, for example each 15 minutes, to start its next cycle. The message must
arrive when the chat is idle. When the conversation reaches ChatGPT's maximum length, the
schedule continues in a new conversation that gets the continuation prompt, on the model and
effort of the task.

**Why this priority**: The measured same-chat schedule delivered 6 of 24 recorded occurrences
and then was silent for 12 hours after its conversation was replaced.

**Independent Test**: Make a same-chat task with a one-minute schedule and the token prompt
on the fastest setting, in a conversation made for the test. Let three occurrences become
due. ChatGPT's record of the conversation shows three new user messages, each followed by an
answer with the token. The three run records name those three messages.

**Acceptance Scenarios**:

1. **Given** a same-chat task and an idle conversation, **When** an occurrence is due,
   **Then** the message is added to that conversation and the record shows `sent` with the
   identifier of the new message.
2. **Given** that ChatGPT's server says that the conversation is generating, **When** an
   occurrence is due, **Then** the record shows `waiting` with the reason "the chat is
   generating", and the message is sent when the turn ends inside the window.
3. **Given** that the turn of the last occurrence has not ended, **When** the next occurrence
   is due, **Then** the record of the next occurrence shows `skipped` with that reason.
4. **Given** that ChatGPT refuses the message because the conversation is too long, **When**
   the app reads that refusal, **Then** the app starts one new conversation with the
   continuation prompt, moves the task to it, and records the hand-over in the run record.
5. **Given** a hand-over that cannot complete, **When** an occurrence is due, **Then** the
   record shows `waiting` with the reason, as in story 4. The schedule is never silent.

---

### User Story 7 - A report in plain language (Priority: P3)

The owner and the steward read one report: for each task, the next occurrence and the last
runs, each with its status, its reason, its conversation and its facts. The text uses the
words of this specification. It does not use the internal words of the app.

**Why this priority**: The owner could not read the present failure reports.

**Independent Test**: Cause one `waiting` run and one `finished` run. A person who has not
read the code reads the report and can say, for each run, what occurred and what occurs next.

**Acceptance Scenarios**:

1. **Given** runs in each status, **When** the report is read, **Then** each run shows its
   status, the reason in one sentence, the conversation where one exists, and the next
   automatic action or "none".
2. **Given** a local orchestrator that asks the authenticated control plane for task status, **When**
   the answer comes, **Then** it has the same content as the report.

---

### Edge Cases

- The task is changed, disabled or deleted while a run is `waiting` or `sending`: the run
  stops before the send and the record says why. A run that is `sent` continues to `finished`.
- The prompt box of the page holds text that the app did not type: the app does not change
  that text, sends nothing, and records `waiting` with that reason.
- The app cannot write its records, for example because the disk is full: the app starts no
  run, and the report and the timer log say so.
- The host clock changes: an occurrence is identified by the task and its scheduled instant,
  so a clock step cannot make a second run for one occurrence.
- ChatGPT's history-read budget is used up: the app waits for the time that ChatGPT gives
  and reads again. A run stays `sent` or `working` during that time. It does not fail.
- A run is `unresolved` and ChatGPT's records cannot be read: the run stays `unresolved` with
  the reason, and the next read decides it.
- The same-chat conversation is archived or deleted by a person: the record shows `rejected`
  with ChatGPT's answer, and the task shows that its target is gone.
- Two tasks are due in the same minute: both run. The order has no effect on the records.
- The model in a new chat does not use the connector: the run still reaches `finished`.

## Requirements *(mandatory)*

### Functional Requirements

**Tasks and schedules**

- **FR-001**: The owner and authorized local orchestrators MUST be able to make, change,
  list, enable, disable and delete tasks through the local control plane. This is not
  an ordinary worker-facing MCP operation.
- **FR-002**: A task MUST hold a title, a prompt, a schedule, a target and a power position.
  A task MAY hold one exact model.
- **FR-003**: Schedules MUST use the clock of the host. A task does not hold a time zone.
- **FR-004**: The owner or an authorized local orchestrator MUST be able to start one
  run of a task immediately.
- **FR-005**: One timer source MUST drive the two targets.

**Runs**

- **FR-006**: Each occurrence MUST have one run record, which is made durable before the
  browser is used.
- **FR-007**: A run MUST have a closed, explicit invocation state, distinct from the
  state of each delivery attempt. Its state must distinguish an initial delivery
  pending, an active execution, recovery pending/in progress, a healthy answer,
  authorized stop or completion, and an occurrence that never started. The existing
  statuses are legacy projections, not the definition of an invocation.
- **FR-008**: Each change of status MUST record the time, the source of the evidence and the
  raw facts.
- **FR-009**: Each occurrence MUST cause at most one accepted initial prompt. Each
  recovery action MUST have its own durable identity under the same occurrence;
  it MUST NOT create an independent scheduled run. No action may be accepted twice.
- **FR-010**: The app MUST retry an ambiguous submission only after evidence establishes
  nonacceptance. If an accepted request fails during execution, the shared recovery
  protocol MUST resume it or perform deep recovery under the same invocation.

**Evidence**

- **FR-011**: `sent` MUST come only from the answer of ChatGPT's server to the send request
  of the page, or from ChatGPT's stored record of the message.
- **FR-012**: The conversation of a run MUST come from ChatGPT's server or from ChatGPT's
  stored record. The app MUST confirm it by the identifier of the message, not by a
  comparison of displayed text.
- **FR-013**: Active execution MUST come from evidence of the accepted request and
  its execution state. A correlated connector call is supplementary evidence,
  not a prerequisite for working or recovery.
- **FR-014**: A normal response or failed turn MUST be recorded from provider
  evidence. Failure of one attempt MUST NOT finish the invocation while recovery
  is pending. A current claimant's explicit `done` or an authorized stop is a
  separate terminal authority.
- **FR-015**: A reason for `waiting`, `not_sent` or `rejected` MUST be a state from the state
  table, with the code or the status that ChatGPT or the browser gave.
- **FR-016**: Page structure and page text MUST NOT cause a change of status.
- **FR-017**: A result that is not in the state table MUST be recorded as `unknown state`
  with the raw facts, and the run MUST go to `waiting`. The state table then gets a new row.

**Facts of a run**

- **FR-018**: The run record MUST hold the model and effort that ChatGPT used, the
  conversation, the identifier of the message, the time of the first connector call, the
  count of connector calls, the time of the last connector call, the end time of the turn,
  the turn result and the final answer.
- **FR-019**: The run record MUST hold the time that each stage took.

**Resources**

- **FR-020**: A new-chat run MUST hold a browser tab only from the start of `sending` to
  `sent`.
- **FR-021**: A terminal invocation MUST NOT be automatically driven or recovered.
  A terminal delivery attempt MUST NOT end the invocation if recovery is needed.
- **FR-022**: A wait of one run MUST NOT stop the send of a different run.
- **FR-023**: The app MUST read a full ChatGPT conversation only when a requirement needs it,
  through one reader that obeys the wait time that ChatGPT gives.
- **FR-024**: The app MUST NOT reload a page from the start of `sending` to `sent`.

**Model and effort**

- **FR-025**: The app MUST NOT send a message when the request of the page names a model or
  effort that the power position of the task does not give, or a model that differs from the
  exact model of the task.

**Same chat**

- **FR-026**: A same-chat message MUST be sent only when ChatGPT's server says that the
  conversation is not generating.
- **FR-027**: If the current conversation is irrecoverable or exhausted, shared deep
  recovery MUST preserve the invocation, relevant context and workstream. Future
  same-chat occurrences follow the recovered conversation. This also applies to
  an already accepted new-chat occurrence that fails in execution.

**Reports**

- **FR-028**: One report MUST show each task, its next occurrence and its last runs, with the
  status, the reason, the conversation and the facts of each run.
- **FR-029**: A truth audit MUST compare the run records with ChatGPT's records and MUST list
  each difference.
- **FR-030**: The text of each status, reason and refusal MUST obey principle V of the
  constitution.

**Removed mechanisms**

- **FR-031**: A failed comparison of displayed text MUST NOT hold back other chats, MUST NOT
  rotate the identity of a run, and MUST NOT clear the prompt box.

### State table

Each row is a state of ChatGPT, of the browser or of the host that scheduled work must
handle. "Seen" gives the date of a live observation. A state that was not seen has no
handling (constitution, principle III) and goes through FR-017 when it first occurs.

| State | Seen | Required result |
| --- | --- | --- |
| The server accepted the send request | 2026-11-25 | `sent` |
| The page route changes to a temporary name, then to the conversation | 2026-11-25 | No change of status. The route is not the authority. |
| The displayed first message is cut at 10,240 characters | 2026-11-25 | No effect |
| The displayed first message shows Markdown as formatted text | 2026-11-25 | No effect |
| The page reloads after the send; the server then refuses to resume the stream | 2026-11-25 | `sent` stays. The turn is read from ChatGPT's server. |
| The history-read budget is used up (ChatGPT gives a wait time) | 2026-11-25 | Wait for that time. No change of status. |
| ChatGPT shows a verification page | 2026-11-24 | `waiting`, then the rule of FR-010 |
| The browser does not answer or cannot open a tab | 2026-11-24 | `waiting` |
| The prompt box does not become ready | 2026-11-24 | `waiting` |
| ChatGPT does not offer the power position of the task | 2026-11-24 | `waiting`, with the offered positions |
| The send control was used and the page sent no request | 2026-09 | `waiting` |
| A read of ChatGPT's records is rate-limited | 2026-11-25 | Wait for the time ChatGPT gives. No change of status. |
| A usage limit blocks sends until a published time | 2026-09-26 | `waiting` until that time |
| The prompt box holds text that the app did not type | 2026-09 | `waiting` |
| The conversation is longer than ChatGPT permits | 2026-11-19 | Deep recovery under the same invocation (FR-027) |
| The server says that a conversation generates, and its last change is old | 2026-11-22 | Same chat: `waiting`, with the two facts |
| The turn ended normally | 2026-11-25 | `finished`, result `completed` |
| ChatGPT ended the turn early | 2026-08 | Record the attempt result; distinguish owner stop from execution failure and recover the latter within the invocation |
| The app cannot write its records | 2026-11-24 | No run starts. The report says so. |
| The browser process stops | 2026-11-24 | `waiting`; a run in `sending` becomes `unresolved` |
| The browser is not signed in to ChatGPT | not seen | FR-017 |
| The server refuses the send request with an error status | not seen | FR-017 |
| ChatGPT shows a capacity or outage page | not seen | FR-017 |

### Key Entities

- **Task**: title, prompt, schedule, target, power, exact model (optional), enabled. For
  `same chat`: the conversation and the continuation prompt.
- **Occurrence**: a task and a scheduled instant. It is the identity of a run.
- **Run record**: an occurrence, a status, the reason, the conversation, the message
  identifier, the facts of FR-018, the stage times, and the list of status changes with
  their evidence.
- **State table**: the closed list of external states, each with its observation date and
  its required result.
- **Deep recovery**: the record of replacing an irrecoverable conversation while
  preserving the invocation and workstream, with the failure evidence and exact
  successor receipt. Future same-chat occurrences follow the new route.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The truth audit of the owner's real tasks finds zero differences between the
  run records and ChatGPT's records. The audit reads the runs that the tasks made on their
  normal schedule. It adds no run.
- **SC-002**: In the audited runs, ChatGPT has zero duplicate initial prompts or
  recovery actions. Every additional conversation belongs to a recorded deep
  recovery of the same invocation or a distinct authorized occurrence.
- **SC-003**: In the audited runs, each occurrence that did not start has a reason from the
  state table, and each state that ended inside the window was followed by one start.
- **SC-004**: A prompt of 12,000 characters with Markdown gives the same records as a prompt
  of 100 characters.
- **SC-005**: Two minutes after five check runs are in a terminal status, the count of open
  ChatGPT tabs equals the count before the first of them.
- **SC-006**: The owner reads the report and names, for each of the last 24 runs, whether
  the model worked and how the turn ended, without opening a chat.
- **SC-007**: One live check of the feature, from the start of a run to a `finished` record
  that agrees with ChatGPT, completes in less than two minutes.
- **SC-008**: A same-chat schedule of one minute delivers each occurrence that is due while
  its conversation is idle, for ten minutes, with no occurrence that has no record. After a
  hand-over to a new conversation, the next occurrence is delivered there.

## Assumptions

- The supported platform is the Linux headless daemon with its automation browser. The app
  reads its evidence through the debugging interface of that browser. Other platforms are
  added on request.
- One ChatGPT account is signed in to the automation browser. A person signs in.
- A person completes a verification page when ChatGPT does not clear it without action.
- A new-chat occurrence authorizes one initial prompt, not further ordinary
  turns. Recovery of that occurrence is permitted and required when its
  accepted execution fails.
- The app does not send a notification outside its report. The owner did not ask for one.
- The start window of an occurrence ends when the next occurrence of the same
  task is due. It does not terminate an already accepted invocation or its recovery.
- The typed prompt stays the full prompt of the task. The connector does not supply it.
- Present tasks are converted once to the new definition. Their time zone is dropped.
- The capacity of the host (memory and disk) is the owner's to supply. This feature limits
  what it holds (stories 3 and 4) and reports a host that cannot write records.
