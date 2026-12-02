# Tasks: Native Primary Workspace

**Input**: [plan.md](plan.md), [spec.md](spec.md), [contracts/workstreams.md](contracts/workstreams.md).

## Setup and foundation

- [x] T001 Initialize the missing native `.specify/` workflow and preserve the existing source baseline and unrelated dirty work.
- [x] T002 Establish the consumer regression in `../control-plane/tests/e2e/primary-connector.test.ts`; observed red and committed as `b510291` before repair.

## User Story 1: Start the shared primary

- [ ] T003 [US1] Extend `src/main/workstreams.ts` reservation with approved virtual workspace and nullable `{requestId, commandId}` provisioning reference, preserving it across claims and rejecting duplicate logical IDs, workspace owners or conversation owners.
- [ ] T004 [US1] Validate the existing approved directory before queuing `/workstreams/start` in `src/main/bridge.ts`; bind optional exact legacy conversation, designate the existing orchestrator role, and disable primary auto-advance without granting roots or preclaiming.
- [ ] T005 [US1] Observe the existing complete rules coverage in `src/main/rules-gate.ts`; expose native host, canonical workspace, actual conversation/session and orientation through `src/main/bridge.ts` without adding admission machinery.

## User Story 2: Reopen the exact primary

- [ ] T006 [US2] Add exact validated `/workstreams/open` presentation in `src/main/bridge.ts` using the existing browser opener without sends, unpause or claim mutation; correlate explicit stopped-primary forget through the existing CAS replacement lifecycle while preserving workspace/session history.
- [ ] T007 [US2] Document the native owner contract and explicit legacy association in `README.md`.

## Integrated acceptance

- [ ] T008 Run `just test-script scripts/test-native-primary-workspace.ts` and the consumer regressions through the parent coordinator; complete installed native validation in `quickstart.md`, including lost reply, negative ownership cases, exact reopen and real recorder provenance.

## Dependencies and execution

T001–T002 precede T003–T005; T006 reuses their native facts and T007 documents the resulting
contract. T008 requires both stories and the Control Plane consumer. Source authoring is serial
within the shared owner files; independent consumer source work may proceed in parallel.
The complete feature is one delivery; no partial-story completion relaxes its acceptance.
