# Run Core independently of the frontend

Implement [#8](https://github.com/dzackgarza/chat-on-steroids/issues/8) against the [service contract](spec.md) on main. The existing desktop and headless entry points both construct runtime state. The service must be usable while the frontend is absent.

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/009-rust-service/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

Use the [service acceptance exercises](../../docs/workstream-execution-contract.md#native-service-boundary). Prepare the build before the bounded process checks. Apply the [declaration contract](spec.md#resources-and-platform-evidence) in T001. Change grants while publishing to differently authorized callers, compare discovery evidence and try a stale action. Check claim-scoped receipts for repeated text and a lost reply with no HTTP request ID, including interrupted and unresolved states. Retain the focused service, privacy and connector evidence on the same inputs.

For the handoff to [direct conversations](../012-direct-conversations/tasks.md), #11 T014 supplies the migrated callers. T010 exercises both clients before T003 removes the old hosts and startup paths. #11 T006 then checks the installed result with those paths gone. The checks use the same service revision and repeat any observation invalidated by the change. #7 owns final cross-host installation.

## Technical context

Use one Rust 2024 binary in `service/`. Use the official MCP SDK and Axum for the [interfaces](contracts/service.md), Tokio for admission, tasks and drain, and local SQLite transactions for [execution identity](data-model.md). Parse credentials, permissions, paths and claims before admitting effects. Keep service lifetime independent of every request. See [ownership choices](research.md). Preserve Core portability. Exercise the native Linux service here.

## Delivery

The first usable result is the real worker command and the administrator's control of that same process. Compile the typed request, authority and receipt boundaries together before running [the process exercise](quickstart.md). Check authorization denials using independent file evidence, command recovery before and after response loss, two clients, real tunnel continuity, explicit disconnect/reconnect, shutdown with children and restart. The existing privacy checks apply to every checkpoint.

Retire duplicate startup and shutdown when moving the real callers. Preserve the administrative and chat operations in #8, including the direct account API under #11, the recorder under #12 and client integration under #23. Verify the consuming paths and remove superseded production entry points. Keep the live deployment running until its replacement can serve those callers. Installation, laptop sleep and release evidence belong to #7.

## Desktop tools (T005)

Serve the [Desktop contract](contracts/desktop.md) from `service/src/computer` as a second surface of `mcp.rs`, with its own address and tool list. Start one `helper.ps1` for both programs. Accept it on the Windows runner of `.github/workflows/ci.yml`, which has an interactive desktop.

## Isolated workspaces (T006)

Serve the [isolation contract](../015-isolated-worker-workspaces/contracts/isolation.md) with `sandbox-runtime` and `rsync`, as [research D1, D3 and D6](../015-isolated-worker-workspaces/research.md) decide. It follows the scheduler (#11 T010) and the replacement of a conversation (#11 T011), because its lifecycle cases use both.

## Workspace repair for #4

The [reviewer failure](https://github.com/dzackgarza/chat-on-steroids/issues/4#issuecomment-7618351130)
recurs in the active connector at 4b11f630e. Git exits with status 128 at the
scratch root before the shell starts. The Rust service completes both commands.
Use [the child's working directory](https://docs.rs/tokio/latest/tokio/process/struct.Command.html#method.current_dir)
and existing terminal ownership on both paths. A check conditional on Git
availability would still scan large checkouts. Like a
[Git contribution hook](https://git-scm.com/docs/githooks#_pre_commit),
the existing Spec Kit reviewer sees one proposed change across editing tools.
It can assess the relevance of a search at the same time.

Repair dispatch, direct and intercepted patches, discovery and instructions
in one task. Run `just test-workspace` with the two isolated Core processes
and Git tracing. Check command output and polling in both directories, the
denials in the [specification](spec.md#review-workspaces) and a real patch
through the current patch provider. Inspect the recorded call and schema.
Compare identical edits made by Core, the shell and an editor. Exercise the
independent contribution review with missing and sufficient evidence for
that same proposal. The Rust patch provider belongs to #15. Verify live
discovery at the coordinated #10 refresh.

## Workspace repair for #18

The [authorized tools milestone](https://github.com/dzackgarza/chat-on-steroids/issues/24)
requires [the same access after relocation](spec.md#relocated-workspaces).
The [original regression](https://github.com/dzackgarza/chat-on-steroids/commit/1313380beaf87cd70ecb3c177dccebd02a675721)
uses two approved parents. Both the old resolver and the initial Rust
`Config::resolve` check containment under the parent chosen by the spelling.
The owner cannot add the parent while a child is already approved.

Keep [the existing owner operations](contracts/service.md#owner-requests).
Like [VS Code's parent grants](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust),
one explicit grant covers the intended children. Preserve existing links as
well as [bind mounts](https://docs.docker.com/engine/storage/bind-mounts/).
Use [directory capabilities](https://docs.rs/cap-std/latest/cap_std/fs/struct.Dir.html)
for file operations. [cap-std rejects absolute link targets](https://github.com/cap-std/cap-std).
Use host resolution to select an independently approved destination and pass
its relative path to that capability. Never reopen a checked absolute path
for the file operation. Preserve link identity when operating on the link
itself. An approved directory replaced by a link cannot authorize its own
new target.

[Sandbox Runtime](https://github.com/anthropics/sandbox-runtime) allows broad
reads by default and has session-wide Windows grants. Wrapping the shell
alone changes command privileges and leaves in-process file tools unchecked.
[Bubblewrap](https://github.com/containers/bubblewrap),
[Landlock](https://docs.kernel.org/userspace-api/landlock.html) and
[openat2](https://man7.org/linux/man-pages/man2/openat2.2.html) are Linux
facilities. [Node permissions](https://nodejs.org/api/permissions.html)
cannot enforce Rust file operations.

Use [workspace identity](data-model.md#workspace-identity) in service
configuration, claim storage, Core registration, reads and terminal launch.
Keep one authority for direct and nested calls. Extend `service/tests/workspace.rs`
through the authenticated owner and MCP clients. Use `just test-workspace`
with the prepared service and the existing 60-second bound. First demonstrate
the cross-root refusal, then require the same case to pass. Compare bytes,
file identity, directory entries and actual shell, PTY and child working
directories with independent OS observations. Check both grant orders, nested
and moved roots, new files, dangling links, traversal, retargeting during use,
revocation, stale claims, read-only mode and restart. Check an unrelated
workspace remains usable. The workflow runs the service and workspace
checks at the repair checkpoint.

The installed connector still runs Core on Node. Repair Core in the same
task with the root operations of
[`@openclaw/fs-safe`](https://github.com/openclaw/fs-safe/tree/main/docs),
the library of the accepted design. Resolve a path against the union of the
approved folders, then open, list, walk and change files through the root
operation, not through the checked path. Set the options of the root so
that each file that Core reads today, hard-linked files included, stays
readable under Core's own size limits. Let `roots:add` accept a folder
that contains or lies in an approved folder. `scripts/test-sandbox-approved-alias.ts`
starts Core with a disposable profile, adds the parent of an approved
folder through the owner operation, and calls the real tools for read, list,
search, patch, image, registration and the starting directory of a command.
It checks a target changed during use and a refusal outside every grant.

Deliver Core with `just install`. Repeat the read that failed in #18 on the
installed connector with a disposable checkout that was moved and linked,
and one destination outside every grant.

Use the same authorized operations for ripgrep input (#13), Codex patch
I/O (#15) and image decoding (#16). Verify searches, globs, writes, moves
and failures at those callers, including the actual committed prefix after
a failed patch. Compare the complete replacement with the old sandbox and
its consumers. Delete superseded enforcement and internal tests as callers
move. Account for each remaining adapter responsibility and verify existing
grants retain their scope. Keep the original regression cases in Rust.

Require native Linux, macOS and Windows evidence, including junctions on
Windows. #7 repeats the relocation on the installed Rust service with a
fresh chat. Check the independent filesystem effects, the selected host,
denied destinations and hidden paths there.

## Constitution check

Principles I–III and VIII require live capabilities, one claim authority, explicit outcomes and separate credentials. IV requires real process and external evidence. V preserves caller language. VI–VII require cleanup and durable evidence. No new scheduling policy or issue interpretation enters the backend. Neither local tests nor a working command establish ChatGPT deployment.
