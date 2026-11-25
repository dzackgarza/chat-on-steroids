# Tasks: Continually Driven Tasks

**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/interfaces.md](./contracts/interfaces.md),
[quickstart.md](./quickstart.md)

**Checks**: the live checks of [quickstart.md](./quickstart.md), on Instant, each a few
minutes. A check is written before the code that makes it pass and is run against the code to
see the failure that its story names.

**Order**: by missing function, then by real input. One agent works in this repository, so no
task has a parallel mark.

## Phase 1: Foundation

- [ ] T001 In `src/main/scheduled/tasks.ts`, add the block `driven` of data-model.md to the task
  schema (`continuation`, `stallMinutes` 1 to 240, `stateFiles` at most 4, `resetMinutes`,
  `noProgressTurns`, `finished`, `stopped`, `conversations`); a driven task has no schedule and
  no instant, the target `same_chat` and a workstream. `nextOccurrence` and `windowEnd` give
  none for it. `setTask` refuses a rack task in a conversation that a driven task holds, and a
  driven task in a conversation that a rack task sends to, with the holder's id (FR-003).
- [ ] T002 In `src/main/scheduled/runs.ts`, add the block `drive` (`kind`, `state`, `evidence`,
  `text`) to the run; `runMessage` gives `drive.text` for a drive; a drive uses the task's
  workstream, also for the opening and a carry-over.
- [ ] T003 In `src/main/scheduled/engine.ts`: `startDrive(task, kind, state, evidence, text,
  target)` makes an immediate run and drives it; the timer makes no occurrence for a driven task;
  `afterSent` moves the task to the conversation of an accepted opening or carry-over; the
  hand-over of a driven task sends the carry-over message; a listener tells the driver when a
  run of a driven task changes status.
- [ ] T004 `src/main/driven/messages.ts`: the texts of contracts/interfaces.md §4; the
  carry-over reads the state files from the workspace through the sandbox (each cut to 12,000
  characters).

## Phase 2: User Story 1 - Set up work one time, and it keeps going (P1)

- [ ] T005 [US1] `scripts/live-driven-tasks.mjs` with the checks `steps`, `done`, `adopt`; run
  `steps` before T006 and see it fail (no driver).
- [ ] T006 [US1] `src/main/driven/driver.ts`: the loop (each 30 seconds and on each run change);
  for each enabled driven task that is not finished or stopped: no conversation → opening;
  newest drive live → nothing; turn ended → continuation (with the no-progress rule of D6);
  rejected as too long → nothing (the run machine starts the carry-over).
- [ ] T007 [US1] `src/main/driven/routes.ts` and `scripts/driven-tasks.mjs`: the routes of
  contracts §2, mounted in `src/main/bridge.ts`; `just driven`, `just drives`.
- [ ] T008 [US1] In `src/main/mcp/tools.ts`, the `workstream` actions `drive` and `done`
  (contracts §1); deploy with the connector refresh.
- [ ] T009 [US1] Run `steps`, `done`, `adopt`.

## Phase 3: User Story 2 - A chat that stopped working is rescued (P1)

- [ ] T010 [US2] Add the checks `no-progress`, `stalled`, `tab-lost`, `app-down`; run them on the
  code of phase 2 and see `stalled` fail.
- [ ] T011 [US2] `extension/chatgpt-dom.js` `stopControl()`; `src/main/driven/stop.ts`: open a
  page of the conversation, click the Stop control, confirm with the stream status, bounded.
- [ ] T012 [US2] In `driver.ts`: stalled turn (no progress and no call in flight past the stall
  limit) → stop, then rescue; wedged call (a call of the workstream in flight past the stall
  limit) → cancel through `cancelOverlongTerminalCalls`, then rescue after the turn ends; lost
  turn and idle after a turn end → rescue; periodic reset (FR-011).
- [ ] T013 [US2] Run `no-progress`, `stalled`, `tab-lost`, `app-down`.

## Phase 4: User Story 3 - Carry-over (P1)

- [ ] T014 [US3] Add the check `carry-over <conversation>`; run it on the refused Pro
  conversation of 2026-11-25.

## Phase 5: User Story 4 - Report (P2)

- [ ] T015 [US4] `src/main/driven/report.ts` (contracts §3) and the check `report`.

## Phase 6: User Story 5 - Migration (P2)

- [ ] T016 [US5] The OpenMath orchestrator: delete its rack task; a driven task adopts conversation
  `6b067811-…` and workstream `tmux-claude-openmath-status`, brief from its rack prompt and the
  repository's `AGENTS.md`, state files `HANDOFF.md` and the newest file of `journal/`.
- [ ] T017 [US5] The specification audit and the integrity watch: one driven task each, briefs
  from their rack prompts; delete their rack tasks.
- [ ] T018 [US5] The workstreams `research` and `sage-indefinite-port`: driven tasks that adopt
  their conversations, briefs from their stored context.
- [ ] T019 [US5] Delete the controller's driving parts (FR-017): `scheduleWorkstreamAfterTurn`'s
  advance, `nextWorkstreamActions`' advance/revive/replace, the sends of `sweepWorkstreams`, the
  global `autoContinue` gate for workstreams, the page-local restart and "Continue" of managed
  chats in `extension/content.js`, `scripts/workstream_watchdog.py` and its timer entry.
- [ ] T020 Update `AGENTS.md`, `README.md` and `docs/scheduled-work-states.md` to the built
  state; the OpenMath web auditor is the owner's to disable.
