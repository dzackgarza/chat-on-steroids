# Data Model: Scheduled Work

All lists in this file are closed. A value that is not in a list stops the operation
(constitution, principle III).

The [execution contract](../../docs/workstream-execution-contract.md) governs
invocation and recovery identity. These task fields and legacy run/attempt
projections do not authorize another recovery state machine.

## Task

A task is a recurring rack task (spec.md, "Terms"). Recurring web tasks have no record here.

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Made by the app. Does not change. |
| `revision` | string | Changes on each edit. A run keeps the revision that it started from. |
| `title` | string, 1 to 160 characters | |
| `prompt` | string, 1 to 40,000 characters | The full text that is typed. |
| `schedule` | five-field cron expression or null | Read on the host clock. Null for a task that runs one time. |
| `onceAt` | time or null | The one instant of a task that runs one time. Delete the definition only after its invocation is terminal, not after a failed attempt. A task has a schedule or one instant. |
| `target` | `new_chat` or `same_chat` | Where each one-shot message goes: a new chat, or one existing chat. Both are one-shot tasks (spec.md, "Terms"). |
| `conversation` | string | Only for `same_chat`: the conversation that gets the messages. |
| `continuationPrompt` | string or null | Only for `same_chat`: the first message of a hand-over. Null: the prompt. |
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
| `windowEndsAt` | time | Start-window deadline only; does not expire accepted execution/recovery |
| `textDigest`, `textLength` | | SHA-256 digest and length of the message of the run |
| `power`, `requiredModel` | | The task revision |
| `status` | Run status | The state machine in [plan.md](./plan.md) |
| `reason` | Wait reason or null | The last blocking state |
| `reasonFacts` | object | Raw status, code and text from ChatGPT or the browser |
| `workstream` | string | Stable for this invocation; same-chat occurrences may reuse it |
| `conversation` | string or null | Current accepted route projected from invocation state; retain earlier routes as evidence |
| `messageId` | string or null | Current attempt's exact provider message ID; retain prior attempt IDs |
| `turnMessageIds` | nonempty array of strings or null | Exact native message IDs on the current parent chain, beginning at `messageId` and ending before the next user. Null until observed; older records default to null. |
| `model`, `effort` | string or null | Send observer; confirmed by the final read |
| `tries` | number | Count of tries that were started |
| `controlUsedAt` | time or null | When the send control was used in the last try |
| `sentAt` | time or null | When ChatGPT's server accepted the send request |
| `firstCallAt`, `lastCallAt`, `callCount` | | Connector log |
| `finishedAt` | time or null | Terminal invocation event, not the first failed attempt |
| `turnResult`, `turnResultCode` | Turn result or null; ChatGPT's code or null | ChatGPT's records |
| `finalAnswerExcerpt` | string or null | The first 500 characters; the full answer is a file beside the evidence file |
| `firstReply`, `firstReplyAt` | string or null; time or null | The first visible message of the model and the time it started, read from the answer stream of the send request before the page closes (the first 500 characters). Null when the page was gone before the reply, or when no reply came in 30 seconds after acceptance. |
| `recording` | string or null | The recorder session of the run's workstream |
| `workstreamHeld` | boolean | Legacy resource projection; never release an active/recovering invocation on a terminal attempt. Preserve durable identity and history. |
| `stageTimes` | object | Milliseconds from the start of the try to: tab opened, prompt box ready, setting selected, typed, send control used, request sent, accepted |
| `handOver` | object or null | Replacement evidence for either target: original invocation/action, old/new route and claim, failure evidence |

The reader supplies `turnMessageIds` from the authenticated conversation response. An
unavailable read or a branch that no longer contains the accepted user does not erase
previously observed IDs. A change of accepted conversation or user-message identity clears
the current field in the same serialized run transition; the earlier observation remains
in the run's evidence file. Late reads can update only their original native root.

### Run status

These delivery/reporting states are subordinate to the authoritative invocation
state: pending initial delivery, active execution, recovery pending/in progress,
healthy result, explicit completion, authorized stop, or never-started occurrence.
A terminal failed attempt does not terminate active recovery. Preserve uncertainty
pending reconciliation.

| Status | Terminal | Meaning |
| --- | --- | --- |
| `scheduled` | No | The occurrence is recorded. No try yet. |
| `waiting` | No | A try cannot start or did not send. `reason` says why. Tries continue in the window. |
| `sending` | No | A tab is open for the run and the page script works. |
| `unresolved` | No | The send control was used and no report came. ChatGPT's records decide. |
| `sent` | No | ChatGPT's server accepted the message. |
| `working` | No | Evidence of accepted execution, including reasoning before a connector call. |
| `finished` | Yes | Healthy result or authorized terminal invocation; no outstanding recovery. Does not imply substantive correctness. |
| `not_sent` | Yes | The window ended and no server accepted the message. |
| `rejected` | Conditional | Terminal only for a never-started invocation that cannot be recovered; exhaustion may require deep recovery. |
| `missed` | Yes | The app did not run in the window. |
| `skipped` | Yes | Same chat: preceding invocation active/recovering and overlap policy skips this occurrence. |

### Wait reason

Each value has a row in the state table of the spec. `seen` gives the first live
observation.

| Reason | Seen | Facts that are recorded |
| --- | --- | --- |
| `records_not_writable` | 2026-11-24 | The error of the write |
| `browser_not_reachable` | 2026-11-24 | The error of the open call |
| `verification_page` | 2026-11-24 | Document status, the challenge header, the title |
| `prompt_box_not_ready` | 2026-11-24 | The last stage that the page reported |
| `foreign_draft` | 2026-09 | Length of the text in the prompt box |
| `setting_not_offered` | 2026-11-24 | The position of the task, the positions that the control offered |
| `page_lost` | 2026-11-25 | The step at which the page went away (`stepReason`), the event or the call with no answer |
| `power_control_not_ready` | 2026-11-25 | The position of the task and the answer of the selector library (`picker-missing`, `menu-missing`) |
| `wrong_setting_in_request` | (new check) | Power and model of the task; model and effort of the request |
| `no_send_request` | 2026-09 | How long the app waited for the request |
| `app_restarted` | (app state) | — |
| `usage_limit` | 2026-09-26 | The feature name and the reset time from `conversation/init` |
| `chat_generating` | 2026-11-22 | Stream status, `update_time`, `async_status` |
| `history_rate_limited` | 2026-11-25 | Status 429 of the page's read of the conversation, the limit headers, the time of the next permitted read |
| `hand_over_in_progress` | 2026-11-24 | The run that does the hand-over |
| `task_changed` | (app state) | Old and new revision |
| `unknown_state` | — | Everything that was seen: stage, status, code, title |

A new reason is added only with a live observation and its date.

### Turn result

| Result | Source in ChatGPT's record |
| --- | --- |
| `completed` | The last assistant message has `end_turn` true and `finish_details.type` `stop`. |
| `stopped_early` | `finish_details.type` is `interrupted` or `max_tokens`. |
| `error` | The record or the stream carries an error code. The code is recorded. |
| `too_long` | The "conversation too large" code or the 413 code. |
| `unknown_result` | Any other shape. The raw fields are recorded. |

## Evidence event

One line of the evidence file of a run.

| Field | Type | Rule |
| --- | --- | --- |
| `at` | time | |
| `from`, `to` | Run status | `from` is null for the first event. |
| `source` | `timer`, `app_state`, `browser`, `page_stage`, `send_request`, `chatgpt_records`, `connector_log` | The rank is in the constitution, principle II. |
| `from`, `to` | | `to` is null for facts that change no status. |
| `facts` | object | Raw values. No prompt text, no credentials. |

`page_stage` events record what the page script did. They do not change the status.

## Send request facts

What the app reads from the page's `POST /backend-api/f/conversation` before it lets the
request leave, and from the answer. The app keeps no prompt text.

| Fact | Source |
| --- | --- |
| `messageId` | `messages[0].id` of the request |
| `model`, `effort` | `model` and `thinking_effort` of the request |
| `conversation` | `conversation_id` of the request (same chat); the page route and the message-existence call (new chat) |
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
