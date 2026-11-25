# Quickstart: Continually Driven Tasks

Every check runs against the deployed app, the automation browser and chatgpt.com, on the
Instant setting, with a short brief and a short stall limit:

`node scripts/live-driven-tasks.mjs --live <check>`

Each check archives the conversations that it made and deletes its task, also when it fails.

| Check | Story | What it does | Expected result |
| --- | --- | --- | --- |
| `steps` | 1 | A brief of four numbered steps, one connector call and one turn each | The chat reaches step four with no further action; each continuation is accepted within one minute of the turn end in ChatGPT's record |
| `done` | 1 | A brief that tells the model to call `workstream action=done` after two steps | The driver sends nothing after `done`; the task shows the statement |
| `adopt` | 1 | Opens a chat, then sets up a driven task that adopts it | The next drive goes into that chat; a rack task for that chat is refused |
| `no-progress` | 2 | A brief that tells the model to answer with no tool | Three drives with the no-progress sentence, then the task is `stopped` with `no_progress` |
| `stalled` | 2 | A brief that makes a turn write a long text with no tool; stall limit 1 minute | The driver stops the turn and sends a rescue; the next turn makes progress |
| `tab-lost` | 2 | Closes the page of a drive after its send control is used | The drive is `unresolved`, then `sent` from ChatGPT's records; no second message |
| `app-down` | 2 | Stops the app during a turn and starts it after the turn ended | One continuation after the start (`idle_after_end`) |
| `carry-over <conversation>` | 3 | Adopts a conversation that ChatGPT refuses as too long | A carry-over drive opens a new conversation; the next continuation goes there |
| `report` | 4 | Reads `just driven` | Each task has its state, its last progress, and a sentence with the next action for each drive |

The migration (story 5) is checked on the real tasks: `just driven` shows each migrated task
driven, and `just tasks` shows no rack task for their conversations.
