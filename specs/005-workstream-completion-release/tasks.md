# Tasks: Workstream Completion and Claim Release · Live schema verification #10 [dzackgarza/chat-on-steroids#10](https://github.com/dzackgarza/chat-on-steroids/issues/10)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `005-workstream-completion-release`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Release a completed workstream and accept the next assignment
Deliverable: The current claimant can finish an assignment once. Subsequent calls respect the release and a new assignment gets its own claim.
Inspect: Run the durable transition cases. On a refreshed ChatGPT connector, have a disposable worker call done. Compare the status and conversation under SC-001 and SC-003 and try the stale claim.
Acceptance: just test

### Unit U01: T001
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/41bd046b2a7ee08965d9c3f3064d0ed7bf9622d3"}]}
    goals = []
    description = "[US1] [US2] [US3] `completeWorkstreamClaim`, `lastCompletion`, the `claimReleased` guards, the `continue` and reservation changes, and the new outcome instruction in `src/main/workstreams.ts`; the `done` action in `src/main/mcp/tools.ts`. Checkpoint `7c9bf484`. Its commit message records that no type check or test ran."
    acceptance = "Check the claim and release contract for all three stories through the verification units."

### Unit U02: T002
Paths: specs/005-workstream-completion-release/**
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "Independent review of `7c9bf484` against [spec.md](spec.md) and the [execution contract](../../docs/workstream-execution-contract.md). A fresh read-only reviewer returned CHANGES_REQUIRED with three additional findings, repaired as T008–T010."
    acceptance = "Record independent findings against the specification and execution contract."

### Unit U03: T003
Paths: package.json, tsconfig.json
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c7ac7844e87219ab838dc392b669aefc5e9fcca3", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c7ac7844e87219ab838dc392b669aefc5e9fcca3"}]}
    goals = []
    description = "Type check (`bun run typecheck`): passes on the merge of the scheduled line."
    acceptance = "Run bun run typecheck."

### Unit U04: T004
Paths: scripts/test-workstream-assignment.ts
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T002", "T003"]
    requirements = ["FR-002", "FR-003", "FR-005", "FR-006", "FR-007"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US1] [US2] [US3] Regression check in `scripts/test-workstream-assignment.ts` with real durable state: each `done` result of FR-002; the writes of FR-003; turn end ignored after release (FR-005); `continue` and reservation after release (FR-006, FR-007). Also checks argument failures, idempotent state, statement fallback, recorder/session preservation, bounded and standing reuse, and concurrent admission. The complete FR-007 reservation obligations are owned by T011 rather than claimed by this pass. `just test-script scripts/test-workstream-assignment.ts` passes in 1.22s; the neighboring lifecycle file passes in 0.41s."
    acceptance = "Run just test-script scripts/test-workstream-assignment.ts for the listed durable-state cases."

### Unit U06: T006
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T006 id = "T006"
    order = 4
    prerequisites = ["T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US2] Bring the `done` refusal texts in `src/main/mcp/tools.ts` to constitution principle V ([spec.md](spec.md) gap 4). Red `c2fc7468`; repair `b02c8e1c`."
    acceptance = "Verify the repaired refusal text under principle V."

### Unit U07: T007
Paths: src/main/bridge.ts, src/main/workstreams.ts, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 5
    prerequisites = ["T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US1] Exclude released rows from the `/workstreams/routes` recovery candidate list ([spec.md](spec.md) gap 5). Real-bridge red `efac1dff`; repair `8974f5ed`. `recoverWorkstreamNow` and `replaceWorkstream` already refuse a released claim."
    acceptance = "Verify released claims are absent from recovery routes through the real bridge."

### Unit U08: T008
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T008 id = "T008"
    order = 6
    prerequisites = ["T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US2] Refuse any supplied `path`, including the empty string (T002 additional finding). Red `a18e7985`; repair `b3b20dba`."
    acceptance = "Check that a supplied empty path is refused."

### Unit U09: T009
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T009 id = "T009"
    order = 7
    prerequisites = ["T002"]
    requirements = ["FR-008"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US1] Restore every FR-008 clause to the model-visible outcome instruction (T002 additional finding). Red `0ad9d87d`; repair `19373c65`."
    acceptance = "Compare the model-visible instruction with every FR-008 clause."

### Unit U10: T010
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T010 id = "T010"
    order = 8
    prerequisites = ["T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5f1a0c319b0cbafc88243a7847c527f90ce94ca2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5f1a0c319b0cbafc88243a7847c527f90ce94ca2"}]}
    goals = []
    description = "[US1] [US2] Count admitted ordinary calls atomically through dispatch settlement so `done` cannot release while one is outstanding (T002 additional finding). Concurrent real-MCP red `98dcc922`; repair `c0ebbfda`."
    acceptance = "Exercise concurrent dispatch and release through real MCP."

### Unit U11: T011
Paths: src/main/workstreams.ts, src/main/mcp/**, scripts/test-workstream-*.ts
Budget: 1h
Agent: standard
- [x] T011 id = "T011"
    order = 9
    prerequisites = ["T001", "T004"]
    requirements = ["FR-007", "FR-006"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "409f0c99108902ab87ccf0580f0b0213baa19321", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/409f0c99108902ab87ccf0580f0b0213baa19321"}]}
    goals = []
    description = "[US3] Make controller reservation obey the complete FR-007 contract identified by the independent specification review: no lease wait, fresh claim and episode, the FR-006 objective rules for bounded/unspecified and standing assignments, preserved `lastCompletion`, and the released token retired. Real durable red `a9765e05`; repair `dbd14fde`; regression passes in 0.82s."
    acceptance = "Run the durable-state reservation regression for every FR-007 clause."

### Unit U05: T005
Paths: scripts/live-chatgpt-workstream.mjs, specs/005-workstream-completion-release/**, justfile
Budget: 3h
Agent: standard
- [ ] T005 id = "T005"
    order = 10
    prerequisites = ["T004", "T006", "T007", "T008", "T009", "T010", "T011"]
    requirements = ["SC-001", "SC-003"]
    evidence = {"pending": "005-workstream-completion-release T005 acceptance"}
    goals = []
    description = "[US1] Live check after ChatGPT refreshes the connector schema: a disposable auto-advancing workstream, a short bounded assignment, the model calls `done`; verify SC-001 and SC-003 from the workstream status and the conversation record."
    acceptance = "Verify SC-001 and SC-003 from workstream status and the real conversation after schema refresh."

<!-- itree-task-document:v1:end -->
