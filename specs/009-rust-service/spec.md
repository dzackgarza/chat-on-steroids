# Independent execution service

[GitHub #8](https://github.com/dzackgarza/chat-on-steroids/issues/8) owns this work unit.
The [native service contract](../../docs/workstream-execution-contract.md#native-service-boundary)
defines the service behavior and acceptance exercises.

- US1. A ChatGPT worker claims an approved workspace and uses Core through the headless Rust service. It can recover the original result when the client disconnects, including a lost first response.
- US2. The operator inspects and controls that same instance from independent authenticated clients. Revocation survives restart. Closing either client leaves work intact. Explicit disconnect and service stop have distinct effects.

The [claim model](../005-workstream-completion-release/machines/) governs command ownership. The service keeps authority over live execution without requiring the recording store. The install and client exercises remain with #7 and #23.

## Resources and platform evidence

Core targets Linux, macOS and Windows. Use native CI on each for compilation and platform checks and the Linux process exercise for rack. Verify the corresponding running service on each release host under #7. Desktop automation remains Windows only.

The Core command path needs no browser tabs, browser lease, account history reads, model quota or recording-store connection. One profile holds a local control database and its lock until process exit. Disk use follows admitted claims and receipts, with one bounded result per command. Committed receipts survive restart until the retention operation in #12. Keep at most 64 active terminal children, 1 MiB of captured output per command and 8 MiB per incoming MCP body, following the existing Core limits. Release the request buffer after dispatch, the process slot after reaping and the live output buffer after committing the receipt. Close owned listeners and tunnels at disconnect and all remaining service resources on exit.

The [declaration contract](https://github.com/dzackgarza/chat-on-steroids/issues/8#issuecomment-7650937447) requires one SDK schema and validation owner. Reuse declarations only across matching inputs. Always check live authorization when a tool runs. Record the exact list that was served, even if roots or permission settings change during publication. Keep any new schema off the active connector until the coordinated refresh in #10.
