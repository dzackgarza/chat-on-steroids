# Quickstart — Feature 015 Isolated Worker Workspaces

## Prerequisites

- Linux host with `node`, `rsync`, `bwrap`, `socat` and `rg` on `PATH` and unprivileged user namespaces enabled. The dependencies of `package.json` are installed; they include `sandbox-runtime`.
- The Rust toolchain of the service and the test dependencies from `just test-prepare`.
- No ChatGPT account, Chrome, or upstream send is required for local isolation acceptance; the independent oracle is the real `sandbox-runtime` process, real filesystem and real MCP endpoint.

## Focused checks

Run one case at a time with the repository focus recipe (60-second bound):

```bash
just test-isolation CASE
```

The cases are the test functions of `service/tests/isolation.rs`. Use the exact name of one case:

| Case | Shows |
| --- | --- |
| `validation` | validation; both `workspace` and `isolation`; no directory |
| `copy_and_exclusions` | copy, exclusions, a link that leads outside does not resolve |
| `confinement` | real `sandbox-runtime`: outside files, read-only workspace and `roBinds`, network, `HOME` and `TMPDIR`, `write_stdin` |
| `file_tools` | `read`, the rules check, the approved folders of the call, host sources unchanged |
| `refused_session_and_agents` | refused `session` (nested) and `agents` (direct and nested) |
| `claim_tokens` | missing, wrong and correct token; refused `start`; no token in the status |
| `launching` | one directory for each run of a task; status, evidence and message |
| `launching_without_sandbox` | `isolation_unavailable`; no chat and no directory |
| `scheduled_occurrence` | a timer signal gives the occurrence its own directory |
| `finished_run` | a run that ends without `done`: `on_finish` removes, `retain` keeps, the cleanup route removes |
| `lifecycle_and_cleanup` | `on_finish`, `retain`, cleanup route, running command, evidence, mode `0600` |
| `replacement_keeps_workspace` | a second claim with the same token keeps the directory and the state; the first claim is refused |
| `restart_removes_unowned_directory` | restart removes an unowned directory and keeps `active` and `retained` |
| `cooperative_admission` | `strict_admission_required` and `cooperative` |
| `ordinary_beside_isolated` | an ordinary workstream beside an isolated one; a token of the other is refused |

Broader verification at the milestone:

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
