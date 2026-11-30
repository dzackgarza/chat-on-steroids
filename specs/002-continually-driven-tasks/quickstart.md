# Quickstart: Continually Driven Tasks

The [execution contract](../../docs/workstream-execution-contract.md) governs
cross-mode acceptance. Legacy test names below need the amended oracles; their
historical results do not prove the corrected architecture.

Every check runs against the deployed app, the automation browser and chatgpt.com, on the
Instant setting, with a short brief and a short stall limit:

`node scripts/live-driven-tasks.mjs --live <check>`

Each check archives the conversations that it made and deletes its task, also when it fails.

| Check | Story | What it does | Expected result |
| --- | --- | --- | --- |
| `steps` | 1 | A brief of four numbered steps, one connector call and one turn each | The chat reaches step four with no further action; each continuation is accepted within one minute of the turn end in ChatGPT's record |
| `done` | 1 | A brief that tells the model to call `workstream action=done` after two steps | The driver sends nothing after `done`; the task shows the statement |
| `adopt` | 1 | Opens a chat, then sets up a driven task that adopts it | The next drive goes into that chat; a rack task for that chat is refused |
| Healthy reasoning-only turns (replace legacy `no-progress` oracle) | 2 | A brief requiring no local tools | Configured normal continuation after each healthy response until stopped/completed; no false failure or rescue |
| Verified interruption and persistent wedge | 2 | Actual failed accepted execution or an authorized operational budget | Shared recovery retains the invocation and fences the old claim on replacement; long healthy reasoning is not failure |
| `tab-lost` | 2 | Closes the page of a drive after its send control is used | The drive is `unresolved`, then `sent` from ChatGPT's records; no second message |
| `app-down` | 2 | Restart during healthy or failed execution | Healthy end authorizes one normal continuation; failure resumes recovery of the same invocation; uncertain acceptance is reconciled first |
| `carry-over <conversation>` | 3 | Adopts a conversation that ChatGPT refuses as too long | A carry-over drive opens a new conversation; the next continuation goes there |
| `report` | 4 | Reads `just driven` | Each task has its state, its last progress, and a sentence with the next action for each drive |

Verify the shared recovery cases in the execution contract: interactive and
one-shot healthy responses return control without unsolicited normal prompts;
accepted failures recover before and after MCP claim, including rollover and
restart; owner Stop differs from recovery Stop; exact completion fences normal
and recovery sends; concurrent local and interactive work remain independent.
These are required live cases, not claims that the current script implements them.

The migration (story 5) is checked on the real tasks: `just driven` shows each migrated task
driven, and `just tasks` shows no rack task for their conversations.
