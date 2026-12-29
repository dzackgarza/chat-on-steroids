# Tasks: Continually Driven Tasks
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `002-continually-driven-tasks`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Set up continuing work and tell when it needs help
Deliverable: The owner can start or adopt a conversation, follow its report and get one authorized continuation after healthy work. An interrupted invocation keeps its identity.
Inspect: Run steps, reset, done and adopt against the real connector. Compare each action with the conversation and report. Reasoning without tool use can finish normally. A held claim permits no competing send.
Acceptance: just test

### Unit U01: T001
Paths: src/main/scheduled/tasks.ts
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-001", "FR-003", "FR-011", "FR-015"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/tasks.ts`, add the block `driven` of data-model.md to the task schema (`continuation`, `stallMinutes` 1 to 240, `stateFiles` at most 4, `resetMinutes`, `noProgressTurns`, `finished`, `stopped`, `conversations`); a driven task has no schedule and no instant, the target `same_chat` and a workstream. `nextOccurrence` and `windowEnd` give none for it. `setTask` refuses a rack task in a conversation that a driven task holds, and a driven task in a conversation that a rack task sends to, with the holder's id (FR-003)."
    acceptance = "Exercise the conflicting rack and driven task selections in FR-003."

### Unit U02: T002
Paths: src/main/scheduled/runs.ts
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-013"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/runs.ts`, add the block `drive` (`kind`, `state`, `evidence`, `text`) to the run; `runMessage` gives `drive.text` for a drive; a drive uses the task's workstream, also for the opening and a carry-over."
    acceptance = "Read the persisted drive including opening and carry-over text."

### Unit U03: T003
Paths: src/main/scheduled/engine.ts
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T001", "T002"]
    requirements = ["FR-001", "FR-012", "FR-013"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "In `src/main/scheduled/engine.ts`: `startDrive(task, kind, state, evidence, text, target)` makes an immediate run and drives it; the timer makes no occurrence for a driven task; `afterSent` moves the task to the conversation of an accepted opening or carry-over; the hand-over of a driven task sends the carry-over message; a listener tells the driver when a run of a driven task changes status."
    acceptance = "Confirm immediate dispatch, no timer occurrence and the accepted conversation change."

### Unit U04: T004
Paths: src/main/driven/messages.ts
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T001"]
    requirements = ["FR-012"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "`src/main/driven/messages.ts`: the texts of contracts/interfaces.md §4; the carry-over reads the state files from the workspace through the sandbox (each cut to 12,000 characters)."
    acceptance = "Verify the sandboxed workspace reads, limits and actual messages against contracts/interfaces.md §4."

### Unit U05: T005
Paths: scripts/live-driven-tasks.mjs
Budget: 1h
Agent: standard
- [x] T005 id = "T005"
    order = 4
    prerequisites = ["T003", "T004"]
    requirements = ["FR-004", "FR-006", "FR-008"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US1] `scripts/live-driven-tasks.mjs` with the checks `steps`, `done`, `adopt`; run `steps` before T006 and see it fail (no driver)."
    acceptance = "Observe the missing driver through steps before repair."

### Unit U07: T007
Paths: src/main/driven/routes.ts, scripts/driven-tasks.mjs, src/main/bridge.ts, justfile
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 5
    prerequisites = ["T001", "T003"]
    requirements = ["FR-001", "FR-014"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US1] `src/main/driven/routes.ts` and `scripts/driven-tasks.mjs`: the routes of contracts §2, mounted in `src/main/bridge.ts`; `just driven`, `just drives`."
    acceptance = "Exercise both commands and compare responses with contracts/interfaces.md §2."

### Unit U11: T011
Paths: extension/chatgpt-dom.js, src/main/driven/stop.ts
Budget: 1h
Agent: standard
- [x] T011 id = "T011"
    order = 6
    prerequisites = ["T003"]
    requirements = ["FR-007", "FR-010"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US2] `extension/chatgpt-dom.js` `stopControl()`; `src/main/driven/stop.ts`: open a page of the conversation, click the Stop control, confirm with the stream status, bounded."
    acceptance = "Confirm termination through the actual stream status."

### Unit U15: T015
Paths: src/main/driven/report.ts, scripts/live-driven-tasks.mjs
Budget: 1h
Agent: standard
- [x] T015 id = "T015"
    order = 7
    prerequisites = ["T002", "T007"]
    requirements = ["FR-014", "FR-015"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US4] `src/main/driven/report.ts` (contracts §3) and the check `report`."
    acceptance = "Compare report with the stored drives under contracts/interfaces.md §3."

### Unit U16: T016
Paths: scripts/driven-tasks.mjs
Budget: 1h
Agent: standard
- [x] T016 id = "T016"
    order = 8
    prerequisites = ["T007", "T015"]
    requirements = ["FR-002", "FR-016"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "[US5] The OpenMath orchestrator: delete its rack task; a driven task adopts conversation `6b067811-…` and workstream `tmux-claude-openmath-status`, brief from its rack prompt and the repository's `AGENTS.md`, state files `HANDOFF.md` and the newest file of `journal/`."
    acceptance = "Verify adoption of the original conversation and removal of its rack task."

### Unit U20: T020
Paths: AGENTS.md, README.md, docs/scheduled-work-states.md
Budget: 1h
Agent: standard
- [x] T020 id = "T020"
    order = 9
    prerequisites = ["T015", "T016"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39f00279263f4b8dc6c6b30b5c83f453fe9b2e57", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39f00279263f4b8dc6c6b30b5c83f453fe9b2e57"}]}
    goals = []
    description = "Update `AGENTS.md`, `README.md` and `docs/scheduled-work-states.md` to the built state; the OpenMath web auditor is the owner's to disable."
    acceptance = "Compare all three documents with the deployed controls."

### Unit U10: T010
Paths: scripts/live-driven-tasks.mjs, scripts/live-scheduled-work.mjs, service/tests/chat_recovery.rs
Budget: 1h
Agent: standard
- [x] T010 id = "T010"
    order = 10
    prerequisites = ["T005", "T007"]
    requirements = ["FR-004", "FR-009", "FR-010"]
    evidence = {"pending": "002-continually-driven-tasks T010 acceptance"}
    goals = []
    description = "[US2] Replace the no-progress/stall oracle with the amended cross-mode live cases in the quickstart: actual interrupted execution, healthy no-tool turns, uncertain delivery, restart, and owner versus controller stop. Write every other check of quickstart.md that is missing or changed, and print the request counts that it names."
    acceptance = "Write the oracle of every case in quickstart.md. Run each case whose input exists, and record each red result with its named cause. A case that waits for later behaviour names the task that supplies it. The final live runs belong to T009, T013 and T014."

### Unit U12: T012
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**
Budget: 4h
Agent: standard
- [ ] T012 id = "T012"
    order = 11
    prerequisites = ["T010", "T011", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#11:T010", "dzackgarza/chat-on-steroids#11:T009"]
    requirements = ["FR-007", "FR-009", "FR-010", "FR-017"]
    evidence = {"pending": "002-continually-driven-tasks T012 acceptance"}
    goals = []
    description = "[US2] Make one recovery decision in the shared authority of the Rust service, for interactive, one-shot and driven work. T019 removes the competing decisions elsewhere. Recover interrupted active invocations regardless of their ordinary-message policy; preserve exact action/claim/turn identities and stop/reset causes. The expiry of a default stall limit causes only reconciliation; a stall limit that the owner set authorizes a stop (FR-010, data-model.md `driven.stallMinutes`). Do not classify healthy no-tool responses as failures."
    acceptance = "Compare action, claim, turn and stop/reset evidence across interruption and healthy completion in all three modes. Let a default limit and an owner-set limit expire: the first causes a read and no stop, the second causes a stop with its recorded cause."

### Unit U06: T006
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile
Budget: 3h
Agent: standard
- [ ] T006 id = "T006"
    order = 12
    prerequisites = ["T003", "T004", "T005", "T012", "dzackgarza/chat-on-steroids#11:T010"]
    requirements = ["FR-005", "FR-006", "FR-007", "FR-011", "FR-013"]
    evidence = {"pending": "002-continually-driven-tasks T006 acceptance"}
    goals = []
    description = "[US1] The normal-delivery policy of the driver in the Rust service (plan, Structure Decision), on the callers that #11 T010 moved from `src/main/driven/driver.ts`; for each enabled driven task that is not finished or stopped: no conversation → opening; newest drive live → nothing; verified healthy end → configured normal continuation, even without tool calls; reset interval passed and no turn runs → the brief again in the same conversation (FR-011); verified failed execution → shared recovery decides, and the driver records the rescue. A wait state of data-model.md → nothing until its event. A reset never stops a turn. The first drive of a finished task after re-enable is an opening message in its current conversation."
    acceptance = "Run steps on healthy turns with and without calls and `reset`, and verify failed execution enters shared recovery. After a held claim and a send hold end, verify one due message."

### Unit U08: T008
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts, service/src/mcp.rs, scripts/live-driven-tasks.mjs, justfile
Budget: 2h
Agent: standard
- [ ] T008 id = "T008"
    order = 13
    prerequisites = ["T007", "dzackgarza/chat-on-steroids#10:T004", "dzackgarza/chat-on-steroids#10:T005"]
    requirements = ["FR-008"]
    evidence = {"pending": "002-continually-driven-tasks T008 acceptance"}
    goals = []
    description = "[US1] Worker `workstream` in the Rust service exposes only `start`, `continue`, `receipts`, `done`. Preserve local orchestration."
    acceptance = "Verify release, later activation, stale-token rejection and the actual refreshed connector schema."

### Unit U09: T009
Paths: scripts/live-driven-tasks.mjs, service/tests/chat_recovery.rs, justfile
Budget: 3h
Agent: standard
- [ ] T009 id = "T009"
    order = 14
    prerequisites = ["T005", "T006", "T007", "T008"]
    requirements = ["FR-002", "FR-003", "FR-005", "FR-006", "FR-008"]
    evidence = {"pending": "002-continually-driven-tasks T009 acceptance"}
    goals = []
    description = "[US1] Run `steps`, `done`, `adopt` and `reset`, including healthy reasoning-only turns; no mandatory outcome footer."
    acceptance = "Check each live case against the accepted drive and the conversation record."

## Milestone v1.2: Rescue an interrupted assignment in place or in a successor
Deliverable: Interactive, one-shot and continually driven work recover through the same authority. A successor inherits the intended context and settings. The predecessor loses authority.
Inspect: Use the persistent wedge, restart and late-receipt cases in quickstart.md. Verify the original invocation, inherited message, replacement claim and rejection of a second rescue.
Acceptance: just test

### Unit U19: T019
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/**, extension/**, scripts/workstream_watchdog.py
Budget: 4h
Agent: standard
- [ ] T019 id = "T019"
    order = 15
    prerequisites = ["T006", "T008", "T012", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = ["FR-010", "FR-017"]
    evidence = {"pending": "002-continually-driven-tasks T019 acceptance"}
    goals = []
    description = "[US5] Preserve universal auto-continuation and deep recovery. Remove the duplicate lifecycle decisions that remain in the bridge, the TypeScript driven and scheduled engines, the extension and the watchdog after T012 and T006. Remove competing recovery sends, not recovery capability. Do not require migration of interactive work or one-shots into continual driving. Preserve the owner's schedules and explicitly configured ordinary driving."
    acceptance = "Exercise the amended execution contract for all modes and verify one authorized recovery per invocation."

### Unit U13: T013
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-scheduled-work.mjs
Budget: 3h
Agent: standard
- [ ] T013 id = "T013"
    order = 16
    prerequisites = ["T009", "T012", "T019", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = ["FR-004", "FR-009", "FR-010", "FR-012", "FR-014"]
    evidence = {"pending": "002-continually-driven-tasks T013 acceptance"}
    goals = []
    description = "[US2] Verify actual same-chat and deep recovery across both usage modes, restart and late receipts. Historical no-progress and stop checks did not prove persistent-wedge recovery; their original evidence remains in research.md. Give the report the selection rule of contracts/interfaces.md section 3."
    acceptance = "Require the amended live cases of quickstart.md, including the persistent wedge and the default stall limit. Run `report` after them and compare each drive with ChatGPT's records."

### Unit U14: T014
Paths: src/main/driven/**, scripts/driven-tasks.mjs, scripts/live-driven-tasks.mjs, service/src/**, service/tests/chat_recovery.rs, justfile, scripts/live-chatgpt-workstream.mjs
Budget: 3h
Agent: standard
- [ ] T014 id = "T014"
    order = 17
    prerequisites = ["T013", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = ["FR-012"]
    evidence = {"pending": "002-continually-driven-tasks T014 acceptance"}
    goals = []
    description = "[US3] Verify deep recovery of the original invocation and workstream, including one-shots and interactive work, with the message of FR-012, model settings, and fencing. Historical refused-conversation evidence remains in research.md."
    acceptance = "Check the replacement identity and inherited settings and reject the old claim. Compare the first message with FR-012 for a task with a configured state command or state file and for a task with none. Audit SC-004 from the existing records of the last full day of the migrated driven tasks; the audit sends no request to ChatGPT."

## Milestone v1.3: Carry existing watches and research conversations into continuing work
Deliverable: Each migration the owner selects preserves its existing conversation or brief and gives an inspectable drive report.
Inspect: Compare each approved migration with its stored conversation, rack prompt or brief. Check the first report and confirm only one driver acts.
Acceptance: just test

### Unit U17: T017
Paths: scripts/driven-tasks.mjs, justfile
Budget: 2h
Agent: standard
- [ ] T017 id = "T017"
    order = 18
    prerequisites = ["T009", "T013", "T014"]
    requirements = ["FR-016"]
    evidence = {"pending": "002-continually-driven-tasks T017 acceptance"}
    goals = []
    description = "[US5] Applies only after the owner decides this migration (spec, \"Open decisions\"): the specification audit and the integrity watch as driven tasks, briefs from their rack prompts."
    acceptance = "Check the owner decision and the two configured briefs against their rack prompts."

### Unit U18: T018
Paths: scripts/driven-tasks.mjs, justfile
Budget: 2h
Agent: standard
- [ ] T018 id = "T018"
    order = 19
    prerequisites = ["T009", "T013", "T014"]
    requirements = ["FR-016"]
    evidence = {"pending": "002-continually-driven-tasks T018 acceptance"}
    goals = []
    description = "[US5] Applies only after the owner decides this migration (spec, \"Open decisions\"): the workstreams `research` and `sage-indefinite-port` as driven tasks that adopt their conversations, briefs from their stored context."
    acceptance = "Check the owner decision, original conversations and stored briefs."

<!-- itree-task-document:v1:end -->
