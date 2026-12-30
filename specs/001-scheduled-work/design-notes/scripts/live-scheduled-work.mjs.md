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
same-chat, control-plane, restart <status>, browser-down, temporary-unavailable,
temporary-acceptance-unknown, temporary-observation-lost, temporary-task-changed,
temporary-answer-lost. `restart` and `browser-down` stop and
start the user services of the app. A check that fails also archives its conversations and
deletes its tasks.

## `LONG_TEXT`

A long story keeps the turn open. The model declines a long list of numbers.

## `noRefusedSend`

A refused send disables the task and ends the check.

## `assertTrueRecord`

The run finished, its answer has its token, and ChatGPT's record agrees with the run record.

## `assertTrueRecord > row`

A read that ChatGPT rate-limits is not a difference. The audit is asked again after a wait.

## `SEND_OBSERVER`

Gives the check the headers of the accepted send of the app, with the token of the
response if it has one. They stay in memory. It changes no request.

## `interruptTurn`

Stops the turn at ChatGPT with those headers and the body of an ordinary stop on the page.
An answer of 200 does not prove that the turn stopped; the check reads the turn result.

## `CLAIM`

`--connector=<name>` names the ChatGPT connector that reaches the app under check. An account
can have other connectors with the same tools, and a claim that goes to one of them finds no
workstream.

## `checks > 'one-run'`

V1: one run on the fastest setting.

## `checks > 'turn-message-ids'`

Native parent-graph check against the installed scheduler. The paired extension reads the
existing app-owned job history and retrieves a successful scheduler conversation response
by its actual request ID. An independent parent-chain walk derives the exact accepted user
message and replies before the next user from that same authenticated response. The public
run detail, public history and durable run file must all retain those exact native IDs.

The production graph projection is also applied to that same body to check the requested
user, a genuinely absent ID and a native assistant ID. The case never calls the source
reader, initializes a second durable store or request pacer, injects a backend fetch, or
constructs a substitute response. It reports only identifiers and counts. Its extension
observation socket closes afterward; it does not close app-owned browser pages.

Run on the scheduler host with its signed-in automation browser and installed dependencies:

```sh
node --import tsx --test-reporter=junit --test-reporter-destination="$AI_REVIEW_CI_JUNIT_REPORT" scripts/live-scheduled-work.mjs --live turn-message-ids "$RUN_ID"
```

Existing-run mode is read-only and requires a still-retained scheduler job from the current
installed process, plus an assistant reply and a later user on its current branch. It has
a 90-second bound. Stored comparisons are mandatory; the earlier `--stored` argument is
still accepted. Missing history after restart is a setup failure, not an ancestry red.

To create the needed native evidence after deploying the reader repair:

```sh
node --import tsx --test-reporter=junit --test-reporter-destination="$AI_REVIEW_CI_JUNIT_REPORT" scripts/live-scheduled-work.mjs --live turn-message-ids --fresh
```

Fresh mode uses the public scheduler to create two uniquely named disposable check tasks:
an opener and one same-chat follow-up. Both must finish with distinct accepted native user
IDs in the same conversation. The next user in the observed graph must be the actual
follow-up's ID. No existing task is changed. Cleanup deletes those check tasks and archives
their one conversation after the runs are terminal; a failed active run is retained and
reported. The native test has a 15-minute bound, including the shared 30-second request
spacing and cleanup; occurrence completion has a 12-minute deadline within that bound.

`CHROME_DEVTOOLS_PORT` selects the existing browser (default 9222), and `COS_STATE_DIR`
selects the existing app state directory. The installed extension must be paired and its
app session must be valid. A missing browser, sign-in, run, retained job or qualifying graph
is a setup failure, not a behavioral red.

The separate native pacing regression in `scripts/verify-chatgpt-backend-rate.mjs` uses
`--scheduled-run "$RUN_ID"` for an explicitly named finished disposable check run. It first
requires the current app-owned request routes and an actual successful stream-status job,
then invokes the public archive. Only that exact conversation's archive PATCH may fail the
no-page-request assertion; unrelated page traffic is permitted. The shared history must
show both app-issued operations with starts at least 30 seconds apart and a durable start
after the archive was requested. Already archived check conversations still exercise the
archive reader; setup failures are not pacing reds.

## `checks > 'turn-evidence-retry'`

Read one existing accepted run through the public API and copy it into a disposable native
durable store with the optional ancestry field absent. Its actual accepted user-message ID
is the one-element observation used to test persistence; this case makes no ChatGPT history
request and makes no claim about the reply ancestry checked by `turn-message-ids`.

A directory at the native evidence-file path makes the actual append fail with `EISDIR`.
Remove only that empty obstruction and retry the identical observation without resetting
the run store. The durable run must retain the observed ID and its original occurrence
fields. Reopening and repeating the observation must leave exactly one matching evidence
event. The native test cleanup removes only its uniquely created disposable store; the
running application's records are read but never changed.

```sh
node --import tsx --test-reporter=junit --test-reporter-destination="$AI_REVIEW_CI_JUNIT_REPORT" scripts/live-scheduled-work.mjs --live turn-evidence-retry "$RUN_ID"
```

This case uses the same native test runner with a 60-second bound and needs only the running
app's public run read. It does not need an authenticated automation-browser history read.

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

## `checks > 'control-plane'`

V32: a new-chat task and a same-chat task go through each local route, and no run starts. The
app records each read of its tool list as a read by ChatGPT, so the check stops when ChatGPT
holds an older list.

## `checks > restart`

V13: the app restarts while a run has a given status; the run still ends with a true record.

## `checks > 'browser-down'`

V10: the browser is down at the due time; the run waits and then sends once.

## `checks > 'temporary-unavailable'`

V33: the page or the request is not a Personalized Temporary Chat, and nothing is sent.
V33 to V37 each start their own app behind a proxy that can refuse or withhold network
data.

## `checks > 'temporary-acceptance-unknown'`

V34: the message left, and its acceptance is not known.

## `checks > 'temporary-observation-lost'`

V35: the app loses the stream of an accepted turn.

## `checks > 'temporary-task-changed'`

V36: the task changes, and then its turn ends early. No recovery message is sent.

## `checks > 'temporary-answer-lost'`

V37: the turn ends, and its answer was not captured. A digit selects one run of the check.
