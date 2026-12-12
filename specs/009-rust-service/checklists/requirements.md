# Service requirements

The [contract](../../../docs/workstream-execution-contract.md#native-service-boundary) and [#8](https://github.com/dzackgarza/chat-on-steroids/issues/8) define these distinctions.

- [x] CHK001 Does US1 cover loss both before and after receipt of a running session ID? The marker and the original result distinguish recovery from replay.
- [x] CHK002 Are authority and refusal observable independently? The operator and public credentials have separate operations. Denial must leave the filesystem unchanged.
- [x] CHK003 Does US2 distinguish closing a client, disconnecting the connector and stopping the service? The specified evidence includes admission, process ownership and reconnect.
- [x] CHK004 Are restoration and history availability separate? The local claims and receipts are required before admission. Neither client startup nor opening history is required.
