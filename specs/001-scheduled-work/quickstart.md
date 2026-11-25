# Validation Guide: Scheduled Work

Each check runs against the live daemon, the automation browser and ChatGPT. The oracle of
each check is ChatGPT's own record, read by the audit. No check uses a simulated page.

## Before the checks

- The daemon and the automation browser run, and the browser is signed in to ChatGPT.
- `just tasks` shows the timer source as installed.
- A check task has the power Instant. Its prompt tells the model to reply with `PASS` and the
  identifier of the run, which is in the message of each run.

`node scripts/live-scheduled-work.mjs --live <check>` runs one check and prints `PASS` or
the difference that it found. `--live` is required because a check makes real conversations.
A check archives its conversations and deletes its check task when it ends.

## Tier 1: each change (less than two minutes)

| Check | Command | Expected result |
| --- | --- | --- |
| V1 One run | `node scripts/live-scheduled-work.mjs --live one-run` | In about 40 seconds: the run record goes `scheduled`, `sending`, `sent`, and its first reply has the token. ChatGPT has one conversation. The audit of the run agrees. No tab of the run is open. |
| V1b Stage probe | `just task-probe <task id>` | In about 20 seconds for a new chat, and about 55 seconds for a long conversation: the time of each stage, then "Ready". No message is sent. Use it first for a defect before a send: the page, the prompt box, the read limit, the power control. |
| V2 Audit of the last hour | `just schedule-audit 1` | Zero differences. |
| V2b Report | `just tasks` | The timer is installed, and each task shows its next occurrence. |
| V3 Static | `npm run verify` | Type check and privacy gate pass. |

## Tier 2: each completed user story (less than 15 minutes)

| Check | Story | What the script does | Expected result |
| --- | --- | --- | --- |
| V4 Long prompt | 1 | Runs a 12,000-character prompt that ends with the token instruction | As V1 |
| V5 Markdown prompt | 1 | Runs a prompt with backticks, a list and a table | As V1 |
| V6 Two signals | 1 | Sends the timer signal for one minute two times | One conversation |
| V7 Tab lost after send | 1 | Closes the run's tab through the browser's debugging interface when the page reports that it used the send control | `unresolved`, then `sent` with the conversation. One conversation. |
| V8 Facts | 2 | Runs a prompt that tells the model to claim its workstream, run one command and then reply with the token | `working` with a first-call time; `callCount` is 2 or more; `finished`, `completed`; the final answer has the token; the model and effort agree with ChatGPT's record |
| V9 Tabs | 3 | Counts tabs, runs V1 five times, counts tabs two minutes later | The two counts are equal. The app lists no live work for the five runs. |
| V10 Browser down | 4 | Stops the browser service, lets a one-minute task become due, starts the service | `waiting` with "browser not reachable", then `sent`. One conversation. |
| V11 Window ends | 4 | Stops the browser service for two occurrences of a one-minute task | The first run is `not_sent`. The second starts after the service is back. |
| V12 App down | 4 | Stops the daemon for three minutes with a one-minute task | The occurrence inside the window starts late. The earlier ones are `missed`. |
| V13 Restart in each status | 1, 2 | Restarts the daemon when a run is `sending`, `sent` and `working` | Each run reaches `finished`. One conversation for each. |
| V14 Wrong setting | 5 | Runs a task whose exact model is not the model of its power position | The request does not leave the browser. `waiting` with `wrong_setting_in_request` and the two settings. ChatGPT has no conversation for the run. |
| V15 Power positions | 5 | Runs the check task on Instant, Medium, High and Extra High | The request of each run names the effort of its position, and ChatGPT's record shows the same. |
| V16 Same chat | 6 | Makes a conversation, adds a one-minute same-chat task, waits for three occurrences | Three new user messages in that conversation, three answers with the token, three run records that name those messages |
| V17 Same chat busy | 6 | Sends a long prompt into the conversation, then lets an occurrence become due | `waiting` with "the chat was generating", then `sent` after the turn ends |
| V18 Task disabled in waiting | edge | Stops the browser, lets an occurrence wait, disables the task, starts the browser | Nothing is sent. The record says that the task changed. |
| V19 Records not writable | edge | Sets a quota of zero on the state directory for one minute | No run starts. `just tasks` and the timer log say that the records cannot be written. |
| V20 Report | 7 | Reads `just tasks` after V10 and V1 | Each run has a status, one sentence and the next action. |
| V21 Burst | 1, 6 | One new-chat check task and one same-chat check task, each one minute, for ten minutes. Then the audit of those runs. About 20 short conversations on the fastest model. | Each occurrence has one conversation or one message, and its record agrees. SC-002, SC-008. |

## Audit of real use (no added run)

The owner's tasks run on their normal schedule. No check waits for them.

| Check | Command | Expected result |
| --- | --- | --- |
| V22 Audit | `just schedule-audit 24` at any time, and `just tasks` | Zero differences for the runs of the last 24 hours. SC-001, SC-003, SC-006. |

## States that cannot be caused on demand

A verification page, a usage limit and a refusal from ChatGPT's server occur without notice.
They are not simulated. This command lists the states that real runs met, with the raw
facts from the evidence files:

```sh
just schedule-audit 24 --states
```

Each state in that list that has no row in `docs/scheduled-work-states.md` gets a row, its
date and its handling, and a tier-2 check where it can be caused.
