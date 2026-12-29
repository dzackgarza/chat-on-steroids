<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Workstream Completion and Claim Release · Live schema verification #10 (dzackgarza/chat-on-steroids#10)

- **Feature:** `005-workstream-completion-release`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Workstream Completion and Claim Release · Live schema verification #10
- **Deliverable:** Tasks: Workstream Completion and Claim Release · Live schema verification #10
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 11h

### U01 (T001) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T001 [US1] [US2] [US3] `completeWorkstreamClaim`, `lastCompletion`, the `claimReleased` guards, the `continue` and reservation changes, and the new outcome instruction in `src/main/workstreams.ts`; the `done` action in `src/main/mcp/tools.ts`. Checkpoint `7c9bf484`. Its commit message records that no type check or test ran.
  - Acceptance: Check the claim and release contract for all three stories through the verification units.

### U02 (T002) — 1h [standard]
Paths: specs/005-workstream-completion-release/**
- [x] T002 Independent review of `7c9bf484` against [spec.md](spec.md) and the [execution contract](../../docs/workstream-execution-contract.md). A fresh read-only reviewer returned CHANGES_REQUIRED with three additional findings, repaired as T008–T010. *(after: T001)*
  - Acceptance: Record independent findings against the specification and execution contract.

### U03 (T003) — 1h [standard]
Paths: package.json, tsconfig.json
- [x] T003 Type check (`bun run typecheck`): passes on the merge of the scheduled line. *(after: T001)*
  - Acceptance: Run bun run typecheck.

### U04 (T004) — 1h [standard]
Paths: scripts/test-workstream-assignment.ts
- [x] T004 [US1] [US2] [US3] Regression check in `scripts/test-workstream-assignment.ts` with real durable state: each `done` result of FR-002; the writes of FR-003; turn end ignored after release (FR-005); `continue` and reservation after release (FR-006, FR-007). Also checks argument failures, idempotent state, statement fallback, recorder/session preservation, bounded and standing reuse, and concurrent admission. The complete FR-007 reservation obligations are owned by T011 rather than claimed by this pass. `just test-script scripts/test-workstream-assignment.ts` passes in 1.22s; the neighboring lifecycle file passes in 0.41s. *(after: T002, T003)*
  - Acceptance: Run just test-script scripts/test-workstream-assignment.ts for the listed durable-state cases.

### U05 (T005) — 1h [standard]
Paths: scripts/live-chatgpt-workstream.mjs, specs/005-workstream-completion-release/**, justfile
- [ ] T005 [US1] Live check after ChatGPT refreshes the connector schema: a disposable auto-advancing workstream, a short bounded assignment, the model calls `done`; verify SC-001 and SC-003 from the workstream status and the conversation record. *(after: T004, T006, T007, T008, T009, T010, T011)*
  - Acceptance: Verify SC-001 and SC-003 from workstream status and the real conversation after schema refresh.

### U06 (T006) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T006 [US2] Bring the `done` refusal texts in `src/main/mcp/tools.ts` to constitution principle V ([spec.md](spec.md) gap 4). Red `c2fc7468`; repair `b02c8e1c`. *(after: T002)*
  - Acceptance: Verify the repaired refusal text under principle V.

### U07 (T007) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-workstream-*.ts
- [x] T007 [US1] Exclude released rows from the `/workstreams/routes` recovery candidate list ([spec.md](spec.md) gap 5). Real-bridge red `efac1dff`; repair `8974f5ed`. `recoverWorkstreamNow` and `replaceWorkstream` already refuse a released claim. *(after: T002)*
  - Acceptance: Verify released claims are absent from recovery routes through the real bridge.

### U08 (T008) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T008 [US2] Refuse any supplied `path`, including the empty string (T002 additional finding). Red `a18e7985`; repair `b3b20dba`. *(after: T002)*
  - Acceptance: Check that a supplied empty path is refused.

### U09 (T009) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T009 [US1] Restore every FR-008 clause to the model-visible outcome instruction (T002 additional finding). Red `0ad9d87d`; repair `19373c65`. *(after: T002)*
  - Acceptance: Compare the model-visible instruction with every FR-008 clause.

### U10 (T010) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T010 [US1] [US2] Count admitted ordinary calls atomically through dispatch settlement so `done` cannot release while one is outstanding (T002 additional finding). Concurrent real-MCP red `98dcc922`; repair `c0ebbfda`. *(after: T002)*
  - Acceptance: Exercise concurrent dispatch and release through real MCP.

### U11 (T011) — 1h [standard]
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
- [x] T011 [US3] Make controller reservation obey the complete FR-007 contract identified by the independent specification review: no lease wait, fresh claim and episode, the FR-006 objective rules for bounded/unspecified and standing assignments, preserved `lastCompletion`, and the released token retired. Real durable red `a9765e05`; repair `dbd14fde`; regression passes in 0.82s. *(after: T001, T004)*
  - Acceptance: Run the durable-state reservation regression for every FR-007 clause.
