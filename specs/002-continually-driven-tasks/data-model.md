# Data Model: Continually Driven Tasks

All lists are closed (constitution, principle III).

## Driven task

A driven task is a record of the task store of scheduled work (`scheduled-tasks`) with the
block `driven` set and no schedule and no instant. The run machine of scheduled work sends its
drives (research D11). The timer signal makes no occurrences for it.

| Field | Type | Rule |
| --- | --- | --- |
| `id`, `revision`, `title`, `power`, `model`, `workspace`, `enabled`, `createdAt`, `updatedAt` | | As for a rack task |
| `prompt` | string, 1 to 40,000 characters | The brief |
| `target` | `same_chat` | The driver sends into `conversation`; the opening drive and a carry-over open a new conversation |
| `conversation` | string or null | The current conversation; null until the opening drive is accepted |
| `workstream` | string | The workstream of the work; the model of each conversation claims it |
| `schedule`, `onceAt` | null | A driven task has no schedule |
| `driven.continuation` | string or null | The continuation; null: the default of contracts/interfaces.md |
| `driven.stallMinutes` | integer, 1 to 240 | Default by power: Instant 3, Medium/High/Extra High 10, Pro 30 (research D4) |
| `driven.stateFiles` | list of paths inside the workspace, at most 4 | Their text goes into a carry-over message |
| `driven.resetMinutes` | integer or null | A periodic reset (FR-011); null: none |
| `driven.noProgressTurns` | integer | Turns in a row that ended with no connector call; 3 stops the task |
| `driven.finished` | `{at, statement}` or null | Set by the model through `workstream action=done` |
| `driven.stopped` | `{at, reason, facts}` or null | Set by the driver: `no_progress`, `stop_not_confirmed` |
| `driven.conversations` | list of strings | Earlier conversations, oldest first |

## Drive

A drive is a run of the run machine (`scheduled-runs`) with the block `drive` set. All fields
of a run keep their meaning (001 data model); a drive adds:

| Field | Type | Rule |
| --- | --- | --- |
| `drive.kind` | `opening`, `continuation`, `rescue`, `carry_over`, `reset` | |
| `drive.state` | for `rescue`: `lost_turn`, `no_progress_turn`, `stalled_turn`, `wedged_call`, `idle_after_end`; else null | The state of FR-010 that caused it |
| `drive.evidence` | object | The facts that decided the drive: run ids, times, call counts, stream status, `update_time` |
| `drive.text` | string | The message of the drive (the app types it; the evidence file keeps only its digest) |

## Driver state of a task

Derived at each examination from the task, its newest drive and ChatGPT's records; recorded
in the report, not stored.

| State | Meaning |
| --- | --- |
| `opening` | No conversation yet; the opening drive runs |
| `turn_running` | A turn runs and makes progress |
| `driving` | A drive is `scheduled`, `waiting`, `sending` or `unresolved` |
| `turn_ended` | The newest turn ended; the next drive is due |
| `stalled` | A turn runs with no progress past the stall limit; a stop and a rescue are due |
| `stopping` | The driver stops the turn |
| `carrying_over` | A carry-over drive runs |
| `stopped` | `driven.stopped` is set |
| `finished` | `driven.finished` is set |
| `disabled` | `enabled` is false |
