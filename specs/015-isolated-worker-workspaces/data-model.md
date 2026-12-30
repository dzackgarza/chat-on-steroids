# Data Model — Feature 015 Isolated Worker Workspaces

## Entities

### IsolationSpec (caller-supplied, control-plane only)

Accepted as optional `isolation` on `POST /workstreams/start` and `POST /recurring-tasks/set`. Unknown or malformed fields fail with `invalid_isolation_spec`.

| Field | Type | Rules |
| --- | --- | --- |
| `mode` | `"bwrap"` | Required closed enum; any other value rejected (`invalid_isolation_spec`). |
| `readOnly` | boolean, default `true` | When true the materialized workspace is mounted read-only and `apply_patch` is refused. |
| `copy` | non-empty array of `{ source: string, dest: string, exclude?: string[] }` | Each `source` must be an existing directory that canonicalizes inside an existing configured root (`getConfig().roots`, checked through `src/main/sandbox.ts::realRoot`/`resolvePath`; else `invalid_isolation_source`). Each `dest` is a normalized relative POSIX path with no leading `/`, no `..`, no empty/`.` segments, and no overlapping prefix with another `copy` or `roBinds` dest (else `invalid_isolation_dest`). `exclude` patterns are case-sensitive, matched against the full source-relative POSIX path using the repository's `globToRegExp` grammar (`*`, `?`, `**`); a pattern with no `/` also matches the basename at any depth; a matching directory prunes its subtree. Directory-only sources: the operator selects named inputs by assembling a curated input directory containing only them; the acceptance fixture separately asserts complete exclusions over the mixed real-artifact inventory. |
| `roBinds` | array of `{ source: string, dest: string }`, default `[]` | Same directory source and dest rules as `copy`; mounted read-only in bwrap and enforced read-only by host file tools. User-local toolchains outside the minimal base mounts (for example `/home/<user>/.local`, containing `bin/bun`, `bin/just`, `bin/uv`) are supplied here under a destination such as `toolchain` and invoked via `/workspace/toolchain/bin/...` or a `PATH` exported inside `exec_command`; the bwrap base sets `PATH=/usr/local/bin:/usr/bin:/bin` and adds no automatic host-local mounts. |
| `cleanup` | `"on_finish" \| "retain"`, default `"on_finish"` | Selects terminal cleanup behavior. |
| `allowCooperativeMode` | boolean, default `false` | Required true to run an isolated launch when `requirePreProvisionedWorkstreams` is false. |

Validation never creates a directory. Source canonicalization uses the existing `resolvePath` / `realRoot` containment checks (including live alias/reparse checks). The daemon never adds an approved root from control-plane isolation input. The copy schema accepts directory sources only: to copy named inputs, the operator first assembles a curated input directory containing only those inputs (for example `015-input`) and passes that directory as the `copy` source; copying a mixed run directory directly is not a supported selection recipe. The acceptance fixture uses a mixed source directory containing representative files from every real artifact class in `.specify/workflows/runs/62cc8d6a` and `e22e2bec` (`audit-*`, `candidate-*`, `analysis*`, `*-review-*.md`/`review-*.md`, `design-accepted*`, `corrected-*`, `spec-repair*`, `spec-disposition*`, `repair-contract.md`, `typescript-repair.patch`, `planned*`, `proposed*`, `framed*`, `executed*`, `product-design.md`, `work.md`, `log.jsonl`, `inputs.json`, `state.json`, `intake.json`, `workflow.yml`, `binding.json`, `units.jsonl`, `dependencies.dot`, `patch_engine.py`, `feature`, `*-handoff.md`, `coordinator-*`, `publication-*`, `selection-*`, `production-*`, `red-stage.json`, `no-progress-*`, `recheck-*`, `recovered-*`, `observed-*`, `live-*`, `integrated-*`, `deployment*`, `final-deployment.log`, `delivery-*`, and `*.log`/`*.stdout`/`*.stderr`/`*.exit`/`*.err` state records), applies exclusions covering every listed class, and asserts each artifact type is absent through both file tools and the confined shell.

### IsolatedWorkspaceRecord (authority: workstream row)

The workstream row owns the authoritative `IsolatedWorkspaceRecord` for tool enforcement and lifecycle. A scheduled run stores only a derived/projected view of this record (or reference to its workstream) updated by the workstream lifecycle owner in a defined order: materialize/probe before reserving/opening; workstream transition first, then run projection/final snapshot; `GET /workstreams` reports the live workstream record while the row exists, and `GET /recurring-tasks/run` retains the projected terminal closure state after the workstream row is deleted.

| Field | Type | Rules |
| --- | --- | --- |
| `state` | `"provisioning" \| "active" \| "retained" \| "cleaned" \| "failed"` | Explicit named state (closed set). |
| `enforcement` | `"strict" \| "cooperative"` | `strict` when `requirePreProvisionedWorkstreams` was true at launch, otherwise `cooperative` (only when `allowCooperativeMode: true`). |
| `rootPath` | string | Host path `<isolated-root>/<id>` (for example `<userData>/state/isolated-workspaces/<id>`). Exposed only on authenticated control-plane status; never model-facing. |
| `workspacePath` | string | `rootPath + "/workspace"` (convenience; same visibility). |
| `readOnly` | boolean | Effective read-only mode. |
| `roBindDests` | string[] | Normalized virtual dests under `/workspace`, used by host file-tool read-only enforcement. |
| `spec` | IsolationSpec | Retained copy for recovery and replacement. |
| `createdAt`, `updatedAt`, `cleanedAt`, `stageStartedAt` | number/null | Millisecond timestamps; `stageStartedAt` starts each stage for stage-duration evidence. |

State transitions:

- `provisioning` → `active` after bwrap probe and materialization succeed and the chat/run opens.
- `provisioning` → `failed` on validation/materialization/probe failure; partial directory deleted.
- `active` → `cleaned` when `cleanup: on_finish` terminal cleanup runs after in-flight calls settle.
- `active` → `retained` when `cleanup: retain` terminal condition is reached.
- `retained` → `cleaned` after `POST /workstreams/cleanup-isolation`, workstream/run deletion, or explicit cleanup.
- `cleaned` is terminal. A later explicit `workstream(action="continue")` on a cleaned isolated workstream is refused with typed error `isolated_workspace_cleaned` without recreating a directory; a new isolated execution requires a fresh launch that materializes a new workspace and token.
- Same-chat recovery and deep replacement preserve the record and directory through `active`; no cleanup occurs during replacement.

`POST /workstreams/cleanup-isolation` named results: 200 `{ cleaned: true, state: "cleaned" }` on success, 404 `workstream_not_found` for an unknown or unisolated workstream, and 409 `workstream_active` when tool calls are in flight or the workstream is not terminal/retained.

### IsolationTransition (durable evidence)

Every state transition appends a durable evidence record; the lifecycle owner in `src/main/isolation.ts`/`src/main/workstreams.ts` is the single writer:

- For scheduled runs, append to the existing run evidence JSONL (`<durableRoot>/scheduled-runs/<run-id>.jsonl`) through a dedicated `runs.ts::noteIsolationTransition` writer; `src/main/scheduled/states.ts::evidenceSourceSchema` includes `"isolation"` and T004 owns that path.
- For other app-provisioned workstreams, append the same record shape to the workstream evidence JSONL (`<durableRoot>/workstreams-evidence.jsonl`, mode `0600`).

Record shape: `{ "at": number, "workstream": string, "run": string | null, "from": state | null, "to": state, "source": "isolation", "cause": "app_state" | "materialization" | "copy" | "bwrap_probe" | "cleanup" | "recovery" | "startup_reap", "facts": object, "stageMs": number }`; `stageMs` is elapsed time from the previous stage (`stageStartedAt` or creation) to this transition. Records are kept on disk (append-only, never overwritten).

### IsolationView (per-call resolution view)

Derived in memory from the authoritative IsolatedWorkspaceRecord for a call's workstream:

- Virtual root `/workspace` → `workspacePath`.
- For each `roBinds` entry: `/workspace/<dest>` → canonical host source (read-only).
- Global configured roots (`getConfig().roots`) are hidden.
- Each resolution reports `readOnly: boolean` (workspace readOnly or path under a roBind mount).
- Errors and results use `/workspace/...` paths only; symlinks inside a copied workspace resolve within the copied tree (internal symlinks dereferenced to target contents at materialization; escaping symlinks fail `symlink_escape`).

### Workstream extensions

Add to the workstream row durable schema (`src/main/workstreams.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolatedWorkspaceRecord \| null`, default `null` | Authoritative record present for isolated workstreams. |
| `claimToken` | `string \| null`, default `null` | High-entropy token in format `ct_` + base64url(32 random bytes) (46 characters), generated for app-provisioned workstreams under strict admission; retained across recovery/replacement; omitted from `workstreamStatus()` / read APIs and redacted from session recordings and the Activity log (`src/main/logger.ts`). |
| `workspace` | string \| null | For an isolated workstream, `/workspace` (virtual root/base). `workstreamWorkspace()` returns `/workspace`; relative paths and rules-gate `<workspace>/AGENTS.md` resolve through the isolation view. |

Authenticated `GET /workstreams`: isolated rows derive `canonicalWorkspace` from the isolation record (`workspacePath`) when `active`/`retained` and never call `resolvePath(getConfig().roots, row.workspace)`; `workspaceError` is reported only for failed/unavailable isolation, and `isolation` is included (never `claimToken`).

Task row extension (`src/main/scheduled/tasks.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolationSpec \| null`, default `null` | Validated by `POST /recurring-tasks/set` without materializing; rejected together with `workspace` (`mutually_exclusive_workspace_isolation`). |

Scheduled run extension (`src/main/scheduled/runs.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolatedWorkspaceRecord \| null`, default `null` | Derived projection/reference of the workstream's authoritative isolation record; updated by the workstream lifecycle owner in the defined order and exposed on `GET /recurring-tasks/run`; terminal closure keeps to the final state after the workstream row is deleted. |

Config extension (`src/shared/types.ts`, `src/main/config.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `requirePreProvisionedWorkstreams` | boolean, default `false` | Profile config; strict admission for Core `workstream` and claim tokens when true. |

## Relationships and authority

- **Workstreams own claims, admission and isolation lifecycle.** `workstreams.ts`/`isolation.ts` own `claimToken`, strict admission checks, the authoritative workstream isolation record, transition evidence writes, cleanup/retain and startup reap ownership checks. The scheduled run stores only the derived projection/reference updated by that owner; tool enforcement always reads the workstream's authoritative record.
- **Runs and tasks.** A scheduled task stores a validated `IsolationSpec`. Each occurrence/run materializes a fresh `<isolated-root>/<run-id>/workspace`; `GET /recurring-tasks/run` returns the run's derived `isolation` view (including `state`, `enforcement`, `rootPath` when retained/active; never `claimToken`), consistent with `GET /workstreams`.
- **Bridge/control plane.** `POST /workstreams/start` accepts `isolation`, validates it, probes bwrap, materializes a fresh workstream directory, stores the record (`workspace = "/workspace"`), opens the chat with a setup instruction carrying `claim_token` under strict admission, and exposes isolation status on `GET /workstreams`. `POST /workstreams/cleanup-isolation` deletes a retained workspace and records `cleaned` (200), returns 404 `workstream_not_found` for unknown/unisolated workstreams, and returns 409 `workstream_active` while calls are in flight or the workstream is not terminal/retained. A cleaned isolated workstream refuses later explicit `workstream(action="continue")` with `isolated_workspace_cleaned`; a fresh isolated launch is required for new work. Because `claim_token` changes the model-visible `workstream` tool schema, deployment acceptance requires refreshing the ChatGPT custom app connector and observing a new chat's `workstream(action="continue", claim_token=...)` call with `connectorSchema` current (`AGENTS.md` §6); local MCP checks are supplementary.
- **Tools.** `read`, `view_image`, `find`, `apply_patch`, `exec_command`, `write_stdin`, nested `exec`, `session` and `agents` derive isolation from the admitted call's workstream record. Model-facing schemas never accept isolation host paths or overrides; isolated `session` and `agents` calls are always refused.
- **Recording and Activity log.** Session recording redacts `claim_token` arguments and any recorded claim token value (`ct_` plus 43 base64url characters); the Activity log (`src/main/logger.ts`) explicitly masks the claim-token format (`ct_***`) and any known active claim token; tool results continue to show only `/workspace` virtual paths for isolated workstreams. The removed logger rationale (stderr echo, listener error handling, redaction backstop) is preserved in `docs/design-notes/src/main/logger.ts.md` (`AGENTS.md` §3).
