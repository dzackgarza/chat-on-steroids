# Quickstart: Continually Driven Tasks

The [execution contract](../../docs/workstream-execution-contract.md) governs
cross-mode acceptance. Legacy test names below need the amended oracles; their
historical results do not prove the corrected architecture.

Every check runs against the deployed service and chatgpt.com, on the Instant setting, with a
short brief and a short stall limit, except where a check names the default limit. No check opens a conversation page:

`node scripts/live-driven-tasks.mjs --live <check>`

Each check archives the conversations that it made and deletes its task, also when it fails.

`adopt` is the smallest check. It must complete in less than two minutes (constitution, principle
IV). The column "Messages" gives the messages that a check sends to ChatGPT. Each check also prints
the count of its other ChatGPT requests from the request records of the service.

T010 writes each check and records its red result with the cause. The final live runs belong to T009
(story 1), T013 (stories 2 and 4) and T014 (story 3).

| Check | Story | Messages | What it does | Expected result |
| --- | --- | --- | --- | --- |
| `steps` | 1 | 4 | A brief of four numbered steps, one connector call and one turn each. The check disables the task while the turn of step four runs | The chat reaches step four with no further action; each continuation is accepted within one minute of the turn end in ChatGPT's record; the turn of step four ends by itself and the driver sends nothing more |
| `done` | 1 | 2 | A brief that tells the model to call `workstream action=done` after two steps | The driver sends nothing after `done`; the task shows the statement |
| `adopt` | 1 | 2 | Opens a chat, then sets up a driven task that adopts it | The next drive goes into that chat and is the brief, unchanged; a rack task and a second driven task for that chat are refused, and each refusal names the holder |
| `reset` | 1 | 2 | Sets the smallest reset interval (1 minute) and a brief whose first turn waits in connector calls until the interval has passed | The turn ends by itself; the driver then opens one replacement conversation of the same workstream with the message of FR-012; the old conversation gets nothing more |
| Healthy reasoning-only turns (replace legacy `no-progress` oracle) | 2 | 3 | A brief requiring no local tools | Configured normal continuation after each healthy response until stopped/completed; no false failure or rescue |
| Verified interruption and persistent wedge | 2 | 2 for each case | Actual failed accepted execution, or a stall limit that the owner set. A second case lets a default stall limit expire during a healthy turn | Shared recovery retains the invocation and fences the old claim on replacement; long healthy reasoning is not failure; the default limit causes a read of ChatGPT's records and no stop |
| Lost stream (replaces legacy `tab-lost`) | 2 | 1 | Drops the answer stream of a drive after ChatGPT accepts the request | The drive is `unresolved`, then `sent` from ChatGPT's records; no second message |
| `app-down` | 2 | 2 for each case | Restart during healthy or failed execution | Healthy end authorizes one normal continuation; failure resumes recovery of the same invocation; uncertain acceptance is reconciled first |
| `carry-over <conversation>` | 3 | 3 | Adopts a conversation that ChatGPT refuses as too long | A carry-over drive opens a new conversation with the message of FR-012; the next continuation goes there |
| `report` | 4 | 0 | Reads `just driven` | Each task has its state, its last progress and its next action; each drive has a sentence with its reason; each rescue, carry-over and reset of the last 24 hours is present |

Verify the shared recovery cases in the execution contract: interactive and
one-shot healthy responses return control without unsolicited normal prompts;
accepted failures recover before and after MCP claim, including rollover and
restart; owner Stop differs from recovery Stop; exact completion fences normal
and recovery sends; concurrent local and interactive work remain independent.
These are required live cases, not claims that the current script implements them.

The migration (story 5) is checked on the real tasks: `just driven` shows each migrated task
driven, and `just tasks` shows no rack task for their conversations.
