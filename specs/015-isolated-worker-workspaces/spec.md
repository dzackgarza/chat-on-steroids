# Feature Specification: Isolated Worker Workspaces

**Feature Branch**: `015-isolated-worker-workspaces`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Owner request (2026-12-15): Generalize the Bubblewrap setup used for Freebuff (`dzackgarza/coordinator` at revision `1649cb1`, `worker_sandbox.py`) and integrate it as an option in `chat-on-steroids` to deploy a worker into an entirely new custom/bespoke workspace containing only caller-chosen copied subtree(s), making it structurally impossible to read an "answer key" (e.g., laundering prior reviews or reading private files outside the workspace).

## Design Rationale and Precedent

This specification formalizes the independently accepted product design in run `70beff7a` (`product-design.md` Revision 3, accepted in `design-review-3.md`).

- **Why existing controls are insufficient:** Today in `chat-on-steroids`, `src/main/sandbox.ts` checks file tools only against the configured approved roots (`getConfig().roots` in `src/main/config.ts`, with canonical alias containment in `src/main/sandbox.ts::realRoot`/`resolvePath`), `exec_command` executes directly in the host shell without filesystem confinement (`docs/tool-surface.md`), `session` searches across all recorded sessions, and `workstream(action="start")` is unscoped on Core (`README.md`). A worker with shell access can read sibling directories, prior audit reports, private tests, or other repos.
- **Why server-side strict admission on Core rather than a second connector:** Publishing a second `Isolated Core` connector while ordinary `Core` remains enabled on the same ChatGPT account still allows an isolated chat to call ordinary `Core`'s `workstream(action="start")` on turn 1, and Chat On Steroids has no verified ChatGPT per-chat connector-disable mechanism (Constitution §III). Server-side strict admission (`requirePreProvisionedWorkstreams` + unguessable per-provisioning `claimToken`) closes both `workstream(action="start")` and `workstream(action="continue")` name-guessing on the single existing Core connector while allowing ordinary pre-provisioned workstreams to coexist concurrently.
- **Precedent:**
  1. `dzackgarza/coordinator` at revision `1649cb1` (`worker_sandbox.py` and `specs/005-restricted-command-transport/plan.md`): unprivileged Linux `bwrap` (`--unshare-user --unshare-pid --unshare-ipc --unshare-uts --disable-userns --new-session --die-with-parent --clearenv --remount-ro /`) with read-only OS runtime, ephemeral `/tmp` and `$HOME`, explicit mounts, and `--chdir /workspace`.
  2. Bubblewrap (`containers/bubblewrap`, `bwrap(1)`): private mount namespace where unmounted host paths return `ENOENT`.
  3. Docker `COPY` vs. `--mount type=bind,readonly`: subtree copy with exclusions gives snapshot isolation and omits answer-key files; optional read-only binds avoid duplicating large static reference trees.
  4. Capability-token admission (matching Chat On Steroids' existing secret-tokenized MCP endpoint model in `README.md`): holding an unguessable capability token grants access solely to its pre-provisioned workstream.
  5. OpenAI Codex CLI Linux sandbox (`codex-rs/linux-sandbox`) and Anthropic Claude Code sandboxing: Linux `bwrap` confinement around shell commands while preserving normal tool ergonomics.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Isolated Read-Only Review One-Shot (Priority: P1)

An operator or local orchestrator running a profile with `requirePreProvisionedWorkstreams: true` registers and runs a one-shot worker (e.g., an independent Spec Kit reviewer) with an `isolation` specification that copies only selected subtrees and evidence files into a fresh bespoke workspace — explicitly excluding prior review artifacts — and mounts selected reference directories read-only. The worker completes its review inside `/workspace` and is structurally unable to read excluded files, host directories outside `/workspace`, other recorded sessions, or other workstreams. When the run reaches terminal completion, the bespoke workspace is removed automatically.

**Why this priority**: Directly delivers the owner's primary goal — making it structurally impossible by design for a worker to read an "answer key" or launder prior work.

**Independent Test**: On a Linux host with `bwrap` and `requirePreProvisionedWorkstreams: true`, register a recurring task with `isolation` (`readOnly: true`, `copy` with `exclude: ["audit-*.md", "state.json"]`, `roBinds`, `cleanup: "on_finish"`), trigger a run, and verify through real MCP calls (`read`, `apply_patch`, `exec_command`, `session`, `workstream`) that `/workspace` contains only the selected non-excluded files, excluded/host paths return `ENOENT`, writes fail in both `apply_patch` and `exec_command` (`EROFS`), `session` and `workstream(action="start")` and cross-workstream `workstream(action="continue")` are refused, and the materialized directory is deleted after terminal completion.

**Acceptance Scenarios**:

1. **Given** a profile with `requirePreProvisionedWorkstreams: true`, `bwrap` available, and a host directory containing `request.md` and `audit-1.md` inside an approved root, **When** the caller calls `POST /recurring-tasks/set` with `isolation` copying that directory with `exclude: ["audit-*.md"]` and `readOnly: true`, **Then** the task is validated and saved without materializing any directory on disk.
2. **Given** that saved task, **When** `POST /recurring-tasks/run` starts Run 1, **Then** the daemon materializes `<isolated-root>/<run-1-id>/workspace` containing `request.md` and omitting `audit-1.md`, generates an unguessable `claimToken` (omitted from `GET /recurring-tasks/run` and `GET /workstreams`), and supplies the `workstream(action="continue", workstream=..., claim_token=...)` setup to the chat.
3. **Given** the worker has claimed its isolated workstream, **When** it attempts to read `/workspace/evidence/audit-1.md` or `/home/<user>` via `read` or `exec_command`, **Then** both fail because those paths do not exist in the worker's workspace or `bwrap` namespace (`ENOENT`).
4. **Given** the same isolated worker, **When** it calls `apply_patch`, runs a shell write in `exec_command`, calls `session(action="search")`, calls `workstream(action="start")`, or calls `workstream(action="continue")` naming another active workstream without that workstream's `claimToken`, **Then** every one of those attempts is refused with its explicit typed error (`isolated_read_only` / `EROFS`, `isolated_session_denied`, `workstream_start_disabled`, `invalid_claim_token`).
5. **Given** the run completes (or fails terminally) and all in-flight tool calls settle, **When** `cleanup` is `"on_finish"`, **Then** the daemon deletes `<isolated-root>/<run-1-id>` and records `isolation.state = "cleaned"`.
6. **Given** Run 1 has finished, **When** `POST /recurring-tasks/run` starts Run 2 of the same task, **Then** a fresh `<isolated-root>/<run-2-id>/workspace` and fresh `claimToken` are materialized from current host sources with no leftover state from Run 1.

---

### User Story 2 - Isolated Writable Worker with Retained Output and Read-Only Reference Binds (Priority: P2)

An operator commissions a writable worker via `POST /workstreams/start` with `isolation` (`readOnly: false`, `copy` of editable subtrees, `roBinds` for large read-only reference trees, `cleanup: "retain"`). The worker edits files in `/workspace/<copy-dest>` via `apply_patch` and `exec_command` without modifying the original host source tree, cannot write into `/workspace/<roBind-dest>` via either `apply_patch` or `exec_command`, and after completion the operator inspects the retained host workspace path from `GET /workstreams` and deletes it via explicit cleanup.

**Why this priority**: Enables isolated implementation/experiment workers that need to edit copied subtrees and read large reference trees without copying gigabytes or mutating live repositories.

**Independent Test**: Launch a workstream via `POST /workstreams/start` with `readOnly: false`, one copied subtree, one `roBind`, and `cleanup: "retain"`; verify edits succeed on `/workspace/<copy-dest>` while host sources stay unchanged, writes to `/workspace/<roBind-dest>` fail in both `apply_patch` and `exec_command`, `GET /workstreams` exposes the retained host path after release/completion, and `POST /workstreams/cleanup-isolation` deletes it and transitions `isolation.state` to `"cleaned"`.

**Acceptance Scenarios**:

1. **Given** an isolated writable workstream with `copy: [{ source: S_edit, dest: "pkg" }]` and `roBinds: [{ source: S_ref, dest: "ref" }]`, **When** the worker modifies `/workspace/pkg/file.ts` via `apply_patch` and creates `/workspace/pkg/out.txt` via `exec_command`, **Then** both changes appear inside the materialized workspace and `S_edit` on the host is unchanged.
2. **Given** the same workstream, **When** the worker attempts to modify `/workspace/ref/item.txt` via `apply_patch` or `exec_command`, **Then** `apply_patch` refuses with `isolated_read_only` and `exec_command` fails with `EROFS`.
3. **Given** `cleanup: "retain"`, **When** the worker releases its claim (`workstream(action="done")`) or the run ends, **Then** the workspace remains on disk with `isolation.state = "retained"` and its host path is reported to the authenticated local caller on `GET /workstreams` (never exposed to model-facing tool outputs).
4. **Given** a retained isolated workspace, **When** the local caller invokes `POST /workstreams/cleanup-isolation` for that workstream (or deletes the workstream), **Then** the materialized directory is deleted and `isolation.state` becomes `"cleaned"`.

---

### User Story 3 - Coexistence with Ordinary Workstreams and Fail-Closed Safety (Priority: P3)

Ordinary unconfined workstreams and interactive desktop usage continue working without regression, while any misconfigured or unsupported isolated launch fails closed before opening a chat or leaking resources.

**Why this priority**: Preserves existing operator workflows (Constitution §I) and guarantees that errors never silently downgrade isolation (Constitution §III).

**Independent Test**: Verify that (a) with `requirePreProvisionedWorkstreams: true`, an ordinary control-plane workstream (without `isolation`) runs concurrently alongside an isolated workstream using its own `claimToken`; (b) with `requirePreProvisionedWorkstreams: false`, interactive `workstream(action="start")` works unchanged while isolated launches fail with `strict_admission_required` unless `allowCooperativeMode: true` is explicitly passed; (c) missing `bwrap`, out-of-root sources, escaping symlinks, and simultaneous `workspace` + `isolation` all fail closed with no chat opened and no directory left behind.

**Acceptance Scenarios**:

1. **Given** `requirePreProvisionedWorkstreams: true`, **When** an operator launches an ordinary workstream (omitting `isolation`) via `POST /workstreams/start` alongside an isolated workstream, **Then** both run concurrently on the single Core connector, each authorized by its own `claimToken`, and the isolated worker cannot claim the ordinary workstream.
2. **Given** `requirePreProvisionedWorkstreams: false` (default), **When** a caller requests an isolated launch without `allowCooperativeMode: true`, **Then** the request is refused with `strict_admission_required` and no chat or workspace is created.
3. **Given** `requirePreProvisionedWorkstreams: false`, **When** a caller explicitly sets `isolation.allowCooperativeMode: true` on a Linux host with `bwrap`, **Then** the isolated workspace and `bwrap` confinement are provisioned, and `GET /workstreams` / `GET /recurring-tasks/run` explicitly report `isolation.enforcement = "cooperative"` (rather than `"strict"`).
4. **Given** a host where `bwrap` is missing or cannot create an unprivileged namespace, **When** any isolated launch is requested, **Then** launch fails closed with `isolation_unavailable` before opening a chat or leaving a workspace directory behind.
5. **Given** a `copy` subtree containing a symlink whose canonical target lies outside that `copy` entry's canonical `source` directory, **When** materialization runs, **Then** materialization fails closed with `symlink_escape`, deletes any partially created directory, and opens no chat.

---

### Edge Cases

- **Simultaneous `workspace` and `isolation`:** Supplying both `workspace` and `isolation` on `POST /workstreams/start` or `POST /recurring-tasks/set` is rejected with `mutually_exclusive_workspace_isolation`.
- **Overlapping or invalid `dest` paths:** Any `dest` that is absolute, contains `..`, escapes `/workspace`, or collides/overlaps with another `copy` or `roBinds` entry is rejected with `invalid_isolation_dest`.
- **Out-of-root `source` paths:** Any `source` in `copy` or `roBinds` that does not exist, is not an existing directory, or whose canonical path falls outside existing configured roots (`getConfig().roots`, checked through `sandbox.ts::realRoot`/`resolvePath`) is rejected with `invalid_isolation_source`. Control-plane routes never add root approvals.
- **Recovery and deep replacement:** When an isolated run or workstream enters same-chat recovery or deep replacement, the existing materialized workspace and `claimToken` are preserved across recovery until terminal completion and all in-flight tool calls settle (design review `D1`, Constitution §I).
- **Nested `exec` (code mode):** Code-mode `exec` dispatches through `kernel.ts`, so every nested `read`, `apply_patch`, `exec_command`, `session`, and `agents` call inherits the exact same isolated workspace and tool restrictions.
- **Model-initiated `agents action=spawn`:** `agents action=spawn` never accepts host `copy` paths, `roBinds`, or isolation overrides. For isolated workstreams, `agents` is always refused with `isolated_spawn_denied`.
- **Isolated workstream virtual workspace:** An isolated workstream stores `/workspace` as its virtual workspace/base (`workstreamWorkspace()` returns `/workspace`); `GET /workstreams` resolves isolated rows from the isolation record (never `getConfig().roots`), and relative paths and rules-gate `<workspace>/AGENTS.md` resolve through `/workspace`.
- **Invalid specification:** Malformed or unknown `isolation` fields, including modes outside `"bwrap"`, are rejected with `invalid_isolation_spec` before any directory or chat is created.
- **Daemon crash / restart with orphaned workspaces:** On daemon startup, any directory under `<isolated-root>` that does not correspond to an active or `retained` workstream/run record is reaped automatically after both workstream and run records are restored (`LEAK001`, Constitution §VI).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Control-Plane-Only Isolation Provisioning):** The daemon MUST accept an optional `isolation` object on `POST /workstreams/start` and `POST /recurring-tasks/set`, and MUST NOT expose host-path `isolation` provisioning on any model-facing MCP tool (including `agents action=spawn`).
- **FR-002 (Mutual Exclusion with `workspace`):** Supplying both `workspace` and `isolation` on `POST /workstreams/start` or `POST /recurring-tasks/set` MUST be rejected with typed error `mutually_exclusive_workspace_isolation`.
- **FR-003 (Isolation Schema):** The `isolation` object MUST support:
  - `mode`: `"bwrap"` (required; closed enum; unknown/malformed fields rejected with `invalid_isolation_spec`).
  - `readOnly`: boolean (default `true`).
  - `copy`: non-empty array of `{ source: string, dest: string, exclude?: string[] }`.
  - `roBinds`: optional array of `{ source: string, dest: string }` (default `[]`).
  - `cleanup`: `"on_finish" | "retain"` (default `"on_finish"`).
  - `allowCooperativeMode`: boolean (default `false`).
- **FR-004 (Source & Destination Validation):** Every `source` in `copy` and `roBinds` MUST be an existing directory and canonicalize inside the daemon's existing configured roots (`getConfig().roots`, via `src/main/sandbox.ts::realRoot`/`resolvePath`; otherwise fail with `invalid_isolation_source`). Every `dest` MUST be a normalized relative path without `..`, leading `/`, or overlapping target prefixes across `copy` and `roBinds` (otherwise fail with `invalid_isolation_dest`). Malformed specifications fail with `invalid_isolation_spec`.
- **FR-005 (Validation vs. Per-Run Materialization):** `POST /recurring-tasks/set` MUST validate `isolation` without creating directories on disk. Each `POST /recurring-tasks/run` (or scheduled occurrence) and each `POST /workstreams/start` with `isolation` MUST materialize a fresh per-invocation directory `<isolated-root>/<id>/workspace`.
- **FR-006 (Safe Subtree Copy):** Materialization MUST copy each `copy` entry's directory `source` into `<isolated-root>/<id>/workspace/<dest>`, omitting paths matching its `exclude` patterns. Patterns are case-sensitive, match the full source-relative POSIX path, and a pattern without `/` also matches the basename at any depth; a matching directory prunes its subtree. Symlinks whose canonical target lies inside that entry's canonical `source` directory are copied as their target contents (no host absolute path remains in the materialized tree); any symlink resolving outside that source aborts materialization, deletes the partial workspace, and fails with `symlink_escape`.
- **FR-007 (Bubblewrap Confinement for `exec_command` and `write_stdin`):** For an isolated workstream, every `exec_command` / `write_stdin` shell process MUST execute inside Linux `bwrap` using unprivileged namespace isolation generalized from `dzackgarza/coordinator` at revision `1649cb1` (`worker_sandbox.py`): `--unshare-user --unshare-pid --unshare-ipc --unshare-uts --disable-userns --new-session --die-with-parent --clearenv --remount-ro /`, minimal read-only OS runtime (`/usr`, `/bin`, `/lib`, `/lib64`, `/sbin`, `/etc/resolv.conf`, `/etc/ssl/certs`), private `--proc /proc`, `--dev /dev`, `--tmpfs /tmp`, `--tmpfs /worker` (`HOME=/worker`), `--chdir /workspace`, mounting `<isolated-root>/<id>/workspace` at `/workspace` (`--ro-bind` when `readOnly: true`, `--bind` when `readOnly: false`), and mounting each `roBinds` entry with `--ro-bind <canonical-source> /workspace/<dest>`. Host paths outside these mounts MUST NOT exist in the namespace.
- **FR-008 (Fail-Closed `bwrap` Probe):** Before opening a chat or materializing a persistent workspace for an isolated launch, the daemon MUST verify that `bwrap` is present and able to create an unprivileged namespace. On failure (including non-Linux platforms), launch MUST fail closed with `isolation_unavailable` and leave no chat or directory behind.
- **FR-009 (Unified Host File-Tool Enforcement):** For an isolated workstream, `src/main/sandbox.ts` MUST restrict `read`, `view_image`, `find`, and `apply_patch` exclusively to the workstream's materialized `/workspace` and its `roBinds` virtual sub-mounts (global configured roots are invisible to that workstream). When `readOnly: true`, `apply_patch` MUST be refused with `isolated_read_only`. When `readOnly: false`, `apply_patch` MUST still refuse any create, edit, move, or delete targeting a `roBinds` sub-mount with `isolated_read_only`.
- **FR-010 (Model-Facing Path Hygiene):** Model-facing tool results and prompts for an isolated workstream MUST present paths under `/workspace` and MUST NOT leak host filesystem paths (Constitution §V).
- **FR-011 (Cross-Session and Spawn Containment):** For an isolated workstream:
  - `session` calls MUST be refused with `isolated_session_denied`.
  - `agents` calls MUST be refused with `isolated_spawn_denied`.
- **FR-012 (Strict Pre-Provisioned Admission on Core):** The daemon/profile config MUST support `requirePreProvisionedWorkstreams` (boolean, default `false`). When `true`:
  - `workstream(action="start")` on Core MUST be refused with `workstream_start_disabled`.
  - Every app-provisioned chat launch that claims a workstream via `workstream(action="continue")` — explicitly including `POST /workstreams/start`, `POST /recurring-tasks/run`, `makeRun`-backed one-shots, deep-recovery replacement chats, continually driven tasks (`/driven-tasks/...`), and persistent broker worker bootstraps (`agents action=spawn`) — MUST provision and retain an unguessable high-entropy `claimToken` (`ct_` plus base64url encoding of 32 random bytes) for that workstream and include it in that chat's opening connector setup instruction.
  - `workstream(action="continue")` MUST require the matching `claimToken` (otherwise refuse with `invalid_claim_token`).
  - `claimToken` MUST NOT be returned in `GET /workstreams` or `GET /recurring-tasks/run` and MUST be redacted from session recordings and the Activity log (`src/main/logger.ts`).
- **FR-013 (Fail-Closed Admission Check for Isolated Launches):** When `requirePreProvisionedWorkstreams` is `false`, an isolated launch MUST be refused with `strict_admission_required` unless `isolation.allowCooperativeMode: true` is explicitly set. Status responses MUST report `isolation.enforcement` as `"strict"` or `"cooperative"`.
- **FR-014 (Lifecycle, Recovery Preservation, Resource Cleanup and Durable Evidence):** The workstream row is the single authority for an isolated workspace's `IsolatedWorkspaceRecord`; a scheduled run stores only a derived/projected view or reference of that record, updated by the same workstream lifecycle owner in a defined order. Each isolated workspace MUST track explicit named states (`provisioning`, `active`, `retained`, `cleaned`, `failed`) and MUST append a durable transition evidence record with time, source, raw facts and stage duration for every transition (run evidence JSONL for scheduled runs; workstream evidence for other launches). Same-chat recovery and deep replacement MUST preserve the active materialized workspace until terminal completion and settled in-flight calls. When `cleanup` is `"on_finish"`, the daemon MUST delete the workspace on terminal completion once in-flight calls settle; when `"retain"`, the daemon MUST transition to `"retained"`, expose the host workspace path on authenticated `GET /workstreams` / `GET /recurring-tasks/run`, and delete it on `POST /workstreams/cleanup-isolation` or workstream/run deletion. On startup, the daemon MUST reap orphaned directories under `<isolated-root>` not owned by an `active` or `retained` record after restoring workstream and run records.
- **FR-015 (Explicit Non-Goals / Deferred Capabilities):** Unix-socket host-command forwarding (`host-command.py` / `systemd-socket-activate` / `exposedCommands`) and `cc-safety-net` Bash wrapping from `dzackgarza/coordinator` at revision `1649cb1` (`worker_sandbox.py`) are explicitly out of scope for Feature 015.

### Key Entities

- **IsolationSpec:** Caller-supplied declarative isolation configuration (`mode`, `readOnly`, `copy[]`, `roBinds[]`, `cleanup`, `allowCooperativeMode`).
- **IsolatedWorkspaceRecord:** Durable per-workstream/per-run state tracking `state` (`provisioning | active | retained | cleaned | failed`), `enforcement` (`strict | cooperative`), host `rootPath`, `readOnly`, normalized `roBindDests`, and timestamps.
- **WorkstreamClaimToken:** Per-provisioning high-entropy secret authorizing `workstream(action="continue")` when `requirePreProvisionedWorkstreams: true`; never exposed on read APIs.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Zero Answer-Key Leakage):** In a real Linux `bwrap` execution with `requirePreProvisionedWorkstreams: true`, an isolated worker attempting to read an excluded sibling file (e.g. `audit-1.md`), a host file outside `/workspace`, another recorded session via `session`, or another concurrent workstream via `workstream(action="start")` / `workstream(action="continue")` fails on every path with the specified typed error or `ENOENT`.
- **SC-002 (Tool Parity & Read-Only Enforcement):** For both `readOnly: true` and `readOnly: false` (with `roBinds`), `read` and `exec_command` observe the identical `/workspace` tree, host sources remain unmodified by edits in copied subtrees, and writes to read-only workspaces or `roBinds` fail in both `apply_patch` and `exec_command`.
- **SC-003 (Fail-Closed Guarantees):** Missing/unusable `bwrap`, `requirePreProvisionedWorkstreams: false` without `allowCooperativeMode: true`, out-of-root sources, escaping symlinks, and simultaneous `workspace` + `isolation` each reject launch with zero chats opened and zero workspace directories left on disk.
- **SC-004 (Resource Release):** After terminal completion of an `on_finish` isolated run, after explicit cleanup of a `retained` workspace, and after daemon restart with a simulated crash orphan, zero unowned workspace directories remain under `<isolated-root>` (`LEAK001`).
- **SC-005 (Coexistence):** Ordinary pre-provisioned workstreams run concurrently with isolated workstreams under `requirePreProvisionedWorkstreams: true`, and ordinary interactive desktop usage is unchanged when `requirePreProvisionedWorkstreams: false`.

## Assumptions

- Host-level Linux `bwrap` with unprivileged user namespaces is available on headless Linux hosts (such as rack). Non-Linux platforms fail closed for `mode: "bwrap"` rather than emulating isolation.
- `<isolated-root>` lives under the app's local runtime/state directory on local disk (not Dropbox-synced storage) so transient copied workspaces do not trigger cloud sync churn.
- This work unit (`design-source`) produces only the reviewed specification; implementation planning, tasks, and code changes will follow in a separate implementation run once authorized.
