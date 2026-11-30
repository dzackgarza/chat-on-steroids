# Design notes: `scripts/convert-scheduled-tasks.mjs`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

One-time conversion of the state of the old recurring-task feature and of the old cron mode
to scheduled work (specs/001-scheduled-work/plan.md, "Conversion of present tasks").

Run it while the app is stopped:
  node scripts/convert-scheduled-tasks.mjs <state directory>

It does four things. Each is safe to run again.
  1. Each old recurring task becomes a new-chat task with the power "Extra High".
  2. Each cron job of a workstream becomes a same-chat task for the conversation of that
     workstream, with the power "Extra High".
  3. The cron fields go from all workstream rows, and the rows of old runs that ended go.
  4. Queued commands of the two old features go.

Schedules run on the clock of this computer. A schedule that names a different zone is
converted only when it gives the same instants on this clock. A cron job that is not
converted goes to the file cron-jobs-not-converted-<date>.json in the state directory; the
command names it, says how to add it again, and exits with status 1.

## `offsetMinutes`

Minutes that a zone is ahead of UTC at `at`.

## `sameInstants`

True when the expression gives the same instants on this computer's clock as in `named`.
That is the case for the same offset all year, and for an expression that restricts only
the minute when the two clocks differ by whole hours all year.
