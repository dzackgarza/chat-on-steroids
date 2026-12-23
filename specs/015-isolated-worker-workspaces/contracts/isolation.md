# Contracts — Isolation Control Plane and Tool Surface

## Control-plane HTTP routes (local bearer-authorized)

### `POST /workstreams/start` (existing route, extended body)

Body accepts an optional `isolation` object matching `IsolationSpec` in [data-model.md](../data-model.md).

- Reject `isolation` together with `workspace` with HTTP 400 `{ "error": "mutually_exclusive_workspace_isolation" }`.
- Validate `isolation` before creating a workstream/directory or opening a chat:
  - unknown mode or malformed fields → 400 `invalid_isolation_spec`;
  - source missing/non-directory/outside existing configured roots (`getConfig().roots` via `sandbox.ts::realRoot`/`resolvePath`) → 400 `invalid_isolation_source`;
  - invalid/overlapping dest → 400 `invalid_isolation_dest`;
  - `requirePreProvisionedWorkstreams: false` and `allowCooperativeMode: false` → 409 `strict_admission_required`;
  - bwrap missing or probe fails (including non-Linux) → 503 `isolation_unavailable` (no chat opened, no directory left).
- On a valid isolated launch: materialize `<isolated-root>/<workstream-id>/workspace` (`provisioning` → `active`), store `isolation` on the workstream row (`workspace = "/workspace"`), and include the `workstream(action="continue", workstream=..., claim_token=...)` setup in the opening message when strict admission is enabled.
- The copy schema accepts directory sources only. To copy named inputs, the caller assembles a curated input directory containing only those inputs (for example `015-input`) and passes that directory as the `copy` source; copying a mixed run directory directly is not a supported selection recipe. The acceptance fixture uses a mixed source directory containing representative files from every real artifact class in `.specify/workflows/runs/62cc8d6a` and `e22e2bec` (`audit-*`, `candidate-*`, `analysis*`, `*-review-*.md`/`review-*.md`, `design-accepted*`, `corrected-*`, `spec-repair*`, `spec-disposition*`, `repair-contract.md`, `typescript-repair.patch`, `planned*`, `proposed*`, `framed*`, `executed*`, `product-design.md`, `work.md`, `log.jsonl`, `inputs.json`, `state.json`, `intake.json`, `workflow.yml`, `binding.json`, `units.jsonl`, `dependencies.dot`, `patch_engine.py`, `feature`, `*-handoff.md`, `coordinator-*`, `publication-*`, `selection-*`, `production-*`, `red-stage.json`, `no-progress-*`, `recheck-*`, `recovered-*`, `observed-*`, `live-*`, `integrated-*`, `deployment*`, `final-deployment.log`, `delivery-*`, and `*.log`/`*.stdout`/`*.stderr`/`*.exit`/`*.err` state records), applies exclusions covering every listed class, and asserts each artifact type is absent through both file tools and the confined shell.
- Successful response keeps `202` with `{ id, executionId, commandId, ... }`.
- Status `GET /workstreams` includes per-row `isolation` (when present) with `state`, `enforcement`, `rootPath` (for `active`/`retained`), `readOnly`, `roBindDests`, timestamps. `claimToken` is never present. For isolated rows, `canonicalWorkspace` is derived from the isolation record (`workspacePath` when `active`/`retained`) and never resolved against `getConfig().roots`.

### `POST /workstreams/cleanup-isolation`

Body: `{ "id": "<workstream id>" }`.

- 200 `{ "cleaned": true, "state": "cleaned" }` when a `retained` (or isolated) workstream directory is deleted and state updated.
- 404 `{ "error": "workstream_not_found" }` when the workstream id is unknown or unisolated; 409 `{ "error": "workstream_active" }` if calls are still in flight or the workstream state is not terminal/retained.
- After cleanup, `cleaned` is terminal: a later explicit `workstream(action="continue")` on that isolated workstream is refused with `isolated_workspace_cleaned` and no directory is recreated; a new isolated execution requires a fresh launch.

### `POST /recurring-tasks/set` (existing route, extended body)

Body accepts optional `isolation` (`IsolationSpec`) and rejects simultaneous `workspace` with `{ "error": "mutually_exclusive_workspace_isolation" }` (HTTP 400). Validation checks schema, sources and dests only; no directory is created at set time. Invalid source/dest/spec return HTTP 400 with `invalid_isolation_source`, `invalid_isolation_dest`, `invalid_isolation_spec`.

### `GET /recurring-tasks/run` (existing route, extended response)

The run's `isolation` view is returned when the run is isolated (`state`, `enforcement`, `rootPath` when `active`/`retained`, `readOnly`, `roBindDests`, timestamps). It is a derived projection/reference of the authoritative workstream row record, updated in the defined lifecycle order (workstream transition first, then run projection/final closure snapshot); `GET /workstreams` reports the live workstream record while the row exists, and `GET /recurring-tasks/run` retains the projected final state after the run workstream row is deleted. `claimToken` is never present. Each `POST /recurring-tasks/run` occurrence or scheduled occurrence materializes a fresh per-run workspace `<isolated-root>/<run-id>/workspace`; failure before chat open returns a run failure with no chat and no leftover directory.

Every isolation state transition appends durable evidence (`scheduled-runs/<run-id>.jsonl` via `runs.ts::noteIsolationTransition` for runs; `<durableRoot>/workstreams-evidence.jsonl` for other launches) with `at`, `workstream`, `run`, `from`, `to`, `source: "isolation"`, `cause`, raw `facts` and `stageMs`.

## MCP tool surface

### `workstream` setup tool (Core)

- `action="continue"`: accepts optional `claim_token` (string). With `requirePreProvisionedWorkstreams: true`, a missing or mismatched token is refused with text containing `invalid_claim_token` and no claim is issued. For a cleaned isolated workstream, `continue` is refused with `isolated_workspace_cleaned` and no claim or directory is created; a fresh isolated launch is required. With strict admission off, existing behavior is retained.
- `action="start"`: with `requirePreProvisionedWorkstreams: true`, refused with text containing `workstream_start_disabled` and no workstream is created.
- `action="done"`: unchanged; releasing an isolated workstream triggers `on_finish` cleanup once in-flight calls settle, or leaves `retained` for `retain`.

All setup instructions generated by app launch paths (`POST /workstreams/start`, recurring/scheduled runs, `makeRun` one-shots, deep-recovery replacements, continually driven tasks, and broker worker bootstraps) include `claim_token="..."` in the `workstream` continue call under strict admission. The token format is `ct_` + base64url(32 random bytes) (46 characters). `claim_token` is never returned by `GET /workstreams` or `GET /recurring-tasks/run`, and is redacted from session recordings (`session/recorder.ts`) and the Activity log (`logger.ts`). Because adding `claim_token` changes the model-visible tool schema, deployment acceptance requires refreshing the ChatGPT custom app connector and observing a new chat's `workstream(action="continue", claim_token=...)` call with `connectorSchema` current (`AGENTS.md` §6); local MCP checks are supplementary.

### File tools for an isolated workstream

`read`, `view_image`, `find`, `apply_patch` resolve only under virtual `/workspace` and its `roBinds` sub-mounts. Global approved roots are invisible. Model-facing paths are `/workspace/...`; host paths are never shown.

- `apply_patch` and the `apply_patch`-shaped `exec_command` interception:
  - `readOnly: true` → refuse with `isolated_read_only`, no write.
  - `readOnly: false` targeting any `roBinds` sub-mount → refuse with `isolated_read_only`, no write.
  - `readOnly: false` targeting copied workspace files succeeds; host source directories remain unchanged.

### `exec_command` / `write_stdin` for an isolated workstream

Every spawned shell process runs inside Linux `bwrap` with the accepted minimal mount set (see research D1/D2). The base set exposes `/usr`, `/bin`, `/lib`, `/lib64`, `/sbin`, `/etc/resolv.conf`, `/etc/ssl/certs`, `/proc`, `/dev`, ephemeral `/tmp` and `/worker`, and `/workspace`; it sets `PATH=/usr/local/bin:/usr/bin:/bin` and omits user-local toolchains such as `/home/<user>/.local/bin`. Callers supply user-local toolchains with read-only `roBinds` under `/workspace/<dest>` (source inside approved roots) and invoke binaries by absolute path or set `PATH="/workspace/<dest>/bin:$PATH"` inside the command (see [quickstart.md](../quickstart.md)). Workdirs are mapped under `/workspace`; unmounted host paths return `ENOENT`; writes to a `readOnly` workspace or `roBinds` sub-mount fail (`EROFS`). `write_stdin` continues the confined session. Nested code-mode `exec` calls inherit the same restrictions. Missing/unusable bwrap fails closed (`isolation_unavailable`).

### `session` and `agents` for an isolated workstream

- `session`: always refused with `isolated_session_denied`.
- `agents`: always refused with `isolated_spawn_denied`; the model `agents` schema never accepts host `copy`/`roBinds`/isolation paths or overrides.

### Typed error codes

`mutually_exclusive_workspace_isolation`, `invalid_isolation_spec`, `invalid_isolation_source`, `invalid_isolation_dest`, `symlink_escape`, `isolation_unavailable`, `strict_admission_required`, `isolated_read_only`, `isolated_session_denied`, `isolated_spawn_denied`, `workstream_start_disabled`, `invalid_claim_token`, `isolated_workspace_cleaned`, `workstream_not_found`, `workstream_active`.
