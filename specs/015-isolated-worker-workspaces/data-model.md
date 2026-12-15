# Data Model — Feature 015 Isolated Worker Workspaces

## Entities

### IsolationSpec (caller-supplied, control-plane only)

Accepted as optional `isolation` on `POST /workstreams/start` and `POST /recurring-tasks/set`.

| Field | Type | Rules |
| --- | --- | --- |
| `mode` | `"bwrap"` | Required closed enum; any other value rejected. |
| `readOnly` | boolean, default `true` | When true the materialized workspace is mounted read-only and `apply_patch` is refused. |
| `copy` | non-empty array of `{ source: string, dest: string, exclude?: string[] }` | Each `source` must exist and canonicalize inside an existing `approvedRoots` root. Each `dest` is a normalized relative POSIX path with no leading `/`, no `..`, no empty/`.` segments, and no overlapping prefix with another `copy` or `roBinds` dest. `exclude` entries are matched against the source-relative path using the repository's `globToRegExp` grammar (`*`, `?`, `**`). |
| `roBinds` | array of `{ source: string, dest: string }`, default `[]` | Same source and dest rules as `copy`; mounted read-only in bwrap and enforced read-only by host file tools. |
| `cleanup` | `"on_finish" \| "retain"`, default `"on_finish"` | Selects terminal cleanup behavior. |
| `allowSessionLookup` | boolean, default `false` | Allows `session` tool when true; otherwise refused with `isolated_session_denied`. |
| `allowSpawn` | boolean, default `false` | Allows `agents` spawn when true with inherited isolation; otherwise refused with `isolated_spawn_denied`. |
| `allowCooperativeMode` | boolean, default `false` | Required true to run an isolated launch when `requirePreProvisionedWorkstreams` is false. |

Validation never creates a directory. Source canonicalization uses the existing `resolvePath` / realpath containment checks. The daemon never adds an approved root from control-plane isolation input.

### IsolatedWorkspaceRecord

Durable execution record. Stored on the workstream row for `POST /workstreams/start` and on the scheduled run for `POST /recurring-tasks` runs; reported through authenticated `GET /workstreams` and `GET /recurring-tasks/run`.

| Field | Type | Rules |
| --- | --- | --- |
| `state` | `"provisioning" \| "active" \| "retained" \| "cleaned" \| "failed"` | Explicit named state (closed set). |
| `enforcement` | `"strict" \| "cooperative"` | `strict` when `requirePreProvisionedWorkstreams` was true at launch, otherwise `cooperative` (only when `allowCooperativeMode: true`). |
| `rootPath` | string | Host path `<isolated-root>/<id>` (for example `<userData>/state/isolated-workspaces/<id>`). Exposed only on authenticated control-plane status; never model-facing. |
| `workspacePath` | string | `rootPath + "/workspace"` (convenience; same visibility). |
| `readOnly` | boolean | Effective read-only mode. |
| `roBindDests` | string[] | Normalized virtual dests under `/workspace`, used by host file-tool read-only enforcement. |
| `spec` | IsolationSpec | Retained copy for recovery, replacement and spawn inheritance. |
| `createdAt`, `updatedAt`, `cleanedAt` | number/null | Millisecond timestamps. |

State transitions:

- `provisioning` → `active` after bwrap probe and materialization succeed and the chat/run opens.
- `provisioning` → `failed` on validation/materialization/probe failure; partial directory deleted.
- `active` → `cleaned` when `cleanup: on_finish` terminal cleanup runs after in-flight calls settle.
- `active` → `retained` when `cleanup: retain` terminal condition is reached.
- `retained` → `cleaned` after `POST /workstreams/cleanup-isolation`, workstream/run deletion, or explicit cleanup.
- Same-chat recovery and deep replacement preserve the record and directory through `active`; no cleanup occurs during replacement.

### IsolationView (per-call resolution view)

Derived in memory from an IsolatedWorkspaceRecord for a call's workstream:

- Virtual root `/workspace` → `workspacePath`.
- For each `roBinds` entry: `/workspace/<dest>` → canonical host source (read-only).
- Global `approvedRoots` are hidden.
- Each resolution reports `readOnly: boolean` (workspace readOnly or path under a roBind mount).
- Errors and results use `/workspace/...` paths only.

### Workstream extensions

Add to the workstream row durable schema (`src/main/workstreams.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolatedWorkspaceRecord \| null`, default `null` | Present for isolated workstreams. |
| `claimToken` | `string \| null`, default `null` | High-entropy per-workstream token generated when app launches provision under strict admission; retained across recovery/replacement; omitted from `workstreamStatus()` / read APIs and redacted in recorder output. |

Task row extension (`src/main/scheduled/tasks.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolationSpec \| null`, default `null` | Validated by `POST /recurring-tasks/set` without materializing; rejected together with `workspace` (`mutually_exclusive_workspace_isolation`). |

Scheduled run extension (`src/main/scheduled/runs.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `isolation` | `IsolatedWorkspaceRecord \| null`, default `null` | Created per run from the task's specification; updated through lifecycle and reported on `GET /recurring-tasks/run`. |

Config extension (`src/shared/types.ts`, `src/main/config.ts`):

| Field | Type | Rules |
| --- | --- | --- |
| `requirePreProvisionedWorkstreams` | boolean, default `false` | Profile config; strict admission for Core `workstream` and claim tokens when true. |

## Relationships and authority

- **Workstreams own claims and admission.** `workstreams.ts` owns `claimToken`, strict admission checks, workstream isolation record and lifecycle state. The scheduled run record owns its per-run isolation projection and delegates workspace recovery to the workstream.
- **Runs and tasks.** A scheduled task stores a validated `IsolationSpec`. Each occurrence/run materializes a fresh `<isolated-root>/<run-id>/workspace`; `GET /recurring-tasks/run` returns the run's `isolation` record (including `state`, `enforcement`, `rootPath` when retained/active; never `claimToken`).
- **Bridge/control plane.** `POST /workstreams/start` accepts `isolation`, validates it, probes bwrap, materializes a fresh workstream directory, stores the record, opens the chat with a setup instruction carrying `claim_token` under strict admission, and exposes isolation status on `GET /workstreams`. `POST /workstreams/cleanup-isolation` deletes a retained workspace.
- **Tools.** `read`, `view_image`, `find`, `apply_patch`, `exec_command`, `write_stdin`, nested `exec`, `session` and `agents` derive isolation from the admitted call's workstream record. Model-facing schemas never accept isolation host paths or overrides.
- **Recorder.** Session recording redacts `claim_token` arguments and any recorded claim token value; tool results continue to show only `/workspace` virtual paths for isolated workstreams.
