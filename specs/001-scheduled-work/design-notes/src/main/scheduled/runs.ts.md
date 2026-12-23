# Design notes: `src/main/scheduled/runs.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Run records. One record for each occurrence of a task, and one append-only evidence file
for each run. Each change of status names its evidence and is durable before the next step.

## `KEPT_TERMINAL_RUNS`

Terminal runs kept for each task. Older ones leave the store; their evidence files stay.

## `runSchema > windowEndsAt`

The run can start until this instant: the next occurrence of the task.

## `runSchema > workstream`

Unique to the run. A connector call that claims it proves that a model read the message.

## `runSchema > conversation`

`same_chat`: the conversation of the task. `new_chat`: set by the send evidence.

## `runSchema > turnMessageIds`

The native reader's exact user-rooted message segment, or null until observed. Old run
records default to null. A missing later read does not clear established ancestry.

## `runSchema > draftDigest`

Digest of the message with no whitespace: the form that a prompt box holds as a draft.

## `runSchema > requiredModel`

An exact slug that the task requires, or null.

## `runSchema > model`

What the send request named.

## `runSchema > controlUsedAt`

When the send control was used in the last try, or null.

## `runSchema > lastStreamStatus`

The last `stream_status` answer or read failure after observation was lost, with its time.
It is null until the first read.

## `runSchema > recording`

The recorder session of the run's workstream: the connector calls of the run.

## `acceptanceUnknown`

The message of a temporary run left, and no stream or claim proves that ChatGPT accepted
it.

## `draftDigest`

The digest of a text as a prompt box holds it: with no whitespace.

## `runMessage`

The message that a run sends.

## `createRun`

Makes the record of one occurrence, or returns the record that exists. The record is
durable before the browser is used. A store that cannot be written is a named state.

A hand-over run: it starts a new conversation that continues a same-chat task.

## `createRun > ownWorkstream`

A new-chat run has a workstream of its own. A same-chat run and a hand-over work under

the workstream that the conversation of the task holds.

## `createRun`

The platform reports a full disk or a read-only directory only by a rejection.

## `patchedRun`

Both status transitions and factual updates use this existing run-owner merge. Changing
the accepted conversation or user message clears `turnMessageIds` in that same transition,
so prior ancestry cannot describe a replacement root. Earlier observations stay in the
append-only evidence file.

## `changeRun`

Changes the status of a run. The change must be in TRANSITIONS.

## `noteRun`

Records facts of a run with no change of status.

## `noteTurnMessages`

Retains a native reader observation under the run store's existing serialization lock.
The current conversation and accepted user-message ID must still match the original read.
The first observed ID must be that user message. Repeated identical observations make no
new write. Changed observations are validated and append their native identities to the
existing evidence file before publishing or persisting the updated run. An append failure
therefore leaves the current field unchanged, so an identical later observation can retry.
The subsequent state write uses the existing durable owner. Completed matching runs can
retain an observation too.

## `countRunCall`

Counts one connector call of a live run. The connector log itself keeps the call.

## `liveRunForWorkstream`

The live run whose workstream this is, for the connector log: the newest one.

## `ownDraftDigests`

Draft digests of the messages that the app typed for its runs.
