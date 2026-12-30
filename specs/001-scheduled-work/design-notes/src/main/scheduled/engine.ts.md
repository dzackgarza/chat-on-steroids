# Design notes: `src/main/scheduled/engine.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The run engine of scheduled work. It makes a run for each due occurrence, tries the send,
decides an unknown send from ChatGPT's records, and follows a sent run to the end of its
turn. specs/001-scheduled-work/plan.md has the state machine.

## `TRACK_INTERVAL_MS`

How often a sent run asks ChatGPT's server if it still generates: at first, and after two minutes.
The same two-minute threshold selects background priority for periodic status and metadata
reads. Fresh tracking and full-history completion reads remain foreground. A run's age
does not establish completion, interruption or failure.

## `RESOLVE_SETTLE_MS`

A run decides an unknown send only after ChatGPT had this long to list the conversation.

## `MAX_OCCURRENCES_PER_SIGNAL`

Occurrences of one task that one timer signal examines. More than this is a long outage.

## `IMMEDIATE_WINDOW_MS`

An immediate run of a task with no later occurrence, and a hand-over, can start for this long.

## `sendBlockedUntil`

No tab is opened for a send before this time: ChatGPT published it as the end of a block.

## `trackerNotes`

What the last read for the end of a run's turn gave, for the report. Not a status.

## `trackerNote`

Why the end of a run's turn is not read yet, or null.

## `background`

The one boundary of background work. A failure here is a state that the code has no name
for: it is logged, and the next timer signal moves the run again.

## `ownsWorkstream`

A run with a workstream of its own: a new-chat run that is not a hand-over.

## `release`

Ends everything a run holds when it reaches a terminal status.

## `release > task`

A task that runs one time has done its work when the run of its occurrence ends.

## `noteObservationLost`

A lost stream or a restart changes no status. The run records the stage
`observation_lost`.

## `acceptByClaim`

A connector claim moves an `unresolved` run to `working`.

## `stopRecovery`

A changed, disabled or deleted task stops the recovery. The run stays `unresolved` with
its turn result.

## `finishWithoutAnswer`

A terminal event with no saved answer, or a `done` while no stream is observed, gives
`unknown_result` with the code `temporary_result_unavailable`.

## `startHandOver`

Starts the move of a same-chat task to a new conversation. One hand-over runs at a time;
the runs of the task wait for it.

## `sameChatHold`

What a run of a same-chat task must know before it opens the conversation. Null: it can send.

The hand-over run ended and the task did not move. A new hand-over starts.

## `drive`

One try for a run that is `scheduled` or `waiting`.

## `drive > outcome`

A failure of a try that has no name. The run keeps the raw text of it (FR-017). After the

send control was used, only ChatGPT's records can say if a message was sent.

## `afterSent`

A run that is `sent`: a hand-over moves its task; connector calls make it `working`.

## `readLastStreamStatus`

This read is outside the resolve lock, so a stop does not wait for the 30-second spacing
of requests.

## `resolve`

Decides a run whose send is not known, from ChatGPT's records.

No request was read. Only a new conversation can be decided without the identifier.

## `readConversation`

One shared native read can observe several tracked runs in the same conversation. Each
non-null result retains its exact message identities through the serialized run owner
before the read is returned or cached. Failed and missing reads leave prior identities
unchanged. The tracker also retains cached facts before completion and includes the exact
IDs in its completion evidence; no additional history request is made for attribution.

## `track`

Follows a sent run until ChatGPT's server shows the end of its turn.

## `track > note`

Each read that gives no answer is recorded when its kind changes. The wait time that

ChatGPT gives for reader full reads is held by the app backend owner, shared with the
private sidecar; this loop keeps its

own interval and asks again.

## `track`

The server does not generate, and its record has no end of the turn. Two reads with

the same record, one interval apart, are the server's statement that the turn stopped.

## `track > finishedAt`

The record's last change is the end of the turn. The last message's own time is its start.

## `turnInProgress`

Same chat: the run of the last occurrence whose message was sent and whose turn has not ended.

## `scheduledTick`

One signal of the system timer. It makes a run for each occurrence since the last signal,
and moves each live run one step.

## `scheduledTick > from`

A task that was made or changed after an occurrence does not run that occurrence.

## `step`

Moves each live run one step.

A workstream that could not end with its run (a call was still in flight) ends now.

## `runNow`

Starts one run of a task now.

## `stopRun`

Ends the run, not the turn at ChatGPT. It keeps a recorded turn result; without one the
code is `authorized_stop`. It refuses a run whose stream is observed.

## `noteWorkstreamClaim`

The connector log: a call claimed the workstream of a run. The claim is a connector call and
counts in `callCount`.

## `noteWorkstreamCall`

The connector log: a call under the workstream of a run completed.

A same-chat run works under the workstream of its conversation. Calls before its message

was sent are the work of an earlier turn.

## `tasksChanged`

Call after a task was made, changed, enabled, disabled or deleted.

## `timerStatus`

The timer source as the report shows it.

## `timerStatus > stopped`

The system timer signals each minute. No signal for three minutes means that it stopped.

## `closeCutOffPage`

The page of a try that the app's previous process cut off stays in the browser: nothing in the
new process holds it. The try's last `tab_opened` record names its target; this closes that target
with `closeTarget`. A run with no `tab_opened` record opened no page. A `tab_opened` record without
a target cannot come from this code, so it throws. A close that fails for another reason than an
already gone target is noted on the run as the stage `tab_not_closed` with the target and Chrome's
message; the start goes on.

## `startScheduled`

A run that was in `sending` when the app stopped: the try ended with the app. Its page is closed
(`closeCutOffPage`) before the run records the stop, so that the browser holds only the pages of
tries in progress.
