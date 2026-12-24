# Data Model: Scheduled Work

All lists in this file are closed. A value that is not in a list stops the operation
(constitution, principle III).

The [execution contract](../../docs/workstream-execution-contract.md) governs
invocation and recovery identity. These task fields and legacy run/attempt
projections do not authorize another recovery state machine.

The Rust service sends the message of a run, records its receipt and recovers it
([#11](https://github.com/dzackgarza/chat-on-steroids/issues/11) T010 and T011). A run
refers to the receipt of each action; it does not copy it. Fields and reasons that name a page
or a tab are from the present implementation. Old records keep them, and #11 T006 retires them.

## Task

A task is a recurring rack task (spec.md, "Terms"). Recurring web tasks have no record here.

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Made by the app. Does not change. |
| `revision` | string | Changes on each edit. A run keeps the revision that it started from. |
| `title` | string, 1 to 160 characters | |
| `prompt` | string, 1 to 40,000 characters | The message contains it in full ("Message of a run"). |
| `schedule` | five-field cron expression or null | Read on the host clock. Null for a task that runs one time. |
| `onceAt` | time or null | The one instant of a task that runs one time. Delete the definition only after its invocation is terminal, not after a failed attempt. A task has a schedule or one instant. |
| `target` | `new_chat` or `same_chat` | Where each one-shot message goes: a new chat, which is a Personalized Temporary Chat ([temporary runs](./spec.md#temporary-runs)), or one existing chat. The task has no field for the Temporary Chat. Both are one-shot tasks (spec.md, "Terms"). |
| `conversation` | string | Only for `same_chat`: the conversation that gets the messages. |
| `continuationPrompt` | string or null | Only for `same_chat`: the saved brief in the first message of a replacement conversation ("Message of a run"). Null: the prompt. |
| `workstream` | string or null | The workstream reused by ordinary same-chat occurrences. Scheduling does not exclude it from shared recovery. |
| `handOverRun` | string or null | Legacy hand-over link. Recovery must reference an action within the original invocation; the task follows the accepted replacement route. |
| `power` | `Instant`, `Medium`, `High`, `Extra High` or `Pro` | The position of ChatGPT's power control. |
| `model` | string or null | An exact model slug that the send request must name, or null. |
| `workspace` | string or null | The project directory that the run's workstream gets. |
| `enabled` | boolean | |
| `createdAt`, `updatedAt` | time | |

## Run record

A run retains its stable invocation identity, original request and revision,
workstream, normal-delivery policy, current invocation state, claim/turn/route
identities and references to the shared action ledger. Initial and recovery
attempts each have a durable action ID, target, provider acceptance/message
identity, terminal result, evidence and times. Deep recovery may change
conversation and claim without changing run identity; it is not another run.

The identity of a run is `(task id, scheduled instant)`. An immediate run uses the instant
of the request and a mark that it was immediate.

| Field | Type | Source of the value |
| --- | --- | --- |
| `task`, `revision`, `title`, `target`, `scheduledAt`, `immediate` | | Timer signal or request |
| `temporary` | boolean | True for a [temporary run](./spec.md#temporary-runs): the target is `new_chat`, and the run is neither a hand-over nor driven work |
| `windowEndsAt` | time | The next occurrence of the task after the instant of the run, or 24 hours after that instant when there is none. Start-window deadline only; does not expire accepted execution/recovery or a hand-over that started |
| `textDigest`, `textLength` | | SHA-256 digest and length of the message of the run |
| `power`, `requiredModel` | | The task revision |
| `status` | Run status | The table "Run status" below |
| `reason` | Wait reason or null | The last blocking state |
| `reasonFacts` | object | Raw status, code and text from ChatGPT or from the service |
| `workstream` | string | Stable for this invocation; same-chat occurrences may reuse it |
| `conversation` | string or null | Current accepted route projected from invocation state; retain earlier routes as evidence |
| `messageId` | string or null | Current attempt's exact provider message ID; retain prior attempt IDs |
| `turnMessageIds` | nonempty array of strings or null | Exact native message IDs on the current parent chain, beginning at `messageId` and ending before the next user. Null until observed; older records default to null. For a temporary run they come from the response stream. |
| `model`, `effort` | string or null | The send request, from its receipt; confirmed by the final read, but not for a temporary run |
| `tries` | number | Count of tries that were started |
| `controlUsedAt` | time or null | When the last try sent its request. In the present implementation: when the send control was used. |
| `sentAt` | time or null | When ChatGPT's server accepted the send request. When only a connector claim proves the acceptance of a temporary run: the time of that claim. |
| `firstCallAt`, `lastCallAt`, `callCount` | | Connector log |
| `finishedAt` | time or null | Terminal invocation event, not the first failed attempt |
| `turnResult`, `turnResultCode` | Turn result or null; ChatGPT's code or the app's code or null | The sources in "Turn result" below |
| Last stream status and its time | `stream_status` value or the failure of the read, and time; or null | Only a temporary run whose observation was lost: the last read of `stream_status` |
| `finalAnswerExcerpt` | string or null | The first 500 characters; the full answer is a file beside the evidence file |
| `firstReply`, `firstReplyAt` | string or null; time or null | The first visible message of the model and the time it started, read from the answer stream of the send request (the first 500 characters). Null when the stream was lost before the reply, or when no reply came in 30 seconds after acceptance. |
| `recording` | string or null | The recorder session of the run's workstream |
| `workstreamHeld` | boolean | Legacy resource projection; never release an active/recovering invocation on a terminal attempt. Preserve durable identity and history. |
| `stageTimes` | object | Milliseconds from the start of the try to: preparation finished, request sent, accepted. The present implementation also records: tab opened, prompt box ready, setting selected, typed, send control used. |
| `recovery` | object or null | The accepted turn that failed: its conversation, message ID and times. Not null from the start of its recovery. Null for a send that ChatGPT refused as too long, because no turn was accepted; that recovery has only `handOver`. |
| `bootstrap` | string or null | The replacement message of the run ("Message of a run"), made from the task revision of its first message. A later change or deletion of the task does not alter it. |
| `handOver` | object or null | Replacement evidence for either target: `from` and `to`, the old and the new conversation (`to` is null until ChatGPT names the new one); `code`, ChatGPT's code, null when the owner asked for the replacement; `at`, its time. `operations` keeps the send of each conversation, and the claims of the execution keep the old and the new holder. |

The reader supplies `turnMessageIds` from the authenticated conversation response. For a
temporary run the response stream supplies them, because there is no such response. An
unavailable read or a branch that no longer contains the accepted user does not erase
previously observed IDs. A change of accepted conversation or user-message identity clears
the current field in the same serialized run transition; the earlier observation remains
in the run's evidence file. Late reads can update only their original native root.

### Message of a run

The parts are in this order. An empty line separates them.

| Message | Parts |
| --- | --- |
| New chat | `Workspace: <workspace>` where the task has one; the connector setup; the prompt |
| Same chat | The prompt only |
| Recovery in the same conversation | One direct instruction to continue the task that the conversation already has. It does not repeat the prompt, the workspace or the connector setup, and it does not give the cause of the recovery. For a temporary run it also says not to repeat completed effects. |
| Replacement of a conversation, for both targets | The workspace as for a new chat, then the parts of the external bootstrap of [Feature 012, FR-08](../012-direct-conversations/spec.md): the claim instruction, which is the connector setup for the workstream of the run with the fixed instruction not to repeat completed effects; the saved brief, which is the continuation prompt, or the prompt where the task has none; the command or link with which the new worker reads its workflow and execution state, where one is configured. For a temporary run it goes to a new Personalized Temporary Chat. |

The connector setup is one instruction: before each other connector tool, call the workstream
tool with `action="continue"` and the workstream of the run, then use the returned
`workstream_id`. It includes the claim token where the configuration requires provisioned
workstreams. The name of the workstream of a new-chat run contains the identifier of the run.
`textDigest` is the digest of the complete message.

### Retention

The run state keeps the newest 100 terminal runs of each task. It also keeps an older run while
its workstream is held or an operation uses it. The app does not remove the evidence file or the
answer file of a run.

### Run status

The execution owner holds the invocation state
([contract, section 5](../../docs/workstream-execution-contract.md#formal-execution-and-claim-authority);
its model is [ExecutionLifecycle.tla](../005-workstream-completion-release/machines/ExecutionLifecycle.tla)).
The status of a run is a projection of it:

| Invocation state (FR-007) | What the run shows |
| --- | --- |
| Initial delivery pending | `scheduled`, `waiting`, `sending` or `unresolved`, with `recovery` and `handOver` null |
| Active execution | `sent` or `working` |
| Recovery pending or in progress | `unresolved`, `waiting` or `sending`, with `recovery` or `handOver` not null. `sent` returns when ChatGPT accepts the recovery message. |
| Healthy answer | `finished`, `completed` |
| Authorized stop or completion | `finished`; the evidence names the stop or the `done` |
| Never started | `not_sent`, `missed` or `skipped` |

A terminal failed attempt does not terminate active recovery. The permitted changes of status are
`TRANSITIONS` in `src/main/scheduled/states.ts`.

| Status | Terminal | Meaning |
| --- | --- | --- |
| `scheduled` | No | The occurrence is recorded. No try yet. |
| `waiting` | No | A try cannot start or did not send. `reason` says why. Tries continue in the window; a run in recovery continues after it. |
| `sending` | No | The service prepares the request or sends it. |
| `unresolved` | No | The request was sent, or its sending is not known, and no answer proves acceptance. ChatGPT's records decide. For a temporary run they cannot, and [case 1](./spec.md#result-of-each-interrupted-temporary-run) applies; the end of the window does not change the status. Also a temporary run whose recovery a task change stopped ([edge cases](./spec.md#edge-cases)): its acceptance is known. |
| `sent` | No | ChatGPT's server accepted the message. The execution is active, also when the model only reasons. A temporary run whose observation is lost keeps this status or `working` ([case 2](./spec.md#result-of-each-interrupted-temporary-run)). |
| `working` | No | As `sent`, and the model made a connector call with the identity of the run. |
| `finished` | Yes | Healthy result or authorized terminal invocation; no outstanding recovery. Does not imply substantive correctness. |
| `not_sent` | Yes | ChatGPT accepted no message of the run, and the window of a run that is not in recovery ended or the task changed. The [edge cases](./spec.md#edge-cases) give the effect of a task change on an accepted run of each target. An `unresolved` run that is not in recovery and whose nonacceptance the records show after the window goes through `waiting` to this status. |
| `rejected` | Yes | Only in the present implementation and in old records: ChatGPT refused the send because the conversation is too long, and a separate hand-over run followed. In the service, the same run recovers (FR-027). |
| `missed` | Yes | The app did not run in the window. |
| `skipped` | Yes | Same chat: an earlier invocation of the same task is active, `unresolved` or recovering. Nothing is sent for this occurrence. |

### Wait reason

Each external state has a row in the [state catalogue](../../docs/scheduled-work-states.md).
`seen` gives the first live observation.

| Reason | Seen | Facts that are recorded |
| --- | --- | --- |
| `records_not_writable` | 2026-11-24 | The error of the write |
| `browser_not_reachable` | 2026-11-24 | The error of the open call |
| `verification_page` | 2026-11-24 | Document status, the challenge header, the title |
| `prompt_box_not_ready` | 2026-11-24 | The last stage that the page reported |
| `setting_not_offered` | 2026-11-24 | The position of the task, the positions that the control offered |
| `page_lost` | 2026-11-25 | The step at which the page went away (`stepReason`), the event or the call with no answer |
| `power_control_not_ready` | 2026-11-25 | The position of the task and the answer of the selector library (`picker-missing`, `menu-missing`) |
| `wrong_setting_in_request` | (new check) | Power and model of the task; model and effort of the request |
| `temporary_chat_unavailable` | (new check) | The Temporary Chat choice that ChatGPT offered or selected; `history_and_training_disabled` and `temporary_chat_requests_personalization` of the request, where one was made |
| `different_text_in_request` | 2026-11-25 | That the text differs. The page path of the present implementation also records the first difference and the text of the request. |
| `oversized_sentinel_token` | 2026-11-26 | The facts of the stopped request and what the app cleared |
| `bridge_command_in_progress` | 2026-11-26 (app state) | The count of bridge command tabs |
| `no_send_request` | 2026-09 | How long the app waited for the request |
| `app_restarted` | (app state) | — |
| `usage_limit` | 2026-09-26 | The feature name and the reset time from `conversation/init` |
| `chat_generating` | 2026-11-22 | Stream status, `update_time`, `async_status` |
| `recovery_exhausted` | (service state) | The confirmed failures of the chat, each with its operation and time ([014, FR-03](../014-typed-evidence/spec.md#functional-requirements)) |
| `history_rate_limited` | 2026-11-25 | Status 429 of the page's read of the conversation, the limit headers, the time of the next permitted read |
| `hand_over_in_progress` | 2026-11-24 | The run that does the hand-over |
| `task_changed` | (app state) | Old and new revision |
| `unknown_state` | — | Everything that was seen: stage, status, code, title |

These reasons occur only in the present implementation and end with it:
`prompt_box_not_ready`, `page_lost`, `power_control_not_ready`, `oversized_sentinel_token`,
`bridge_command_in_progress`, `no_send_request` and `hand_over_in_progress`. In the service, a
hand-over is a recovery of its own run, and an occurrence that is due in that time is `skipped`.

A new reason for an external state is added only with a live observation and its date. A reason
marked "(new check)" is a check of the app before the send.

### Turn result

The sources are:

- Same chat: ChatGPT's record of the conversation, and the answer to the send request (its status and
  its stream).
- Temporary run, each result except `unknown_result`: the answer to the send request (its status and
  its stream).
- Temporary run, `temporary_result_unavailable`: the terminal event of the stream with no saved answer,
  the `done` of the worker in the connector log, or `stream_status`.
- Temporary run, `authorized_stop`: the authorized stop in the app's own state.

| Result | What the source shows |
| --- | --- |
| `completed` | The last assistant message has `end_turn` true and `finish_details.type` `stop`. |
| `stopped_early` | `finish_details.type` is `interrupted` or `max_tokens`. |
| `error` | The record or the stream carries an error code. The code is recorded. |
| `too_long` | The "conversation too large" code or the 413 code. |
| `unknown_result` | Any other shape. The raw fields are recorded. With the code `temporary_result_unavailable`: the turn of a temporary run ended and its answer was not captured ([case 4](./spec.md#result-of-each-interrupted-temporary-run)). With the code `authorized_stop`: an [authorized stop](./spec.md#result-of-each-interrupted-temporary-run) ended a run that had no recorded turn result. A run with a recorded turn result keeps it. |

## Evidence event

One line of the evidence file of a run.

| Field | Type | Rule |
| --- | --- | --- |
| `at` | time | |
| `from`, `to` | Run status or null | `from` is null for the first event. `to` is null for facts that change no status. |
| `source` | `timer`, `app_state`, `browser`, `page_stage`, `send_request`, `chatgpt_records`, `connector_log`, `isolation` | The rank is in the constitution, principle II. The response stream is `send_request`, `stream_status` is `chatgpt_records`, and an authorized stop is `app_state`. |
| `facts` | object | Raw values. No credentials. No prompt text, with the exceptions of the page path below. |

`page_stage` events record what the page script of the present implementation did. They do not
change the status.

The page path of the present implementation keeps text in two cases: the text of a request that
it stopped with `different_text_in_request`, and the first 160 characters of a text that it
replaced in the prompt box (`stuck_draft_overwritten`). These cases end with the page (#11 T006).

## Send request facts

What the service checks in its `POST /backend-api/f/conversation` before it sends the request,
and what it reads from the answer. The run record of the service keeps no prompt text
of the request.

| Fact | Source |
| --- | --- |
| `messageId` | `messages[0].id` of the request |
| `model`, `effort` | `model` and `thinking_effort` of the request |
| `conversation` | `conversation_id` of the request (same chat); the answer stream (new chat). The message-existence call confirms it only for a run that is not temporary. |
| `history_and_training_disabled`, `temporary_chat_requests_personalization` | Temporary run: both are true in the request that starts the chat. A continuation has the first and omits the second (FR-032). |
| `textLength`, `textDigest` | Of `messages[0].content.parts` |
| Status and content type | The response |
| Refusal code | `detail.code` of a response that is not 200 |

The power positions and what each gives, read from live requests on 2026-11-25:

| Position | `model` | `thinking_effort` |
| --- | --- | --- |
| Instant | `gpt-6-2` | none |
| Medium | `gpt-6-2-thinking` | `standard` |
| High | `gpt-6-2-thinking` | `extended` |
| Extra High | `gpt-6-2-thinking` | `max` |
| Pro | `gpt-6-pro` | none |

The model names change when ChatGPT replaces its models. The check of a request uses the
effort, and the `-pro` ending for Pro.

## Relations

- A task has many run records. A run record belongs to one task revision.
- One run retains one invocation identity and workstream; it may have multiple
  sequential conversation/claim generations and recovery attempts.
- At most one authorized current delivery/recovery action per invocation.
  Exact identities fence stale receipts and claims.
- Same-chat occurrences cannot displace active recovery. Future occurrences
  follow the accepted replacement route.
- Terminal invocations release execution resources, not durable identity/history;
  terminal attempts alone never release pending recovery.
