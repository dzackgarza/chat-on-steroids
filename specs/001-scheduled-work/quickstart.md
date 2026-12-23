# Validation Guide: Scheduled Work

Each check runs against the running service and ChatGPT. The oracle of each check of a same-chat
task is ChatGPT's own record, read by the audit. ChatGPT gives no record of a
[temporary run](./spec.md#temporary-runs), so "ChatGPT's record", "one conversation" and "the audit
agrees" have this meaning for each check of a `new_chat` task:

- the send request had `history_and_training_disabled` and
  `temporary_chat_requests_personalization` true, and the power of the task;
- the stream gave HTTP 200, the conversation identity and the terminal event;
- the run record has the full answer with the token, and the connector records agree with it;
- the count of accepted messages is the one that the check names, from the send requests, the
  receipts and the connector claims;
- the sidebar list of the account does not contain the conversation;
- the audit lists the run as not compared.

Each check of a temporary run fails if the app sent a message to an ordinary chat. No check uses a simulated conversation page. Only V1b opens a
real one, until #11 T006.

## Before the checks

The [execution contract](../../docs/workstream-execution-contract.md) adds cross-mode live
acceptance. Checks V23 to V31 and V39 are those cases for scheduled work, V32 is the local control plane, and
V33 to V38 are the interrupted temporary runs. The initial-delivery checks V1
to V22 remain required but do not establish recovery of accepted failed execution. The
[plan](./plan.md#project-structure) names the task that owns each recovery case.

- The service runs and has a valid ChatGPT session.
- `just tasks` shows the timer source as installed.
- A check task has the power Instant. Its prompt tells the model to reply with `PASS` and a
  random token that the check makes.

`node scripts/live-scheduled-work.mjs --live <check>` runs one check and prints `PASS` or
the difference that it found. `--live` is required because a check makes real conversations.
A check archives its same-chat conversations and deletes its check task when it ends. It does not save
a Temporary Chat.

## Tier 1: each change (less than two minutes)

| Check | Command | Expected result |
| --- | --- | --- |
| V1 One run | `node scripts/live-scheduled-work.mjs --live one-run` | In about 40 seconds: the run record goes `scheduled`, `sending`, `sent`, and its first reply has the token. ChatGPT has one conversation. The audit of the run agrees. For a temporary run, the full answer is in the run record and the account's conversation list does not contain the chat (US1-7). The tab or the stream of the run closes after the answer is saved. No isolated browser process of the run remains. |
| V1b Stage probe | `just task-probe <task id>` | Present implementation only, until #11 T006. In about 20 seconds for a new chat, and about 55 seconds for a long conversation: the time of each stage, then "Ready". No message is sent. Use it first for a defect before a send: the page, the prompt box, the read limit, the power control. |
| V2 Audit of the last hour | `just schedule-audit 1` | Zero differences. |
| V2b Report | `just tasks` | The timer is installed, and each task shows its next occurrence. |
| V3 Static | `bun run verify` | Type check and privacy gate pass. |

## Tier 2: each completed user story (less than 15 minutes)

| Check | Story | What the script does | Expected result |
| --- | --- | --- | --- |
| V4 Long prompt (`long`) | 1 | Runs a 12,000-character prompt that ends with the token instruction | As V1 |
| V5 Markdown prompt (`long`) | 1 | Runs a prompt with backticks, a list and a table | As V1 |
| V6 Two signals (`two-signals`) | 1 | Sends the timer signal for one minute two times | One conversation |
| V7 Lost stream, same chat (`tab-lost`) | 1 | Drops the answer stream of a same-chat run after ChatGPT accepts the request | `unresolved`, then `sent` with the conversation, from ChatGPT's records. One message. V35 is the check of a temporary run. |
| V8 Facts (`facts <directory>`) | 2 | Runs a prompt that tells the model to claim its workstream, run one command and then reply with the token | `working` with a first-call time; `callCount` is 2 or more; `finished`, `completed`; the final answer has the token; the model and effort agree with ChatGPT's record |
| V9 Held resources (`tabs`) | 3 | Counts the isolated browser processes, the streams and the live work of the service, runs V1 five times, counts them again two minutes after the last run is terminal | The two counts are equal. No conversation page was opened. The service lists no live work for the five runs. |
| V10 Preparation not available (`browser-down`) | 4 | Makes the isolated browser for request preparation unavailable, lets a one-minute task become due, makes it available again | `waiting` with the reason and the raw facts, then `sent`. One conversation. |
| V11 Window ends (`window-end`) | 4 | A one-minute task whose exact model ChatGPT does not have, so that no try can send | The first run is `not_sent` when its window ends, and the next occurrence starts. |
| V12 App down (`app-down`) | 4 | Stops the service across one timer signal, with a one-minute task and a one-time task at that minute | The one-time occurrence starts late at the next signal. The one-minute occurrence in the outage is `missed`. |
| V13 Restart in each status, same chat (`restart <status>`) | 1, 2 | Restarts the service when a same-chat run is `sending`, `sent` and `working` | Each run reaches `finished`. One message for each. V34 and V35 are the checks of temporary runs. |
| V14 Wrong setting (`wrong-setting`) | 5 | Runs a task whose exact model is not the model of its power position | The service refuses before the send request. `waiting` with `wrong_setting_in_request` and the two settings. The receipt shows no send. |
| V15 Power positions (`power <position>`) | 5 | Runs the check task on Instant, Medium, High and Extra High | The request of each run names the effort of its position, and ChatGPT's record shows the same. |
| V16 Same chat (`same-chat`) | 6 | Makes an ordinary conversation with `POST /api/send` of the browser chat, not with a `new_chat` task, because that makes a Temporary Chat. V17 and V21 make the conversation of their same-chat task in the same way. Adds a one-minute same-chat task, waits for three occurrences | Three new user messages in that conversation, three answers with the token, three run records that name those messages |
| V17 Same chat busy (`same-chat-busy`) | 6 | Sends a long prompt that is not of the task into the conversation, then lets an occurrence become due | `waiting` with "the chat was generating", then `sent` after the turn ends |
| V18 Task disabled in waiting (`window-end`) | edge | Disables the task of V11 while its second run waits | Nothing is sent. The record says that the task changed. |
| V19 Records not writable (`records`) | edge | Makes the evidence directory read-only across one timer signal | No run starts, and the occurrence gets its run (here `missed`) when the records are writable again. The timer log says that the records cannot be written. |
| V20 Report (`report`) | 7 | Reads `just tasks` after V10 and V1 | Each run has a status, one sentence and the next action. |
| V21 Burst (`burst [minutes]`) | 1, 6 | One new-chat check task and one same-chat check task, each one minute, for ten minutes. Then the audit of those runs. About 20 short conversations on the fastest model. | Each occurrence has one conversation or one message, and its record agrees. SC-002, SC-008. |

From #11 T010 on, the checks V7, V9, V10, V13 and V14 use the methods above. #11 T010 brings
V13 to them and T043 the others. The names of the checks stay.

## Local control plane

| Check | Command | Expected result |
| --- | --- | --- |
| V32 Task administration (`control-plane`) | `node scripts/live-scheduled-work.mjs --live control-plane` | For one `new_chat` task and one `same_chat` task whose schedule is not due: create, list, change, disable, enable and delete through the local routes. After each step `GET /recurring-tasks` shows the change. The tool list of the connector has no schedule action. The check sends no message. |

T039 adds V32.

## Recovery of an accepted run

Each command is `node scripts/live-scheduled-work.mjs --live <check>`. T041 adds the checks V25
to V28, and T043 adds V23, V24, V29 to V31 and V39. `just test-chat-recovery` checks the same cases
at the commit. `<target>` is `new_chat` or `same_chat`; run the check for each.

In each check that recovers a run, the record also shows:

- the original run and workstream, with the brief and the power unchanged;
- one receipt for each attempt, with its own action identity and message ID;
- for `new_chat`: a recovery message that tells the model not to repeat completed effects. In the same
  Temporary Chat its request names the exact last message and omits the personalization field;
- no second run for the occurrence and no second accepted send of an action;
- `finished` only after a healthy answer of the successor.

| Check | Story | What the script does | Expected record |
| --- | --- | --- | --- |
| V23 Failure before the first call (`recover-before-call <target>`) | 2, 6 | Interrupts the accepted turn before its first connector call | The failed attempt with `callCount` 0, then a recovery action in the same conversation. The run stays open between them. |
| V24 Failure after the first call (`recover-after-call <target>`) | 2, 6 | Interrupts the accepted turn after its first connector call | The failed attempt with its first-call time, then a recovery action in the same conversation. The claim of the run stays valid. |
| V25 Deep recovery, new chat (`deep-recovery new_chat`) | 6 | Recovers an accepted run whose conversation is exhausted or irrecoverable. Existing records can supply the long lead-up. | The failure evidence, the old and new conversation and claim, and the receipt of the replacement. The old claim is refused. The replacement is a new Personalized Temporary Chat. |
| V26 Deep recovery, same chat (`deep-recovery same_chat`) | 6 | As V25 for a same-chat task. After the run is terminal, lets the next occurrence become due. | The failure evidence, the old and new conversation and claim, and the receipt of the replacement. The old claim is refused. The first message in the new conversation has the parts of "Replacement of a conversation" in [data-model.md](./data-model.md#message-of-a-run), with the instruction not to repeat completed effects. The task names the new conversation after its message is accepted. The next occurrence is `sent` there, and the old conversation gets no message. |
| V26b Refused send, same chat (`hand-over <conversation> --refused-on-send`) | 6 | Sends an occurrence into a conversation that ChatGPT refuses as too long. After the run is terminal, starts the next run. | One run: `sending`, `waiting` in recovery, `sending`, `sent`, `finished`. The first receipt is not sent, with ChatGPT's code. The second is sent, with the message ID in the new conversation. The first message in the new conversation has the parts of "Replacement of a conversation" in [data-model.md](./data-model.md#message-of-a-run), with the instruction not to repeat completed effects. The task names the new conversation after that acceptance, and the next run is `sent` there. No run is `rejected`. |
| V27 Restart during recovery (`restart-recovery <target>`) | 1, 6 | Restarts the service while a recovery action is outstanding | The action is restored and reconciled before a due occurrence is processed. One accepted message for the action. |
| V28 Overlap (`overlap`) | 6 | Lets a same-chat occurrence become due while an earlier invocation of the same task is active (ChatGPT says that the conversation is generating), and again while it is recovering | The new occurrence is `skipped` with that reason. Nothing is sent for it. The earlier run continues to its own result. |
| V29 Owner stop and controller stop (`stop <target>`) | 2 | Stops one accepted run as the owner. In a second run, the recovery controller stops the turn. | Owner stop: the run is `finished`, the evidence names the stop, and no recovery follows, also when the stream records `interrupted`. Controller stop: the run stays open and its recovery follows. |
| V30 Healthy answer (`healthy <target>`) | 2 | Runs a prompt that needs no tool, and a prompt whose answer says that work remains | Each run is `finished`, `completed`. The first has `callCount` 0 and is `finished` in less than two minutes from its start (US5-4, SC-007). No later message from the app is in the conversation: ChatGPT's record shows it for `same_chat`, and the send requests show it for `new_chat`. |
| V31 Independent work (`independent`) | 2, 6 | Recovers a run while an interactive conversation of the owner's account works | The interactive conversation gets no message, stop or claim change. The run recovers as in V23. |
| V39 Same-chat task changed (`same-chat-task-changed`) | 6 | Three runs of `same_chat` tasks. After ChatGPT accepts the message of the run, changes the prompt of the first task, disables the second and deletes the third. Then interrupts each turn. | Each run recovers as in V23 and is `finished` after a healthy answer. Its recovery does not use the changed prompt. The next occurrence of the first task uses the changed prompt. The second and the third task have no later occurrence. |

## Interrupted temporary runs

Each command is `node scripts/live-scheduled-work.mjs --live <check>`. T048 adds V33 to V37 and
T049 adds V38 on the service. V23 to V25, V27 and V29 with `new_chat` are the checks of
[case 3](./spec.md#result-of-each-interrupted-temporary-run). T043 repeats on the service each of V33 to V38 whose code T041 changed.
The column "Accepted" is the count of accepted messages.

| Check | Case | What the script does | Expected record | Accepted |
| --- | --- | --- | --- | --- |
| V33 Temporary Chat not available (`temporary-unavailable`) | FR-032 | Gives the check before the send a request in which one of the two Temporary Chat fields is not true | `waiting` with `temporary_chat_unavailable` and the two fields. No send request left. No ordinary chat was made. | 0 |
| V34 Acceptance unknown (`temporary-acceptance-unknown`) | 1 | Drops the connection after the request leaves and before the stream gives the conversation identity. One run has a prompt that needs no connector call; the check restarts the app and lets the window end. A second run claims its workstream. | First run: `unresolved` through the restart and after the window, the sentence of case 1, no second send request. Then an [authorized stop](./contracts/interfaces.md#2-local-routes-a-local-program-with-the-local-credential) (on the service, its Stop operation): `finished`, `unknown_result`, `authorized_stop`, with its sentence. Second run: the claim moves it to `working` (case 2). | One send request for each run. The second run has 1. |
| V35 Observation lost (`temporary-observation-lost`) | 2 | Drops the stream after acceptance so that the resume also fails; in a second run, restarts the app. The prompt makes spaced connector calls, and the last one writes a marker file. Reads `stream_status` while the turn runs and after it ends. | `sent` or `working` stays, also when a read of `stream_status` fails. The report shows the interrupted observation, the last stream status and its time. No recovery starts. The check prints each stream status with its time beside the times of the connector calls. | 1 for each run |
| V36 Task changed (`temporary-task-changed`) | 3 | Changes the task after acceptance, then interrupts the turn | `unresolved`. The report says that acceptance is known and that recovery stopped because the task changed. No recovery message. Then an authorized stop: `finished` with the recorded turn result, not `authorized_stop`, with its sentence. | 1 |
| V37 Answer not captured (`temporary-answer-lost`) | 4 | First run: the stream ends and the answer cannot be saved. Second run: observation is lost, and the worker calls `done`. | Each run is `finished`, `unknown_result`, `temporary_result_unavailable`, with the sentence of case 4 and the count of connector calls. No later send. While a stream is observed or resumed, `done` does not end the run. If that stream then records a failure, the run is `finished` with that turn result, and no recovery follows (case 3). | 1 for each run |
| V38 End from the stream status (`temporary-status-complete`) | 4 | Loses observation of a turn that ends without `done` | The run keeps its status until `stream_status` is `COMPLETE` or `IS_STOP_REQUESTED`, no tool call runs and the workstream had no activity for two minutes. Then as V37. | 1 |

V35 records if the first three facts that the
[specification](./spec.md#result-of-each-interrupted-temporary-run) calls not established are true. The
app uses the third fact of case 4, and V38 runs, only after V35 establishes them. If V35 contradicts one
of them, T049 returns to planning ([plan](./plan.md#project-structure)). V33 proves only the decision before the
send ([plan](./plan.md#verification)).

## Audit of real use (no added run)

The owner's tasks run on their normal schedule. No check waits for them.

| Check | Command | Expected result |
| --- | --- | --- |
| V22 Audit | `just schedule-audit 24` at any time, and `just tasks` | Zero differences for the runs of the last 24 hours. Temporary runs are listed as not compared. SC-001, SC-003, SC-006. |

## States that cannot be caused on demand

A verification page, a usage limit and a refusal from ChatGPT's server occur without notice.
They are not simulated. This command lists the states that real runs met, with the raw
facts from the evidence files:

```sh
just schedule-audit 24 --states
```

Each state in that list that has no row in `docs/scheduled-work-states.md` gets a row, its
date and its handling, and a tier-2 check where it can be caused.
