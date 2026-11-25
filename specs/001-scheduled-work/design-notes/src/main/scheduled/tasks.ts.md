# Design notes: `src/main/scheduled/tasks.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Scheduled task definitions. A task says what to send, when, where, and with which power.
Schedules use the clock of the host. Croner does the calendar arithmetic.

## `taskSchema > revision`

Changes on each edit. A run keeps the revision that it started from.

## `taskSchema > prompt`

The full text that is typed.

## `taskSchema > schedule`

Five-field cron expression, read on the host clock. Null for a task that runs one time.

## `taskSchema > onceAt`

The one instant of a task that runs one time. The task is deleted when its run ends.

## `taskSchema > conversation`

`same_chat` only: the conversation that gets the messages.

## `taskSchema > continuationPrompt`

`same_chat` only: the first message of a hand-over to a new conversation. Null: the prompt.

## `taskSchema > workstream`

`same_chat` only: the workstream that the conversation holds. A hand-over names it.

## `taskSchema > handOverRun`

`same_chat` only: the run that moves the task to a new conversation now, or null.

## `taskSchema > power`

The position of ChatGPT's power control.

## `taskSchema > model`

An exact model slug that the send request must name, or null for the position's model.

## `restoredFrom`

The state directory that `tasks` came from.

## `restoreTasks`

Reads the tasks one time for each state directory. The workstream records restore the tasks
before their own rows, because a workstream with a same-chat task has different rules.

## `sameChatWorkstreams`

The workstreams whose conversation has an enabled same-chat task.

## `sameChatConversation`

Whether an enabled same-chat task sends to this conversation.

## `parseSchedule`

Croner reports an expression that it cannot read only by a throw.

## `nextCron`

The first occurrence of a cron expression after `after`, on the host clock.

## `ONCE_WINDOW_MS`

How long a run of a one-time task can start. A schedule has its next occurrence for this.

## `nextOccurrence`

The first occurrence of a task after `after`, or null when a one-time task has none left.

## `occurrencesBetween`

Occurrences in (after, until], oldest first, no more than `limit`.

## `windowEnd`

The end of the window of an occurrence: the next occurrence, or a day for a one-time task.

## `moveTask`

Moves a same-chat task to a new conversation, or records the run that does it. The revision
stays, so the runs of the task continue.
