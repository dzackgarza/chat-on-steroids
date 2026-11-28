# Tasks: Private browser chat

## Phase 1: Foundation

- [x] T001 Implement projections in src/main/scheduled/reader.ts (FR-001/002/004, data model).
- [x] T002 Implement owner-only socket, fixed HTTP routes and existing bridge receipt adapter in src/main/browser-chat/server.ts (FR-003/005/006, contract).

## Phase 2: US1 — Read

- [x] T003 [US1] Implement sidebar with pagination, archive/project navigation, ID/URL open, current-branch rendering and identity-safe selection in extension/browser-chat/ (FR-001/002).
- [x] T004 [US1] Implement bounded visible-chat refresh, server read errors and retry guidance in extension/browser-chat/ (FR-004).

## Phase 3: US2 and US3 — Send

- [x] T005 [US2] Wire explicit send, target-specific receipt, no automatic resubmission, and real history updates in extension/browser-chat/ (FR-003/004).
- [x] T006 [US3] Wire new chat and select actual returned ID, refresh sidebar in extension/browser-chat/ (FR-003).

## Phase 4: Acceptance

- [ ] T007 Live entry-point checks of list/read/new/follow-up and cross-origin/route negatives in scripts/live-browser-chat.mts (SC-001/002/003/004).
- [ ] T008 Run compiler/privacy gates and live checks, deploy privately on rack, document exact entry point and observed states (FR-006).

## Phase 5: Convergence

- [ ] T009 [US1] Finish the real-browser transcript and selection/reload acceptance checks after the upstream history budget permits a successful body read (FR-002/004, SC-001). Preserve the observed Retry-After behavior.
- [ ] T010 [US2] [US3] Resolve the already-queued disposable live send through the app's existing receipt protocol and verify its stored reply, then exercise a second message and reply in that real conversation (FR-003/004, SC-002). Do not duplicate an uncertain send or interfere with other work.
