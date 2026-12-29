<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Continually Driven Tasks

- **Feature:** `002-continually-driven-tasks`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Continually Driven Tasks
- **Deliverable:** Tasks: Continually Driven Tasks
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 20h

### U01 (T001) — 1h [standard]
Paths: src/main/scheduled/tasks.ts
- [x] T001 In `src/main/scheduled/tasks.ts`, add the block `driven` of data-model.md to the task schema (`continuation`, `stallMinutes` 1 to 240, `stateFiles` at most 4, `resetMinutes`, `noProgressTurns`, `finished`, `stopped`, `conversations`); a driven task has no schedule and no instant, the target `same_chat` and a workstream. `nextOccurrence` and `windowEnd` give none for it. `setTask` refuses a rack task in a conversation that a driven task holds, and a driven task in a conversation that a rack task sends to, with the holder's id (FR-003).
  - Acceptance: Exercise the conflicting rack and driven task selections in FR-003.

### U02 (T002) — 1h [standard]
Paths: src/main/scheduled/runs.ts
- [x] T002 In `src/main/scheduled/runs.ts`, add the block `drive` (`kind`, `state`, `evidence`, `text`) to the run; `runMessage` gives `drive.text` for a drive; a drive uses the task's workstream, also for the opening and a carry-over. *(after: T001)*
  - Acceptance: Read the persisted drive including opening and carry-over text.

### U03 (T003) — 1h [standard]
Paths: src/main/scheduled/engine.ts
- [x] T003 In `src/main/scheduled/engine.ts`: `startDrive(task, kind, state, evidence, text, target)` makes an immediate run and drives it; the timer makes no occurrence for a driven task; `afterSent` moves the task to the conversation of an accepted opening or carry-over; the hand-over of a driven task sends the carry-over message; a listener tells the driver when a run of a driven task changes status. *(after: T001, T002)*
  - Acceptance: Confirm immediate dispatch, no timer occurrence and the accepted conversation change.

### U04 (T004) — 1h [standard]
Paths: src/main/driven/messages.ts
- [x] T004 `src/main/driven/messages.ts`: the texts of contracts/interfaces.md §4; the carry-over reads the state files from the workspace through the sandbox (each cut to 12,000 characters). *(after: T001)*
  - Acceptance: Verify the sandboxed workspace reads, limits and actual messages against contracts/interfaces.md §4.

### U05 (T005) — 1h [standard]
Paths: scripts/live-driven-tasks.mjs
- [x] T005 [US1] `scripts/live-driven-tasks.mjs` with the checks `steps`, `done`, `adopt`; run `steps` before T006 and see it fail (no driver). *(after: T003, T004)*
  - Acceptance: Observe the missing driver through steps before repair.

### U06 (T006) — 1h [standard]
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile
- [ ] T006 [US1] `src/main/driven/driver.ts`: the normal-delivery policy; for each enabled driven task that is not finished or stopped: no conversation → opening; newest drive live → nothing; verified healthy end → configured normal continuation, even without tool calls; verified failed execution → shared recovery, not an independent drive. *(after: T003, T004, T005, T012, dzackgarza/chat-on-steroids#11:T010)*
  - Acceptance: Run steps on healthy turns with and without calls and verify failed execution enters shared recovery.

### U07 (T007) — 1h [standard]
Paths: src/main/driven/routes.ts, scripts/driven-tasks.mjs, src/main/bridge.ts, justfile
- [x] T007 [US1] `src/main/driven/routes.ts` and `scripts/driven-tasks.mjs`: the routes of contracts §2, mounted in `src/main/bridge.ts`; `just driven`, `just drives`. *(after: T001, T003)*
  - Acceptance: Exercise both commands and compare responses with contracts/interfaces.md §2.

### U08 (T008) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts, service/src/mcp.rs, scripts/live-driven-tasks.mjs, justfile
- [ ] T008 [US1] Worker `workstream` exposes only `start`, `continue`, `done`. Preserve local orchestration. *(after: T007, dzackgarza/chat-on-steroids#10:T004, dzackgarza/chat-on-steroids#10:T005)*
  - Acceptance: Verify release, later activation, stale-token rejection and the actual refreshed connector schema.

### U09 (T009) — 1h [standard]
Paths: scripts/live-driven-tasks.mjs, service/tests/chat_recovery.rs, justfile
- [ ] T009 [US1] Run `steps`, `done`, `adopt`, including healthy reasoning-only turns; no mandatory outcome footer. *(after: T005, T006, T007, T008)*
  - Acceptance: Check each live case against the accepted drive and the conversation record.

### U10 (T010) — 1h [standard]
Paths: scripts/live-driven-tasks.mjs, scripts/live-scheduled-work.mjs, service/tests/chat_recovery.rs
- [ ] T010 [US2] Replace the no-progress/stall oracle with the amended cross-mode live cases in the quickstart: actual interrupted execution, healthy no-tool turns, uncertain delivery, restart, and owner versus controller stop. *(after: T005, T007)*
  - Acceptance: Exercise every listed case in quickstart.md against the real execution.

### U11 (T011) — 1h [standard]
Paths: extension/chatgpt-dom.js, src/main/driven/stop.ts
- [x] T011 [US2] `extension/chatgpt-dom.js` `stopControl()`; `src/main/driven/stop.ts`: open a page of the conversation, click the Stop control, confirm with the stream status, bounded. *(after: T003)*
  - Acceptance: Confirm termination through the actual stream status.

### U12 (T012) — 1h [standard]
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**
- [ ] T012 [US2] Consolidate recovery decisions in the existing shared authority. Recover interrupted active invocations regardless of their ordinary-message policy; preserve exact action/claim/turn identities and stop/reset causes. Keep explicitly authorized limits, but do not classify healthy no-tool responses as failures. *(after: T010, T011, dzackgarza/chat-on-steroids#5:T001, dzackgarza/chat-on-steroids#11:T009)*
  - Acceptance: Compare action, claim, turn and stop/reset evidence across interruption and healthy completion.

### U13 (T013) — 1h [standard]
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-scheduled-work.mjs
- [ ] T013 [US2] Verify actual same-chat and deep recovery across both usage modes, restart and late receipts. Historical no-progress and stop checks did not prove persistent-wedge recovery; their original evidence remains in research.md. *(after: T009, T012, T019, dzackgarza/chat-on-steroids#11:T011)*
  - Acceptance: Require the amended live cases of quickstart.md, including the persistent wedge.

### U14 (T014) — 1h [standard]
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-chatgpt-workstream.mjs
- [ ] T014 [US3] Verify deep recovery of the original invocation and workstream, including one-shots and interactive work, with inherited context, model settings, and fencing. Historical refused-conversation evidence remains in research.md. *(after: T013, dzackgarza/chat-on-steroids#11:T011)*
  - Acceptance: Check the replacement identity and inherited settings and reject the old claim.

### U15 (T015) — 1h [standard]
Paths: src/main/driven/report.ts, scripts/live-driven-tasks.mjs
- [x] T015 [US4] `src/main/driven/report.ts` (contracts §3) and the check `report`. *(after: T002, T007)*
  - Acceptance: Compare report with the stored drives under contracts/interfaces.md §3.

### U16 (T016) — 1h [standard]
Paths: scripts/driven-tasks.mjs
- [x] T016 [US5] The OpenMath orchestrator: delete its rack task; a driven task adopts conversation `6b067811-…` and workstream `tmux-claude-openmath-status`, brief from its rack prompt and the repository's `AGENTS.md`, state files `HANDOFF.md` and the newest file of `journal/`. *(after: T007, T015)*
  - Acceptance: Verify adoption of the original conversation and removal of its rack task.

### U17 (T017) — 1h [standard]
Paths: scripts/driven-tasks.mjs, justfile
- [ ] T017 [US5] The owner's decision (spec, "Open decisions"): the specification audit and the integrity watch as driven tasks, briefs from their rack prompts. *(after: T009, T013, T014)*
  - Acceptance: Check the owner decision and the two configured briefs against their rack prompts.

### U18 (T018) — 1h [standard]
Paths: scripts/driven-tasks.mjs, justfile
- [ ] T018 [US5] The owner's decision: the workstreams `research` and `sage-indefinite-port` as driven tasks that adopt their conversations, briefs from their stored context. *(after: T009, T013, T014)*
  - Acceptance: Check the owner decision, original conversations and stored briefs.

### U19 (T019) — 1h [standard]
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**, extension/**, scripts/workstream_watchdog.py
- [ ] T019 [US5] Preserve universal auto-continuation and deep recovery. Consolidate duplicate lifecycle decisions in the bridge, driven and scheduled engines, extension and watchdog into the existing invocation/action authority. Remove competing recovery sends, not recovery capability. Do not require migration of interactive work or one-shots into continual driving. Preserve the owner's schedules and explicitly configured ordinary driving. *(after: T006, T008, T012, dzackgarza/chat-on-steroids#11:T011)*
  - Acceptance: Exercise the amended execution contract for all modes and verify one authorized recovery per invocation.

### U20 (T020) — 1h [standard]
Paths: AGENTS.md, README.md, docs/scheduled-work-states.md
- [x] T020 Update `AGENTS.md`, `README.md` and `docs/scheduled-work-states.md` to the built state; the OpenMath web auditor is the owner's to disable. *(after: T015, T016)*
  - Acceptance: Compare all three documents with the deployed controls.
