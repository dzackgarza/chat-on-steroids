# Calling the service

Use the existing Core URL in `mcp-url` for Streamable HTTP. Discover tools with `tools/list`. Use `tools/call` for `workstream`, `read`, `exec_command` and `write_stdin` as in the [execution contract](../../../docs/workstream-execution-contract.md). Preserve the caller's original request identifier. The command result has output and elapsed time, plus the running session ID or the final exit code.

Use loopback `GET /hello` for discovery. Protect owner operations with the local bearer in `state/local-token`. `GET /workstreams` shows execution references and receipt identities without claim secrets. `GET /state` returns current settings and connection state. `GET /events` supplies changes. Administrator writes use the existing settings patch, root, credential and connection operations. Keep public MCP, owner administration and [account operations](../../003-browser-chat/contracts/http.md) separately authorized.

## Receipt recovery

The service assigns a distinct numeric session ID to every admitted command. For exact correlation the caller can supply a unique `operation_id` to `exec_command` even without an HTTP request ID. A repeated key within one execution must not repeat the effect. Retrieve receipts through `workstream` with action `receipts`, workstream name, current claim in `workstream_id` and optional `operation_id`. Without a key return that claim's receipt identifiers and evidence, including session ID and any request ID. Keep repeated commands distinct. An ambiguous association remains unresolved. Do not select the most recent command by guess.

The receipt status distinguishes `running`, `completed` with exit code and captured output, `interrupted` with observed termination and `unresolved` when terminal evidence is unavailable. Preserve the cause and session ID on interruption or uncertainty. Observe the [existing shutdown bounds](https://github.com/dzackgarza/chat-on-steroids/blob/246c93bd22b509ce0d4950062f9cd5a9e67a78d1/src/main/index.ts#L383-L404) of 40 seconds for drain, 15 for process cleanup and 10 each for recorder and durable flush.

## Owner requests

The [existing console operations](https://github.com/dzackgarza/chat-on-steroids/blob/246c93bd22b509ce0d4950062f9cd5a9e67a78d1/src/main/ipc.ts#L269-L469) use owner bearer authentication on loopback. Map operation names to POST paths below. Return JSON state on success and a non-success status with an error on refusal. GET /events provides server-sent state snapshots. GET /state returns the same current configuration, connection and credential presence. Never return credential values.

| Operation | POST path | JSON input |
| --- | --- | --- |
| settings:save | /settings | base and patch objects |
| roots:add | /roots/add | name and path selected by the client |
| roots:rename | /roots/rename | name and newName |
| roots:remove | /roots/remove | name |
| secret:set | /secret | key `openaiApiKey` and value, empty to clear. Omitting key selects that same [tunnel credential](https://github.com/dzackgarza/chat-on-steroids/blob/246c93bd22b509ce0d4950062f9cd5a9e67a78d1/src/main/connection.ts#L263). |
| connection:connect, connection:disconnect | /connection/connect, /connection/disconnect | empty object |

Read diagnostics and logs with owner GET /diagnostics and GET /logs. Return observed connector checks and ordered log entries respectively.

## Workspace recovery

For an older claim whose original path was lost and whose stored directory
is missing, select its row in owner `GET /workstreams`. Send the displayed
`executionReference` and `generation` with the original absolute `path` to
owner `POST /workstreams/workspace`. Require an existing approved directory
on that host. A stale selection or invalid destination leaves the row
unchanged. Return the updated row on success. Only the logical path changes.
