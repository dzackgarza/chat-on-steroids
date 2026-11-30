# Data Model: Continually Driven Tasks

All lists are closed (constitution, principle III).

The [execution contract](../../docs/workstream-execution-contract.md) governs the
invocation, claim, conversation and action identities. A driven task configures
ordinary delivery. It does not own independent recovery state. Its route,
completion and stop fields are projections of the exact invocation, and must not
be derived by comparing unrelated timestamps.

## Driven task

A driven task is a record of the task store of scheduled work (`scheduled-tasks`) with the
block `driven` set and no schedule and no instant. The run machine of scheduled work sends its
drives (research D11). The timer signal makes no occurrences for it.

| Field | Type | Rule |
| --- | --- | --- |
| `id`, `revision`, `title`, `power`, `model`, `workspace`, `enabled`, `createdAt`, `updatedAt` | | As for a rack task |
| `prompt` | string, 1 to 40,000 characters | The brief |
| `target` | `same_chat` | The driver sends into `conversation`; the opening drive and a carry-over open a new conversation |
| `conversation` | string or null | Projection of the current accepted route; changes only on authorized adoption or replacement |
| `workstream` | string | The workstream of the work; the model of each conversation claims it |
| `schedule`, `onceAt` | null | A driven task has no schedule |
| `driven.continuation` | string or null | The continuation; null: the default of contracts/interfaces.md |
| `driven.stallMinutes` | integer, 1 to 240 | Default by power: Instant 3, Medium/High/Extra High 10, Pro 30 (research D4) |
| `driven.stateFiles` | list of paths inside the workspace, at most 4 | Their text goes into a carry-over message |
| `driven.resetMinutes` | integer or null | A periodic reset (FR-011); null: none |
| `driven.noProgressTurns` | legacy telemetry | No decision authority: tool count does not establish failure or completion |
| `driven.finished` | completion projection or null | Exact invocation's current claimant declared genuine completion through `done` |
| `driven.stopped` | stop projection or null | Authorized stop/pause, bound to the invocation; never inferred from tool count |
| `driven.conversations` | list of strings | Earlier conversations, oldest first |

## Drive

A drive uses existing delivery and evidence records. It references its parent
invocation, unique authorized action, exact current claim, turn and route, and
acceptance/terminal evidence. It is not another scheduled occurrence. Shared
recovery state decides failed execution, and the local policy decides ordinary
continuation. The existing fields are evidence or projections:

| Field | Type | Rule |
| --- | --- | --- |
| `drive.kind` | `opening`, `continuation`, `rescue`, `carry_over`, `reset` | |
| `drive.state` | recorded failure/recovery reason or null | Verified failure and recovery authorization under FR-010; a healthy no-tool turn or ordinary end is not a rescue |
| `drive.evidence` | object | The facts that decided the drive: run ids, times, call counts, stream status, `update_time` |
| `drive.text` | string | The message of the drive (the app types it; the evidence file keeps only its digest) |

## Driver state of a task

Derived at each examination from the task, its newest drive and ChatGPT's records; recorded
in the report, not stored.

| State | Meaning |
| --- | --- |
| `opening` | No conversation yet; the opening drive runs |
| `turn_running` | An accepted turn generates; this proves no substantive progress |
| `driving` | A drive is `scheduled`, `waiting`, `sending` or `unresolved` |
| `turn_ended` | Verified healthy response; enabled policy may authorize next normal message |
| `stalled` | Verified wedge or authorized operational limit; shared recovery decides action |
| `stopping` | The driver stops the turn |
| `carrying_over` | A carry-over drive runs |
| `stopped` | `driven.stopped` is set |
| `finished` | `driven.finished` is set |
| `disabled` | `enabled` is false |
