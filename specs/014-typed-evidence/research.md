# What a caller can establish

## Delivery

In [the direct sender](../../service/src/chat/send/delivery.rs), admission and preparation can fail before the HTTP request. The service saves dispatch before it calls the transport. A transport error after that write cannot prove that ChatGPT received nothing. Use the existing operation receipt, request ledger and authoritative conversation evidence. A new send on a missing reply could duplicate the operation.

Keep the classification separate from the rendered error, as in [SQLSTATE](https://www.postgresql.org/docs/16/errcodes-appendix.html). The [provider catalogue](../../docs/chatgpt-backend-api.md) determines what an observation means. [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585#section-4) supplies no account identity or counting scope for a 429. A refused history read therefore cannot establish a usage strike.

## Limits

[The account budget](../../service/src/chat/budget.rs) already records the request class, model and timestamps in the profile. Keep admission and strike accounting in that database. A second copy in a home directory would couple profiles and make the first decision after restart depend on which copy loaded first. Use the [existing hold calculation](https://github.com/dzackgarza/chat-on-steroids/blob/98ba46750/src/main/chatgpt-limits.ts#L43-L113) with the evidence rules in FR-06.

### Classification evidence

The authoritative observations are deliberately narrower than the historical text classifier.

| Observation and date | Established classification |
| --- | --- |
| [2026-09-26 provider init](../../docs/scheduled-work-states.md#the-page-before-the-send) and [2026-09-27 recorded incident](https://github.com/dzackgarza/chat-on-steroids/commit/708b507aaeccaec0cf6c7eb0ad0c617e2b5fddca); [reset-margin change](https://github.com/dzackgarza/chat-on-steroids/commit/b1018c9765db49946f0a84473a687f86d26fc698) | An authenticated `conversation/init` response with a structured send block and its valid reset timestamp establishes account send usage. Parse the timestamp; distinguish the published deadline, margin and calculated hold. |
| [2026-10-03 nine 429 episodes](https://github.com/dzackgarza/chat-on-steroids/commit/df614e52b88c990e71f03233a8c16d46ed054444) | Transient throttling, not confirmed subscription usage; the provider reported no send block and the chats continued working. The incident does not establish a typed, account-wide direct-send rate-only discriminator. |
| [2026-10-02 fresh-chat backpressure](https://github.com/dzackgarza/chat-on-steroids/commit/79fec63ea4d3f2323968ebccb20f02053f125b59) | Fresh-chat restriction with other sends working and no provider send block. Do not promote to account scope. |
| [History detail rate limit catalogue](../../docs/chatgpt-backend-api.md) | HTTP 429 on the detail request with observed history-specific header and Retry-After establishes history throttling. Do not promote to send scope. |

The existing fifteen-minute rate-only policy is retained, but the date, authenticated scope and structured observation establishing its account-wide direct-runtime input are not supplied by these records. Recover the actual observation from retained evidence or an ordinary authorized encounter; do not provoke throttling, infer account scope from HTTP status, or invent an error code. The analysis gate's D1 remains open until this input is established. Model and operation observations must similarly identify their affected resource from the catalogue rather than generalizing from a response status.

## Disclosure

The [Core dispatcher](../../service/src/mcp.rs) has the arguments and result before it publishes an event. A display prefix cannot distinguish two actions in a batch or remove a structured value. Separate the permitted return value from what the action may record there. [Metadata auditing](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-policy) illustrates how to retain an outcome without either body. The [issue's examples](https://github.com/dzackgarza/chat-on-steroids/issues/6#issuecomment-7650805121) include ordinary source and revision identifiers that broad token matching could destroy.
