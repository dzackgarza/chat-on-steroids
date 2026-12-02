# Tasks: Workstream Completion and Claim Release

**Input**: [plan.md](plan.md), [spec.md](spec.md).

## Implementation

- [x] T001 [US1] [US2] [US3] `completeWorkstreamClaim`, `lastCompletion`, the `claimReleased`
  guards, the `continue` and reservation changes, and the new outcome instruction in
  `src/main/workstreams.ts`; the `done` action in `src/main/mcp/tools.ts`. Checkpoint `7c9bf484`.
  Its commit message records that no type check or test ran.

## Verification

- [ ] T002 Independent review of `7c9bf484` against [spec.md](spec.md) and the
  [execution contract](../../docs/workstream-execution-contract.md).
- [x] T003 Type check (`bun run typecheck`): passes on the merge of the scheduled line.
- [ ] T004 [US1] [US2] [US3] Regression check in `scripts/test-workstream-assignment.ts` with real
  durable state: each `done` result of FR-002; the writes of FR-003; turn end ignored after
  release (FR-005); `continue` and reservation after release (FR-006, FR-007). Run with
  `just test-script scripts/test-workstream-assignment.ts`.
- [ ] T005 [US1] Live check after ChatGPT refreshes the connector schema: a disposable
  auto-advancing workstream, a short bounded assignment, the model calls `done`; verify SC-001
  and SC-003 from the workstream status and the conversation record.

## Known gaps

- [ ] T006 [US2] Bring the `done` refusal texts in `src/main/mcp/tools.ts` to constitution
  principle V ([spec.md](spec.md) gap 4). Behaviour change; needs its own red check first.
- [ ] T007 [US1] Exclude released rows from the `/workstreams/routes` recovery candidate list,
  or record the owner's decision that they need not ([spec.md](spec.md) gap 5). Reproduce first.
  `recoverWorkstreamNow` and `replaceWorkstream` already refuse a released claim.

## Dependencies

T002 and T003 precede T004. T006 and T007 follow the review of T002 and precede delivery. T005 needs an installed build that contains `7c9bf484` and a
refreshed tool schema. The open owner decisions in the spec are separate later work.
