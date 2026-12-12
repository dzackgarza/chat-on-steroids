# Browser chat contracts

Feature 008 belongs to the browser chat service. [Research](research.md) identifies the sources. [Architecture](architecture.dot) locates the file and service boundaries. The existing [record model](../003-browser-chat/machines/CachedRecord.tla) and [synchronization model](../003-browser-chat/machines/SyncCheck.tla) own changes of state.

The account comes from the session. The replica verifies its identity. A conversation ID identifies a stored body. A synchronization ID identifies one request group. The archive uses the former. The socket client follows the latter.

Use the existing TypeScript declarations in `src/main/browser-chat` as the contract stubs. Extend the list variant of `syncInput` in service.ts with the optional literal origin `scheduled`. Project and single-chat requests have no scheduled variant. A scheduled response supplies its synchronization ID. Extend the terminal variant of `SyncEvent` in sync.ts with counts of list entries and remaining bodies. A null error denotes success. Parse the response and events before reporting a result. A disconnected subscriber cannot report completion from HTTP acceptance alone.

The `Replica` in replica.ts owns the SQLite writes. Its existing detail schema parses library input. Compare the path ID with the parsed ID before any write. A missing body differs from an older body and from an excluded temporary chat. Keep the time comparison pure. Read the current row and apply the decision in the same transaction. Decompression, file reads, database operations, socket requests and logging stay at their existing owners. Record unreadable paths without conversation text. Use FR-006 for the import totals and FR-008 through FR-011 for the public read contract.

Check the typed boundaries with the repository TypeScript check at the workflow checkpoint. Verify behavior independently with the fixtures in [the plan](plan.md). No type escape is needed.
