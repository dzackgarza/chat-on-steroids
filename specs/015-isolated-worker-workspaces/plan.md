# Implementation Plan: Isolated Worker Workspaces

**Branch**: `015-isolated-worker-workspaces` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/015-isolated-worker-workspaces/spec.md`

## Summary

Add an opt-in isolated workspace mode to Chat On Steroids. A control-plane caller supplies an `isolation` specification on `POST /workstreams/start` or `POST /recurring-tasks/set`; the daemon copies selected approved subtrees into a fresh per-invocation directory, mounts them with read-only `roBinds` inside Linux `bwrap`, and confines `exec_command`/`write_stdin` and host file tools to virtual `/workspace`. Isolated `session` and `agents` calls are always refused, and there are no opt-in lookup/spawn fields or spawn-inheritance paths. Server-side strict admission (`requirePreProvisionedWorkstreams` + per-workstream `claimToken` on every app-provisioned launch path) closes `workstream(action="start")` and requires the token on `continue`. Isolation state, cleanup/retention (including named cleanup-isolation results and cleaned-workstream re-claim refusal), recovery preservation and orphan reaping follow explicit named states.

## Technical Context

**Language/Version**: TypeScript (Node 22+/Electron main process and headless daemon; `tsx` for focused scripts). Rust `service/` and `continuation/` are unchanged by this feature.

**Primary Dependencies**: existing `zod`, `node-pty`, `croner`, existing MCP server and bridge; external `bwrap` binary on Linux (`PATH`), fail-closed elsewhere. Reuse existing `globToRegExp` from `src/main/search.ts` and existing sandbox containment in `src/main/sandbox.ts`.

**Storage**: existing durable JSON state under `<userData>/state` (`durable.ts`): workstreams, scheduled tasks/runs; materialized workspaces under `<userData>/state/isolated-workspaces/<id>/workspace` on local disk.

**Testing**: focused Node test script via `just test-script scripts/test-isolated-workspaces.ts "<case>"` (60-second bound, real `bwrap`, real temp directories, real local MCP endpoint and control-plane route functions); `bun run verify` and `just test-ci` at the delivery milestone. Local isolation behavior uses the real filesystem/process as its independent oracle; upstream ChatGPT sends are not required for those local isolation checks. Because this feature adds the model-visible `claim_token` argument to the `workstream` tool schema, live ChatGPT connector acceptance per `AGENTS.md` §6 (refresh the ChatGPT custom app connector, verify a new chat's `workstream(action="continue", claim_token=...)` call with `connectorSchema` current) is required in addition to supplementary local `bwrap`/MCP checks.

**Target Platform**: Linux for isolated launches; non-Linux fails closed with `isolation_unavailable`. Ordinary non-isolated behavior remains portable across existing platforms.

**Project Type**: desktop app / headless daemon with local MCP server and local control-plane bridge.

**Performance Goals**: Not stated by the request.

**Constraints**: Structural answer-key exclusion by design; host paths never model-facing; control-plane-only host-path provisioning; no implicit approved-root additions; fail closed on missing/unusable bwrap or unsupported admission; preserve in-flight calls and recovery state.

**Scale/Scope**: Four ordered work units; touched TypeScript modules under `src/main/`, docs under `README.md`, `docs/tool-surface.md`, `AGENTS.md`, and one focused test script.

## Constitution Check

*GATE: Passed before Phase 0; re-checked after Phase 1 design.*

- **§I Instrument, not policy engine**: isolation is an explicit owner/caller capability; ordinary interactive workstreams remain unchanged; no issue-shaped requirement; app does not judge work quality. Admission is a server-side capability limit set by the owner's profile, not a model policy.
- **§II Evidence rank**: lifecycle transitions record typed states and timestamps; typed error codes name the failure; provider/external state is untouched.
- **§III Explicit states**: `IsolationSpec` closed `mode: "bwrap"`; workspace lifecycle closed state set; every refusal has a named code; errors never fall back to unconfined execution.
- **§IV Live acceptance and short loops**: focused checks use real `bwrap`, real files/processes and the real local MCP endpoint; non-isolation live ChatGPT paths remain valid for other features.
- **§V Theory of mind**: model-facing prompts and results present `/workspace` paths and setup instructions with the claim token needed by the receiving model; host paths and architectural provenance are not exposed to models.
- **§VI Shared resources**: explicit cleanup/retain lifecycle and startup orphan reaping ensure workspace directories and claims are released; in-flight calls settle before `on_finish` deletion.
- **§VII Durable evidence**: workstream/run records retain isolation state, enforcement, host path for authorized callers, timestamps, and append-only `IsolationTransition` evidence with time, source/cause, raw facts and stage duration for every transition.
- **§VIII Existing owners and native mechanisms**: workstreams own claims/admission; runs own scheduled occurrences; sandbox owns containment; no second claim or root authority is created.

## Project Structure

### Documentation (this feature)

```text
specs/015-isolated-worker-workspaces/
├── plan.md              # This file
├── research.md          # Phase 0 decisions
├── data-model.md        # Entities and state transitions
├── contracts/isolation.md  # Control-plane routes and MCP tool contracts
├── quickstart.md        # Focused checks and acceptance walkthrough
├── spec.md              # Owner-authorized specification, revised with e22e2bec/product-design.md Revision 5
└── tasks.md             # Created by /speckit-tasks
```

### Source Code (repository root)

```text
src/shared/types.ts              # Config.requirePreProvisionedWorkstreams
src/main/config.ts               # config schema/defaults/loading
src/main/isolation.ts            # NEW: IsolationSpec, validation, materialization,
                                 # bwrap argv/probe, isolation view, cleanup/reap, lifecycle types
src/main/sandbox.ts              # isolation-aware resolution (virtual /workspace + roBinds)
src/main/mcp/kernel.ts           # per-call isolation view/roots; admission errors
src/main/mcp/tools-core.ts       # read/view_image/find/apply_patch/exec_command/write_stdin enforcement;
                                 # isolated exec_command builds bwrap argv via isolation.ts and passes it to
                                 # existing unifiedExecManager.execCommand (unified-exec remains spawn owner)
src/main/mcp/tools.ts            # workstream tool claim_token/start-disable
src/main/mcp/session-tool.ts     # isolated_session_denied check
src/main/workstreams.ts          # workstream isolation/claimToken fields, admission, prompt helpers,
                                 # authoritative isolation lifecycle, transition evidence, cleanup
src/main/agents.ts               # isolated_spawn_denied
src/main/bridge.ts               # /workstreams/start isolation, /workstreams/cleanup-isolation,
                                 # GET /workstreams status, launch setup instructions
src/main/scheduled/tasks.ts      # task isolation schema/validation/no materialization
src/main/scheduled/routes.ts     # /recurring-tasks/set + /run isolation projection
src/main/scheduled/runs.ts       # per-run isolation projection/reference, runMessage claim token,
                                 # noteIsolationTransition evidence writer
src/main/scheduled/engine.ts     # per-run materialization/cleanup/recovery, startTemporaryAgent
src/main/driven/messages.ts      # driven opening claim token instruction
src/main/session/recorder.ts     # claim_token redaction
src/main/logger.ts               # Activity log claim-token redaction (notes: docs/design-notes/src/main/logger.ts.md)
src/main/index.ts, headless.ts   # startup orphan reaping hook if not owned by restore
scripts/test-isolated-workspaces.ts  # focused acceptance cases
justfile                         # test-isolated-workspaces recipe + test-commit wiring
README.md, docs/tool-surface.md, docs/workstream-execution-contract.md, AGENTS.md  # behavior updates where changed
```

**Structure Decision**: Extend existing TypeScript owners rather than introducing a separate service. `isolation.ts` is the single owner of isolation schema/materialization/bwrap construction; workstreams/runs/bridge keep their existing ownership of claims, occurrences and routes.

## Phase 0/1 Design Summary

- **Isolation core**: `src/main/isolation.ts` defines the Zod `IsolationSpec`, validation against configured roots (`getConfig().roots`, with `sandbox.ts::realRoot`/`resolvePath` alias containment), directory-only sources (operator copy selection uses a curated input directory containing only named inputs; no mixed-run-directory fallback recipe), exclusion matching rules, dereferencing internal symlinks with `symlink_escape` on escapes, bwrap argv builder (minimal base mount set plus documented caller `roBinds`/`PATH` toolchain recipe) and probe, `IsolatedWorkspaceRecord` transitions plus append-only `IsolationTransition` evidence (`workstreams-evidence.jsonl` or run evidence JSONL) with time/source/raw facts/stage duration, `<isolated-root>` path management, cleanup and orphan reaping. `cleaned` is terminal and later explicit re-claim is refused with `isolated_workspace_cleaned`. The acceptance fixture asserts absence of every real artifact class from `62cc8d6a` and `e22e2bec`: `audit-*`, `candidate-*`, `analysis*`, `*-review-*.md`/`review-*.md`, `design-accepted*`, `corrected-*`, `spec-repair*`, `spec-disposition*`, `repair-contract.md`, `typescript-repair.patch`, `planned*`, `proposed*`, `framed*`, `executed*`, `product-design.md`, `work.md`, `log.jsonl`, `inputs.json`, `state.json`, `intake.json`, `workflow.yml`, `binding.json`, `units.jsonl`, `dependencies.dot`, `patch_engine.py`, `feature`, `*-handoff.md`, `coordinator-*`, `publication-*`, `selection-*`, `production-*`, `red-stage.json`, `no-progress-*`, `recheck-*`, `recovered-*`, `observed-*`, `live-*`, `integrated-*`, `deployment*`, `final-deployment.log`, `delivery-*`, and `*.log`/`*.stdout`/`*.stderr`/`*.exit`/`*.err` state records, through both file tools and the confined shell.
- **Host tool resolution**: extend sandbox/kernel resolution with an isolation view: virtual root `/workspace` → materialized workspace, roBinds sub-mounts → canonical sources, global roots hidden, per-path read-only flag. Isolated workstreams store `/workspace` as their virtual workspace/base; `workstreamWorkspace()` derives it. `tools-core.ts` routes `read`, `view_image`, `find`, `apply_patch` (and exec-intercepted patch) through it; model-facing output only virtual paths. `kernel.ts`'s rules-gate callback (`rulesGateRefusal`'s `resolveReal` for `<workspace>/AGENTS.md`) also resolves through the isolation view with no global-root fallback. Isolated `session` and `agents` calls are always refused (`isolated_session_denied`/`isolated_spawn_denied`).
- **Process confinement**: `tools-core.ts` builds the isolated `exec_command` argv with `bwrap` via `isolation.ts::buildBwrapArgs` (accepted flags/mounts and mapped `--chdir` under `/workspace`) and passes it to the existing `unifiedExecManager.execCommand`; `write_stdin` continues the same process; nested code-mode inherits the call context. `unified-exec.ts` remains the unchanged single spawn owner.
- **Strict admission and live connector acceptance**: durable `claimToken` (`ct_` + base64url(32 bytes)) on workstreams provisioned by every app-provisioned launch path; `workstream` tool supports `claim_token` and refuses `start` when `requirePreProvisionedWorkstreams`; all six launch instruction owners include the token; read APIs omit it; session recorder and Activity log (`logger.ts`, notes in `docs/design-notes/src/main/logger.ts.md`) redact it. Because the tool schema changes, acceptance requires refreshing the ChatGPT custom app connector and verifying a new chat's `workstream(action="continue", claim_token=...)` call with `connectorSchema` current (`AGENTS.md` §6), in addition to supplementary local checks.
- **Control plane and lifecycle**: `/workstreams/start` and `/recurring-tasks/set` accept/validate isolation (no materialization at set); `/workstreams/start` and per-run engine launch probe bwrap, materialize fresh workspace, record active state, fail closed; the workstream row is the single isolation-record authority with the scheduled run storing a derived projection/reference updated in a defined order; terminal cleanup/retain and `/workstreams/cleanup-isolation` (named results 200 cleaned, 404 `workstream_not_found`, 409 `workstream_active`); cleaned isolated workstream explicit re-claim refused with `isolated_workspace_cleaned`; recovery/replacement preserves workspace/token; transition evidence persisted; startup reaps orphans after both restores; authenticated status exposes isolation metadata and isolated workspace status without global-root resolution.

## Unit Boundaries and Execution Order

All capabilities required below exist in current `HEAD` (`cd657d10f`): workstream claims/admission (`src/main/workstreams.ts`), sandbox (`src/main/sandbox.ts`), MCP kernel/tools (`src/main/mcp/*`), scheduled tasks/runs/engine (`src/main/scheduled/*`), bridge routes (`src/main/bridge.ts`), agents (`src/main/agents.ts`). Units are ordered 1 → 4; each compiles and passes its focused checks before the next.

1. **Unit 1 — T001 Isolation core and focused test scaffolding** (`T001`):
   - Paths: `src/shared/types.ts`, `src/main/config.ts`, `src/main/isolation.ts`, `scripts/test-isolated-workspaces.ts`, `justfile`.
   - Acceptance: core-module focused cases only (`core validation`, `materialization and exclusions`) pass through `just test-script`: `IsolationSpec` schema/validation helpers (configured-root source validation, `invalid_isolation_spec`, directory sources, dest overlap, mutual-exclusion helper, exclusion path/basename/case/directory semantics), safe copy with internal-symlink dereferencing and `symlink_escape`, bwrap argv builder/probe helper, `IsolatedWorkspaceRecord` lifecycle helpers, `IsolationTransition` durable evidence helper (time/source/raw facts/`stageMs`), config field default false; no HTTP route or MCP dispatch assertion at this unit; recipe is wired into `just test-commit` for changed paths.
2. **Unit 2 — T002 Workstream isolation and Core tool enforcement** (`T002`):
   - Paths: `src/main/workstreams.ts` (isolation row field/accessor, `/workspace` base), `src/main/sandbox.ts`, `src/main/mcp/kernel.ts`, `src/main/mcp/tools-core.ts`, `src/main/mcp/tools.ts`, `src/main/mcp/session-tool.ts`, `src/main/agents.ts`, `scripts/test-isolated-workspaces.ts`, `scripts/test-rules-gate-symlink.ts`, `scripts/test-rules-gate-steward.ts`.
   - Prerequisites: T001.
   - Acceptance: workstream rows hold isolation fields/accessor and `/workspace` base; isolated file tools resolve only `/workspace` and roBinds with read-only enforcement; rules-gate resolution reads `/workspace/AGENTS.md` through the isolation view with no global-root fallback; `exec_command`/`write_stdin` run in real bwrap with mapped `/workspace`; nested `exec` inheritance is asserted for read/write/exec/session/agents; `session` and `agents` are always refused (`isolated_session_denied`/`isolated_spawn_denied`) and model `agents` schema rejects host isolation paths; focused cases `bwrap confinement`, `host file tools`, `session and spawn denial` pass using an isolated workstream created through the internal workstream API (no route launch asserted at this unit); existing mandatory gate-change checks `just test-script scripts/test-rules-gate-symlink.ts` and `just test-script scripts/test-rules-gate-steward.ts`, plus shared-owner regressions `just test-script scripts/test-sandbox-approved-alias.ts`, `just test-script scripts/test-workstream-lifecycle.ts`, and `just test-script scripts/test-workstream-recorder-restore.ts` pass.
3. **Unit 3 — T003 Strict pre-provisioned admission and launch setup** (`T003`):
   - Paths: `src/main/workstreams.ts`, `src/main/mcp/tools.ts`, `src/main/bridge.ts`, `src/main/scheduled/runs.ts`, `src/main/scheduled/engine.ts`, `src/main/driven/messages.ts`, `src/main/session/recorder.ts`, `src/main/logger.ts`, `scripts/test-isolated-workspaces.ts`, `scripts/test-workstream-assignment.ts`, `README.md`, `docs/tool-surface.md`, `docs/workstream-execution-contract.md`, `AGENTS.md`.
   - Prerequisites: T002.
   - Acceptance: with `requirePreProvisionedWorkstreams: true`, `workstream start` disabled, `continue` requires matching claim token, every app-provisioned launch path setup includes `claim_token` (start, recurring run, makeRun one-shot, deep replacement, driven task, broker worker bootstrap), read APIs omit token, session recorder and Activity log (`logger.ts`) redact the fixed `ct_`+base64url(32-byte) token format; focused case `strict admission and launch setup` passes plus Activity-log redaction assertion; `scripts/test-workstream-assignment.ts` is updated for the `claim_token` input and passes `claim_token` acceptance/refusal behavior; existing regressions `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-workstream-recorder-restore.ts`, `just test-script scripts/test-scheduled-run-retention.ts`, `just test-script scripts/test-recorder-background.ts`, and `just test-one-shot-admission` pass; after the schema change, refresh the ChatGPT connector and verify a new chat's `workstream(action="continue")` call carries `claim_token` with `connectorSchema` current before strict admission relies on the new field (AGENTS.md §6 live connector schema acceptance); README/tool-surface/execution-contract/AGENTS updates cover strict admission, `claim_token` setup and isolation cleanup semantics.
4. **Unit 4 — T004 Control-plane isolation routes, scheduled/run lifecycle and recovery** (`T004`):
   - Paths: `src/main/bridge.ts`, `src/main/scheduled/tasks.ts`, `src/main/scheduled/routes.ts`, `src/main/scheduled/runs.ts`, `src/main/scheduled/states.ts`, `src/main/scheduled/engine.ts`, `src/main/workstreams.ts` (row copy through continuation/replacement, terminal completion, retirement/deletion cleanup hooks), `src/main/index.ts`, `src/main/headless.ts`, `src/main/isolation.ts`, `scripts/test-isolated-workspaces.ts`, `justfile`.
   - Prerequisites: T001–T003.
   - Acceptance: isolation accepted/validated on `POST /workstreams/start` and `POST /recurring-tasks/set` (set creates no directory; simultaneous `workspace` + `isolation` rejected; `invalid_isolation_spec`/`invalid_isolation_source`/`invalid_isolation_dest`); bwrap probe and fresh per-run/workstream materialization before chat open with fail-closed errors; `GET /workstreams` and `GET /recurring-tasks/run` isolation state/enforcement/host path (authorized only) agree as derived workstream authority, with isolated `GET /workstreams` workspace status not using global roots; `POST /workstreams/cleanup-isolation` with named results 200 cleaned, 404 `workstream_not_found`, 409 `workstream_active`; cleaned isolated workstream explicit re-claim refused with `isolated_workspace_cleaned`; durable transition evidence appended with time/source/raw facts/stageMs for every transition and run evidence includes it; terminal cleanup/retain and same-chat recovery/deep-replacement preservation traced through `workstreams.ts` continuation/replacement/deletion; startup orphan reaping executed after `restoreWorkstreams` and `restoreRuns` (hook at `startScheduled` after both restores or `startBridgeOnce` after `startScheduled`) with retained scheduled-run workspaces surviving restart while unowned directories are reaped; focused cases `route materialization and launch`, `lifecycle and cleanup`, `control-plane coexistence` pass and all focused cases 1–9 are complete with earlier units; existing regressions `just test-script scripts/test-workstream-lifecycle.ts`, `just test-script scripts/test-scheduled-run-retention.ts`, `just test-one-shot-admission` pass; when the startup hook edits `headless.ts`/`index.ts`, run `just test-workspace` and update the `just test-commit` `test-workspace` trigger in `justfile`; `bun run verify`/`just test-ci` at milestone.

Execution order check: each unit's acceptance and callers trace to capabilities already present at `HEAD` or to the named earlier unit (T001 isolation core → T002 workstream/tool enforcement, `/workspace` base and rules-gate resolution → T003 admission/launch instructions → T004 control-plane routes/lifecycle/recovery with `workstreams.ts` lifecycle hooks). No missing provider or cycle; no other feature prerequisite is required because all touched owners are in the current repository tree. Cross-file edits in bridge/scheduled/agents/workstreams occur across T002–T004 in sequential commits; `docs/workstream-execution-contract.md` is updated with the normative strict-admission, claim-token and isolation-cleanup contract in T003.

External ordering prerequisite (recorded from intake): the pre-existing dirty `justfile` and `src/main/scheduled/engine.ts` visible in `request.md`'s starting `git status --short` belong to other active runs (for example run `52c5917d`'s `T008-justfile` candidate and concurrent scheduler work). Those owning runs must land or integrate their changes before this run binds or stages whole files for T001/T003/T004; do not reset, checkout, clean, or overwrite them. Bind the run again only after those paths are clean or the owner confirms integration.

## Constitution Check (Post-Design)

Design preserves all principles in the pre-design check. No violations require complexity tracking. `skipped: ceremony — no additional governance documents, rollout plan, or KPIs. Say the word.`
