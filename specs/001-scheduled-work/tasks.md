# Tasks: Scheduled Work · Scheduled Temporary Chats #29 [dzackgarza/chat-on-steroids#29](https://github.com/dzackgarza/chat-on-steroids/issues/29)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `001-scheduled-work`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Start a scheduled conversation exactly once
Deliverable: A new-chat occurrence sends the intended prompt on time. The owner can distinguish a confirmed message from an unresolved attempt.
Inspect: Use one-run, long, two-signals and tab-lost in quickstart.md. Compare the accepted message and occurrence ID with the account’s own record and the audit.
Acceptance: just test

### Unit U01: T001
Paths: src/main/scheduled/states.ts
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`src/main/scheduled/states.ts` has the closed lists: run statuses, wait reasons, turn results, evidence sources, targets, power positions, and the permitted transitions"
    acceptance = "Match the task and run states and transitions in data-model.md."

### Unit U02: T002
Paths: docs/scheduled-work-states.md
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`docs/scheduled-work-states.md` lists each external state with the date of its live observation"
    acceptance = "Each external state has a dated live observation."

### Unit U03: T003
Paths: CONTRIBUTING.md
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`CONTRIBUTING.md` has the first lessons (EVID001 to EVID003, STATE001, STATE002, TEST001, LOAD001, LEAK001), each with a bad example and its replacement"
    acceptance = "Each named lesson has a failing example and its replacement."

### Unit U04: T004
Paths: src/main/scheduled/cdp.ts, src/main/scheduled/deliver.ts
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T001", "T002", "T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "The app reads the page's network exchange through the Chrome DevTools Protocol in `src/main/scheduled/cdp.ts` and `src/main/scheduled/deliver.ts`. No separate recorder script exists."
    acceptance = "Observe the real request and response through the app without a separate recorder."

### Unit U05: T005
Paths: src/main/scheduled/reader.ts
Budget: 1h
Agent: standard
- [x] T005 id = "T005"
    order = 4
    prerequisites = ["T001", "T002", "T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "The reader in `src/main/scheduled/reader.ts`: one page of the ChatGPT origin, one queue for full conversation reads, and the one record of when ChatGPT permits the next full read. The extension has no part in it."
    acceptance = "Verify serialized reads and the shared permission time on one origin page."

### Unit U10: T010
Paths: src/main/scheduled/tasks.ts
Budget: 1h
Agent: standard
- [x] T010 id = "T010"
    order = 5
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`src/main/scheduled/tasks.ts`: the task of [data-model.md](./data-model.md)"
    acceptance = "Check the persisted task against data-model.md."

### Unit U11: T011
Paths: src/main/scheduled/runs.ts
Budget: 1h
Agent: standard
- [x] T011 id = "T011"
    order = 6
    prerequisites = ["T010"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`src/main/scheduled/runs.ts`: the run record, the evidence file of each run, and the check of each transition"
    acceptance = "Validate every transition and its persisted evidence."

### Unit U06: T006
Paths: src/main/scheduled/report.ts, src/main/scheduled/routes.ts, scripts/scheduled-work.mjs, justfile
Budget: 1h
Agent: standard
- [x] T006 id = "T006"
    order = 7
    prerequisites = ["T005", "T011"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "The truth audit: `audit` in `src/main/scheduled/report.ts`, the route `GET /recurring-tasks/audit`, and `just schedule-audit [hours]` in `scripts/scheduled-work.mjs`"
    acceptance = "Compare schedule-audit output with the actual conversations."

### Unit U07: T007
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 8
    prerequisites = ["T002", "T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`scripts/live-scheduled-work.mjs` has the live checks. A check that fails also archives its conversations and deletes its tasks."
    acceptance = "Exercise cleanup after a failed live check."

### Unit U08: T008
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/cdp.ts
Budget: 1h
Agent: standard
- [x] T008 id = "T008"
    order = 9
    prerequisites = ["T004"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "The send observer is the `Fetch.requestPaused` gate on `POST /backend-api/f/conversation` in `src/main/scheduled/deliver.ts`. It reads the message id, the model, the effort, the conversation and the digest of the text before the request leaves, and it stops a request that does not match the run."
    acceptance = "Stop a send whose observed values differ from the run."

### Unit U09: T009
Paths: src/main/scheduled/cdp.ts
Budget: 1h
Agent: standard
- [x] T009 id = "T009"
    order = 10
    prerequisites = ["T004"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "Spike S5 is not necessary: the app opens and closes the page of a run, and the extension does not reload it"
    acceptance = "Verify one run page closes without an extension reload."

### Unit U12: T012
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T012 id = "T012"
    order = 11
    prerequisites = ["T006", "T007"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] The checks `long` and `facts` showed the defect of the old code: its acceptance compared page text, and it failed above 10,240 characters and with Markdown"
    acceptance = "Reproduce both old comparison failures with the live checks."

### Unit U13: T013
Paths: src/main/scheduled/deliver.ts
Budget: 1h
Agent: standard
- [x] T013 id = "T013"
    order = 12
    prerequisites = ["T008", "T009", "T010", "T011", "T012"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `src/main/scheduled/deliver.ts`: the checks before a send, one page for one try, and the outcome as a tagged value"
    acceptance = "Observe one page and the tagged outcome of each try."

### Unit U14: T014
Paths: extension/chatgpt-dom.js, src/main/scheduled/deliver.ts
Budget: 1h
Agent: standard
- [x] T014 id = "T014"
    order = 13
    prerequisites = ["T013"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `extension/chatgpt-dom.js` has `setPower` and `sendControl`. The app calls them in the isolated world of the extension. `extension/content.js` is not changed."
    acceptance = "Exercise both controls through the extension in the isolated world."

### Unit U15: T015
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/reader.ts
Budget: 1h
Agent: standard
- [x] T015 id = "T015"
    order = 14
    prerequisites = ["T005", "T008", "T013", "T014"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `sent` comes from the answer to the send request and is confirmed by the message-existence call"
    acceptance = "Confirm the accepted message ID in the conversation record."

### Unit U16: T016
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/reader.ts
Budget: 1h
Agent: standard
- [x] T016 id = "T016"
    order = 15
    prerequisites = ["T005", "T015"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `unresolved` is decided from ChatGPT's records: the conversations since the try, the message-existence call, and the digest of the first user message"
    acceptance = "Reconcile the original try with the independent conversation records."

### Unit U17: T017
Paths: src/main/scheduled/routes.ts
Budget: 1h
Agent: standard
- [x] T017 id = "T017"
    order = 16
    prerequisites = ["T013", "T016"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `POST /recurring-tasks/tick` and `POST /recurring-tasks/run` in `src/main/scheduled/routes.ts`"
    acceptance = "Exercise both routes and inspect the real run records."

### Unit U18: T018
Paths: src/main/bridge.ts, src/main/workstreams.ts, src/main/recurring-tasks.ts
Budget: 1h
Agent: standard
- [x] T018 id = "T018"
    order = 17
    prerequisites = ["T017"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] The old recurring path is deleted from `src/main/bridge.ts`, `src/main/workstreams.ts` and `src/main/recurring-tasks.ts`, with its simulated tests"
    acceptance = "Verify only the scheduled implementation handles a recurring run."

### Unit U19: T019
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T019 id = "T019"
    order = 18
    prerequisites = ["T006", "T007", "T018"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US1] `one-run`, `long`, `two-signals`, `tab-lost` and the audit pass on the deployed host"
    acceptance = "Require all listed checks and zero audit differences."

### Unit U47: T047
Paths: docs/chatgpt-backend-api.md
Budget: 1h
Agent: standard
- [x] T047 id = "T047"
    order = 19
    prerequisites = ["T005", "T015"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`docs/chatgpt-backend-api.md` has the facts of 2026-11-25"
    acceptance = "Check the dated API observations against the captured calls."

### Unit U47b: T047b
Paths: scripts/chatgpt-openapi.py, docs/**
Budget: 1h
Agent: standard
- [x] T047b id = "T047b"
    order = 20
    prerequisites = ["T047"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "The `OBSERVED` table of `scripts/chatgpt-openapi.py` has the message-existence route and the new rate-limit header. The generator reads the lazy chunk map with any name of the runtime variable (`m` on 2026-11-25); the regenerated file has 1,513 operations."
    acceptance = "Check the generated operations and both recorded protocol additions."

## Milestone v1.2: Trace a run and see its resources released
Deliverable: The run record links the accepted conversation to its workstream and recording. A finished run leaves no extra page or active claim.
Inspect: Run facts and tabs. Match the recorded activity with connector and server observations. Compare the open pages and retained workstreams before and after five runs.
Acceptance: just test

### Unit U20: T020
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T020 id = "T020"
    order = 21
    prerequisites = ["T007", "T019"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US2] The check `facts`"
    acceptance = "Exercise facts against a real run."

### Unit U21: T021
Paths: src/main/scheduled/engine.ts, src/main/mcp/kernel.ts
Budget: 1h
Agent: standard
- [x] T021 id = "T021"
    order = 22
    prerequisites = ["T020", "T015"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US2] `working` comes from a connector call that claims the workstream of the run"
    acceptance = "Compare the claim on the connector call with the run workstream."

### Unit U22: T022
Paths: src/main/scheduled/engine.ts, src/main/scheduled/reader.ts
Budget: 1h
Agent: standard
- [x] T022 id = "T022"
    order = 23
    prerequisites = ["T005", "T021"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US2] The tracker in `src/main/scheduled/engine.ts` reads the stream status and one full conversation read for the end of the turn. Each read that gives no answer writes one line to the run evidence."
    acceptance = "Check stream progress, terminal evidence and every missing read."

### Unit U23: T023
Paths: src/main/scheduled/runs.ts, src/main/scheduled/engine.ts
Budget: 1h
Agent: standard
- [x] T023 id = "T023"
    order = 24
    prerequisites = ["T021"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US2] The run record names the recording of the run's workstream"
    acceptance = "Resolve the recorded session for the workstream."

### Unit U24: T024
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T024 id = "T024"
    order = 25
    prerequisites = ["T020", "T022", "T023"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US2] `facts` passes"
    acceptance = "Match all facts with the independent conversation and call records."

### Unit U25: T025
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T025 id = "T025"
    order = 26
    prerequisites = ["T007", "T024"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US3] The check `tabs`"
    acceptance = "Record the actual browser tab count before and after the runs."

### Unit U26: T026
Paths: src/main/scheduled/engine.ts, src/main/workstreams.ts
Budget: 1h
Agent: standard
- [x] T026 id = "T026"
    order = 27
    prerequisites = ["T022", "T025"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US3] The page of a run closes when the try ends. The workstream of a new-chat run ends when the run ends, or when the last schedule that sends to its chat is gone (`workstreamHeld` in the run record)."
    acceptance = "Verify closure and workstream retention against the real task and run records."

### Unit U27: T027
Paths: scripts/convert-scheduled-tasks.mjs
Budget: 1h
Agent: standard
- [x] T027 id = "T027"
    order = 28
    prerequisites = ["T026"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US3] `scripts/convert-scheduled-tasks.mjs` removes the rows of old runs that ended"
    acceptance = "Check that only ended runs lose their old rows."

### Unit U28: T028
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T028 id = "T028"
    order = 29
    prerequisites = ["T026", "T027"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US3] `tabs` passes: five runs, no more pages after them"
    acceptance = "Verify no tab growth after five runs."

## Milestone v1.3: Account for every occurrence through an outage
Deliverable: An occurrence waits with a reason, retries inside its window and records a missed window after restart.
Inspect: Exercise browser-down, window-end, app-down, records and the restart cases. Compare each calendar occurrence with a single run record and its final status.
Acceptance: just test

### Unit U29: T029
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T029 id = "T029"
    order = 30
    prerequisites = ["T007", "T019"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US4] The checks `browser-down` and `restart <status>` are in `scripts/live-scheduled-work.mjs`"
    acceptance = "Observe waiting and recovery from real run state."

### Unit U29b: T029b
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T029b id = "T029b"
    order = 31
    prerequisites = ["T029"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "[US4] The checks `window-end` (V11 and V18), `app-down` (V12) and `records` (V19) are in `scripts/live-scheduled-work.mjs`. V11 blocks the send with a model that ChatGPT does not have, so the browser of the fleet stays up; V10 (`browser-down`) covers the stopped browser."
    acceptance = "Run V11, V18, V12 and the records check against independent evidence."

### Unit U30: T030
Paths: src/main/scheduled/engine.ts, src/main/scheduled/runs.ts
Budget: 1h
Agent: standard
- [x] T030 id = "T030"
    order = 32
    prerequisites = ["T029", "T029b"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US4] `waiting` with the reasons of [data-model.md](./data-model.md)"
    acceptance = "Check each wait reason against the evidence in data-model.md."

### Unit U31: T031
Paths: src/main/scheduled/engine.ts
Budget: 1h
Agent: standard
- [x] T031 id = "T031"
    order = 33
    prerequisites = ["T030"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US4] A new try starts on each timer signal for a run that waits, until the window ends"
    acceptance = "Verify attempts remain inside the occurrence window."

### Unit U32: T032
Paths: src/main/scheduled/engine.ts, src/main/scheduled/tasks.ts
Budget: 1h
Agent: standard
- [x] T032 id = "T032"
    order = 34
    prerequisites = ["T030", "T031"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US4] The calendar is compared with the records at each timer signal; an occurrence whose window ended with no run is `missed`"
    acceptance = "Compare scheduled occurrences with their actual records after downtime."

### Unit U33: T033
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T033 id = "T033"
    order = 35
    prerequisites = ["T029", "T029b", "T031", "T032"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "[US4] `window-end`, `app-down`, `records`, `browser-down`, `restart sending` and `restart sent` pass. `records` failed first: an occurrence whose record could not be written was lost (fixed in dfc854f6)."
    acceptance = "Require the listed recovery checks to pass."

## Milestone v1.4: Honor the selected model and effort
Deliverable: The owner can choose the execution settings and see an incompatible send refused before it reaches the account.
Inspect: Run power Medium, power High and wrong-setting. Compare the actual send fields with the requested settings and count accepted messages.
Acceptance: just test

### Unit U34: T034
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T034 id = "T034"
    order = 36
    prerequisites = ["T007", "T008", "T010"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US5] The checks `power <position>` and `wrong-setting`"
    acceptance = "Exercise the requested power setting and a wrong setting through the actual gate."

### Unit U35: T035
Paths: src/main/scheduled/deliver.ts
Budget: 1h
Agent: standard
- [x] T035 id = "T035"
    order = 37
    prerequisites = ["T008", "T034"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US5] The send gate stops a request whose model or effort the task does not permit"
    acceptance = "A mismatched model or effort prevents the upstream request."

### Unit U36: T036
Paths: src/main/mcp/**, src/main/scheduled/tasks.ts
Budget: 1h
Agent: standard
- [x] T036 id = "T036"
    order = 38
    prerequisites = ["T010", "T035"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "[US5] The two connector tools take `power`, `model` and (for `cron`) `continuation`; `recurring_tasks` has the action `runs`; `timezone`, `workstream_prefix`, `auto_advance` and the `cron` action `enable` are gone. Live with the connector refresh of 2026-11-25; `cron-tool` passes with the power Instant."
    acceptance = "Verify the model and effort reach the scheduled run."

### Unit U37: T037
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T037 id = "T037"
    order = 39
    prerequisites = ["T036"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US5] `power Medium`, `power High` and `wrong-setting` pass. The owner's tasks run on Extra High."
    acceptance = "Compare the real send settings with the task."

## Milestone v1.5: Manage a recurring conversation and read its run report
Deliverable: The owner can schedule and remove follow-ups to one conversation. The report names each run, its status and the next action.
Inspect: Create a same-chat task through authenticated local control, exercise busy and burst cases and inspect the report against actual attempts. Run V20 and V32.
Acceptance: just test

### Unit U38: T038
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T038 id = "T038"
    order = 40
    prerequisites = ["T019", "T024", "T033"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US6] The checks `same-chat` and `cron-tool`"
    acceptance = "Exercise the same-chat and cron-tool checks."

### Unit U40: T040
Paths: src/main/scheduled/deliver.ts
Budget: 1h
Agent: standard
- [x] T040 id = "T040"
    order = 41
    prerequisites = ["T038", "T015"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US6] A same-chat send opens the conversation, waits for the page's own read of it, and sends with the same gate"
    acceptance = "Confirm the selected conversation and send after the page read."

### Unit U41b: T041b
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T041b id = "T041b"
    order = 42
    prerequisites = ["T040"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "6466545ef5681ee852a7cdddae760759303c7ba6", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/6466545ef5681ee852a7cdddae760759303c7ba6"}]}
    goals = []
    description = "[US6] `hand-over <conversation> --refused-on-send` passes on a Pro conversation of 7.4 MB that ChatGPT stopped: the send was `rejected` as too long, the hand-over run started a new conversation, the task moved to it, and the next run went there."
    acceptance = "Verify rejection, replacement and the next run against the observed conversation IDs."

### Unit U42: T042
Paths: src/main/workstream-cron.ts, src/main/bridge.ts, src/main/workstreams.ts, scripts/convert-scheduled-tasks.mjs
Budget: 1h
Agent: standard
- [x] T042 id = "T042"
    order = 43
    prerequisites = ["T040"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US6] The cron mode is deleted: `src/main/workstream-cron.ts`, the cron fields and functions of `src/main/workstreams.ts`, the cron sweep, command field and three routes of `src/main/bridge.ts`, and the simulated tests. `scripts/convert-scheduled-tasks.mjs` makes a same-chat task from each cron job."
    acceptance = "Check each converted job and the absence of the old cron dispatch."

### Unit U43b: T043b
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T043b id = "T043b"
    order = 44
    prerequisites = ["T040", "T031"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "[US6] `same-chat-busy` (V17) passes: one wait with `chat_generating`, then the send. `burst` (V21) is in the script."
    acceptance = "Require V17 to wait once and then deliver to the same chat."

### Unit U44: T044
Paths: src/main/scheduled/report.ts, justfile, scripts/scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T044 id = "T044"
    order = 45
    prerequisites = ["T024", "T028", "T033", "T037", "T040", "T042"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "[US7] The report text in `src/main/scheduled/report.ts`, `just tasks` and `just runs`"
    acceptance = "Compare both reports with the stored task and run records."

### Unit U45: T045
Paths: scripts/live-scheduled-work.mjs
Budget: 1h
Agent: standard
- [x] T045 id = "T045"
    order = 46
    prerequisites = ["T044"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e28289339f0b6ec8a7f5c4d94896869767d3846b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e28289339f0b6ec8a7f5c4d94896869767d3846b"}]}
    goals = []
    description = "[US7] `report` (V20) passes: each run of the report has a status, one sentence and the next action."
    acceptance = "Require V20 to explain the status and next action of each run."

### Unit U46: T046
Paths: AGENTS.md, README.md
Budget: 1h
Agent: standard
- [x] T046 id = "T046"
    order = 47
    prerequisites = ["T045", "T041b", "T043b"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c63c446bc9fd3d1780153db8004fdd66104a1365", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c63c446bc9fd3d1780153db8004fdd66104a1365"}]}
    goals = []
    description = "`AGENTS.md` and `README.md` describe scheduled work as built"
    acceptance = "Compare operator instructions with the delivered commands."

### Unit U39: T039
Paths: src/main/scheduled/routes.ts, src/main/scheduled/tasks.ts, src/main/mcp/**, service/src/**, service/tests/chat_recovery.rs, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, justfile
Budget: 1h
Agent: standard
- [x] T039 id = "T039"
    order = 48
    prerequisites = ["T038", "T042", "dzackgarza/chat-on-steroids#8:T002"]
    requirements = ["FR-001"]
    evidence = {"pending": "001-scheduled-work T039 acceptance"}
    goals = []
    description = "[US6] Preserve local creation/removal of same-chat tasks through the authenticated control plane; no ordinary worker-facing schedule action. Add the check V32 of quickstart.md."
    acceptance = "Verify both scheduling targets: V32 passes."

## Milestone v1.6: Finish or stop an interrupted temporary run with its evidence
Deliverable: A temporary run keeps its accepted occurrence through observation loss and a restart, and the report tells an unavailable temporary chat from an unresolved send. An authorized stop ends the run exactly once.
Inspect: Run V1, V8, V16 and V33–V37 with the evidence and the counts of accepted messages in quickstart.md. Exercise the local stop route and CLI. docs/scheduled-work-states.md holds the dated evidence of T048.
Acceptance: just test

### Unit U50: T050
Paths: src/main/scheduled/**, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
Budget: 3h
Agent: standard
- [ ] T050 id = "T050"
    order = 49
    prerequisites = ["T010", "T024", "T044"]
    requirements = ["FR-010", "FR-014", "FR-020", "FR-029", "FR-032", "FR-033", "FR-034", "FR-035", "SC-005"]
    evidence = {"pending": "001-scheduled-work T050 acceptance"}
    goals = []
    description = "Distinguish an unavailable temporary chat from an unresolved send. Correlate the claim, stream and workstream across a restart for cases 1 and 2."
    acceptance = "Verify both sender paths and the temporary fields for V1, V33–V35. Inspect accepted message counts and retain the dated stream observations. Lost observation must preserve the accepted occurrence."

### Unit U51: T051
Paths: src/main/scheduled/**, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
Budget: 3h
Agent: standard
- [ ] T051 id = "T051"
    order = 50
    prerequisites = ["T010", "T024", "T044"]
    requirements = ["FR-010", "FR-014", "FR-020", "FR-029", "FR-032", "FR-033", "FR-034", "FR-035", "SC-005"]
    evidence = {"pending": "001-scheduled-work T051 acceptance"}
    goals = []
    description = "Implement the authorized stop of a scheduled run and its report, including a change to the task during recovery."
    acceptance = "Exercise the local stop route and CLI in contracts/interfaces.md. Check caller authority, saved evidence, one terminal disposition and the report text after a restart."

### Unit U48: T048
Paths: src/main/scheduled/**, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
Budget: 4h
Agent: standard
- [ ] T048 id = "T048"
    order = 51
    prerequisites = ["T010", "T024", "T044", "T050", "T051"]
    requirements = ["FR-010", "FR-014", "FR-020", "FR-029", "FR-032", "FR-033", "FR-034", "FR-035", "SC-005"]
    evidence = {"pending": "001-scheduled-work T048 acceptance"}
    goals = []
    description = "[US1] Complete the temporary runs of the present sender (spec.md, \"Temporary runs\"). The Personalized Temporary Chat send, the check of the two fields, the stream resume, the saved answer and the `done` of a worker exist. Add: the reason `temporary_chat_unavailable` in place of `unknown_state`, on the page path and the direct path; case 1, in which a connector claim moves an `unresolved` run to `working`; case 2, in which a lost stream or a restart keeps `sent` or `working`, and the app reads `stream_status` and the workstream records; the authorized stop of spec.md, with `POST /recurring-tasks/stop` and `node scripts/scheduled-work.mjs stop <run id>` (contracts/interfaces.md, section 2), called by the owner or an authorized local program; case 4 from a terminal event with no saved answer, and from `done` only while no stream is observed or resumed; the record of the fields that a continuation really sends; the report sentences of contracts/interfaces.md for cases 1, 2 and 4, for an authorized stop and for a recovery that a task change stopped. `COMPLETE` and `IS_STOP_REQUESTED` do not end a run in this task. In scripts/live-scheduled-work.mjs, give the `new_chat` checks the evidence of quickstart.md for a temporary run, and add V33 to V37. Write the stream status values that V35 reads, with their date, in docs/scheduled-work-states.md."
    acceptance = "V1, V8 and V33 to V37 pass with the evidence and the counts of accepted messages in quickstart.md, V34 and V35 also with a restart of the app. V16 passes with the conversation that quickstart.md gives it, and its expected records do not change. docs/scheduled-work-states.md states for each of the first three facts of spec.md that are not established what V35 showed."

## Milestone v1.7: Recover a temporary or same-chat run after interruption
Deliverable: The original occurrence survives observation loss, task changes and conversation replacement. An authorized stop or a verified terminal result ends it exactly once.
Inspect: Run the recovery cases V16, V23–V31 including V26b, and V33–V39 as assigned in the proof table. Compare exact receipts, successor routing, message counts and status through restart and a competing tick.
Acceptance: just test

### Unit U49: T049
Paths: service/src/**, service/tests/**, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
Budget: 3h
Agent: standard
- [ ] T049 id = "T049"
    order = 52
    prerequisites = ["T048", "dzackgarza/chat-on-steroids#11:T010"]
    requirements = ["FR-034", "FR-035", "SC-005"]
    evidence = {"pending": "001-scheduled-work T049 acceptance"}
    goals = []
    description = "[US1] In the Rust service, the third fact of case 4 ends a temporary run: `stream_status` is `COMPLETE` or `IS_STOP_REQUESTED` for the conversation identity from the stream, no tool call of the workstream runs, and the workstream had no activity for the existing two-minute handoff time. Use it only when the evidence of T048 establishes the first three facts of spec.md. If that evidence contradicts a fact or does not establish it, this is a planning defect: do not start the task, and return it to planning. Add V38 of quickstart.md."
    acceptance = "docs/scheduled-work-states.md has the dated evidence of T048 for the three facts, and V38 passes on the service."

### Unit U41: T041
Paths: service/src/**, service/tests/chat_recovery.rs, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, justfile
Budget: 4h
Agent: standard
- [ ] T041 id = "T041"
    order = 53
    prerequisites = ["T039", "T040", "T048", "dzackgarza/chat-on-steroids#11:T011"]
    requirements = ["FR-009", "FR-010", "FR-014", "FR-020", "FR-021", "FR-027", "FR-032", "FR-034", "SC-008"]
    evidence = {"pending": "001-scheduled-work T041 acceptance"}
    goals = []
    description = "[US6] Deep recovery retains the original invocation/run and workstream. An exhausted or irrecoverable accepted execution of either scheduled target is recovered without a second scheduled occurrence. Future same-chat routes follow the verified replacement when the task still exists and still names the replaced conversation (US6-4). The Rust service performs the recovery (#11 T011). A same-chat send that ChatGPT refuses because the conversation is too long recovers in the same run, not in a separate hand-over run. For both targets, the first message of the replacement conversation has the parts of \"Replacement of a conversation\" in data-model.md. The replacement of an accepted same-chat run continues after a change, a disable or a delete of its task (spec.md, \"Edge Cases\"). A temporary run follows case 3 of spec.md: each recorded error code of the accepted turn starts the recovery, an exhausted or unreachable Temporary Chat is replaced by a new Personalized Temporary Chat with the old claim fenced. The report shows a run in recovery with the sentence of contracts/interfaces.md. Add the checks V25 to V28 of quickstart.md, and bring `hand-over` to V26b."
    acceptance = "Verify restart, overlap, the refused send and exact attempt receipts: V25 to V28 and V26b pass."

### Unit U43: T043
Paths: scripts/live-scheduled-work.mjs, service/tests/chat_recovery.rs, justfile
Budget: 4h
Agent: standard
- [ ] T043 id = "T043"
    order = 54
    prerequisites = ["T039", "T041", "T049", "dzackgarza/chat-on-steroids#11:T010"]
    requirements = ["FR-009", "FR-010", "FR-014", "FR-020", "FR-021", "FR-032", "FR-033", "FR-034", "FR-035", "SC-005", "SC-007", "SC-008"]
    evidence = {"pending": "001-scheduled-work T043 acceptance"}
    goals = []
    description = "[US6] Verify ordinary same-chat delivery through local control plane and recovery of a failed accepted one-shot without displacing it at the next tick. An accepted same-chat run keeps its recovery after a change, a disable and a delete of its task (spec.md, \"Edge Cases\"). The historical same-chat and cron-tool evidence is not acceptance of the correction. Add the checks V23, V24, V29 to V31 and V39 of quickstart.md, and bring V7, V9, V10 and V14 in the script to their methods for the service. For a temporary run, the recovery in the same Temporary Chat continues from its exact last message with the message of data-model.md. Repeat on the service each of V33 to V38 whose code T041 changed."
    acceptance = "Verify both cases against occurrence, attempt and conversation records: V16, V23, V24, V29 to V31 and V39 pass, and each of V33 to V38 has valid evidence on the service."

<!-- itree-task-document:v1:end -->
