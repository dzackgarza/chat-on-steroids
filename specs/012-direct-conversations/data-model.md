# Identity and retention

The [one-shot model](../003-browser-chat/machines/OneShot.tla) checks caller authority, competing decisions on a final message and content lifetime.

One authorized account selects one local database. Match the session account to its meta account inside the read transaction. Preserve [Feature 008](../008-canonical-chatgpt-store/spec.md#requirements), including its ordinary-only public schema. Use the existing local project and pin records separately from the observed account fields. Keep the entire native graph, message identity and visible representation distinct.

The transactional receipt associates the caller and generation with its invocation, operation key, chosen parent, outgoing message, provider evidence, timestamps and stage durations. Scope continuation to the observed final message on the same invocation. Preserve the request identity on uncertain delivery. Use the [claim lifetime](../011-execution-control/contracts/control.md) and [recording boundary](../010-recording/spec.md). The transient temporary body belongs solely to the live operation. Redact diagnostics before persistence.

Use the Feature 003 [cache](../003-browser-chat/machines/CachedRecord.tla), [sync](../003-browser-chat/machines/SyncCheck.tla), [send](../003-browser-chat/machines/SendOperation.tla), [message](../003-browser-chat/machines/MessageState.tla) and [mutation](../003-browser-chat/machines/Mutation.tla) models at their respective owners.
