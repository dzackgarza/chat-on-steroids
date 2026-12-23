# What a caller can establish

## Delivery

In [the direct sender](../../service/src/chat/send/delivery.rs), admission and preparation can fail before the HTTP request. The service saves dispatch before it calls the transport. A transport error after that write cannot prove that ChatGPT received nothing. Use the existing operation receipt, request ledger and authoritative conversation evidence. A new send on a missing reply could duplicate the operation.

Keep the classification separate from the rendered error, as in [SQLSTATE](https://www.postgresql.org/docs/16/errcodes-appendix.html). The [provider catalogue](../../docs/chatgpt-backend-api.md) determines what an observation means. [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585#section-4) supplies no account identity or counting scope for a 429. A refused history read therefore cannot establish a usage strike.

## Limits

[The account budget](../../service/src/chat/budget.rs) already records the request class, model and timestamps in the profile. Keep admission and strike accounting in that database. A second copy in a home directory would couple profiles and make the first decision after restart depend on which copy loaded first. Use the [existing hold calculation](https://github.com/dzackgarza/chat-on-steroids/blob/551d796d60eaa210c5cd7cf97ba2c21d77a37877/src/main/chatgpt-limits.ts#L44-L128) with the evidence rules in FR-06.
