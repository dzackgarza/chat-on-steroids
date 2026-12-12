# Calling the service

Use the existing Core URL in `mcp-url` for Streamable HTTP. Discover tools with `tools/list`. Use `tools/call` for `workstream`, `read`, `exec_command` and `write_stdin` as in the [execution contract](../../../docs/workstream-execution-contract.md). Preserve the caller's original request identifier. The command result has output and elapsed time, plus the running session ID or the final exit code.

Use loopback `GET /hello` for discovery. Protect owner operations with the local bearer in `state/local-token`. `GET /workstreams` shows execution references and receipt identities without claim secrets. `GET /state` returns current settings and connection state. `GET /events` supplies changes. Administrator writes use the existing settings patch, root, credential and connection operations. Keep public MCP, owner administration and [account operations](../../003-browser-chat/contracts/http.md) separately authorized.
