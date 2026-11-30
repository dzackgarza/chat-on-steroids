# Design notes: `scripts/live-scheduled-work.mjs`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Live checks of scheduled work (specs/001-scheduled-work/quickstart.md).

Each check runs against the running app, the automation browser and ChatGPT. The oracle is
ChatGPT's own record, read by the truth audit. A check makes real conversations on the
Instant setting, archives them when it ends, and deletes its check task.

  node scripts/live-scheduled-work.mjs --live <check> [...]

Checks: one-run, long, facts, power <position>, wrong-setting, two-signals, tab-lost, tabs,
same-chat, cron-tool, restart <status>, browser-down. `restart` and `browser-down` stop and
start the user services of the app. A check that fails also archives its conversations and
deletes its tasks.

## `assertTrueRecord`

The run finished, its answer has its token, and ChatGPT's record agrees with the run record.

## `assertTrueRecord > row`

A read that ChatGPT rate-limits is not a difference. The audit is asked again after a wait.

## `checks > 'one-run'`

V1: one run on the fastest setting.

## `checks > long`

V4 and V5: a prompt above 12,000 characters with backticks, a list and a table.

## `checks > facts`

V8: the facts of a run that uses the connector.

## `checks > power`

V15: the request names the model and effort of the task's power position.

## `checks > 'wrong-setting'`

V14: a request with a model that the task does not permit does not leave the browser.

## `checks > 'two-signals'`

V6: two timer signals for one minute make one run and one conversation.

## `checks > 'tab-lost'`

V7: the tab closes after the request left and before the app recorded the answer.

## `checks > tabs`

V9: the number of open tabs does not grow with the number of runs.

## `checks > 'same-chat'`

V16: three runs of a same-chat task send three messages into one conversation.

## `checks > done`

Each same-chat send loads the conversation, which ChatGPT rate-limits. A run that meets the

limit waits for the time ChatGPT gives and then sends.

## `checks > 'cron-tool'`

The `cron` connector tool. A model in a chat that a scheduled run started asks for one
message into its own chat. The message arrives in that chat, and the one-time task goes.

## `checks > restart`

V13: the app restarts while a run has a given status; the run still ends with a true record.

## `checks > 'browser-down'`

V10: the browser is down at the due time; the run waits and then sends once.
