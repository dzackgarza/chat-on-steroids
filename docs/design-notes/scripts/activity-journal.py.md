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
