# Tasks: Native Primary Workspace

**Input**: [plan.md](plan.md), [spec.md](spec.md), [contracts/workstreams.md](contracts/workstreams.md).

**State on `main` (2026-12-02)**: T001–T007 and T009–T010 are implemented in commits
`879fe8dc` through `72ca655c`. The local owner checks named below passed. Live installed acceptance
(T008) is open. Constitution principle IV requires it before this feature is delivered.

## Setup and foundation

- [x] T001 Initialize the missing native `.specify/` workflow and preserve the existing source baseline and unrelated dirty work.
- [x] T002 Establish the consumer regression in `../control-plane/tests/e2e/primary-connector.test.ts`; observed red and committed as `b510291` before repair.

## User Story 1: Start the shared primary

- [x] T003 [US1] Extend `src/main/workstreams.ts` reservation with approved virtual workspace and nullable `{requestId, commandId, replacesConversationId}` provisioning reference, preserving it across claims and rejecting duplicate logical IDs, workspace owners or conversation owners. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-reservation.ts`.
- [x] T004 [US1] Validate the existing approved directory before queuing `/workstreams/start` in `src/main/bridge.ts`; bind optional exact legacy conversation, designate the existing orchestrator role, and disable primary auto-advance without granting roots or preclaiming. `f70b5d50`; `scripts/test-native-primary-workspace.ts`.
- [x] T005 [US1] Observe the existing complete rules coverage in `src/main/rules-gate.ts` (`workstreamRulesRead`); expose `machineId`, canonical workspace, actual conversation/session and `orientationComplete` through `GET /workstreams` in `src/main/bridge.ts` without adding admission machinery. `f70b5d50`.

## User Story 2: Reopen the exact primary

- [x] T006 [US2] Add exact validated `/workstreams/open` presentation in `src/main/bridge.ts` using the existing browser opener without sends, unpause or claim mutation; correlate explicit stopped-primary forget through the existing CAS replacement lifecycle (`/workstreams/replace`) while preserving workspace/session history. Red `879fe8dc`; repair `f70b5d50`; `scripts/test-native-primary-open.ts`.
- [x] T007 [US2] Document the native owner contract and explicit legacy association in `README.md`. `f70b5d50`.

## Recorder identity and packaged runtime

- [x] T009 [US1] Keep the confirmed native conversation ID on recorded message and turn events through replacement, recovered and lost observers, unchanged-message refresh and disk reload (FR-003, SC-001). Red `838ca34d`; repair `b3c9d386`; type-check correction `7fc04a8c`; `scripts/test-recorder-conversation.ts`.
- [x] T010 Run the packaged Electron runtime on Linux without the native Sharp GLib conflict: package the official Sharp WebAssembly backend at 0.35.3 and make the packaged smoke decode PNG, JPEG, GIF and WebP, reject malformed and over-limit input, spawn a PTY and run the Bash parser ([research.md](research.md)). Red `50f40592`; repair `72ca655c`; `scripts/smoke-packaged-runtime.mjs` with `COS_PACKAGED_ROOT`.

## Integrated acceptance

- [ ] T008 Installed live acceptance. Still required:
  - Build the package from the delivered commit through the existing recipes, run `scripts/smoke-packaged-runtime.mjs` against that package, and install it. The `72ca655c` message records only source syntax and lock consistency for the repaired package.
  - Run the Control Plane consumer regression `just test-file tests/e2e/primary-connector.test.ts` against the installed connector, and the installed live path of `../control-plane/specs/015-switch-primary-orchestrator/quickstart.md`.
  - Complete [quickstart.md](quickstart.md) on live ChatGPT: exact canonical directory, disabled auto-advance, normal current claimant, complete rules coverage, conversation and actual recorder session (SC-001); lost reply and reconnect with one workstream and one prompt (SC-002); unapproved and conflicting directories, wrong conversation, interrupted reply and restart with roots and ownership unchanged (SC-003); exact reopen with zero extra prompts or workstreams (SC-004).

## Dependencies and execution

T001–T002 precede T003–T005; T006 reuses their native facts and T007 documents the resulting
contract. T009 supplies the recorder identity that SC-001 reads; T010 makes the installed package
able to run. T008 requires both stories, T009, T010 and the Control Plane consumer. Source
authoring is serial within the shared owner files; independent consumer source work may proceed
in parallel. The complete feature is one delivery; no partial-story completion relaxes its
acceptance.
