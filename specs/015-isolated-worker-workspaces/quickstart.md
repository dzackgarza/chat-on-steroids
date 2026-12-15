# Quickstart — Feature 015 Isolated Worker Workspaces

## Prerequisites

- Linux host with `bwrap` available on `PATH` and unprivileged user namespaces enabled (the same requirement as Freebuff's `worker_sandbox.py`).
- Node/tsx test dependencies from `just test-prepare` (or existing prepared workspace).
- No ChatGPT account, Chrome, or upstream send is required for local isolation acceptance; the independent oracle is the real `bwrap` process, real filesystem and real MCP endpoint.

## Focused checks

Run one case at a time with the repository focus recipe (60-second bound):

```bash
just test-script scripts/test-isolated-workspaces.ts "<case name>"
```

The planned script cases (one test per obligation), with the first unit whose paths provide the complete real path:

1. **`core validation`** (T001) — `IsolationSpec` schema and validation helpers reject unknown/malformed fields (`invalid_isolation_spec`), non-directory/out-of-root/missing sources (`invalid_isolation_source`), invalid/overlapping dests (`invalid_isolation_dest`), and simultaneous `workspace` + `isolation` (`mutually_exclusive_workspace_isolation` helper) without creating directories.
2. **`materialization and exclusions`** (T001) — core materialization copies only selected directory subtrees, omits `exclude` matches (nested/full path, slashless basename at depth, case-sensitive, directory pruning; e.g. `audit-*.md`, `state.json`) using `globToRegExp`, copies internal symlinks as target contents, rejects escaping symlinks with `symlink_escape` and deletes partial directories.
3. **`bwrap confinement`** (T002) — real `bwrap` run for an isolated workstream: `read` of copied file succeeds; excluded sibling and `/home/<user>` fail (`ENOENT`); `exec_command` sees only `/workspace`; writes fail (`EROFS`); `roBinds` writes fail; `write_stdin` continues the confined session; nested code-mode `exec` inherits the same confinement.
4. **`host file tools`** (T002) — `read`/`view_image`/`find`/`apply_patch` see only `/workspace` and roBinds; read-only workspace and roBind `apply_patch` return `isolated_read_only`; writable copy edits change materialized files and leave host sources unchanged; model-facing paths are `/workspace/...`; relative paths and rules-gate resolution use `/workspace`/`/workspace/AGENTS.md` with no global-root fallback; nested code-mode `exec` file/session/agents restrictions inherit.
5. **`session and spawn denial`** (T002) — isolated workstream always refuses `session` (`isolated_session_denied`) and `agents` (`isolated_spawn_denied`); model `agents` schema accepts no host paths.
6. **`strict admission and launch setup`** (T003) — with `requirePreProvisionedWorkstreams: true`: `workstream(action="start")` returns `workstream_start_disabled`; opening setup from each app-provisioned launch path (`/workstreams/start`, `/recurring-tasks/run`, `makeRun` one-shot, deep replacement, driven task, broker worker bootstrap) includes `claim_token`; `workstream(action="continue")` without/mismatched token returns `invalid_claim_token`; `GET /workstreams` and `GET /recurring-tasks/run` omit `claimToken`; session recorder and Activity log (`logger.ts`) redact the `ct_`+base64url(32-byte) token format.
7. **`route materialization and launch`** (T004) — `POST /workstreams/start` and `POST /recurring-tasks/set`/`/run` accept/validate isolation (set creates no directory), reject simultaneous `workspace` + `isolation`, probe bwrap and fail closed with `isolation_unavailable` leaving no chat/dir, and materialize fresh per-invocation directories; isolated `GET /workstreams` workspace status derives from the isolation record.
8. **`lifecycle and cleanup`** (T004) — `on_finish` deletes the directory after terminal completion and in-flight calls settle, recording `cleaned`; `retain` keeps it with state `retained` and exposes the host path on authenticated `GET /workstreams` / `GET /recurring-tasks/run`; `POST /workstreams/cleanup-isolation` deletes it and records `cleaned`; explicit workstream deletion and scheduled-run deletion also delete retained materialized workspaces and record `cleaned`; same-chat recovery/deep replacement preserves workspace and token; every transition appends durable evidence with time/source/raw facts/`stageMs` (scheduled runs in run evidence JSONL, other launches in workstream evidence) and both status APIs agree; startup reaping executes after `restoreWorkstreams` and `restoreRuns` so retained scheduled-run workspaces survive restart while an orphaned directory under `<isolated-root>` is reaped.
9. **`control-plane coexistence`** (T004) — `requirePreProvisionedWorkstreams: false` keeps ordinary interactive `workstream(action="start")` working while an isolated launch without `allowCooperativeMode` returns `strict_admission_required`; with `allowCooperativeMode: true` and bwrap, status reports `isolation.enforcement = "cooperative"`. With strict admission on, ordinary pre-provisioned workstreams coexist with an isolated one on the single Core connector.

Wire the new focused recipe into `just test-commit` for the changed paths, and add it to the feature's quickstart/CI notes. Broader verification at the milestone:

```bash
bun run verify          # privacy, typecheck, diffstat
just test-ci            # selected shared QC profile with app checks
```

## Acceptance walkthrough (matches spec user stories)

1. With strict admission enabled and a host directory containing `request.md` and `audit-1.md` inside an approved root, save a recurring task with `isolation` copying the directory and `exclude: ["audit-*.md"]`, `readOnly: true`, `cleanup: "on_finish"`. Saving creates no directory.
2. Run the task once (no upstream send is needed for the isolation check): the run's materialized directory contains `request.md` and not `audit-1.md`; the opening setup carries `claim_token` and the run reports `isolation.enforcement = "strict"`.
3. As the claimed worker, call `read`, `apply_patch`, `exec_command`, `session`, `workstream` and `agents`: excluded and host paths fail with `ENOENT`; writes fail with `isolated_read_only` / `EROFS`; session and spawn refusals match their codes; cross-workstream `workstream(action="continue")` without token fails `invalid_claim_token`.
4. After terminal completion and settled calls, the materialized directory is deleted and `isolation.state = "cleaned"`; a second run materializes a fresh workspace with a fresh token and no leftover state.
5. Repeat with `readOnly: false`, one copied subtree, one `roBinds` and `cleanup: "retain"`: edits in the copy succeed and host source stays unchanged; roBind writes fail; the retained host path appears on authenticated status and disappears after `POST /workstreams/cleanup-isolation`.
