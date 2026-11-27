# Design notes: `scripts/activity-journal.py`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Plain/pipe mode remains available.

## `__init__`

Includes recorder calls suppressed from the timeline (e.g. process polls).

## `projection`

Batched commands sometimes receive a generic recorder title. Show the first command rather than leaving the user with "a command". A successful wait for an untracked process proves no user-meaningful work; the launch may predate our history window. Its exit number alone is not an activity headline. Recorded time is MCP ingress (tool start); the duration establishes its end.

## `scan`

wait for complete append

## `render_event`

Rich is the terminal renderer; keep each timeline entry on one physical line so a busy stream never displaces the status table with wrapped text.

## `current_state`

Durable observation age comes only from `lastStoredAt`. `lastContactAt` is observer contact and
must never refresh that age or make the monitor claim current page output. An open recorder turn
is labelled OPEN TURN rather than GENERATING because the app has no generation verdict here.
The latest durable turn ending and chat error remain visible beside these clocks instead of being
left for the operator to rediscover in raw logs.
