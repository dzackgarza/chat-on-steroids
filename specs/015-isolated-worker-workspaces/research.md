# Research — Feature 015 Isolated Worker Workspaces

**Specification**: [spec.md](spec.md) | **Date**: 2026-12-15

## Decisions

### D1. Sandbox: Anthropic sandbox-runtime

- **Decision**: Confine commands with Anthropic's open-source [sandbox-runtime](https://github.com/anthropics/sandbox-runtime), package `@anthropic-ai/sandbox-runtime`, pinned to `0.0.84` in `package.json`. The Rust service writes one settings file for each isolated workspace and starts the package's command with it. It contains no bubblewrap arguments of its own. This replaces the launcher of 2026-12-15 (`src/main/isolation.ts`), which was generalized from `dzackgarza/coordinator@1649cb1`.
- **Rationale**: The owner chose the package in place of a launcher written directly on bubblewrap ([ai#199](https://github.com/dzackgarza/ai/issues/199#issuecomment-8008765195), 2026-12-23). On Linux it runs bubblewrap itself and adds a filtering network proxy, seccomp filters and a validated configuration.
- **Settings**: `denyRead: ["/"]`; `allowRead`: `/usr`, `/etc/ld.so.cache`, the package directory, the workspace, its `home` directory and each `roBinds` source; `allowWrite`: `home`, and the workspace when `readOnly` is false; `allowedDomains: []`. Without the package directory, no command starts. The settings file is beside the workspace, where the command cannot read it.
- **Network**: denied. A worker with network access can fetch the excluded files from their public repository.
- **Observed on 2026-12-24** (release 0.0.84, laptop): a command read a workspace file and a linked reference directory. An excluded file, an absolute link to it and the settings file did not exist for it. Writes to the reference directory and to a read-only workspace failed with "Read-only file system". A request to a web site failed. The exit code, standard input and a terminal passed through. A stop of the process group ended the command. A command took about 0.2 seconds more, and the first one 3 seconds.
- **Limits**: The package is a beta research preview and its settings format can change, so the version is pinned. Its own temporary directory must have a short path, because it makes a Unix socket there; the command gets `HOME` and `TMPDIR` in `home`. It does not limit the quantity of data that a command writes.
- **Alternatives considered**: a launcher written directly on `bwrap`: repeats work that the package maintains; rejected. Docker: heavier than the request and not available to app workers. `chroot`: requires root.

### D2. Where bwrap wraps processes

- **Decision**: Wrap the spawned command in `src/main/codex/unified-exec.ts` by adding an explicit sandbox launch descriptor to `ExecCommandRequest` / `SpawnParams`. The descriptor supplies the executable (bwrap), its arguments, the host cwd (safe directory such as the isolated root) and a cleared/rebuilt environment; bwrap's `--chdir` selects the in-namespace workdir. `write_stdin` continues the already-confined process. The direct `apply_patch` interception inside `exec_command` uses the same isolated file-tool checks.
- **Rationale**: `UnifiedExecProcess.spawn` is the single owner of child_process/pty creation, streams, exit status and ownership. Passing the wrapped argv there preserves pty support, output handling and cancellation. Wrapping at the shell-string level would lose argv fidelity and environment control.
- **Alternatives considered**:
  - Prefix the shell command with `bwrap ...`: breaks argument quoting, exit code and PTY behavior; rejected.
  - Separate shell execution path for isolated workstreams: duplicates process ownership and stream handling; rejected.
- **Fail-closed probe**: before opening a chat or materializing, run `bwrap` with a minimal read-only probe command (for example `/usr/bin/true`) using the same unprivileged flags; any spawn/exit failure or non-Linux platform returns `isolation_unavailable`.

### D3. `/workspace` paths and host file tools

- **Rust service**: sandbox-runtime does not give a directory a second path. The worker gets the actual path of its isolated directory, as an ordinary workstream does, and `/workspace` in these documents is the short name of that path. Each `roBinds` destination is a symbolic link in the workspace to its source. The file tools use the service's existing folder check with two kinds of folder: the workspace, and the read-only `roBinds` sources. The remainder of this decision describes the TypeScript implementation.

#### Virtual `/workspace` paths and host file tools

- **Decision**: An isolated workstream exposes a single virtual root `/workspace` mapped to `<isolated-root>/<id>/workspace`, stores `/workspace` as its virtual workspace/base, and derives `workstreamWorkspace()`/relative base from it. `roBinds` entries are virtual sub-mounts under `/workspace/<dest>` mapped to their canonical host sources. Resolution for an isolated call uses an isolation-aware view: global configured roots (`getConfig().roots`, with `sandbox.ts::realRoot`/`resolvePath` alias semantics) are invisible, paths outside `/workspace` fail, and each resolved result carries whether it is in a read-only region (`readOnly` workspace or any `roBinds` subtree). All file tools (`read`, `view_image`, `find`, `apply_patch`), `apply_patch` interception and the `kernel.ts` rules-gate `resolveReal` callback use this view; `GET /workstreams` derives `canonicalWorkspace` from the isolation record for isolated rows without calling `resolvePath(getConfig().roots, row.workspace)`; model-facing headers and errors show `/workspace/...` only.
- **Rationale**: The accepted spec requires host file tools and `exec_command` to observe the same tree and model-facing paths under `/workspace`. Reusing `resolvePath` containment/canonicalization with a synthetic root and sub-mount table preserves the existing symlink-escape defenses.
- **Alternatives considered**:
  - Copy `roBinds` into the materialized workspace: duplicates large reference trees and changes snapshot semantics; rejected by the accepted design (roBinds are mounts).
  - Restrict only `exec_command` and leave `read`/`apply_patch` on global roots: leaks excluded files and host paths; rejected.
  - Build a separate resolver from scratch: duplicates containment logic; rejected.

### D4. Strict pre-provisioned admission and claim tokens

- **Decision**: Add profile config `requirePreProvisionedWorkstreams` (boolean, default `false`) to `Config` and `config.ts`. Add a nullable durable `claimToken` in the fixed format `ct_` + base64url(32 random bytes) (46 characters) to each workstream provisioned by an app launch when strict admission is enabled. Generate it in `reserveWorkstream`/`reserveRunWorkstream`/`startWorkstream` paths used by app launches; keep it across same-workstream recovery/replacement and rotate only when a new workstream/execution is provisioned. Add `claim_token` to the `workstream` tool's `continue` input; under strict mode `continue` rejects a missing/mismatched token with `invalid_claim_token`, and the setup tool refuses `action="start"` with `workstream_start_disabled`. Every app-provisioned launch setup instruction includes `claim_token="..."` in the `workstream` continue call. Read APIs omit the field.
- **Rationale**: The accepted design chose server-side admission on the single Core connector because a second connector does not stop an isolated chat from calling ordinary Core. Storing a random token beside the workstream claim keeps one authority (`workstreams.ts`) and works with existing durable state.
- **Alternatives considered**:
  - Derive tokens from an HMAC of a config secret: needs a new secret and still requires per-workstream mapping/rotation on replacement; rejected as unnecessary.
  - Per-connector/per-chat disable flag: unverified external capability (Constitution §III); rejected.
  - Keep claim tokens only in memory: loses recovery/replacement instructions across restart; rejected.

### D5. Durable isolation record, transition evidence and cleanup

- **Decision**: The workstream row owns the authoritative `isolation` record (`IsolatedWorkspaceRecord`) for all launches, including `/recurring-tasks` runs; the scheduled run stores only a derived projection/reference updated by the same workstream lifecycle owner in a defined order (materialize/probe before open; workstream transition first, then run projection/final closure snapshot; `GET /workstreams` reports the live row and `GET /recurring-tasks/run` retains the projected terminal state after row deletion). The record holds state `provisioning | active | retained | cleaned | failed`, `enforcement: strict | cooperative`, `rootPath`, `workspacePath`, `readOnly`, `roBindDests`, `spec`, timestamps and `stageStartedAt`. Every transition appends durable evidence with time, source/cause, raw facts and `stageMs` (stage duration): scheduled runs use the existing run evidence JSONL via a dedicated `runs.ts::noteIsolationTransition` writer with `EvidenceSource` including `"isolation"` in `src/main/scheduled/states.ts`; other app-provisioned launches use `<durableRoot>/workstreams-evidence.jsonl`. Materialization writes a fresh directory `<isolated-root>/<id>/workspace`; failure deletes partial output and records `failed`. Terminal completion with `cleanup: on_finish` deletes the directory only when `runningToolCallsForWorkstream(id) === 0`, then sets `cleaned`; `retain` sets `retained` and exposes `rootPath` only on authenticated control-plane status. `POST /workstreams/cleanup-isolation` deletes a retained directory and sets `cleaned`. Daemon startup reaps unreferenced directories under `<isolated-root>` after `restoreWorkstreams` and `restoreRuns`.
- **Rationale**: Explicit named states, one authority and append-only transition evidence match Constitution §III/§VI/§VII and the existing `endRunWorkstream` in-flight check (`runningToolCallsForWorkstream`). `<isolated-root>` lives under `durableRoot()` (`<userData>/state/isolated-workspaces`), which is local and not Dropbox-synced.
- **Alternatives considered**:
  - A background TTL sweeper: not requested and adds timing-dependent failure; rejected.
  - Delete on `workstream done` unconditionally: races in-flight calls and loses retained output; rejected.
  - A separate durable registry file: duplicates workstream/run state; rejected.
  - Storing only the latest state/timestamps: violates Constitution §VII transition evidence and stage-duration obligation; rejected.

### D6. Validation, copy exclusions and symlink safety

- **Rust service**: `rsync -a` copies each source, with one `--exclude` for each pattern. A pattern that contains `/` gets a leading `/`, which anchors it at the source. Symbolic links stay links. The sandbox and the folder check refuse a link that leads outside, so `symlink_escape` is not necessary. A missing `rsync` gives `isolation_unavailable`. The service has no pattern matcher or recursive copy of its own. The remainder of this decision describes the TypeScript implementation.

- **Decision**: Validate isolation at `POST /workstreams/start` and `POST /recurring-tasks/set` without creating directories: `mode` closed enum `"bwrap"` (malformed/unknown fields fail `invalid_isolation_spec`), `copy` non-empty, `source` is an existing directory that canonicalizes inside existing configured roots (`getConfig().roots`, never adding approvals), normalized relative `dest` with no `..`/leading `/` and no overlapping prefixes across `copy`/`roBinds`. Exclusion patterns are case-sensitive against the source-relative POSIX path using `globToRegExp` (`*`, `?`, `**`); a pattern with no `/` also matches basename at any depth; matching directories prune their subtree. Symlinks whose canonical target is inside the entry's canonical source are copied as their target contents (internal symlink handling); any symlink escaping that source fails `symlink_escape` deleting the partial workspace. Reject simultaneous `workspace` and `isolation` with `mutually_exclusive_workspace_isolation`.
- **Rationale**: Matches the accepted spec and reuses the repository's glob grammar (`src/main/search.ts`) without a new dependency; directory-only sources and deterministic symlink copying leave no host path in the materialized tree.
- **Alternatives considered**:
  - `copyFile` default dereference: would follow a symlink out of the source; rejected.
  - `cp -a` shell-out: harder to enforce symlink checks, exclusions and exact error codes; rejected.
  - Using the configured roots union as source authority: would implicitly widen approvals; rejected.
  - File sources: evidence files are selected inside a copied directory; file-source destination ambiguity removed by directory-only sources; rejected.

### D7. Session and spawn containment

- **Decision**: In the `session` tool handler and `agents` tool handler, inspect the current call's workstream isolation record. Always refuse `session` with `isolated_session_denied` and `agents` with `isolated_spawn_denied`; model-facing `agents` input never accepts isolation paths or overrides. No spawn-inheritance path exists.
- **Rationale**: The handlers already own call context and current workstream; model schemas must not expose host-path provisioning (Constitution §I), and removing optional escapes keeps structural exclusion simple and matches the owner request.
- **Alternatives considered**: prompt-level restriction; rejected (enforcement belongs in code). Optional session-lookup or spawn opt-in switches; rejected because they re-expose answer keys / create shared-workspace lifetime obligations no story requires.

## Open questions

None. Decisions required by the specification are resolved from the accepted design, repository code and the prior run.
