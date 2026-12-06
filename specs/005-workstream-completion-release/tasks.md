# Tasks: Workstream Completion and Claim Release

**Input**: [plan.md](plan.md), [spec.md](spec.md).

## Implementation

- [x] T001 [US1] [US2] [US3] `completeWorkstreamClaim`, `lastCompletion`, the `claimReleased`
  guards, the `continue` and reservation changes, and the new outcome instruction in
  `src/main/workstreams.ts`; the `done` action in `src/main/mcp/tools.ts`. Checkpoint `7c9bf484`.
  Its commit message records that no type check or test ran.

## Verification

- [x] T002 Independent review of `7c9bf484` against [spec.md](spec.md) and the
  [execution contract](../../docs/workstream-execution-contract.md). A fresh read-only
  reviewer returned CHANGES_REQUIRED with three additional findings, repaired as T008–T010.
- [x] T003 Type check (`bun run typecheck`): passes on the merge of the scheduled line.
- [x] T004 [US1] [US2] [US3] Regression check in `scripts/test-workstream-assignment.ts` with real
  durable state: each `done` result of FR-002; the writes of FR-003; turn end ignored after
  release (FR-005); `continue` and reservation after release (FR-006, FR-007). Also checks
  argument failures, idempotent state, statement fallback, recorder/session preservation,
  bounded and standing reuse, and concurrent admission. The complete FR-007 reservation
  obligations are owned by T011 rather than claimed by this pass. `just test-script
  scripts/test-workstream-assignment.ts` passes in 1.22s; the neighboring lifecycle file
  passes in 0.41s.
- [ ] T005 [US1] Live check after ChatGPT refreshes the connector schema: a disposable
  auto-advancing workstream, a short bounded assignment, the model calls `done`; verify SC-001
  and SC-003 from the workstream status and the conversation record.

## Known gaps

- [x] T006 [US2] Bring the `done` refusal texts in `src/main/mcp/tools.ts` to constitution
  principle V ([spec.md](spec.md) gap 4). Red `c2fc7468`; repair `b02c8e1c`.
- [x] T007 [US1] Exclude released rows from the `/workstreams/routes` recovery candidate list
  ([spec.md](spec.md) gap 5). Real-bridge red `efac1dff`; repair `8974f5ed`.
  `recoverWorkstreamNow` and `replaceWorkstream` already refuse a released claim.
- [x] T008 [US2] Refuse any supplied `path`, including the empty string (T002 additional
  finding). Red `a18e7985`; repair `b3b20dba`.
- [x] T009 [US1] Restore every FR-008 clause to the model-visible outcome instruction (T002
  additional finding). Red `0ad9d87d`; repair `19373c65`.
- [x] T010 [US1] [US2] Count admitted ordinary calls atomically through dispatch settlement so
  `done` cannot release while one is outstanding (T002 additional finding). Concurrent real-MCP
  red `98dcc922`; repair `c0ebbfda`.
- [x] T011 [US3] Make controller reservation obey the complete FR-007 contract identified by the
  independent specification review: no lease wait, fresh claim and episode, the FR-006 objective
  rules for bounded/unspecified and standing assignments, preserved `lastCompletion`, and the
  released token retired. Real durable red `a9765e05`; repair `dbd14fde`; regression passes in
  0.82s.

## Dependencies

T002 and T003 precede T004. T006 and T007 follow the review of T002 and are repaired. T011's
real-state red regression and repair are required before convergence and delivery. T005 follows
T011 and needs an installed repaired build and a refreshed tool schema. The open owner decisions
in the spec are separate later work.
