<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Native Primary Workspace

- **Feature:** `004-native-primary-workspace`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Native Primary Workspace
- **Deliverable:** Tasks: Native Primary Workspace
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 10h

### U01 (T001) — 1h [standard]
Paths: .specify/**
- [x] T001 Initialize the missing native `.specify/` workflow and preserve the existing source baseline and unrelated dirty work.
  - Acceptance: Verify native workflow setup and preservation of unrelated changes.

### U02 (T002) — 1h [standard]
Paths: specs/004-native-primary-workspace/**
- [x] T002 Establish the consumer regression in `../control-plane/tests/e2e/primary-connector.test.ts`; observed red and committed as `b510291` before repair. *(after: T001)*
  - Acceptance: Observe the consumer regression failing before repair.

### U03 (T003) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts
- [x] T003 [US1] Extend `src/main/workstreams.ts` reservation with approved virtual workspace and nullable `{requestId, commandId, replacesConversationId}` provisioning reference, preserving it across claims and rejecting duplicate logical IDs, workspace owners or conversation owners. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-reservation.ts`. *(after: T001, T002)*
  - Acceptance: Run scripts/test-native-primary-reservation.ts.

### U04 (T004) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts
- [x] T004 [US1] Validate the existing approved directory before queuing `/workstreams/start` in `src/main/bridge.ts`; bind optional exact legacy conversation, designate the existing orchestrator role, and disable primary auto-advance without granting roots or preclaiming. `f70b5d50`; `scripts/test-native-primary-workspace.ts`. *(after: T003)*
  - Acceptance: Run scripts/test-native-primary-workspace.ts.

### U05 (T005) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts, src/main/rules-gate.ts
- [x] T005 [US1] Observe the existing complete rules coverage in `src/main/rules-gate.ts` (`workstreamRulesRead`); expose `machineId`, canonical workspace, actual conversation/session and `orientationComplete` through `GET /workstreams` in `src/main/bridge.ts` without adding admission machinery. `f70b5d50`. *(after: T003, T004)*
  - Acceptance: Verify the actual status fields and complete rules coverage under SC-001.

### U06 (T006) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-native-primary-*.ts
- [x] T006 [US2] Add exact validated `/workstreams/open` presentation in `src/main/bridge.ts` using the existing browser opener without sends, unpause or claim mutation; correlate explicit stopped-primary forget through the existing CAS replacement lifecycle (`/workstreams/replace`) while preserving workspace/session history. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-open.ts`. *(after: T004, T005)*
  - Acceptance: Run scripts/test-native-primary-open.ts.

### U07 (T007) — 1h [standard]
Paths: README.md
- [x] T007 [US2] Document the native owner contract and explicit legacy association in `README.md`. `f70b5d50`. *(after: T005, T006)*
  - Acceptance: Check README.md against the implemented contract and legacy association.

### U09 (T009) — 1h [standard]
Paths: src/main/session/**, scripts/test-recorder-conversation.ts
- [x] T009 [US1] Keep the confirmed native conversation ID on recorded message and turn events through replacement, recovered and lost observers, unchanged-message refresh and disk reload (FR-003, SC-001). Red `838ca34d`; repair `b3c9d386`; type-check correction `7fc04a8c`; `scripts/test-recorder-conversation.ts`. *(after: T003, T004, T005)*
  - Acceptance: Run scripts/test-recorder-conversation.ts for FR-003 and SC-001.

### U10 (T010) — 1h [standard]
Paths: package.json, bun.lock, scripts/smoke-packaged-runtime.mjs
- [x] T010 Run the packaged Electron runtime on Linux without the native Sharp GLib conflict: package the official Sharp WebAssembly backend at 0.35.3 and make the packaged smoke decode PNG, JPEG, GIF and WebP, reject malformed and over-limit input, spawn a PTY and run the Bash parser ([research.md](research.md)). Red `50f40592`; repair `72ca655c`; `scripts/smoke-packaged-runtime.mjs` with `COS_PACKAGED_ROOT`.
  - Acceptance: Run scripts/smoke-packaged-runtime.mjs on the actual package.

### U08 (T008) — 1h [standard]
Paths: scripts/smoke-packaged-runtime.mjs, scripts/live-chatgpt-workstream.mjs, specs/004-native-primary-workspace/**, justfile
- [ ] T008 Installed live acceptance. *(after: T002, T005, T006, T007, T009, T010)*
  - Acceptance: Still required:
  - Build the package from the delivered commit through the existing recipes, run `scripts/smoke-packaged-runtime.mjs` against that package, and install it. The `72ca655c` message records only source syntax and lock consistency for the repaired package.
  - Run the Control Plane consumer regression `just test-file tests/e2e/primary-connector.test.ts` against the installed connector, and the installed live path of `../control-plane/specs/015-switch-primary-orchestrator/quickstart.md`.
  - Complete [quickstart.md](quickstart.md) on live ChatGPT: exact canonical directory, disabled auto-advance, normal current claimant, complete rules coverage, conversation and actual recorder session (SC-001); lost reply and reconnect with one workstream and one prompt (SC-002); unapproved and conflicting directories, wrong conversation, interrupted reply and restart with roots and ownership unchanged (SC-003); exact reopen with zero extra prompts or workstreams (SC-004).
