# Ownership choices

The [Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk#stateless-streamable-http)
supports a stateless HTTP endpoint. The caller can reconnect without renewing a transport session. A service-owned task retains admitted work independently of that request.
[Tokio process ownership](https://docs.rs/tokio/latest/tokio/process/index.html#caveats)
requires explicit cleanup of spawned processes. Use maintained process group facilities for descendants.
[SQLite transactions](https://sqlite.org/lang_transaction.html) cover local execution authority. The separate [recording contract](https://github.com/dzackgarza/chat-on-steroids/issues/12#issuecomment-7623973108) gives remote durability to the database and broker. Opening a network-mounted database file in the command path would couple both failures again.
