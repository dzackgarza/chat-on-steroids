# Design notes: `src/main/scheduled/timer.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The one timer source of scheduled work: an entry in the user's system crontab that calls
the app each minute. The entry lives in a marked block; each other line of the crontab
stays as it is.

## `mergeCrontab`

Replaces the marked block and keeps each line outside it. `command` null removes the block.

## `crontab`

crontab can close its input before it reads all of it. Its exit code is the result.

## `tickScript`

The script that cron runs. It records the minute of the signal before any network work,
calls the app, and writes the answer or the failure to the timer log.

## `syncTimer`

Makes the crontab agree with the tasks: the entry exists when a task is enabled.

crontab and the file system report a failure only by a rejection or an exit code.
