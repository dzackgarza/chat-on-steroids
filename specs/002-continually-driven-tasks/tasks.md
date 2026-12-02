# Tasks: Continually Driven Tasks

**2026-11-30 architecture correction.** Historical checkmarks record the earlier
implementation, not acceptance of the amended [execution contract](../../docs/workstream-execution-contract.md).
The corrected scope retains interactive and local one-shot recovery as well as
continual driving. Reopened tasks below refer to actual implementation and live
acceptance, not another planning-only deliverable.

**2026-12-02 location of the implementation.** The files that the checked tasks name
(`src/main/driven/*`, `src/main/scheduled/*`, `scripts/driven-tasks.mjs`,
`scripts/live-driven-tasks.mjs`) are not on `main` or `origin/main`. They are on the unmerged,
unpublished line of history whose tip is commit `dcf05478` (driver commit `093ac069`); on
2026-12-02 only the maintainer's local ref `refs/control-plane/rack-scheduled-baseline` holds
it. A checkmark records work on that line; on `main` the task is not delivered. On `main`, the
connector completion of FR-008 is the workstream action `done`
([005](../005-workstream-completion-release/spec.md)); T008's remaining verification is
005 tasks T004 and T005.

**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/interfaces.md](./contracts/interfaces.md),
[quickstart.md](./quickstart.md)

**Checks**: the live checks of [quickstart.md](./quickstart.md), on Instant, each a few
minutes. A check is written before the code that makes it pass and is run against the code to
see the failure that its story names.

**Order**: by missing function, then by real input. One agent works in this repository, so no
task has a parallel mark.

## Phase 1: Foundation

- [X] T001 In `src/main/scheduled/tasks.ts`, add the block `driven` of data-model.md to the task
  schema (`continuation`, `stallMinutes` 1 to 240, `stateFiles` at most 4, `resetMinutes`,
  `noProgressTurns`, `finished`, `stopped`, `conversations`); a driven task has no schedule and
  no instant, the target `same_chat` and a workstream. `nextOccurrence` and `windowEnd` give
  none for it. `setTask` refuses a rack task in a conversation that a driven task holds, and a
  driven task in a conversation that a rack task sends to, with the holder's id (FR-003).
- [X] T002 In `src/main/scheduled/runs.ts`, add the block `drive` (`kind`, `state`, `evidence`,
  `text`) to the run; `runMessage` gives `drive.text` for a drive; a drive uses the task's
  workstream, also for the opening and a carry-over.
- [X] T003 In `src/main/scheduled/engine.ts`: `startDrive(task, kind, state, evidence, text,
  target)` makes an immediate run and drives it; the timer makes no occurrence for a driven task;
  `afterSent` moves the task to the conversation of an accepted opening or carry-over; the
  hand-over of a driven task sends the carry-over message; a listener tells the driver when a
  run of a driven task changes status.
- [X] T004 `src/main/driven/messages.ts`: the texts of contracts/interfaces.md §4; the
  carry-over reads the state files from the workspace through the sandbox (each cut to 12,000
  characters).

## Phase 2: User Story 1 - Set up work one time, and it keeps going (P1)

- [X] T005 [US1] `scripts/live-driven-tasks.mjs` with the checks `steps`, `done`, `adopt`; run
  `steps` before T006 and see it fail (no driver).
- [ ] T006 [US1] `src/main/driven/driver.ts`: the normal-delivery policy;
  for each enabled driven task that is not finished or stopped: no conversation → opening;
  newest drive live → nothing; verified healthy end → configured normal continuation,
  even without tool calls; verified failed execution → shared recovery, not an independent drive.
- [X] T007 [US1] `src/main/driven/routes.ts` and `scripts/driven-tasks.mjs`: the routes of
  contracts §2, mounted in `src/main/bridge.ts`; `just driven`, `just drives`.
- [ ] T008 [US1] Worker `workstream` exposes only `start`, `continue`, `done`.
  Preserve local orchestration. Verify release, later activation, stale-token rejection
  and the actual refreshed connector schema.
- [ ] T009 [US1] Run `steps`, `done`, `adopt`, including healthy reasoning-only turns;
  no mandatory outcome footer.

## Phase 3: User Story 2 - A chat that stopped working is rescued (P1)

- [ ] T010 [US2] Replace the no-progress/stall oracle with the amended cross-mode
  live cases in the quickstart: actual interrupted execution, healthy no-tool
  turns, uncertain delivery, restart, and owner versus controller stop.
- [X] T011 [US2] `extension/chatgpt-dom.js` `stopControl()`; `src/main/driven/stop.ts`: open a
  page of the conversation, click the Stop control, confirm with the stream status, bounded.
- [ ] T012 [US2] Consolidate recovery decisions in the existing shared authority.
  Recover interrupted active invocations regardless of their ordinary-message policy;
  preserve exact action/claim/turn identities and stop/reset causes. Keep explicitly
  authorized limits, but do not classify healthy no-tool responses as failures.
- [ ] T013 [US2] Verify actual same-chat and deep recovery across both usage modes,
  restart and late receipts. Historical no-progress and stop checks did not prove
  persistent-wedge recovery; their original evidence remains in research.md.

## Phase 4: User Story 3 - Carry-over (P1)

- [ ] T014 [US3] Verify deep recovery of the original invocation and workstream,
  including one-shots and interactive work, with inherited context, model settings,
  and fencing. Historical refused-conversation evidence remains in research.md.

## Phase 5: User Story 4 - Report (P2)

- [X] T015 [US4] `src/main/driven/report.ts` (contracts §3) and the check `report`.

## Phase 6: User Story 5 - Migration (P2)

- [X] T016 [US5] The OpenMath orchestrator: delete its rack task; a driven task adopts conversation
  `6b067811-…` and workstream `tmux-claude-openmath-status`, brief from its rack prompt and the
  repository's `AGENTS.md`, state files `HANDOFF.md` and the newest file of `journal/`.
- [ ] T017 [US5] The owner's decision (spec, "Open decisions"): the specification audit and the
  integrity watch as driven tasks, briefs from their rack prompts.
- [ ] T018 [US5] The owner's decision: the workstreams `research` and `sage-indefinite-port` as
  driven tasks that adopt their conversations, briefs from their stored context.
- [ ] T019 [US5] Preserve universal auto-continuation and deep recovery. Consolidate
  duplicate lifecycle decisions in the bridge, driven and scheduled engines,
  extension and watchdog into the existing invocation/action authority. Remove
  competing recovery sends, not recovery capability. Do not require migration
  of interactive work or one-shots into continual driving. Preserve the owner's
  schedules and explicitly configured ordinary driving.
- [X] T020 Update `AGENTS.md`, `README.md` and `docs/scheduled-work-states.md` to the built
  state; the OpenMath web auditor is the owner's to disable.
