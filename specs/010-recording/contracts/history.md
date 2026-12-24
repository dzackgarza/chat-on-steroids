# Recorded history

## What the service contributes

| Source | Contribution |
| --- | --- |
| Tool call, direct or inside `exec` | One event with its identity and time from before the dispatch. A nested call has the `exec` call as `parent_id` and the request identity of its parent. An image stands in the result as digest and size, and its bytes are an asset |
| Finished command | One event with the start time and the `exec_command` call as `parent_id` |
| Message of a chat | One snapshot for each changed visible message, with the message identity as key and the stream position as revision |
| End of a send | The outcome, the title of the chat with its upstream time, and the request identities that the chat shows |
| Temporary Chat | No message, no title and no end of a send. The tool calls of its worker are ordinary calls and stay |
| `agents`, direct or inside `exec` | An `agents` call gives no event. An `exec` call that uses `agents` gives its event without arguments, result and assets, because they can hold a temporary prompt or answer. Its result says that the content is not recorded. The other calls of the script are ordinary calls and keep their content |

A call does not wait for its contribution. A contribution that the publisher refuses at capacity is not sent again; the state of the recording counts it.

## Storage

`service/recording/migrations/0002_history.sql` holds the relations of the [record identity](../data-model.md). `recording_apply` is one statement of the sink and thus one transaction. The sink retries each SQL error without end, so the function returns no error for the content of a valid contribution.

| Rule | Reason |
| --- | --- |
| One session for each workstream, or for each chat without a workstream | The owner of the activity |
| One session "Unattributed activity" for a namespace holds each call without evidence. It is listed, searched, read and deleted as any other session. A call leaves it when evidence proves its owner, and comes back when the evidence becomes ambiguous. The session goes with its last call | Ownership stays unknown until evidence arrives, and the owner can read and delete the call |
| Two chats that show one request identity remove the attribution | Neither is proved |
| A final snapshot comes before each snapshot that is not final; then the greater revision comes first | The final text stays under replay and reordering |
| Two snapshots with the same finality and revision and different content stay as two rows, the second with the status `conflict`. It is not a second canonical message | Neither replaces the other |
| 192 MiB of assets for a session and 2 GiB for a namespace. Over a limit the event stays without its bytes, and a read gives the type, digest and size and no image | The history of calls is worth more than a picture |
| The last applied contribution of a namespace stays after a deletion | One pending message in the consumer means that only this contribution can come again |

## Reading

Each read opens one connection and one read-only snapshot. At most eight connections are open at a time. A read has 4.5 seconds for the wait, the connection and the queries. The service does not wait for the database at its start. `COS_DATABASE_URL` gives the address and the login, and `COS_RECORDING_NAMESPACE` the namespace. This login is not the login of the sink. Its SQL role can read and delete in the recorded relations and run `recording_remove` and `recording_retain`, which have the rights of the caller. Without one of the two values each read says that history is unavailable and names both.

| Interface | Result |
| --- | --- |
| `session` tool | `search` and `read` with cursors, filters, updates and exact call detail. The last line is `recording_status` |
| `GET /sessions` | 60 sessions for a page, or `limit` from 1 to 60, `total`, `nextCursor` |
| `GET /sessions/events` | `summary`, `events`, `total`, `nextFrom`. 160 events by default |
| `GET /sessions/asset` | The bytes with their stored type |
| `POST /sessions/delete` | Deletes the session, and the assets that no other event uses |

The owner uses `cos-admin`, the [administrative client](../../003-browser-chat/plan.md):

| Command | Result |
| --- | --- |
| `recordings [query=TEXT] [workstream=NAME] [conversationId=ID] [limit=N]` | The newest sessions that agree with each filter. `limit` is 1 to 60. For the next page, add the two values of `nextCursor`: `updatedAt=N id=ID` |
| `recording ID [from=N] [limit=N]` | The summary and the 160 newest events of one session. `from` gives the events from a sequence and takes `nextFrom`; `limit` is 1 to 1000 |
| `delete-recording ID` | Deletes the session and shows the newest sessions. Exit status 0 confirms the deletion |

A worker gives the workstream name, or the exact identity of a chat, as `query` of `session` search. Sessions that only mention the text also appear; the kind of each match separates them.

A missing session gives 404. An unavailable database gives 503. A deletion has the same deadline. When it gives no result in time, it can have happened: the answer says that it is not confirmed. The owner reads the recording or deletes it again, and `Session not found` shows that it is gone. `cos-admin` prints either answer and exits with status 1. The `session` tool gives a tool error that starts with "Recording history is unavailable". With `sessions.retainDays` above zero, the service deletes older sessions at its start and each six hours, and keeps those of a workstream that is not released. From "Unattributed activity" it deletes each older call.

## Nested calls

`exec` runs one script on [rquickjs](https://docs.rs/rquickjs). Each `tools.NAME(...)` goes through the same authorization and dispatch as a direct call. `exec` inside `exec` and a call that finishes the worker are refused. The declaration of the tool gives its limits, which are those of `src/main/mcp/code-mode-runtime.ts`: 64,000 source characters, 32 MiB of script memory, 2 s of active time and 60 s in total, 32 calls with 8 at a time, 12 MiB of output, 40,000 bytes of text and 4 images. At most 4 scripts run at a time. At a limit the script stops with an error that names it, and no new call starts. A call that has started continues to its own end.

## Choices

| Need | Choice | Not used |
| --- | --- | --- |
| PostgreSQL client | `tokio-postgres`, one connection for each read, at most eight at a time | The pool that #12 names. The bound stays; a kept connection has no use between reads and is dead after an outage |
| Search of text | `pg_trgm` with a GIN index | An index in the application |
| Digest, normalization | `sha256` and ICU of PostgreSQL in the migration, `sha2` in the service | Hand-written code |
