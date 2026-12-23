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
| `POST /recurring-tasks/archive` | `{run}` | Authorized archival; cannot silently terminate active or recovering execution |
| `POST /recurring-tasks/probe` | `{id}` | Opens the real page of the task, does each stage of a try up to the power setting, and closes the page. It types no text, sends no message and makes no run. The answer has the time of each stage and the outcome: `ready`, or the wait reason with its facts. |
| `GET /recurring-tasks/report?runs=` | | The report as text |
| `POST /recurring-tasks/tick` | `{scheduledAt}` | The runs that this signal made or found |
| `GET /recurring-tasks/audit?hours=` | | For each run in the period: the run record's claim, ChatGPT's record, and `agrees` |

Run detail and history include the same persisted `turnMessageIds`: the accepted native
user-message ID and its current-branch descendants before the next user, or null when that
ancestry has not been observed. These are message identities from ChatGPT's authenticated
record, independent of recorder-local generation or turn identifiers.

The timer script calls only `/tick`. It authorizes new occurrences, never recovery prompts for already accepted invocations. Reports distinguish recovery within a run from a new occurrence. It writes the answer and each failure of the call to
the timer log.

## 3. The report (the owner, a steward)

`just tasks` prints the state of the timer and one block for each task:

```text
timer: installed | NOT installed (<error>)   last signal: <time>
<title>   one-shot, new chat | one-shot, existing chat   <power> (<exact model>)   enabled | disabled   <task id>
  next: <time>      schedule: <expression>
  <scheduled time>  <status>  <duration>  <calls> calls  <turn result>  <conversation>
      <one sentence: the reason, or the first line of the final answer>
      next: <the next automatic action, or "none">
```

`just runs <task>` prints more runs of one task. `just task-run <task>` starts one run.
`just task-probe <task>` runs the probe and prints each stage time.
`just schedule-audit [hours]` prints each run for which the record and ChatGPT disagree, and
one line with the counts. It exits with status 1 when a difference exists.

Sentences for the reasons use these forms:

| Reason | Sentence |
| --- | --- |
| `browser_not_reachable` | The browser did not answer. The app tries again each minute until `<end of window>`. |
| `verification_page` | ChatGPT showed a verification page. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `usage_limit` | ChatGPT blocks sends until `<reset time>`. Nothing was sent. The app sends at that time if it is before `<end of window>`. |
| `setting_not_offered` | ChatGPT did not offer `<model>` / `<effort>`. It offered: `<list>`. Nothing was sent. Change the task or wait. |
| `page_lost` | The page of the try went away or stopped answering before the message was sent. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `power_control_not_ready` | The power control of ChatGPT did not open in the page. Nothing was sent. The app tries again each minute until `<end of window>`. |
| `chat_generating` | The chat was generating (last change `<time>`). The message is sent when the turn ends, until `<end of window>`. |
| `history_rate_limited` | ChatGPT limits how often a conversation can be read, and the page could not load the conversation. Nothing was sent. The app tries again after `<time>`. |
| `foreign_draft` | The prompt box held text that the app did not type. Nothing was sent and the text was not changed. |
| `records_not_writable` | The app cannot write its records (`<error>`). No run starts until it can. |
| `unknown_state` | ChatGPT or the browser was in a state that the app has no name for. Nothing was sent. The facts are in the run record. |

## 4. Selector library and app

| Call | Direction | Content |
| --- | --- | --- |
| `CLF_DOM.composer()`, `clearComposer()` | App to selector library | The prompt box and its text length; removal of text that the app typed |
| `CLF_DOM.setPower(position)` | App to selector library | Moves ChatGPT's power control; answers `{ok, seen, shown}` |
| `CLF_DOM.insertPrompt(text)` | App to selector library | Types the message |
| `CLF_DOM.sendControl()` | App to selector library | `{present, enabled, visible, x, y}`; the app clicks at `x, y` |

The app calls these through the debugging interface, in the isolated world of the extension.
Each answers what it did or saw. None answers whether a message was sent. Selector calls
return observations without returning session credentials or copying prompt text back to
the app.

The backend reader uses the existing app session-header and request-job owners. Every
deliberate session or backend request shares the app's durable global pacing queue, with
starts at least 30 seconds apart across callers and restart. Scheduled-reader and delegated
browser-chat full-history reads also obey their existing 429 hold and serialization in
the same app backend owner, rechecked before queueing and at actual dispatch. The reader page serves localStorage
operations only; ChatGPT's own page-originated traffic is unaffected.

The existing pacer chooses from its one pending array when a start becomes available.
Requests default to foreground. After two foreground grants, a waiting background request
gets a grant; order within each class is preserved. Periodic tracker status/metadata reads
after the existing two-minute threshold, periodic driver examinations and tab reaping are
background work. Fresh tracking, explicit actions, send checks, reconciliation and result
confirmation remain foreground. Only identical internal background GETs that have not
started share an existing job completion. External accepted IDs remain exact, and one
physical request creates one history entry.

The existing authenticated backend job history carries request ID, method, path, source,
status and timing without response bodies or credentials. Its existing result route exposes
that same job's authenticated response to the paired extension. Native acceptance uses
this identity to compare actual scheduler reads with public and durable run ancestry.
Trusted source and priority are internal to the app. The extension request parser and its
endpoint/method/body allowlist remain unchanged.
Extension jobs retain their existing native HTTP/error result semantics; the reader's
local held-result state is not introduced into extension probe or recovery consumers.

The existing private browser-chat facade uses the same job POST/GET with the existing
owner-local credential. That branch permits only its bounded conversation lists, project
lists, project conversations, full conversation and stream-status GETs, and metadata-only
conversation batches. It cannot request auth-session data or mutations, retrieve another
source's job, or join a foreign job by submitting its ID. The local credential does not
authorize request-history enumeration. The main process owns pacing, headers and the
full-history budget; the facade imports only pure record decoding and retains its existing
private socket, nonce and origin protections.
