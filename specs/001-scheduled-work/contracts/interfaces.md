# Interfaces: Scheduled Work

Four interfaces. The types are in [data-model.md](../data-model.md).

## 1. Connector tools (a model in a chat)

The tool names stay `recurring_tasks` and `cron`. Each needs a current workstream claim, as
now.

The tables give the interface after task T036. Until that task, the schema of the two tools
is the schema of the old version: the arguments `power`, `model` and `continuation` and the
action `runs` do not exist, a task that a tool makes has the power Extra High, and the
handlers refuse `timezone` (other than the zone of the host), `workstream_prefix` and
`auto_advance` with an instruction. The schema changes only together with a refresh of the
ChatGPT connector.

### `recurring_tasks`

| Action | Arguments | Answer |
| --- | --- | --- |
| `set` | `id` (to change a task), `title`, `prompt`, `expression`, `power`, `model`, `workspace`, `enabled` | The task, the time of its next occurrence, the clock that schedules use, and the state of the timer |
| `list` | none | The report of interface 3, as text |
| `runs` | `id`, `limit` | The last runs of one task, each as in interface 3 |
| `run_now` | `id` | The run record of the new run; the caller reads `runs` for its progress |
| `enable`, `disable`, `delete` | `id` | One sentence that states the new state and what occurs to a run that is not yet `sent` |

A task made here has the target `new_chat`.

### `cron`

| Action | Arguments | Answer |
| --- | --- | --- |
| `set` | `expression` or `at` or `after_seconds`, `message`, `continuation`, `power`, `model` | The task and its next occurrence. The target is `same_chat`, and the conversation is the one that calls. |
| `list` | none | The tasks of this conversation and their last runs |
| `remove` | `id` | One sentence |
| `disable` | none | Deletes all tasks of this conversation; one sentence |
| `enable` | none | Changes nothing; says that `set` needs no enable step |

The conversation of the call is the conversation whose claim line the recorder saw. For a
chat that a scheduled run started, it is the conversation of that run's record.

Each refusal says what is true, whether something was done, and the next call (constitution,
principle V).

## 2. Local routes (a local program, with the local credential)

| Route | Body | Answer |
| --- | --- | --- |
| `GET /recurring-tasks` | | Tasks, the next occurrence of each, the state of the timer source |
| `GET /recurring-tasks/runs?task=&limit=` | | Run records, newest first |
| `GET /recurring-tasks/run?id=` | | One run record with its evidence events |
| `POST /recurring-tasks/set` | A task | The task |
| `POST /recurring-tasks/run` | `{id}` | The new run record |
| `POST /recurring-tasks/enable`, `/disable`, `/delete` | `{id}` | `{changed}` |
| `POST /recurring-tasks/archive` | `{run}` | Archives the conversation of one run in ChatGPT |
| `POST /recurring-tasks/probe` | `{id}` | Opens the real page of the task, does each stage of a try up to the power setting, and closes the page. It types no text, sends no message and makes no run. The answer has the time of each stage and the outcome: `ready`, or the wait reason with its facts. |
| `GET /recurring-tasks/report?runs=` | | The report as text |
| `POST /recurring-tasks/tick` | `{scheduledAt}` | The runs that this signal made or found |
| `GET /recurring-tasks/audit?hours=` | | For each run in the period: the run record's claim, ChatGPT's record, and `agrees` |

The timer script calls only `/tick`. It writes the answer and each failure of the call to
the timer log.

## 3. The report (the owner, a steward)

`just tasks` prints the state of the timer and one block for each task:

```text
timer: installed | NOT installed (<error>)   last signal: <time>
<title>   new chat | same chat   <power> (<exact model>)   enabled | disabled   <task id>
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
Each answers what it did or saw. None answers whether a message was sent. The reader's page
keeps the session token; no credential and no prompt text go to the app from a page.
