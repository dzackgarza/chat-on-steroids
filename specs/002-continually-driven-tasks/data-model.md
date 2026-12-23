# Data Model: Continually Driven Tasks

All lists are closed (constitution, principle III).

The [execution contract](../../docs/workstream-execution-contract.md) governs the
invocation, claim, conversation and action identities. A driven task configures
ordinary delivery. It does not own independent recovery state. Its route,
completion and stop fields are projections of the exact invocation, and must not
be derived by comparing unrelated timestamps.

## Driven task

A driven task is a record of the durable store of the Rust service (plan, Storage), with the
block `driven` set and no schedule and no instant. The execution owner of the service sends its
drives, as it sends the runs of scheduled work. The timer signal makes no occurrences for it.

| Field | Type | Rule |
| --- | --- | --- |
| `id`, `revision`, `title`, `power`, `model`, `workspace`, `enabled`, `createdAt`, `updatedAt` | | As for a rack task |
| `prompt` | string, 1 to 40,000 characters | The brief |
| `target` | `same_chat` | The driver sends into `conversation`; an opening and a carry-over open a new conversation. The opening of a finished task that is enabled again goes to its current conversation |
| `conversation` | string or null | Projection of the current accepted route; changes only on authorized adoption or replacement |
| `workstream` | string | The workstream of the work; the model of each conversation claims it |
| `schedule`, `onceAt` | null | A driven task has no schedule |
| `driven.continuation` | string or null | The continuation; null: the default of contracts/interfaces.md |
| `driven.stallMinutes` | integer, 1 to 240, or null | A value is a limit that the owner set; its expiry without progress authorizes a stop. Null: the default by power (Instant 3, Medium/High/Extra High 10, Pro 30); its expiry causes only reconciliation (FR-010). A stored value that equals the default moves as null, because the present record does not show who set it. |
| `driven.stateFiles` | list of paths inside the workspace, at most 4 | The replacement message names them; the worker reads them (FR-012) |
| `driven.stateCommand` | string, 1 to 2,000 characters, or null | A command that prints the state of the work in the workspace. The opening message carries its output. The replacement message names the command; the worker runs it. |
| `driven.resetMinutes` | integer, 1 to 1440, or null | A periodic reset (FR-011), counted from the acceptance of the last brief in the current conversation; null: none |
| `driven.finished` | completion projection or null | Exact invocation's current claimant declared genuine completion through `done` |
| `driven.stopped` | stop projection or null | Authorized stop/pause, bound to the invocation; never inferred from tool count |
| `driven.conversations` | list of strings | Earlier conversations, oldest first |

## Drive

A drive uses existing delivery and evidence records. It references its parent
invocation, unique authorized action, exact current claim, turn and route, and
acceptance/terminal evidence. It is not another scheduled occurrence. Shared
recovery state decides failed execution, and the local policy decides ordinary
continuation and reset. The send receipt holds the message, the acceptance and the first reply. A
drive refers to the receipt and does not copy it:

| Field | Type | Rule |
| --- | --- | --- |
| `drive.kind` | `opening`, `continuation`, `rescue`, `carry_over`, `reset` | |
| `drive.state` | recorded failure/recovery reason or null | Verified failure and recovery authorization under FR-010; a healthy no-tool turn or ordinary end is not a rescue |
| `drive.evidence` | object | The facts that decided the drive: receipt ids, times, call counts, stream status, `update_time` |
| `drive.receipt` | reference | The send receipt of the drive |

## Driver state of a task

Derived at each examination from the task, its newest drive and ChatGPT's records; recorded
in the report, not stored.

| State | Meaning |
| --- | --- |
| `opening` | The opening drive runs: no conversation exists yet, or a finished task is enabled again in its current conversation |
| `turn_running` | An accepted turn generates; this proves no substantive progress |
| `driving` | A drive is `scheduled`, `waiting`, `sending` or `unresolved` |
| `turn_ended` | Verified healthy response; enabled policy may authorize next normal message |
| `claim_held` | Another chat holds the claim of the workstream; the report names the holder |
| `stream_unread` | ChatGPT's records cannot be read now; the driver makes no decision |
| `stalled` | Verified wedge, or expiry of a stall limit that the owner set; shared recovery decides action |
| `stopping` | Shared recovery or the owner stops the turn |
| `carrying_over` | A carry-over opens the new conversation |
| `stopped` | `driven.stopped` is set |
| `finished` | `driven.finished` is set |
| `disabled` | `enabled` is false |

## Wait states

In a wait state the driver sends nothing. The report gives the state and the event that ends
it. After that event, the driver examines the task again and sends the message that is due, one
time (FR-006).

| Wait state | Report state | Event that ends it |
| --- | --- | --- |
| A turn runs, also a turn that the owner started | `turn_running` | ChatGPT records the end of the turn |
| A usage limit or a send limit holds the drive | `driving` | The time that ChatGPT or the request budget gives |
| A read limit holds the read of the turn | `stream_unread` | The time that ChatGPT or the request budget gives |
| A verification page blocks request preparation | `driving` | Request preparation completes |
| The acceptance of a drive is not known | `driving` | Reconciliation of the exact message |
| A stop is not confirmed | `stopping` | ChatGPT's records show the end of the turn |
| Another chat holds the claim | `claim_held` | The holder releases the claim, or the task's conversation claims the workstream again |
