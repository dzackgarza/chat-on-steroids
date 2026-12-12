# Independent execution service

[GitHub #8](https://github.com/dzackgarza/chat-on-steroids/issues/8) owns this work unit.
The [native service contract](../../docs/workstream-execution-contract.md#native-service-boundary)
defines the service behavior and acceptance exercises.

- US1. A ChatGPT worker claims an approved workspace and uses Core through the headless Rust service. It can recover the original result when the client disconnects, including a lost first response.
- US2. The operator inspects and controls that same instance from independent authenticated clients. Revocation survives restart. Closing either client leaves work intact. Explicit disconnect and service stop have distinct effects.

The [claim model](../005-workstream-completion-release/machines/) governs command ownership. The service keeps authority over live execution without requiring the recording store. The install and client exercises remain with #7 and #23.
