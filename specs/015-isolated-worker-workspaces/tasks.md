# Isolated worker workspaces delivery
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `015-isolated-worker-workspaces`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Run a worker in a private workspace and recover it after interruption
Deliverable: The owner can give a worker a confined copy of the requested directories, inspect its state and recover or remove it. An unclaimed worker cannot enter the workspace or escape its limits.
Inspect: Start one workstream and two scheduled runs on Linux with bwrap. Compare copies, exclusions, claim checks and read-only bindings. Attempt an escape, restart the owner and inspect retained work, orphan removal and cleanup in quickstart.md.
Acceptance: just test

### Unit U01: T001
Paths: src/shared/types.ts, src/main/config.ts, src/main/isolation.ts, scripts/test-isolated-workspaces.ts, justfile
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-003", "FR-004", "FR-005", "FR-006", "FR-007", "FR-008", "SC-002", "SC-003"]
    evidence = {"pending": "Feature 015 T001 isolation core focused checks"}
    goals = []
    description = "[Foundational] Deliver the isolation core in src/main/isolation.ts with IsolationSpec validation against getConfig().roots and sandbox.ts::realRoot/resolvePath, directory-only copy/roBinds sources, invalid_isolation_spec invalid_isolation_source invalid_isolation_dest and mutually_exclusive_workspace_isolation validation, safe directory copy with case-sensitive full-path plus slashless-basename exclude matching and directory pruning via globToRegExp, internal-symlink dereferencing with symlink_escape handling, bwrap argv/probe helpers, IsolatedWorkspaceRecord lifecycle helpers, durable IsolationTransition evidence helper (time/source/raw facts/stageMs), requirePreProvisionedWorkstreams config default false, focused test scaffolding in scripts/test-isolated-workspaces.ts, and test-commit recipe wiring in justfile."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"core validation\"` and `just test-script scripts/test-isolated-workspaces.ts \"materialization and exclusions\"` within the 60-second bound using real temp directories and real bwrap argv/probe. Verify unknown/malformed fields (invalid_isolation_spec), non-directory/out-of-root/missing sources (invalid_isolation_source), invalid/overlapping dests (invalid_isolation_dest), mutual-exclusion helper, nested/full-path/slashless-basename/case-sensitive/directory-prune exclusions, internal symlink copy and symlink_escape partial deletion, lifecycle record helpers, durable transition evidence fields including stage duration, and config default false; no HTTP route or MCP dispatch assertion at this unit; wire the focused recipe into `just test-commit` for the changed paths."

### Unit U02: T002
Paths: src/main/workstreams.ts, src/main/sandbox.ts, src/main/mcp/kernel.ts, src/main/mcp/tools-core.ts, src/main/mcp/tools.ts, src/main/mcp/session-tool.ts, src/main/codex/unified-exec.ts, src/main/agents.ts, scripts/test-isolated-workspaces.ts, scripts/test-rules-gate-symlink.ts, scripts/test-rules-gate-steward.ts
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-001", "FR-007", "FR-009", "FR-010", "FR-011", "SC-001", "SC-002"]
    evidence = {"pending": "Feature 015 T002 workstream isolation and tool enforcement checks"}
    goals = []
    description = "[Foundational] Add isolated workstream row fields/accessor and `/workspace` virtual base in src/main/workstreams.ts with internal fixture API; implement the isolation-aware /workspace plus roBinds resolution view in sandbox.ts/kernel.ts including the rules-gate resolveReal callback with no global-root fallback; enforce read-only and roBinds refusal for read/view_image/find/apply_patch and apply_patch interception in tools-core.ts; wrap isolated exec_command/write_stdin and nested code-mode exec in real bwrap via unified-exec.ts; always refuse isolated session with isolated_session_denied and agents with isolated_spawn_denied; keep model agents schema free of host isolation paths."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"bwrap confinement\"`, `just test-script scripts/test-isolated-workspaces.ts \"host file tools\"` and `just test-script scripts/test-isolated-workspaces.ts \"session and spawn denial\"` within the 60-second bound using an internally created isolated workstream and real bwrap/process/files/MCP endpoint; verify /workspace-only paths, excluded/host paths ENOENT, readOnly/roBinds apply_patch isolated_read_only and exec EROFS, write_stdin continuation, nested code-mode exec inheritance for read/write/exec/session/agents, relative paths and workspace AGENTS.md read through the isolation view with no global-root fallback, and always-typed session/agents refusals. Also run mandatory gate-change checks `just test-script scripts/test-rules-gate-symlink.ts` and `just test-script scripts/test-rules-gate-steward.ts`, and shared-owner regressions `just test-script scripts/test-sandbox-approved-alias.ts`, `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-workstream-recorder-restore.ts`; `just test-workspace` is triggered by kernel/tools-core changes and `just test-one-shot-admission` by agents.ts changes."

### Unit U03: T003
Paths: src/main/workstreams.ts, src/main/mcp/tools.ts, src/main/bridge.ts, src/main/scheduled/runs.ts, src/main/scheduled/engine.ts, src/main/driven/messages.ts, src/main/session/recorder.ts, src/main/logger.ts, scripts/test-isolated-workspaces.ts, scripts/test-workstream-assignment.ts, README.md, docs/tool-surface.md, docs/workstream-execution-contract.md, AGENTS.md
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T002"]
    requirements = ["FR-011", "FR-012", "SC-001", "SC-005"]
    evidence = {"pending": "Feature 015 T003 strict admission and launch setup checks"}
    goals = []
    description = "[US1/US2/US3] Implement strict pre-provisioned admission in workstreams.ts and the workstream tool: durable high-entropy claimToken in format ct_ plus base64url(32 random bytes) (46 chars) provisioned/retained for app-provisioned workstreams, `workstream(action=start)` refused with workstream_start_disabled when requirePreProvisionedWorkstreams is true, `workstream(action=continue)` requires matching claim_token (invalid_claim_token otherwise), all app-provisioned launch setup instructions include claim_token (workstreams start, recurring run, makeRun one-shot, deep replacement, driven task, broker worker bootstrap), read APIs omit claimToken, session recorder redacts it and logger.ts Activity log masks the claim-token format/known tokens; update docs/nullable schema expectations."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"strict admission and launch setup\"` and `just test-script scripts/test-workstream-assignment.ts` after updating it for the claim_token input; verify start refusal, continue token validation, every launch path instruction, fixed ct_+base64url(32-byte) token format, read API omission, session recorder redaction and Activity log redaction. Run existing regressions `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-workstream-recorder-restore.ts`, `just test-script scripts/test-scheduled-run-retention.ts`, `just test-script scripts/test-recorder-background.ts`, and `just test-one-shot-admission` (triggered by config/agents/engine/tasks changes). Refresh the ChatGPT connector and verify a new chat's `workstream(action=\"continue\")` call carries claim_token with `connectorSchema` current before relying on strict admission (AGENTS.md §6); confirm README/tool-surface/execution-contract/AGENTS updates match."

### Unit U04: T004
Paths: src/main/bridge.ts, src/main/scheduled/tasks.ts, src/main/scheduled/routes.ts, src/main/scheduled/runs.ts, src/main/scheduled/states.ts, src/main/scheduled/engine.ts, src/main/workstreams.ts, src/main/index.ts, src/main/headless.ts, src/main/isolation.ts, scripts/test-isolated-workspaces.ts, justfile
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T003"]
    requirements = ["FR-001", "FR-002", "FR-005", "FR-006", "FR-008", "FR-013", "FR-014", "SC-003", "SC-004", "SC-005"]
    evidence = {"pending": "Feature 015 T004 control-plane isolation lifecycle checks"}
    goals = []
    description = "[US1/US2/US3] Wire isolation into control-plane routes and scheduled/run lifecycle: accept and validate isolation on POST /workstreams/start and POST /recurring-tasks/set (set creates no directory; mutual exclusion with workspace; invalid_isolation_spec/source/dest), fail-closed bwrap probe and fresh per-run/per-workstream materialization before chat open, GET /workstreams and GET /recurring-tasks/run isolation state/enforcement/host path without claimToken and isolated GET /workstreams workspace status from the isolation record, POST /workstreams/cleanup-isolation, terminal on_finish/retain cleanup after in-flight calls settle, same-chat recovery/deep-replacement preservation and workstream/run deletion cleanup in workstreams.ts, single authoritative workstream isolation record with derived scheduled-run projection updated in defined order, durable transition evidence (runs.ts::noteIsolationTransition with EvidenceSource including isolation in scheduled/states.ts for runs; workstreams-evidence.jsonl for other launches), and startup orphan reaping after restoreWorkstreams and restoreRuns."
    acceptance = "Run `just test-script scripts/test-isolated-workspaces.ts \"route materialization and launch\"`, `just test-script scripts/test-isolated-workspaces.ts \"lifecycle and cleanup\"` and `just test-script scripts/test-isolated-workspaces.ts \"control-plane coexistence\"`; all focused cases 1–9 are complete with earlier units. Verify route validation/no materialization at set, isolation_unavailable fail-closed with no chat/dir, fresh per-invocation directories, status exposure/omission and workstream/run agreement, cleanup-isolation route, on_finish/retain and deletion cleanup, recovery preservation, transition evidence with time/source/cause/raw facts/stageMs in run and workstream evidence JSONL, and startup reaping after both restores with retained scheduled-run workspaces surviving restart. Run `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-scheduled-run-retention.ts` and `just test-one-shot-admission`; when headless.ts/index.ts change, run `just test-workspace` and update the justfile test-commit trigger; `bun run verify` and `just test-ci` pass at the milestone."

<!-- itree-task-document:v1:end -->
