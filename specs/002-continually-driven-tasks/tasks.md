# Tasks: Continually Driven Tasks

**2026-11-30 architecture correction.** Historical checkmarks record the earlier
implementation, not acceptance of the amended [execution contract](../../docs/workstream-execution-contract.md).
The corrected scope retains interactive and local one-shot recovery as well as
continual driving. Reopened tasks below refer to actual implementation and live
acceptance, not another planning-only deliverable.

The connector completion of FR-008 is the workstream action `done`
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

The native workflow runs `just test-commit` and `just test-push`. Commit references identify the recorded checkmarks. Retain the separate live acceptance and any later corrections.

## Phase 1: Foundation

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: src/main/scheduled/tasks.ts

- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-003"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/tasks.ts`, add the block `driven` of data-model.md to the task schema (`continuation`, `stallMinutes` 1 to 240, `stateFiles` at most 4, `resetMinutes`, `noProgressTurns`, `finished`, `stopped`, `conversations`); a driven task has no schedule and no instant, the target `same_chat` and a workstream. `nextOccurrence` and `windowEnd` give none for it. `setTask` refuses a rack task in a conversation that a driven task holds, and a driven task in a conversation that a rack task sends to, with the holder's id (FR-003)."
    acceptance = "Exercise the conflicting rack and driven task selections in FR-003."

### Unit 2: T002
Paths: src/main/scheduled/runs.ts

- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/runs.ts`, add the block `drive` (`kind`, `state`, `evidence`, `text`) to the run; `runMessage` gives `drive.text` for a drive; a drive uses the task's workstream, also for the opening and a carry-over."
    acceptance = "Read the persisted drive including opening and carry-over text."

### Unit 3: T003
Paths: src/main/scheduled/engine.ts

- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T001", "T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/engine.ts`: `startDrive(task, kind, state, evidence, text, target)` makes an immediate run and drives it; the timer makes no occurrence for a driven task; `afterSent` moves the task to the conversation of an accepted opening or carry-over; the hand-over of a driven task sends the carry-over message; a listener tells the driver when a run of a driven task changes status."
    acceptance = "Confirm immediate dispatch, no timer occurrence and the accepted conversation change."

### Unit 4: T004
Paths: src/main/driven/messages.ts

- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "`src/main/driven/messages.ts`: the texts of contracts/interfaces.md §4; the carry-over reads the state files from the workspace through the sandbox (each cut to 12,000 characters)."
    acceptance = "Verify the sandboxed workspace reads, limits and actual messages against contracts/interfaces.md §4."

## Phase 2: User Story 1 - Set up work one time, and it keeps going (P1)

### Unit 5: T005
Paths: scripts/live-driven-tasks.mjs

- [x] T005 id = "T005"
    order = 4
    prerequisites = ["T003", "T004"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US1] `scripts/live-driven-tasks.mjs` with the checks `steps`, `done`, `adopt`; run `steps` before T006 and see it fail (no driver)."
    acceptance = "Observe the missing driver through steps before repair."

### Unit 7: T007
Paths: src/main/driven/routes.ts, scripts/driven-tasks.mjs, src/main/bridge.ts, justfile

- [x] T007 id = "T007"
    order = 5
    prerequisites = ["T001", "T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US1] `src/main/driven/routes.ts` and `scripts/driven-tasks.mjs`: the routes of contracts §2, mounted in `src/main/bridge.ts`; `just driven`, `just drives`."
    acceptance = "Exercise both commands and compare responses with contracts/interfaces.md §2."

## Phase 3: User Story 2 - A chat that stopped working is rescued (P1)

### Unit 11: T011
Paths: extension/chatgpt-dom.js, src/main/driven/stop.ts

- [x] T011 id = "T011"
    order = 6
    prerequisites = ["T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US2] `extension/chatgpt-dom.js` `stopControl()`; `src/main/driven/stop.ts`: open a page of the conversation, click the Stop control, confirm with the stream status, bounded."
    acceptance = "Confirm termination through the actual stream status."

## Phase 5: User Story 4 - Report (P2)

### Unit 15: T015
Paths: src/main/driven/report.ts, scripts/live-driven-tasks.mjs

- [x] T015 id = "T015"
    order = 7
    prerequisites = ["T002", "T007"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US4] `src/main/driven/report.ts` (contracts §3) and the check `report`."
    acceptance = "Compare report with the stored drives under contracts/interfaces.md §3."

## Phase 6: User Story 5 - Migration (P2)

### Unit 16: T016
Paths: scripts/driven-tasks.mjs

- [x] T016 id = "T016"
    order = 8
    prerequisites = ["T007", "T015"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US5] The OpenMath orchestrator: delete its rack task; a driven task adopts conversation `6b067811-…` and workstream `tmux-claude-openmath-status`, brief from its rack prompt and the repository's `AGENTS.md`, state files `HANDOFF.md` and the newest file of `journal/`."
    acceptance = "Verify adoption of the original conversation and removal of its rack task."

### Unit 20: T020
Paths: AGENTS.md, README.md, docs/scheduled-work-states.md

- [x] T020 id = "T020"
    order = 9
    prerequisites = ["T015", "T016"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "Update `AGENTS.md`, `README.md` and `docs/scheduled-work-states.md` to the built state; the OpenMath web auditor is the owner's to disable."
    acceptance = "Compare all three documents with the deployed controls."

## Phase 3: User Story 2 - A chat that stopped working is rescued (P1) (remaining)

### Unit 10: T010
Paths: scripts/live-driven-tasks.mjs, scripts/live-scheduled-work.mjs, service/tests/chat_recovery.rs

- [ ] T010 id = "T010"
    order = 10
    prerequisites = ["T005", "T007"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T010 acceptance"}
    goals = []
    description = "[US2] Replace the no-progress/stall oracle with the amended cross-mode live cases in the quickstart: actual interrupted execution, healthy no-tool turns, uncertain delivery, restart, and owner versus controller stop."
    acceptance = "Exercise every listed case in quickstart.md against the real execution."

### Unit 12: T012
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**

- [ ] T012 id = "T012"
    order = 11
    prerequisites = ["T010", "T011", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#11:T009"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T012 acceptance"}
    goals = []
    description = "[US2] Consolidate recovery decisions in the existing shared authority. Recover interrupted active invocations regardless of their ordinary-message policy; preserve exact action/claim/turn identities and stop/reset causes. Keep explicitly authorized limits, but do not classify healthy no-tool responses as failures."
    acceptance = "Compare action, claim, turn and stop/reset evidence across interruption and healthy completion."

## Phase 2: User Story 1 - Set up work one time, and it keeps going (P1) (remaining)

### Unit 6: T006
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile

- [ ] T006 id = "T006"
    order = 12
    prerequisites = ["T003", "T004", "T005", "T012", "dzackgarza/chat-on-steroids#11:T010"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T006 acceptance"}
    goals = []
    description = "[US1] `src/main/driven/driver.ts`: the normal-delivery policy; for each enabled driven task that is not finished or stopped: no conversation → opening; newest drive live → nothing; verified healthy end → configured normal continuation, even without tool calls; verified failed execution → shared recovery, not an independent drive."
    acceptance = "Run steps on healthy turns with and without calls and verify failed execution enters shared recovery."

### Unit 8: T008
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts, service/src/mcp.rs, scripts/live-driven-tasks.mjs, justfile

- [ ] T008 id = "T008"
    order = 13
    prerequisites = ["T007", "dzackgarza/chat-on-steroids#10:T004", "dzackgarza/chat-on-steroids#10:T005"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T008 acceptance"}
    goals = []
    description = "[US1] Worker `workstream` exposes only `start`, `continue`, `done`. Preserve local orchestration."
    acceptance = "Verify release, later activation, stale-token rejection and the actual refreshed connector schema."

### Unit 9: T009
Paths: scripts/live-driven-tasks.mjs, service/tests/chat_recovery.rs, justfile

- [ ] T009 id = "T009"
    order = 14
    prerequisites = ["T005", "T006", "T007", "T008"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T009 acceptance"}
    goals = []
    description = "[US1] Run `steps`, `done`, `adopt`, including healthy reasoning-only turns; no mandatory outcome footer."
    acceptance = "Check each live case against the accepted drive and the conversation record."

## Phase 6: User Story 5 - Migration (P2) (remaining)

### Unit 19: T019
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**, extension/**, scripts/workstream_watchdog.py

- [ ] T019 id = "T019"
    order = 15
    prerequisites = ["T006", "T008", "T012", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T019 acceptance"}
    goals = []
    description = "[US5] Preserve universal auto-continuation and deep recovery. Consolidate duplicate lifecycle decisions in the bridge, driven and scheduled engines, extension and watchdog into the existing invocation/action authority. Remove competing recovery sends, not recovery capability. Do not require migration of interactive work or one-shots into continual driving. Preserve the owner's schedules and explicitly configured ordinary driving."
    acceptance = "Exercise the amended execution contract for all modes and verify one authorized recovery per invocation."

## Phase 3: User Story 2 - A chat that stopped working is rescued (P1) (remaining)

### Unit 13: T013
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-scheduled-work.mjs

- [ ] T013 id = "T013"
    order = 16
    prerequisites = ["T009", "T012", "T019", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T013 acceptance"}
    goals = []
    description = "[US2] Verify actual same-chat and deep recovery across both usage modes, restart and late receipts. Historical no-progress and stop checks did not prove persistent-wedge recovery; their original evidence remains in research.md."
    acceptance = "Require the amended live cases of quickstart.md, including the persistent wedge."

## Phase 4: User Story 3 - Carry-over (P1)

### Unit 14: T014
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-chatgpt-workstream.mjs

- [ ] T014 id = "T014"
    order = 17
    prerequisites = ["T013", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T014 acceptance"}
    goals = []
    description = "[US3] Verify deep recovery of the original invocation and workstream, including one-shots and interactive work, with inherited context, model settings, and fencing. Historical refused-conversation evidence remains in research.md."
    acceptance = "Check the replacement identity and inherited settings and reject the old claim."

## Phase 6: User Story 5 - Migration (P2) (remaining)

### Unit 17: T017
Paths: scripts/driven-tasks.mjs, justfile

- [ ] T017 id = "T017"
    order = 18
    prerequisites = ["T009", "T013", "T014"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T017 acceptance"}
    goals = []
    description = "[US5] The owner's decision (spec, \"Open decisions\"): the specification audit and the integrity watch as driven tasks, briefs from their rack prompts."
    acceptance = "Check the owner decision and the two configured briefs against their rack prompts."

### Unit 18: T018
Paths: scripts/driven-tasks.mjs, justfile

- [ ] T018 id = "T018"
    order = 19
    prerequisites = ["T009", "T013", "T014"]
    requirements = []
    evidence = {"pending": "002-continually-driven-tasks T018 acceptance"}
    goals = []
    description = "[US5] The owner's decision: the workstreams `research` and `sage-indefinite-port` as driven tasks that adopt their conversations, briefs from their stored context."
    acceptance = "Check the owner decision, original conversations and stored briefs."

<!-- itree-task-document:v1:end -->
