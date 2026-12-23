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

The Rust service of [#11](https://github.com/dzackgarza/chat-on-steroids/issues/11) sends with no
conversation page. For it, the words "browser", "page" and "tab" in this specification state
results: one conversation for each occurrence, no resource held after the run, and no send with
a wrong setting. #11 T006 removes these words together with the page implementation.

| Term | Definition |
| --- | --- |
| One-shot task | One authorized invocation, initially delivered into a new or existing conversation. A healthy answer returns control to the caller. Transport failures are recovered within that invocation, possibly using additional recovery requests or a replacement conversation. |
| Continually driven task | An authorized local policy for sending the next normal message after a healthy turn, until stopped or genuinely completed. It uses the same failure recovery as one-shot and interactive work. |
| Auto-continuation | Recovery of interrupted active execution, not a policy to send ordinary follow-up messages. |
| Deep recovery | Replacement of an irrecoverable or context-exhausted conversation while retaining the same invocation and workstream. |

A recurring schedule authorizes a sequence of one-shots, not a continual driver
and not a recovery mechanism. Recovery attempts must remain in the original run
record. The start window of a scheduled occurrence does not expire the recovery
obligation of an already accepted invocation, or a hand-over that started (US6-4).

In this specification, "task" means a recurring rack task.

| Term | Meaning |
| --- | --- |
| Task | A recurring rack task: a saved definition with a prompt, a schedule, a target and a power setting. |
| Power | The position of ChatGPT's own power control: Instant, Medium, High, Extra High or Pro. It selects the model and the thinking effort. |
| Target | Where the prompt goes. `new chat`: each occurrence starts a new ChatGPT conversation, which is a Temporary Chat ([Temporary runs](#temporary-runs)). `same chat`: each occurrence sends the prompt into one named conversation. |
| Occurrence | One instant that the schedule of a task names. A one-time task has one occurrence. |
| Run | The invocation authorized by one occurrence, including every delivery and recovery attempt until its terminal result. |
| Temporary run | A run of a `new chat` task that is neither a hand-over nor continually driven work. Its conversation is a Personalized Temporary Chat of ChatGPT. |
| Window | The time in which an occurrence can still start. It ends when the next occurrence of the same task is due, or 24 hours after the instant when the task has no later occurrence. An immediate run obeys the same rule. |
| Run record | The durable record of one run: its status, its facts and the evidence for each change of status. |
| Authority | The source that decides a fact. The constitution, principle II, gives the rank. |

### Temporary runs

ChatGPT keeps a Temporary Chat out of the history of the account, and the chat cannot be opened
again after a person leaves it unsaved. With "Personalized" selected before the first message, the
chat can use plugins, and thus the connector; with "Unpersonalized" it cannot
([OpenAI, Temporary chat in ChatGPT](https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt),
retrieved 2026-12-08). ChatGPT's server gives no body of such a chat
([ChatGPT backend API](../../docs/chatgpt-backend-api.md), "No readable server body").
[FR-032 to FR-035](#functional-requirements) and
[Result of each interrupted temporary run](#result-of-each-interrupted-temporary-run) give the
behavior. `same chat` tasks, hand-overs and continually driven work do not change.

These clauses are different for a temporary run. The clause itself holds for all other runs.

| Clause | For a temporary run |
| --- | --- |
| User Story 1, scenario 4 | ChatGPT's records cannot decide the send. Case 1 or case 2 applies. |
| User Story 2, scenarios 2 and 3 | The turn result and the final answer come from the response stream, not from ChatGPT's record. Without a saved answer, case 2, 3 or 4 applies. |
| User Story 3, scenario 1, and FR-020 | When a browser page sends the message, the run holds its tab until the answer is saved or observation ends. The stream in that page is the only copy of the answer. |
| User Story 3, scenario 3 | The owner reads the full answer in the run record. The conversation cannot be opened again in ChatGPT. |
| FR-029 and SC-001 | The truth audit lists the run as not compared, because ChatGPT has no readable record of it. |
| "Edge Cases", the `unresolved` run whose records cannot be read | No later history read decides the run. Case 1 applies. |
| State table, "The page reloads after the send; the server then refuses to resume the stream" | `sent` stays. The turn is not read from ChatGPT's server. Case 2 applies. |

Where a different clause or an independent test compares a run with ChatGPT's record, the evidence
of a temporary run is its send request, the response stream and the connector records.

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
record with the send request, its response stream and ChatGPT's own list of conversations: the
record names the one conversation that the stream gave, the one accepted message is the message of
the run (FR-009), the full answer with the token is in the run record, and ChatGPT's list does not
contain the chat.

**Acceptance Scenarios**:

1. **Given** an enabled task and a signed-in browser, **When** an occurrence is due, **Then**
   one new ChatGPT conversation starts with a message that contains the full prompt, and the
   run record shows `sent` with that conversation.
2. **Given** a prompt that is longer than 10,240 characters, **When** its occurrence is due,
   **Then** the result is the same as in scenario 1.
3. **Given** a prompt that contains Markdown, for example text in backticks, **When** its
   occurrence is due, **Then** the result is the same as in scenario 1.
4. **Given** that the page closes or reloads after the send control is used and before the
   app reads the answer of ChatGPT's server, **When** the app has contact again, **Then** the
   app asks ChatGPT's records, and the run record becomes `sent` with the conversation or goes
   back to `waiting`. No second chat starts while the status is `unresolved`. For a temporary run,
   case 1 or case 2 of [Temporary runs](#result-of-each-interrupted-temporary-run) applies instead.
5. **Given** two timer signals for the same minute, or a restart of the app in that minute,
   **When** the occurrence is done, **Then** ChatGPT has one conversation for it.
6. **Given** the runs that the owner's tasks already made, **When** the truth audit reads any
   period of them, **Then** each run record agrees with ChatGPT's records.
7. **Given** a temporary run whose turn ended normally, **When** the owner reads the run record and
   the account's conversation list, **Then** the full answer is in the run record and the list does
   not contain the chat.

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
   record shows `finished`, the turn result, the end time and the final answer. The app does not
   read such a record for a temporary run ([Temporary runs](#temporary-runs)).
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
   conversation is known, **Then** the app closes the tab that it opened for that run. When a
   browser page sent the message of a temporary run, the app closes that tab when the answer is
   saved or observation ends.
2. **Given** a run that is `finished`, `not_sent`, `rejected`, `missed` or `skipped`, **When**
   the app lists live work, **Then** the run is absent, and the app does not open a tab for it.
3. **Given** a finished run, **When** the owner opens its conversation in ChatGPT, **Then**
   the full conversation is there. For a temporary run, the full answer is in the run record, and
   the conversation cannot be opened again.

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
3. **Given** a run that is `waiting` and not in recovery, **When** the window ends, **Then** the record shows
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
2. **Given** a request that breaks FR-025, **When** the app checks it before the send,
   **Then** the request is not sent, and the record shows `waiting` with the two settings.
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
2. **Given** that ChatGPT's server says that the conversation is generating, and the turn does
   not belong to an earlier invocation of the same task (scenario 3), **When** an occurrence is
   due, **Then** the record shows `waiting` with the reason "the chat is
   generating", and the message is sent when the turn ends inside the window.
3. **Given** that an earlier invocation of the same task is still active, `unresolved` or recovering, **When**
   the next occurrence is due, **Then** the record of the next occurrence shows `skipped` with
   that reason.
4. **Given** that ChatGPT refuses the message because the conversation is too long, **When**
   the app reads that refusal, **Then** the app starts one new conversation under the same run,
   with the message that FR-027 requires, records the hand-over in the
   run record, and moves the task to it only if the task still exists and still names the replaced
   conversation.
5. **Given** a hand-over that cannot complete, **When** its message cannot be sent, **Then**
   the record of the run that does the hand-over shows `waiting` with the reason, also after its
   window. An occurrence that is due in that time follows scenario 3. The schedule is never
   silent.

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

- The task is changed, disabled or deleted. The change affects only future occurrences and unsent
  work. When ChatGPT accepted no message of a run that is `waiting` or `sending`, the run stops
  before the send, the record says why, and the run becomes `not_sent`, also during the hand-over of
  a refused send. A run that is `sent` continues to `finished`. An accepted `same_chat` run keeps its
  recovery after the change, also when its turn fails after the change. Only for a temporary run does
  the change stop the recovery. When ChatGPT accepted a message of a temporary run and the run is in
  recovery, the change has the effect of an owner pause (execution contract, section 3): the app sends
  no recovery message. The run becomes `unresolved`, which is not terminal, and keeps its
  workstream. The same applies when an accepted temporary run fails after the change. The status and the
  report then say that ChatGPT accepted the message and that recovery stopped because the task
  changed; they do not say that acceptance is unknown. Its terminal status is `finished`, from a healthy answer, an explicit `done` or an
  authorized stop (FR-014).
- The app cannot write its records, for example because the disk is full: the app starts no
  run, and the report and the timer log say so.
- The host clock changes: an occurrence is identified by the task and its scheduled instant,
  so a clock step cannot make a second run for one occurrence.
- ChatGPT's history-read budget is used up: the app waits for the time that ChatGPT gives
  and reads again. A run stays `sent` or `working` during that time. It does not fail.
- A run is `unresolved` and ChatGPT's records cannot be read: the run stays `unresolved` with
  the reason, and the next read decides it. When the records show after the end of the window
  that ChatGPT did not accept the message, a run that is not in recovery goes to `waiting` and
  then to `not_sent`. A run in recovery goes to `waiting` and its recovery continues. For a
  temporary run no later read decides, and case 1 of
  [Temporary runs](#result-of-each-interrupted-temporary-run) applies.
- A person deletes the conversation of a same-chat task: a run with no accepted message stays
  `waiting` with ChatGPT's answer and becomes `not_sent` when its window ends. The app starts no
  replacement for it. FR-027 applies to a run whose message was accepted.
- A person archives the conversation of a same-chat task: no send into an archived conversation
  was observed, so FR-017 applies.
- Two tasks are due in the same minute: both run. The order has no effect on the records.
- The model in a new chat does not use the connector: the run still reaches `finished`.

## Requirements *(mandatory)*

### Functional Requirements

**Tasks and schedules**

- **FR-001**: The owner and authorized local orchestrators MUST be able to make, change,
  list, enable, disable and delete tasks through the local control plane. This is not
  an ordinary worker-facing MCP operation.
- **FR-002**: A task MUST hold a title, a prompt, a schedule, a target and a power position.
  The schedule is a cron expression, or one instant for a one-time task. A task MAY hold one
  exact model.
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
  authorized stop or completion, and an occurrence that never started. The execution
  contract, section 5, owns this state. The run statuses are its projections; the
  [data model](./data-model.md#run-status) gives the projection of each state.
- **FR-008**: Each change of status MUST record the time, the source of the evidence and the
  raw facts.
- **FR-009**: Each occurrence MUST cause at most one accepted initial prompt. The
  [data model](./data-model.md#message-of-a-run) gives the parts of each message. Each
  recovery action MUST have its own durable identity under the same occurrence;
  it MUST NOT create an independent scheduled run. No action may be accepted twice.
- **FR-010**: The app MUST retry an ambiguous submission only after evidence establishes
  nonacceptance. If an accepted request fails during execution, the shared recovery
  protocol MUST resume it or perform deep recovery under the same invocation.

**Evidence**

- **FR-011**: `sent` MUST come only from the answer of ChatGPT's server to the send request
  of the page, or from ChatGPT's stored record of the message. FR-033 gives the evidence of a
  temporary run.
- **FR-012**: The conversation of a run MUST come from ChatGPT's server or from ChatGPT's
  stored record. The app MUST confirm it by the identifier of the message, not by a
  comparison of displayed text.
- **FR-013**: Active execution MUST come from evidence of the accepted request and
  its execution state. A run is active from `sent`. `working` adds the fact that the
  model made a correlated connector call. That call is supplementary evidence, not a
  prerequisite for active execution, for recovery or for `finished`.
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
  `sent`. A temporary run that a browser page sends MUST hold its tab until its answer is saved or
  observation ends, and no longer.
- **FR-021**: A terminal invocation MUST NOT be automatically driven or recovered.
  A terminal delivery attempt MUST NOT end the invocation if recovery is needed.
- **FR-022**: A wait of one run MUST NOT stop the send of a different run.
- **FR-023**: The app MUST read a full ChatGPT conversation only when a requirement needs it,
  through one reader that obeys the wait time that ChatGPT gives.
- **FR-024**: The app MUST NOT reload a page from the start of `sending` to `sent`.

**Model and effort**

- **FR-025**: The app MUST NOT send a message when its request names an effort that the power
  position of the task does not give, a model that is not a Pro model for the position Pro, a
  Pro model for a different position, or a model that differs from the exact model of the task.

**Same chat**

- **FR-026**: A same-chat message MUST be sent only when ChatGPT's server says that the
  conversation is not generating. The age of the last change of the conversation MUST NOT
  replace that answer. It can only start a check of a higher source.
- **FR-027**: If the current conversation is irrecoverable or exhausted, shared deep
  recovery MUST preserve the invocation, its workstream, its workspace and its model and effort
  configuration. The replacement conversation gets only the external bootstrap of
  [Feature 012, FR-08](../012-direct-conversations/spec.md). Future same-chat
  occurrences follow the recovered conversation. This also applies to an already accepted
  new-chat occurrence that fails in execution, and to a send that ChatGPT refuses because the
  conversation is too long.

**Reports**

- **FR-028**: One report MUST show each task, its next occurrence and its last runs, with the
  status, the reason, the conversation and the facts of each run.
- **FR-029**: A truth audit MUST compare the run records with ChatGPT's records and MUST list
  each difference. It MUST list a temporary run as not compared.
- **FR-030**: The text of each status, reason and refusal MUST obey principle V of the
  constitution.

**Removed mechanisms**

- **FR-031**: A failed comparison of displayed text MUST NOT hold back other chats, MUST NOT
  rotate the identity of a run, and MUST NOT clear the prompt box.

**Temporary runs**

- **FR-032**: A temporary run MUST send its initial prompt to a new Personalized Temporary Chat with
  the power of the task. The app MUST send the message only when its request has both
  `history_and_training_disabled` and `temporary_chat_requests_personalization` true. If not, no
  message is sent and the record shows `waiting` with the reason `temporary_chat_unavailable`. Like
  FR-025, this is a check of the app before the send. The app MUST NOT send the message to an
  ordinary chat instead, and MUST NOT save the Temporary Chat. The task gets no new field. A
  continuation in the same Temporary Chat names the conversation and its exact last message, has
  `history_and_training_disabled` true and omits `temporary_chat_requests_personalization`, which
  ChatGPT accepts only in the request that starts the chat.
- **FR-033**: For a temporary run, the acceptance, the conversation, the turn result and the final
  answer MUST come from the response stream, or from the other facts that FR-033 and the cases name,
  and not from ChatGPT's history. Two facts prove
  acceptance: HTTP 200 with the conversation identity from the stream, or a connector claim of the
  workstream of the run. Only the message of the run gives that workstream to a model.
- **FR-034**: An interrupted temporary run MUST have the result of its case in
  [Result of each interrupted temporary run](#result-of-each-interrupted-temporary-run).
- **FR-035**: The report of an interrupted temporary run MUST give the facts that its case names,
  and MUST NOT promise a check of ChatGPT's history.

### Result of each interrupted temporary run

The [execution contract](../../docs/workstream-execution-contract.md), sections 3 and 4, owns
recovery. These cases add no recovery mechanism, and no case uses a history read or an ordinary
chat.

| Case | Evidence | Result of the run | Next action of the app |
| --- | --- | --- | --- |
| 1. Acceptance is unknown | The request left. The server gave no answer, or gave HTTP 200 without the conversation identity. No connector claim. | `unresolved` | Sends nothing. Waits for a connector claim. |
| 2. Acceptance is known, and observation is lost | A fact of FR-033 proves acceptance. The stream was lost or the app restarted. No fact shows the end or a failure. | The run does not end. Its report gives interrupted observation with the last stream status, its source and its time, and gives `working` only after new evidence arrives. | Reads `stream_status` and the workstream records until they show case 4, or a recorded failure shows case 3 |
| 3. The accepted turn failed | A fact of FR-033 proves acceptance, and the stream recorded an early end (`interrupted`, `max_tokens`), a "conversation too large" code or a different error code | The same run is in recovery: `unresolved`, `waiting` or `sending` with `recovery` set, then `sent` | Sends one recovery message in the same run and workstream, with the exceptions in "Case 3" |
| 4. The turn ended, and the answer was not captured | See "Case 4" | `finished`, turn result `unknown_result`, code `temporary_result_unavailable` | None |

**Case 1.** This case applies only when the server gave no answer to the request, or gave HTTP 200
without the conversation identity. A status that is not 200 is a refusal and follows the
[state table](#state-table). In case 1 no available source can prove nonacceptance, so the app does
not send the message again (FR-010). A connector claim moves the run to case 2. An explicit `done` or an authorized stop also ends the run (FR-014). The end of the window
does not change the run to `not_sent`. The report says that acceptance is not known, that no second
message is sent, and that ChatGPT's history cannot decide it.

**Case 2.** This is not an ambiguous delivery. After a stream drop, the app first resumes the
stream. If a complete answer was already saved, the app publishes it and the run is `finished`,
`completed`. Otherwise the app uses these facts:

- `IS_STREAMING`, a running tool call or recent connector activity: the run keeps its status.
  `IS_STREAMING` is not proof of a live turn, and its age does not prove a failure.
- A failed read of `stream_status`: the run keeps its status, and the app reads again after the wait
  time.
- A claim proves acceptance, but the conversation identity is not known: the app cannot read
  `stream_status`. The workstream records alone decide.

The report shows that observation was interrupted, the last stream status and its time. An
authorized stop also ends the run.

**Case 3.** Loss of observation alone is not a failure and starts no recovery. After an early end,
the app continues in the same Temporary Chat from the exact last message. If that chat is exhausted
or cannot be reached, deep recovery uses a fresh Personalized Temporary Chat. Its first
message is the external bootstrap of [Feature 012, FR-08](../012-direct-conversations/spec.md), and
deep recovery fences the old claim. The recovery message tells the model not to repeat completed
effects. A usage limit delays the recovery; it causes no new conversation. If the task was changed, disabled or deleted, the app sends no recovery
message and the run stays `unresolved` ([Edge Cases](#edge-cases)). If acceptance of the recovery
message is unknown, case 1 applies to that message. An owner stop and an earlier explicit `done` are
terminal (FR-014): after either of them the app sends no recovery message, and the run is `finished`
with the turn result that the app recorded.

**Case 4.** This case applies only when the app does not observe or resume a stream of the turn, and
no failure is recorded. One of these facts then shows the end of the turn:

1. The run record has the terminal event of the stream, but no saved answer.
2. The worker called `done` for this assignment after acceptance.
3. `stream_status` is `COMPLETE` or `IS_STOP_REQUESTED` for the conversation identity from the
   stream, no tool call of the workstream runs, and the workstream had no activity for the existing
   two-minute handoff time.

The report says that the turn ended, that the answer was not captured, and that ChatGPT cannot
supply it. It gives the count of connector calls. It does not say that the work is complete or that
it failed. The app sends nothing, because the work can already have effects. The owner can start a
new run (FR-004). The send receipt of
[feature 012](../012-direct-conversations/spec.md) is a separate record: without a final record,
`COMPLETE` establishes no answer there and permits no second send.

**Authorized stop.** The owner, or a local program that the owner authorized, can end a temporary run
that is `unresolved`, `sent` or `working` while the app observes or resumes no stream of it. The run
becomes `finished`. If the app already recorded a failed or ended turn, the run keeps that turn result
and its code, and the evidence names the stop. Only a run with no recorded turn result gets
`unknown_result` with the code `authorized_stop`. Its workstream ends as at each other end of a run,
and the app sends nothing more for it. In the present implementation the control is a [local route](./contracts/interfaces.md#2-local-routes-a-local-program-with-the-local-credential).
It ends the run and does not stop a turn at ChatGPT. In the service the control is the Stop operation,
and the report uses its answer: stopped, already ended, unconfirmed or unavailable (#11 FR-07). The
sentences are in [interfaces.md](./contracts/interfaces.md).

**Facts that are not established.** `stream_status` of a Temporary Chat was read only after the end
of a turn, and it was `COMPLETE`. These facts are not established:

1. the value of `stream_status` while a Temporary Chat turn runs with no observer;
2. whether a Temporary Chat turn always continues after its observer is lost;
3. whether `COMPLETE` can occur before the end of such a turn;
4. whether ChatGPT accepts a continuation in a Temporary Chat after a restart of the app;
5. a complete live recovery of a scheduled temporary run.

A live check MUST establish the first three before the app uses the third fact of case 4.

### State table

Each row is a state of ChatGPT, of the browser or of the host that scheduled work must
handle. "Seen" gives the date of a live observation. A state that was not seen has no
handling (constitution, principle III) and goes through FR-017 when it first occurs. The
[state catalogue](../../docs/scheduled-work-states.md) is part of this table. It gives the evidence
of each state and the more detailed states of the request and of the page.

| State | Seen | Required result |
| --- | --- | --- |
| The server accepted the send request | 2026-11-25 | `sent`. FR-033 gives the proof for a temporary run. |
| The page route changes to a temporary name, then to the conversation | 2026-11-25 | No change of status. The route is not the authority. |
| The displayed first message is cut at 10,240 characters | 2026-11-25 | No effect |
| The displayed first message shows Markdown as formatted text | 2026-11-25 | No effect |
| The page reloads after the send; the server then refuses to resume the stream | 2026-11-25 | `sent` stays. The turn is read from ChatGPT's server. Temporary run: it is not read there, and case 2 applies. |
| The history-read budget is used up (ChatGPT gives a wait time) | 2026-11-25 | Wait for that time. No change of status. |
| ChatGPT shows a verification page | 2026-11-24 | `waiting`, then the rule of FR-010 |
| The browser does not answer or cannot open a tab | 2026-11-24 | `waiting` |
| The prompt box does not become ready | 2026-11-24 | `waiting` |
| ChatGPT does not offer the power position of the task | 2026-11-24 | `waiting`, with the offered positions |
| The send control was used and the page sent no request | 2026-09 | `waiting` |
| A read of ChatGPT's records is rate-limited | 2026-11-25 | Wait for the time ChatGPT gives. No change of status. |
| A usage limit blocks sends until a published time | 2026-09-26 | `waiting` until that time |
| The prompt box holds text when the try starts | 2026-09, 2026-11-26 | No effect on the run. The app replaces the text. Ends with the page implementation. |
| The conversation is longer than ChatGPT permits | 2026-11-19 | Deep recovery under the same invocation (FR-027) |
| The server says that a conversation generates, and its last change is old | 2026-11-22 | No change of status for the run of that turn. Same chat: `skipped` when the turn belongs to an earlier invocation of the same task; for another turn `waiting`, with the two facts |
| The conversation is deleted | 2026-12-04 (a read answers 404, `conversation_deleted`) | No accepted message: `waiting` with that answer, `not_sent` at the end of the window. Accepted run: FR-027 |
| The turn ended normally | 2026-11-25 | `finished`, result `completed` |
| ChatGPT ended the turn early | 2026-08 | Record the attempt result; distinguish owner stop from execution failure and recover the latter within the invocation. After an owner stop or an earlier `done`, no recovery ([case 3](#result-of-each-interrupted-temporary-run)) |
| The app cannot write its records | 2026-11-24 | No run starts. The report says so. |
| The browser process stops | 2026-11-24 | `waiting`; a run in `sending` becomes `unresolved` |
| ChatGPT's server gives no body of a Temporary Chat (404, `conversation_inaccessible`) | 2026-12-05 | No history read decides a temporary run (FR-033) |
| `stream_status` of a Temporary Chat is `COMPLETE` after the end of its turn | 2026-12-06 | Case 4, third fact, after the live check that it needs |
| ChatGPT refuses a continuation in a Temporary Chat that has the personalization field (422) | 2026-12-12 | The continuation omits the field (FR-032) |
| The browser is not signed in to ChatGPT | not seen | FR-017 |
| The server refuses the send request with an error status | 2026-11-25 (413, `conversation_too_large`), 2026-11-26 (400, header size) | The too-long code: FR-027. Another status: `waiting`, `unknown state`, with the status and the body |
| ChatGPT shows a capacity or outage page | not seen | FR-017 |

### Key Entities

- **Task**: title, prompt, schedule (cron expression or one instant), target, power, exact model (optional), enabled. For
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
  normal schedule. It adds no run. It lists temporary runs as not compared.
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
- The start window of an occurrence (Terms, "Window") does not terminate an already accepted invocation, its recovery or a hand-over that started.
- The message contains the full prompt of the task. The connector does not supply it.
- Present tasks are converted once to the new definition. Their time zone is dropped.
- The capacity of the host (memory and disk) is the owner's to supply. This feature limits
  what it holds (stories 3 and 4) and reports a host that cannot write records.
