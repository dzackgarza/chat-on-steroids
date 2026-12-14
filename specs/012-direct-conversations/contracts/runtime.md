# Private conversation service

Use the Core `agents` tool with the current `workstream_id`. For `spawn`,
provide one item in `workers` with `task` and an optional `label`. Supply
a fresh UUID in `operation_id` to recover the same invocation after a lost
submission. Record the returned `run_id`. With `status`, use that ID for
the latest turn, or include an `operation_id` from `turns` to read a
specific turn. `result` contains the complete canonical answer when
available. Inspect `outcome.finalMessage`, `outcome.diagnostic` and
`outcome.text` for identity, representation and display.

Status and `/api/outcome` expose the same operation evidence: the last observed provider state, current observation/reconciliation state, final-record and answer availability, and any safe original diagnostic. Include the source/time and last admitted stream position with the recovery evidence, actual resume attempts and applicable hold. Read the existing receipt; do not poll the provider from the status handler. If the stream has ended without a matching terminal event, report interrupted observation/reconciliation rather than `working` inferred from a prior connector call. Neither observation loss nor recovery exhaustion asserts provider termination or a missing final answer as successful completion. These are projections of the same operation, not a second status or recovery store. Reserve distinct authorized one-shot operations without the retired application-wide broker cap; a retained unresolved invocation cannot refuse or delay unrelated admission. Preserve the same-workstream claim and request-budget rules. Report real admission or provider errors with their original cause, not `NO_FREE_SLOT` or a renamed equivalent.

For `continue`, supply the same `run_id`, the observed final ID as
`parent_message_id`, a new `operation_id` and the caller's `instruction`.
Use `stop` or `release` with the original `run_id`. A private socket key
does not grant access to MCP invocations.

On Windows use the existing loopback origin http://127.0.0.1:8780 and the private chat key under the owner's service profile in state/cos-browser-chat/key. Keep the same host, origin and credential checks. Verify on the native client.

Reserve the continuation against the invocation and observed final message in the admission transaction. Two distinct operation UUIDs competing for that parent cannot both win. One is accepted. The other gets a stale-parent conflict identifying the accepted operation to the authorized caller. Repeating the winner recovers that operation. Use agents action release with run_id or POST /api/operation with kind release and operation on the private interface. Return released true after the authorized release. Reject a live send as busy and a foreign caller as unauthorized. Preserve the receipt. Release prevents further continuation or temporary content retrieval.

Preserve [the private API](../../003-browser-chat/contracts/http.md). On Unix use $XDG_RUNTIME_DIR/cos-browser-chat/http.sock with sibling key, Host 127.0.0.1:8780 and x-cos-chat. A supplied origin must be http://127.0.0.1:8780. Refuse cross-site requests and foreign credentials with 403. The same local credential survives a service restart. Keep this interface separate from Core, the extension and owner administration. No arbitrary backend paths. Use the existing XDG session and replica locations in [transport.ts](https://github.com/dzackgarza/chat-on-steroids/blob/c3d26c383/src/main/browser-chat/transport.ts#L6-L34). Configuration and account reads are lazy. A missing or invalid session, mismatched or incompatible database and an unavailable database each produce an explicit error. Expired credentials permit verified cached reads. Never disclose the session file or credential values.

GET /api/account returns account, auth availability, grouped ordinary chat counts, cache size and stored synchronization evidence. Use GET /api/list with archived (default false), optional pinned, project=none and offset (default zero). GET /api/project requires id and uses the same pagination. Preserve 100 summaries per page, items, total and nextOffset, local placement order, local pins, source project, server pins, timestamps and record state. GET /api/projects returns the local tree with counts. GET /api/status?id= returns the selected record's metadata. GET /api/search?q= uses the existing phrase search and returns at most 50 ranked summaries with fragments. Keep temporary rows out. Exclude confirmed removals from navigation. Return 400 for invalid parameters and 404 for a missing selected chat. A cache failure cannot masquerade as a successful empty page.

Preserve the graph, attachment, local, event, sync and mutation operations of Feature 003. Apply [the service's execution semantics](../spec.md) to the private send, status, stop and outcome operations and to authenticated MCP agents. A run_id selects one invocation. A new continuation references one prior final ID and a distinct operation key. Return the whole available final answer with the actual evidence and outcome. Report missing or unresolved representation independently. Explicit release ends the live handle. The local and MCP callers share delivery, limits and fencing. No caller can assume remote success from local acceptance.
