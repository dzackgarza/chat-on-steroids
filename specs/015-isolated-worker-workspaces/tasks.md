# Isolated worker workspaces delivery

Apply [the specification](spec.md), [implementation plan](plan.md), [data model](data-model.md), [isolation contract](contracts/isolation.md) and [verification guide](quickstart.md). Use the native test-commit and test-push boundaries on Linux with real `bwrap`. Preserve valid evidence before advancing. Each unit's focused selectors run through `just test-script scripts/test-isolated-workspaces.ts "<case>"` with the 60-second bound. External ordering prerequisite: the pre-existing dirty `justfile` and `src/main/scheduled/engine.ts` from `request.md` belong to other active runs and must land or integrate before this run binds or stages whole files for T001/T003/T004; do not reset or overwrite them.

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: src/shared/types.ts, src/main/config.ts, src/main/isolation.ts, scripts/test-isolated-workspaces.ts, justfile

- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-003", "FR-004", "FR-005", "FR-006", "FR-007", "FR-008", "SC-002", "SC-003"]
    evidence = {"pending": "Feature 015 T001 isolation core focused checks"}
    goals = []
    description = "[Foundational] Deliver the isolation core in src/main/isolation.ts with IsolationSpec validation against getConfig().roots and sandbox.ts::realRoot/resolvePath, directory-only copy/roBinds sources, invalid_isolation_spec invalid_isolation_source invalid_isolation_dest and mutually_exclusive_workspace_isolation validation, safe directory copy with case-sensitive full-path plus slashless-basename exclude matching and directory pruning via globToRegExp, internal-symlink dereferencing with symlink_escape handling, bwrap argv/probe helpers, IsolatedWorkspaceRecord lifecycle helpers, durable IsolationTransition evidence helper (time/source/raw facts/stageMs), requirePreProvisionedWorkstreams config default false, focused test scaffolding in scripts/test-isolated-workspaces.ts, and test-commit recipe wiring in justfile."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"core validation\"` and `just test-script scripts/test-isolated-workspaces.ts \"materialization and exclusions\"` within the 60-second bound using real temp directories and real bwrap argv/probe. Verify unknown/malformed fields (invalid_isolation_spec), non-directory/out-of-root/missing sources (invalid_isolation_source), invalid/overlapping dests (invalid_isolation_dest), mutual-exclusion helper, nested/full-path/slashless-basename/case-sensitive/directory-prune exclusions, internal symlink copy and symlink_escape partial deletion, lifecycle record helpers, durable transition evidence fields including stage duration, and config default false; no HTTP route or MCP dispatch assertion at this unit; wire the focused recipe into `just test-commit` for the changed paths."

### Unit 2: T002
Paths: src/main/workstreams.ts, src/main/sandbox.ts, src/main/mcp/kernel.ts, src/main/mcp/tools-core.ts, src/main/mcp/tools.ts, src/main/mcp/session-tool.ts, src/main/codex/unified-exec.ts, src/main/agents.ts, scripts/test-isolated-workspaces.ts, scripts/test-rules-gate-symlink.ts, scripts/test-rules-gate-steward.ts

- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-001", "FR-007", "FR-009", "FR-010", "FR-011", "SC-001", "SC-002"]
    evidence = {"pending": "Feature 015 T002 workstream isolation and tool enforcement checks"}
    goals = []
    description = "[Foundational] Add isolated workstream row fields/accessor and `/workspace` virtual base in src/main/workstreams.ts with internal fixture API; implement the isolation-aware /workspace plus roBinds resolution view in sandbox.ts/kernel.ts including the rules-gate resolveReal callback with no global-root fallback; enforce read-only and roBinds refusal for read/view_image/find/apply_patch and apply_patch interception in tools-core.ts; wrap isolated exec_command/write_stdin and nested code-mode exec in real bwrap via unified-exec.ts; always refuse isolated session with isolated_session_denied and agents with isolated_spawn_denied; keep model agents schema free of host isolation paths."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"bwrap confinement\"`, `just test-script scripts/test-isolated-workspaces.ts \"host file tools\"` and `just test-script scripts/test-isolated-workspaces.ts \"session and spawn denial\"` within the 60-second bound using an internally created isolated workstream and real bwrap/process/files/MCP endpoint; verify /workspace-only paths, excluded/host paths ENOENT, readOnly/roBinds apply_patch isolated_read_only and exec EROFS, write_stdin continuation, nested code-mode exec inheritance for read/write/exec/session/agents, relative paths and workspace AGENTS.md read through the isolation view with no global-root fallback, and always-typed session/agents refusals. Also run mandatory gate-change checks `just test-script scripts/test-rules-gate-symlink.ts` and `just test-script scripts/test-rules-gate-steward.ts`, and shared-owner regressions `just test-script scripts/test-sandbox-approved-alias.ts`, `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-workstream-recorder-restore.ts`; `just test-workspace` is triggered by kernel/tools-core changes and `just test-one-shot-admission` by agents.ts changes."

### Unit 3: T003
Paths: src/main/workstreams.ts, src/main/mcp/tools.ts, src/main/bridge.ts, src/main/scheduled/runs.ts, src/main/scheduled/engine.ts, src/main/driven/messages.ts, src/main/session/recorder.ts, src/main/logger.ts, scripts/test-isolated-workspaces.ts, scripts/test-workstream-assignment.ts, README.md, docs/tool-surface.md, docs/workstream-execution-contract.md, AGENTS.md

- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T002"]
    requirements = ["FR-011", "FR-012", "SC-001", "SC-005"]
    evidence = {"pending": "Feature 015 T003 strict admission and launch setup checks"}
    goals = []
    description = "[US1/US2/US3] Implement strict pre-provisioned admission in workstreams.ts and the workstream tool: durable high-entropy claimToken in format ct_ plus base64url(32 random bytes) (46 chars) provisioned/retained for app-provisioned workstreams, `workstream(action=start)` refused with workstream_start_disabled when requirePreProvisionedWorkstreams is true, `workstream(action=continue)` requires matching claim_token (invalid_claim_token otherwise), all app-provisioned launch setup instructions include claim_token (workstreams start, recurring run, makeRun one-shot, deep replacement, driven task, broker worker bootstrap), read APIs omit claimToken, session recorder redacts it and logger.ts Activity log masks the claim-token format/known tokens; update docs/nullable schema expectations."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"strict admission and launch setup\"` and `just test-script scripts/test-workstream-assignment.ts` after updating it for the claim_token input; verify start refusal, continue token validation, every launch path instruction, fixed ct_+base64url(32-byte) token format, read API omission, session recorder redaction and Activity log redaction. Run existing regressions `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-workstream-recorder-restore.ts`, `just test-script scripts/test-scheduled-run-retention.ts`, `just test-script scripts/test-recorder-background.ts`, and `just test-one-shot-admission` (triggered by config/agents/engine/tasks changes). Refresh the ChatGPT connector and verify a new chat's `workstream(action=\"continue\")` call carries claim_token with `connectorSchema` current before relying on strict admission (AGENTS.md §6); confirm README/tool-surface/execution-contract/AGENTS updates match."

### Unit 4: T004
Paths: src/main/bridge.ts, src/main/scheduled/tasks.ts, src/main/scheduled/routes.ts, src/main/scheduled/runs.ts, src/main/scheduled/states.ts, src/main/scheduled/engine.ts, src/main/workstreams.ts, src/main/index.ts, src/main/headless.ts, src/main/isolation.ts, scripts/test-isolated-workspaces.ts, justfile

- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T003"]
    requirements = ["FR-001", "FR-002", "FR-005", "FR-006", "FR-008", "FR-013", "FR-014", "SC-003", "SC-004", "SC-005"]
    evidence = {"pending": "Feature 015 T004 control-plane isolation lifecycle checks"}
    goals = []
    description = "[US1/US2/US3] Wire isolation into control-plane routes and scheduled/run lifecycle: accept and validate isolation on POST /workstreams/start and POST /recurring-tasks/set (set creates no directory; mutual exclusion with workspace; invalid_isolation_spec/source/dest), fail-closed bwrap probe and fresh per-run/per-workstream materialization before chat open, GET /workstreams and GET /recurring-tasks/run isolation state/enforcement/host path without claimToken and isolated GET /workstreams workspace status from the isolation record, POST /workstreams/cleanup-isolation, terminal on_finish/retain cleanup after in-flight calls settle, same-chat recovery/deep-replacement preservation and workstream/run deletion cleanup in workstreams.ts, single authoritative workstream isolation record with derived scheduled-run projection updated in defined order, durable transition evidence (runs.ts::noteIsolationTransition with EvidenceSource including isolation in scheduled/states.ts for runs; workstreams-evidence.jsonl for other launches), and startup orphan reaping after restoreWorkstreams and restoreRuns."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"route materialization and launch\"`, `just test-script scripts/test-isolated-workspaces.ts \"lifecycle and cleanup\"` and `just test-script scripts/test-isolated-workspaces.ts \"control-plane coexistence\"`; all focused cases 1–9 are complete with earlier units. Verify route validation/no materialization at set, isolation_unavailable fail-closed with no chat/dir, fresh per-invocation directories, status exposure/omission and workstream/run agreement, cleanup-isolation route, on_finish/retain and deletion cleanup, recovery preservation, transition evidence with time/source/cause/raw facts/stageMs in run and workstream evidence JSONL, and startup reaping after both restores with retained scheduled-run workspaces surviving restart. Run `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-scheduled-run-retention.ts` and `just test-one-shot-admission`; when headless.ts/index.ts change, run `just test-workspace` and update the justfile test-commit trigger; `bun run verify` and `just test-ci` pass at the milestone."

### Unit 5: T005, T006, T007, T008
Paths: specs/015-isolated-worker-workspaces/spec.md, specs/015-isolated-worker-workspaces/plan.md, specs/015-isolated-worker-workspaces/research.md, specs/015-isolated-worker-workspaces/data-model.md, specs/015-isolated-worker-workspaces/contracts/isolation.md, specs/015-isolated-worker-workspaces/quickstart.md, specs/015-isolated-worker-workspaces/checklists/requirements.md, docs/design-notes/src/main/logger.ts.md, src/main/isolation.ts, src/main/bridge.ts, src/main/workstreams.ts, src/main/scheduled/engine.ts, scripts/test-isolated-workspaces.ts, scripts/test-workstream-assignment.ts, scripts/test-rules-gate-steward.ts, scripts/test-sandbox-approved-alias.ts, scripts/test-rules-gate-symlink.ts, src/main/mcp/kernel.ts

- [ ] T005 id = "T005"
    order = 4
    prerequisites = ["T004"]
    requirements = ["FR-001", "FR-002", "FR-003", "FR-004", "FR-005", "FR-006", "FR-007", "FR-008", "FR-009", "FR-010", "FR-011", "FR-012", "FR-013", "FR-014", "SC-001", "SC-002", "SC-003", "SC-004", "SC-005"]
    evidence = {"pending": "Feature 015 T005 design/specification review remediation and REUSE001 evidence"}
    goals = []
    description = "[Review remediation] Resolve independent product-design review `design-review-4.md` (H1-H3, D1-D3) and specification review `spec-review-3.md` (F1-F2, D1-D2), plus contribution review F1 and debt F11: create updated product-design.md in the current run directory reflecting always-denied session/agents, all app-provisioned launch paths carrying claimToken, an answer-key-safe walkthrough and mixed artifact exclusion fixture, live ChatGPT connector refresh/new-chat claim_token acceptance, toolchain roBinds/PATH guidance, cleaned-workstream re-claim behavior, and removal of stale design-source scope wording; update spec/plan/research/data-model/contracts/quickstart/checklists consistently including cleanup-isolation typed codes; record actual REUSE001 searches, results and reuse justifications in work.md for every new production file/definition; add docs/design-notes/src/main/logger.ts.md preserving removed logger rationale and claim-token redaction notes."
    acceptance = "Fresh independent product-design and specification reviews read the updated private run artifact and candidate artifact at the current working tree and return accepted/aligned verdicts; work.md contains actual REUSE001 searches/results/reuse justification covering every new production file/definition; spec/checklists no longer claim design-source scope; quickstart/spec acceptance names the live ChatGPT connector refresh and new-chat claim_token check; contracts/spec list cleanup-isolation typed errors; docs/design-notes/src/main/logger.ts.md exists; no runtime behavior change in this unit."

- [ ] T006 id = "T006"
    order = 5
    prerequisites = ["T004"]
    requirements = ["FR-014", "SC-004"]
    evidence = {"pending": "Feature 015 T006 runtime error-handling and ownership reaping corrections"}
    goals = []
    description = "[Contribution review F5/F6] Remove banned silent error discards, empty catch blocks, `.catch(() => {})` and fallback evidence/ownership branches from isolation runtime and lifecycle code; propagate or convert failures to structured isolation/route errors, fail loudly when required evidence or run-ownership inspection cannot complete, and preserve accepted isolation behavior."
    acceptance = "`node_modules/.bin/tsc --noEmit` passes with retained output; focused `just test-script scripts/test-isolated-workspaces.ts` (after T007 test corrections where shared) passes; no empty/silent catch or fallback evidence/ownership branch remains in the changed runtime scope; cleanup and evidence failures surface as structured/loud failures."

- [ ] T007 id = "T007"
    order = 6
    prerequisites = ["T004"]
    requirements = ["SC-001", "SC-002", "SC-003", "SC-004", "SC-005"]
    evidence = {"pending": "Feature 015 T007 independent test-author proof corrections"}
    goals = []
    description = "[Contribution review F6-F9, design H1] Independent test author revises `scripts/test-isolated-workspaces.ts` and `scripts/test-workstream-assignment.ts`: replace the always-true assertion with concrete launch/queue proof, require numeric session_id and unconditional write_stdin continuation, assert structured error codes/public contract result fields instead of copied human prose, remove test/runtime try-catch swallowing, add boundary-level route/engine lifecycle, scheduled-run retain/delete/restart-reaping proofs, and a mixed answer-key fixture containing additional answer-key file types whose absence is asserted."
    acceptance = "Focused `just test-script scripts/test-isolated-workspaces.ts` and `just test-script scripts/test-workstream-assignment.ts` pass within 60-second bounds with retained logs; test suite contains no tautological assertion, no conditional skip of required continuation proof, no copied diagnostic prose assertions, no banned test try/catch, and drives lifecycle/restart through real route/engine/recovery boundaries; mixed answer-key fixture asserts exclusion of audit-*.json/log/review/state artifacts."

- [ ] T008 id = "T008"
    order = 7
    prerequisites = ["T004"]
    requirements = ["SC-001", "SC-002", "SC-003", "SC-004", "SC-005"]
    evidence = {"pending": "Feature 015 T008 rules-gate and milestone/live verification evidence"}
    goals = []
    description = "[Contribution review F2-F4, design H3] Diagnose and correct mandatory rules-gate regression failures (`scripts/test-rules-gate-symlink.ts`, `scripts/test-rules-gate-steward.ts`, `scripts/test-sandbox-approved-alias.ts`) at their owner; run and retain passing logs for those scripts; run required `bun run verify` and `just test-ci` at the milestone and retain output; arrange ChatGPT app connector refresh and verify a new chat's `workstream(action=\"continue\", claim_token=...)` call with `connectorSchema` current, retaining live evidence; if the external ChatGPT service genuinely prevents the live observation, record the exact blocker through speckit-flow block."
    acceptance = "Rules-gate symlink/steward and sandbox approved-alias scripts exit 0 with retained logs after final gate changes; `bun run verify` and `just test-ci` passing logs retained; live connector refresh/new-chat claim_token observation and connectorSchema current evidence retained (or an honest external blocker recorded); no weakening or bypassing of checks."

<!-- itree-task-document:v1:end -->
