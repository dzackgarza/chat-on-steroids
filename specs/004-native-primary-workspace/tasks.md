# Tasks: Native Primary Workspace

**Input**: [plan.md](plan.md), [spec.md](spec.md), [contracts/workstreams.md](contracts/workstreams.md).

**State on `main` (2026-12-02)**: T001–T007 and T009–T010 are implemented in commits
`879fe8dc` through `72ca655c`. The local owner checks named below passed. Live installed acceptance
(T008) is open. Constitution principle IV requires it before this feature is delivered.

The native workflow runs `just test-commit` and `just test-push`. Commit references identify the recorded checkmarks. Retain the separate live acceptance and any later corrections.

## Setup and foundation

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: .specify/**

- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "f70b5d50afc1eaf722711283425b43f25dfd3c03", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/f70b5d50afc1eaf722711283425b43f25dfd3c03"}]}
    goals = []
    description = "Initialize the missing native `.specify/` workflow and preserve the existing source baseline and unrelated dirty work."
    acceptance = "Verify native workflow setup and preservation of unrelated changes."

### Unit 2: T002
Paths: specs/004-native-primary-workspace/**

- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "f70b5d50afc1eaf722711283425b43f25dfd3c03", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/f70b5d50afc1eaf722711283425b43f25dfd3c03"}]}
    goals = []
    description = "Establish the consumer regression in `../control-plane/tests/e2e/primary-connector.test.ts`; observed red and committed as `b510291` before repair."
    acceptance = "Observe the consumer regression failing before repair."

## User Story 1: Start the shared primary

### Unit 3: T003
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts

- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T001", "T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US1] Extend `src/main/workstreams.ts` reservation with approved virtual workspace and nullable `{requestId, commandId, replacesConversationId}` provisioning reference, preserving it across claims and rejecting duplicate logical IDs, workspace owners or conversation owners. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-reservation.ts`."
    acceptance = "Run scripts/test-native-primary-reservation.ts."

### Unit 4: T004
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts

- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T003"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US1] Validate the existing approved directory before queuing `/workstreams/start` in `src/main/bridge.ts`; bind optional exact legacy conversation, designate the existing orchestrator role, and disable primary auto-advance without granting roots or preclaiming. `f70b5d50`; `scripts/test-native-primary-workspace.ts`."
    acceptance = "Run scripts/test-native-primary-workspace.ts."

### Unit 5: T005
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts, src/main/rules-gate.ts

- [x] T005 id = "T005"
    order = 4
    prerequisites = ["T003", "T004"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US1] Observe the existing complete rules coverage in `src/main/rules-gate.ts` (`workstreamRulesRead`); expose `machineId`, canonical workspace, actual conversation/session and `orientationComplete` through `GET /workstreams` in `src/main/bridge.ts` without adding admission machinery. `f70b5d50`."
    acceptance = "Verify the actual status fields and complete rules coverage under SC-001."

## User Story 2: Reopen the exact primary

### Unit 6: T006
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts

- [x] T006 id = "T006"
    order = 5
    prerequisites = ["T004", "T005"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US2] Add exact validated `/workstreams/open` presentation in `src/main/bridge.ts` using the existing browser opener without sends, unpause or claim mutation; correlate explicit stopped-primary forget through the existing CAS replacement lifecycle (`/workstreams/replace`) while preserving workspace/session history. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-open.ts`."
    acceptance = "Run scripts/test-native-primary-open.ts."

### Unit 7: T007
Paths: README.md

- [x] T007 id = "T007"
    order = 6
    prerequisites = ["T005", "T006"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US2] Document the native owner contract and explicit legacy association in `README.md`. `f70b5d50`."
    acceptance = "Check README.md against the implemented contract and legacy association."

## Recorder identity and packaged runtime

### Unit 9: T009
Paths: src/main/session/**, scripts/test-recorder-conversation.ts

- [x] T009 id = "T009"
    order = 7
    prerequisites = ["T003", "T004", "T005"]
    requirements = ["FR-003", "SC-001"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US1] Keep the confirmed native conversation ID on recorded message and turn events through replacement, recovered and lost observers, unchanged-message refresh and disk reload (FR-003, SC-001). Red `838ca34d`; repair `b3c9d386`; type-check correction `7fc04a8c`; `scripts/test-recorder-conversation.ts`."
    acceptance = "Run scripts/test-recorder-conversation.ts for FR-003 and SC-001."

### Unit 10: T010
Paths: package.json, bun.lock, scripts/smoke-packaged-runtime.mjs

- [x] T010 id = "T010"
    order = 8
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "Run the packaged Electron runtime on Linux without the native Sharp GLib conflict: package the official Sharp WebAssembly backend at 0.35.3 and make the packaged smoke decode PNG, JPEG, GIF and WebP, reject malformed and over-limit input, spawn a PTY and run the Bash parser ([research.md](research.md)). Red `50f40592`; repair `72ca655c`; `scripts/smoke-packaged-runtime.mjs` with `COS_PACKAGED_ROOT`."
    acceptance = "Run scripts/smoke-packaged-runtime.mjs on the actual package."

## Integrated acceptance

### Unit 8: T008
Paths: scripts/smoke-packaged-runtime.mjs, scripts/live-chatgpt-workstream.mjs, specs/004-native-primary-workspace/**, justfile

- [ ] T008 id = "T008"
    order = 9
    prerequisites = ["T002", "T005", "T006", "T007", "T009", "T010"]
    requirements = ["SC-001", "SC-002", "SC-003", "SC-004"]
    evidence = {"pending": "004-native-primary-workspace T008 acceptance"}
    goals = []
    description = "Installed live acceptance."
    acceptance = "Still required:\n  - Build the package from the delivered commit through the existing recipes, run `scripts/smoke-packaged-runtime.mjs` against that package, and install it. The `72ca655c` message records only source syntax and lock consistency for the repaired package.\n  - Run the Control Plane consumer regression `just test-file tests/e2e/primary-connector.test.ts` against the installed connector, and the installed live path of `../control-plane/specs/015-switch-primary-orchestrator/quickstart.md`.\n  - Complete [quickstart.md](quickstart.md) on live ChatGPT: exact canonical directory, disabled auto-advance, normal current claimant, complete rules coverage, conversation and actual recorder session (SC-001); lost reply and reconnect with one workstream and one prompt (SC-002); unapproved and conflicting directories, wrong conversation, interrupted reply and restart with roots and ownership unchanged (SC-003); exact reopen with zero extra prompts or workstreams (SC-004)."

The Control Plane consumer is required for installed acceptance. Author changes
to shared files serially. The independent consumer can proceed in parallel.
Delivery requires both stories and the complete installed exercise.

<!-- itree-task-document:v1:end -->
