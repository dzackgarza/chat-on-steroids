# Independent execution service

[GitHub #8](https://github.com/dzackgarza/chat-on-steroids/issues/8) owns this work unit.
The [native service contract](../../docs/workstream-execution-contract.md#native-service-boundary)
defines the service behavior and acceptance exercises.

- US1. A ChatGPT worker claims an approved workspace and uses Core through the headless Rust service. It can recover the original result when the client disconnects, including a lost first response.
- US2. The operator inspects and controls that same instance from independent authenticated clients. Revocation survives restart. Closing either client leaves work intact. Explicit disconnect and service stop have distinct effects.

The [claim model](../005-workstream-completion-release/machines/) governs command ownership. The service keeps authority over live execution without requiring the recording store. The install and client exercises remain with #7 and #23.

## Review workspaces

[GitHub #4](https://github.com/dzackgarza/chat-on-steroids/issues/4) extends US1.
A reviewer can claim a scratch directory with instructions and several checkouts,
run a command at its root and select a nested checkout for another command.
Each terminal remains available to its claimant for polling. Git discovery and
repository scans have no role in command admission, execution or polling.
Starting a command outside the authorized area or with a stale claim fails.

An authorized patch needs only the workstream claim and patch text.
Tool recording, the rules check, path containment and live permissions still
apply. A write leaves the next authorized operation available immediately.
The independent Spec Kit contribution review applies
[REUSE001](../../CONTRIBUTING.md#repository-local-agent-work).

## Relocated workspaces

[Issue 18](https://github.com/dzackgarza/chat-on-steroids/issues/18) extends US1 and US2.
The owner uses **Folders → Add** to share a common backing directory once,
even if a child is already shared. Keep the existing names, folders and
permissions across restart. Never infer a parent grant from a child or a
destination grant from a link. **Stop sharing** withdraws exactly the selected
grant. Access through a remaining grant still works.

A worker claims `/checkouts/project`. The owner moves that checkout under
`/storage`, another approved folder, and leaves a directory link or a stable
mount. The worker can still read its instructions and work in the same logical
directory under the same claim. A new worker can register there. Another move
within the approved storage requires no further action in the app.

If a claimed directory disappears, report the missing workspace.

Apply the same current grants to virtual, native, relative and alias paths,
including nested roots in either order. Check the actual object at use.
Preserve rules coverage for the correct file, live capabilities, execution
limits and read-only mode. A retarget outside every grant must fail without
disclosing content or changing files. A missing or ambiguous workspace never
selects another directory. A wrong root may receive an authorized spelling
hint without another folder's listing.

The same policy covers reading, listing, globbing, search, patching, images,
registration and the starting directory of shell and PTY commands. Enabled
commands and their children retain the logged-in user's OS privileges.
Read-only mode disables command execution.

## Desktop tools

On Windows the service publishes the two Desktop tools of the present app, `observe` and `computer`, with the same actions, arguments, bounds and results. The [Desktop contract](contracts/desktop.md) states them. They are a separate surface from Core. Each action needs its permission: screen, control, clipboardRead or clipboardWrite. A pixel action needs the frame that it was read from, and the service checks the window again before the action. The service starts the present PowerShell helper and does not add a second implementation of the Windows calls. On Linux and macOS it publishes neither tool. The parts of the TypeScript app that serve these tools stay until this part of the service works on Windows.

## Resources and platform evidence

Core targets Linux, macOS and Windows. Use native CI on each for compilation and platform checks and the Linux process exercise for rack. Verify the corresponding running service on each release host under #7. Desktop automation remains Windows only.

The Core command path needs no browser tabs, browser lease, account history reads, model quota or recording-store connection. One profile holds a local control database and its lock until process exit. Disk use follows admitted claims and receipts, with one bounded result per command. Committed receipts survive restart until the retention operation in #12. Keep at most 64 active terminal children, 1 MiB of captured output per command and 8 MiB per incoming MCP body, following the existing Core limits. Release the request buffer after dispatch, the process slot after reaping and the live output buffer after committing the receipt. On Windows hold one PowerShell helper process, which starts at a connection with the screen or control permission, or else at the first Desktop call, and ends with the service. Close owned listeners and tunnels at disconnect and all remaining service resources on exit.

The [declaration contract](https://github.com/dzackgarza/chat-on-steroids/issues/8#issuecomment-7650937447) requires one SDK schema and validation owner. Reuse declarations only across matching inputs. Always check live authorization when a tool runs. Record the exact list that was served, even if roots or permission settings change during publication. Keep any new schema off the active connector until the coordinated refresh in #10.
