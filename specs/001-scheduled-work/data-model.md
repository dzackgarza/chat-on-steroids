# Data Model: Scheduled Work

All lists in this file are closed. A value that is not in a list stops the operation
(constitution, principle III).

## Task

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Made by the app. Does not change. |
| `revision` | string | Changes on each edit. A run keeps the revision that it started from. |
| `title` | string, 1 to 160 characters | |
| `prompt` | string, 1 to 40,000 characters | The full text that is typed. |
| `schedule` | five-field cron expression | Read on the host clock. |
| `target` | `new_chat` or `same_chat` | |
| `conversation` | string | Only for `same_chat`: the conversation that gets the messages. |
| `continuationPrompt` | string | Only for `same_chat`: the first message of a hand-over. |
| `model` | string | A model slug that ChatGPT lists. |
| `effort` | string or null | An effort value that ChatGPT lists for that model. Null for a model with no effort setting. |
| `workspace` | string or null | The project directory that the run's workstream gets. |
| `enabled` | boolean | |
| `createdAt`, `updatedAt` | time | |

## Run record

The identity of a run is `(task id, scheduled instant)`. An immediate run uses the instant
of the request and a mark that it was immediate.

| Field | Type | Source of the value |
| --- | --- | --- |
| `task`, `revision`, `scheduledAt`, `immediate` | | Timer signal or request |
| `status` | Run status | The state machine in [plan.md](./plan.md) |
| `reason` | Wait reason or null | The last blocking state |
| `reasonFacts` | object | Raw status, code and text from ChatGPT or the browser |
| `workstream` | string | Made by the app; unique to the run |
| `conversation` | string or null | Send observer, or ChatGPT's records |
| `messageId` | string or null | Send observer, or ChatGPT's records |
| `model`, `effort` | string or null | Send observer; confirmed by the final read |
| `tries` | number | Count of sends that were started |
| `sentAt` | time or null | Send observer |
| `firstCallAt`, `lastCallAt`, `callCount` | | Connector log |
| `finishedAt` | time or null | ChatGPT's records |
| `turnResult` | Turn result or null | ChatGPT's records |
| `finalAnswer` | string or null | ChatGPT's records |
| `stageTimes` | object | Milliseconds for: open tab, prompt box ready, setting selected, typed, request sent, accepted, tab closed, first call, turn end |
| `handOver` | object or null | Same chat: the old and the new conversation and ChatGPT's code |

### Run status

| Status | Terminal | Meaning |
| --- | --- | --- |
| `scheduled` | No | The occurrence is recorded. No try yet. |
| `waiting` | No | A try cannot start or did not send. `reason` says why. Tries continue in the window. |
| `sending` | No | A tab is open for the run and the page script works. |
| `unresolved` | No | The send control was used and no report came. ChatGPT's records decide. |
| `sent` | No | ChatGPT's server accepted the message. |
| `working` | No | The model made a connector call with the run's workstream. |
| `finished` | Yes | The turn ended. `turnResult` says how. |
| `not_sent` | Yes | The window ended and no server accepted the message. |
| `rejected` | Yes | ChatGPT's server refused the message, and a second try cannot change that. |
| `missed` | Yes | The app did not run in the window. |
| `skipped` | Yes | Same chat: the turn of the last occurrence had not ended. |

### Wait reason

Each value has a row in the state table of the spec. `seen` gives the first live
observation.

| Reason | Seen | Facts that are recorded |
| --- | --- | --- |
| `records_not_writable` | 2026-11-24 | The error of the write |
| `browser_not_reachable` | 2026-11-24 | The error of the open call |
| `tab_limit` | (app state) | Open tabs in `sending`, the limit |
| `verification_page` | 2026-11-24 | Document status, the challenge header, the title |
| `prompt_box_not_ready` | 2026-11-24 | The last stage that the page reported |
| `foreign_draft` | 2026-09 | Length of the text in the prompt box |
| `setting_not_offered` | 2026-11-24 | The setting of the task, the settings that the picker offered |
| `wrong_setting_in_request` | (new check) | Model and effort of the task and of the request |
| `usage_limit` | 2026-09-26 | The feature name and the reset time from `conversation/init` |
| `chat_generating` | 2026-11-22 | Stream status, `update_time`, `async_status` |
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
| `facts` | object | Raw values. No prompt text, no credentials. |

`page_stage` events record what the page script did. They do not change the status.

## Send report

What the send observer gives the app for one request. No field holds prompt text.

| Field | Type |
| --- | --- |
| `run` | The run's command identifier |
| `outcome` | `accepted`, `refused`, `stopped_by_check`, `network_error` |
| `httpStatus`, `contentType`, `errorCode` | From the response |
| `messageId` | `messages[0].id` of the request |
| `conversation` | From the stream; for the same chat also from the request |
| `model`, `effort`, `parent` | From the request |
| `textLength`, `textDigest` | Of `content.parts[0]` |

## Relations

- A task has many run records. A run record belongs to one task revision.
- A run record has one workstream and no more than one conversation.
- A same-chat task has no more than one hand-over in progress.
- A run in a terminal status has no tab and no live workstream.
