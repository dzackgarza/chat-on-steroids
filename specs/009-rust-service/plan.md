# Run Core independently of the frontend

Implement [#8](https://github.com/dzackgarza/chat-on-steroids/issues/8) against the [service contract](spec.md) on main. The existing desktop and headless entry points both construct runtime state. The service must be usable while the frontend is absent.

## Technical context

Use one Rust 2024 binary in `service/`. Use the official MCP SDK and Axum for the [interfaces](contracts/service.md), Tokio for admission, tasks and drain, and local SQLite transactions for [execution identity](data-model.md). Parse credentials, permissions, paths and claims before admitting effects. Keep service lifetime independent of every request. See [ownership choices](research.md). Preserve Core portability. Exercise the native Linux service here.

## Delivery

The first usable result is the real worker command and the administrator's control of that same process. Compile the typed request, authority and receipt boundaries together before running [the process exercise](quickstart.md). Check authorization denials using independent file evidence, command recovery before and after response loss, two clients, real tunnel continuity, explicit disconnect/reconnect, shutdown with children and restart. The existing privacy checks apply to every checkpoint.

Retire duplicate startup and shutdown when moving the real callers. Preserve the administrative and chat operations in #8, including the direct account API under #11, the recorder under #12 and client integration under #23. Verify the consuming paths and remove superseded production entry points. Keep the live deployment running until its replacement can serve those callers. Installation, laptop sleep and release evidence belong to #7.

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

## Constitution check

Principles I–III and VIII require live capabilities, one claim authority, explicit outcomes and separate credentials. IV requires real process and external evidence. V preserves caller language. VI–VII require cleanup and durable evidence. No new scheduling policy or issue interpretation enters the backend. Neither local tests nor a working command establish ChatGPT deployment.
