# Interfaces: Scheduled Work

The [data model](../data-model.md) and shared [execution contract](../../../docs/workstream-execution-contract.md) govern these interfaces.

## 1. Worker connector

The worker-facing workstream operation supports `start`, `continue` and
`done` (current claim required for completion/release). A healthy response
does not require `done`. Genuine completion preserves the durable workstream.
No ordinary worker MCP scheduling, driver-selection or generic outcome-reporting
actions are required or authorized by registration.

Local agents and programs explicitly assigned orchestration use the authenticated
local control plane below. Preserve immediate and scheduled one-shots, continually
driven work, observation and recovery administration. Verify tool-schema changes
against the actual refreshed connector.

## 2. Local routes (a local program, with the local credential)

| Route | Body | Answer |
| --- | --- | --- |
| `GET /recurring-tasks` | | Tasks, the next occurrence of each, the state of the timer source |
| `GET /recurring-tasks/runs?task=&limit=` | | Run records, newest first |
| `GET /recurring-tasks/run?id=` | | The original invocation/run, its current state, all authorized delivery/recovery actions and evidence |
| `POST /recurring-tasks/set` | A task | The task |
| `POST /recurring-tasks/run` | `{id}` | The new run record |
| `POST /recurring-tasks/enable`, `/disable`, `/delete` | `{id}` | `{changed}` |
| `POST /recurring-tasks/stop` | `{run}` | Present implementation only; in the service, the Stop operation of section 4 does this. The [authorized stop](../spec.md#result-of-each-interrupted-temporary-run) of a temporary run: `{run}` with the finished run. Status 404 for an unknown run. Status 409 for a run that this stop does not cover, and nothing changes. |
| `POST /recurring-tasks/archive` | `{run}` | Authorized archival; cannot silently terminate active or recovering execution |
| `POST /recurring-tasks/probe` | `{id}` | Present implementation only; #11 T006 retires it with the page. Opens the real page of the task, does each stage of a try up to the power setting, and closes the page. It types no text, sends no message and makes no run. The answer has the time of each stage and the outcome: `ready`, or the wait reason with its facts. |
| `GET /recurring-tasks/report?runs=` | | The report as text |
| `POST /recurring-tasks/tick` | `{scheduledAt}` | The runs that this signal made or found |
| `GET /recurring-tasks/audit?hours=` | | For each run in the period: the run record's claim, ChatGPT's record, and `agrees`. A temporary run is listed as not compared, with `agrees` null. |

Run detail and history include the same persisted `turnMessageIds`: the accepted native
user-message ID and its current-branch descendants before the next user, or null when that
ancestry has not been observed. These are message identities from ChatGPT's authenticated
record, or from the response stream of a temporary run, independent of recorder-local generation
or turn identifiers.

The timer script calls only `/tick`. It authorizes new occurrences, never recovery prompts for already accepted invocations. Reports distinguish recovery within a run from a new occurrence. It writes the answer and each failure of the call to
the timer log.

## 3. The report (the owner, a steward)

`just tasks` prints the state of the timer and one block for each task:

```text
timer: installed | NOT installed (<error>)   last signal: <time>
<title>   one-shot, Personalized Temporary Chat | one-shot, existing chat   <power> (<exact model>)   enabled | disabled   <task id>
  next: <time>      schedule: <expression>
  <scheduled time>  <status>  <duration>  <calls> calls  <turn result>  <conversation>
      <one sentence: the reason, or the first line of the final answer>
      next: <the next automatic action, or "none">
```

`just runs <task>` prints more runs of one task. `just task-run <task>` starts one run.
`node scripts/scheduled-work.mjs stop <run id>` calls the stop route and prints the sentence of the run.
`just task-probe <task>` runs the probe of the present implementation and prints each stage time.
`just schedule-audit [hours]` prints each run for which the record and ChatGPT disagree, and
one line with the counts. It counts temporary runs as not compared; they are not a difference. It
exits with status 1 when a difference exists.

Sentences for the reasons use these forms. The
[data model](../data-model.md#wait-reason) lists the reasons that occur only in the present
implementation and in old records. For each reason except `task_changed`, the next action is a new try.
The words "until `<end of window>`" and "if it is before `<end of window>`" apply only to a run that
is not in recovery. For a run in recovery the sentence omits them, because its tries continue after
the window.

| Reason | Sentence |
| --- | --- |
| `browser_not_reachable` | The browser did not answer. The app tries again each minute until `<end of window>`. |
| `verification_page` | ChatGPT showed a verification page. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `usage_limit` | ChatGPT blocks sends until `<reset time>`. Nothing was sent. The app sends at that time if it is before `<end of window>`. |
| `setting_not_offered` | ChatGPT did not offer the power setting `<power>`. It offered: `<list>`. Nothing was sent. Change the task or wait. |
| `page_lost` | The page of the try went away or stopped answering before the message was sent. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `power_control_not_ready` | The power control of ChatGPT did not open in the page. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `chat_generating` | The chat was generating (last change `<time>`). The message is sent when the turn ends, until `<end of window>`. |
| `recovery_exhausted` | ChatGPT refused two messages of this chat with no usage limit. The service sends nothing in this chat until ChatGPT accepts a message in it. The two operations are in the run record. |
| `history_rate_limited` | ChatGPT limits how often a conversation can be read, and the app could not read the conversation. Nothing was sent. The app tries again after `<time>`. |
| `prompt_box_not_ready` | The prompt box of ChatGPT did not become ready. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `wrong_setting_in_request` | The request had a different model or effort from the task. The app stopped the request. Nothing was sent. |
| `temporary_chat_unavailable` | ChatGPT did not give a Personalized Temporary Chat. Nothing was sent, and the message is not sent to an ordinary chat. The app tries again each minute until `<end of window>`. |
| `different_text_in_request` | The request had a text that is not the message of the run. The app stopped the request. The facts are in the run record. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `oversized_sentinel_token` | ChatGPT's page made a request with a token that ChatGPT's server refuses as too large. The app stopped the request and cleared the storage of the page. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `bridge_command_in_progress` | A worker launch or a message of the bridge used the browser. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `no_send_request` | The send control was used and ChatGPT's page sent nothing. The app tries again each minute until `<end of window>`. |
| `app_restarted` | The app restarted before the message was sent. The app tries again each minute until `<end of window>`. |
| `hand_over_in_progress` | The conversation is being replaced by a new one. The message is sent after that, until `<end of window>`. |
| `task_changed` | The task was changed, disabled or deleted. Nothing was sent. |
| `records_not_writable` | The app cannot write its records (`<error>`). No run starts until it can. |
| `unknown_state` | ChatGPT or the service was in a state that the app has no name for. Nothing was sent. The facts are in the run record. |

Sentences for the statuses that have no reason:

| Status | Sentence | Next action |
| --- | --- | --- |
| `missed` | The app did not run in the window of this occurrence. | none |
| `skipped` | An earlier run of the task had not ended: `its turn was active`, `the result of its send was not known` or `it was in recovery`. | none |
| `rejected` | ChatGPT's server refused the message (`<code>`). | none |
| A run in recovery | The turn that ChatGPT accepted failed, or ChatGPT refused the message because the conversation is too long (`<code>`). The app continues the same run in `the same conversation` or `a new conversation`. | The app sends the recovery message. For a temporary run, after a change of the task that stops the recovery: the row below. |
| A temporary run whose recovery a task change stopped ([edge cases](../spec.md#edge-cases)) | ChatGPT accepted the message, and its turn failed. Recovery stopped because the task was changed, disabled or deleted. | none |
| `unresolved`, temporary run, acceptance not known ([case 1](../spec.md#result-of-each-interrupted-temporary-run)) | The message left, and it is not known if ChatGPT accepted it. No second message is sent. ChatGPT's history cannot decide it, because the chat is temporary. | The app waits for a connector call of the run. |
| `sent` or `working`, temporary run, observation lost (case 2) | ChatGPT accepted the message. The app lost the stream of the answer. Last stream status: `<status>` at `<time>`, or `not known`. | The app reads the stream status and the connector records. |
| `finished`, `temporary_result_unavailable` (case 4) | The turn ended, and its answer was not captured. ChatGPT cannot supply it, because the chat is temporary. The run made `<calls>` connector calls. | none |
| `finished`, `authorized_stop` (no recorded turn result), present implementation | The run was stopped on request. The app did not see the end of its turn, and a turn at ChatGPT can still run. | none |
| `finished`, `authorized_stop` (no recorded turn result), service | The run was stopped on request. Answer of the Stop operation: `stopped`, `already ended`, `unconfirmed` or `unavailable`. | none |
| `finished` by an authorized stop or `done`, with a recorded failed or ended turn that has no healthy answer | The run ended by `a stop on request` or `the done of the worker`. The recorded result of its turn is `<turn result>` (`<code>`). No recovery message is sent. | none |

## 4. Execution owner

Scheduled work gives each authorized action to the execution owner of the Rust service
([#11](https://github.com/dzackgarza/chat-on-steroids/issues/11)) and reads its receipt.

| Operation | Given | Answer |
| --- | --- | --- |
| Send | The action identity, the exact text, the target, the power position and the exact model where the task names one | A receipt: sent, not sent with the reason, or unresolved until reconciliation. The conversation and message IDs, the model and the effort are in the receipt. For a temporary run the target is a new Personalized Temporary Chat, and the receipt also has the two Temporary Chat fields of the request. |
| Recover | The failed action and its run | A new action under the same run, in the same conversation or in a verified replacement. For a temporary run the replacement is a new Personalized Temporary Chat. |
| Stop (`POST /api/operation`, kind `stop`) | The selected operation | Stopped, already ended, unconfirmed or unavailable (#11 FR-07). An unconfirmed stop does not permit a successor. |

- A send with the same action identity never makes a second message.
- A request whose model, effort or text differs from the run is refused before it is sent. The same
  holds for a request that breaks FR-032.
- All reads and sends use the one request budget of the service. A held request reports the
  hold and its end where ChatGPT gives one.
- The receipts, the holds and the outstanding actions survive a restart.
- The request history gives the identity, method, path, source, status and timing of each
  request, with no response body and no credential. The audit uses it to compare the reads of
  a run with the run record.
