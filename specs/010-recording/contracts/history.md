# Recorded history

## What the service contributes

| Source | Contribution |
| --- | --- |
| Tool call, direct or inside `exec` | One event with its identity and time from before the dispatch. A nested call has the `exec` call as `parent_id` and the request identity of its parent. An image stands in the result as digest and size, and its bytes are an asset |
| Finished command | One event with the start time and the `exec_command` call as `parent_id` |
| Message of a chat | One snapshot for each changed visible message, with the message identity as key and the stream position as revision |
| End of a send | The outcome, the title of the chat with its upstream time, and the request identities that the chat shows |
| Temporary Chat | Nothing |

A call does not wait for its contribution. A contribution that the publisher refuses at capacity is not sent again; the state of the recording counts it.

## Storage

`service/recording/migrations/0002_history.sql` holds the relations of the [record identity](../data-model.md). `recording_apply` is one statement of the sink and thus one transaction. The sink retries each SQL error without end, so the function returns no error for the content of a valid contribution.

| Rule | Reason |
| --- | --- |
| One session for each workstream, or for each chat without a workstream. A call without evidence has no session | Ownership stays unknown until evidence arrives |
| Two chats that show one request identity remove the attribution | Neither is proved |
| Two snapshots of equal rank with different content stay as two rows, the second with the status `conflict` | Neither replaces the other |
| 192 MiB of assets for a session and 2 GiB for a namespace. Over a limit the event stays without its bytes | The history of calls is worth more than a picture |
| The last applied contribution of a namespace stays after a deletion | One pending message in the consumer means that only this contribution can come again |

## Reading

Each read opens one connection and one read-only snapshot. At most eight connections are open at a time. A read has 4.5 seconds for the wait, the connection and the queries. The service does not wait for the database at its start.

| Interface | Result |
| --- | --- |
| `session` tool | `search` and `read` with cursors, filters, updates and exact call detail. The last line is `recording_status` |
| `GET /sessions` | 60 sessions for a page, `total`, `nextCursor` |
| `GET /sessions/events` | `summary`, `events`, `total`, `nextFrom`. 160 events by default |
| `GET /sessions/asset` | The bytes with their stored type |
| `POST /sessions/delete` | Deletes the session, and the assets that no other event uses |

The owner uses `cos-admin`, the [administrative client](../../003-browser-chat/plan.md):

| Command | Result |
| --- | --- |
| `recordings [query=TEXT] [workstream=NAME] [conversationId=ID] [limit=N]` | The newest sessions that agree with each filter. For the next page, add the two values of `nextCursor`: `updatedAt=N id=ID` |
| `recording ID [from=N] [limit=N]` | The summary and the 160 newest events of one session. `from` gives the events from a sequence and takes `nextFrom`; `limit` is 1 to 1000 |
| `delete-recording ID` | Deletes the session and shows the newest sessions. Exit status 0 confirms the deletion |

A worker gives the workstream name, or the exact identity of a chat, as `query` of `session` search. Sessions that only mention the text also appear; the kind of each match separates them.

A missing session gives 404. An unavailable database gives 503. `cos-admin` prints either answer and exits with status 1. The `session` tool gives a tool error that starts with "Recording history is unavailable". With `sessions.retainDays` above zero, the service deletes older sessions at its start and each six hours, and keeps those of a workstream that is not released.

## Nested calls

`exec` runs one script on [rquickjs](https://docs.rs/rquickjs). Each `tools.NAME(...)` goes through the same authorization and dispatch as a direct call. `exec` inside `exec` and a call that finishes the worker are refused.

## Choices

| Need | Choice | Not used |
| --- | --- | --- |
| PostgreSQL client | `tokio-postgres`, one connection for each read, at most eight at a time | The pool that #12 names. The bound stays; a kept connection has no use between reads and is dead after an outage |
| Search of text | `pg_trgm` with a GIN index | An index in the application |
| Digest, normalization | `sha256` and ICU of PostgreSQL in the migration, `sha2` in the service | Hand-written code |
