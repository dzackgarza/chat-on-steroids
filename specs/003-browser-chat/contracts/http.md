# Private local client interface — target contract

This is the interface between the locally owned UI and the local conversation
service, not an upstream proxy. The service alone owns the authenticated
ChatGPT protocol transport, persistent graph replica and operation journal.
Neither the UI nor this service delegates a chat operation to a native page,
extension, browser bridge or CDP runtime.

## Access

Serve the locally owned assets and a fixed semantic API through an owner-only
Unix socket in a private directory (SSH loopback forwarding on rack). Require
the existing exact origin/Host and nonce protections or equivalent stronger
owner authentication. The nonce is kept in an owner-only file of that private
directory, so a page that was open before a restart of the service connects
again with its nonce. No CORS, public listener, arbitrary upstream URL,
filesystem route or upstream credential in UI payloads. Protect SSE/event
subscriptions as ordinary read requests. Render all chat content as untrusted.

## Reads and local state

The paths below define the intended local interface; their schemas are local
contracts and do not assert any undocumented upstream path or field.

| Operation | Contract |
|---|---|
| GET /api/account | Authorized account/workspace and observed capabilities, auth/availability state, cache policy, and the sync status of [machines/SyncCheck.tla](../machines/SyncCheck.tla): `upstream.sync` (`okAt`, the time of the last complete check; `failedAt` and `error`, the time and reason of the last check that was not complete, null after a complete one) and `upstream.syncEvery` (milliseconds); no credentials. |
| GET /api/account?list=...&cursor=... | One page of a ChatGPT list of the account (ui.md section 15): `links`, `images`, `files`, `plugins`, `models`, or `tasks` with `filter` `scheduled`, `paused` or `finished`. The interface asks when the view opens and when it arrives at the end of the list; each call makes one backend read, stores the first page in the replica and answers `{items, cursor, at, error}`. When the read fails, the answer has the stored page with its time `at` and the reason in `error`; with no stored page `items` is null. The section Lists below gives the fields of an item. |
| GET /api/project/settings?id=... | The settings of the ChatGPT project that is linked to a local project: `{name, instructions, emoji, theme, memoryScope, files: [{id, name, mimeType, size}], at, error}`, with one backend read and the same rule for a failure. A local project with no link answers 409 with the reason and makes no backend request. |
| GET /api/list, /api/projects, /api/project, /api/search | Paged cached summaries, membership, query results and completeness/freshness; bounded remote hydration or search on request as appropriate. Membership is the local place: `GET /api/projects` gives the local tree (each local project with its id, name, parent, position, linked ChatGPT project or null, count of chats, and `stats`), `GET /api/project?id=` the chats of one local project, and `GET /api/list?project=none` the chats in no local project. Each chat summary carries `createdAt`, and the statistics of the held copy on its current branch: `turns` (user messages), `tokens` (`o200k_base`) and `lastMessage` (largest message time, epoch seconds). The three are null when the replica holds no body; `lastMessage` is also null when no message of the branch has a time. The `stats` of a local project cover the chats of the project and of its sub-projects at any depth, archived chats included, `confirmedRemoved` and temporary chats excluded: `chats` (their count), `read` (the count of those whose body the replica holds), `partial` (the count of read chats in the state `partial`), `turns` and `tokens` (the sums over the read chats), `firstChat` (the smallest `createdAt`, null with no chat) and `lastMessage` (the largest `lastMessage` of the read chats, null when none has one). The count of chats of a project covers only the chats directly in it. |
| GET /api/organize/search?q=...&scope=user\|assistant\|both | Fuzzy full-text search of the visible message text of the chats in the replica (ui.md section 13, Organize view): for each result the chat id, the id of the matched message, the score and a fragment of the text, best score first, and the count of chats with no text in the replica. No backend request. |
| GET /api/export?id=... | The Markdown of the chat (ui.md section 4, Export and links) as `text/markdown`, with the file name `<title>.md` in `Content-Disposition`. A chat that the replica does not hold answers 404 with the reason. No backend request. |
| GET /api/chat?id=... | Cache-first graph snapshot, remote current node, every branch of the graph, visible content, attachments, known freshness and completeness. The visible content of a reply with a component program is the tag form of the result of its program, which the service runs; the visible content of every reply has its citation markers in the one private-use form with its source list (ui.md section 4, rows Citation markers and ChatGPT components). Absence triggers explicit hydration rather than an invented empty transcript. `gpt` is `{id, name}` for a chat of a GPT, else null. The first opening of a chat of a GPT with no stored name makes one backend read, and the event `gpt` gives its result; `name` is null when ChatGPT does not give the GPT. |
| POST /api/component | `{message, handler}`: runs the handler of the last run of the component program of that message (ui.md section 4, row ChatGPT components), runs the program again with the changed state, and answers the new shown text of the message. A handler that the last run does not hold answers 409 with the reason. No backend request. |
| GET /api/status?id=... | Last known and observed generation/sync state, with evidence and timestamp, as the chat summary of the list routes with the same `createdAt`, `turns`, `tokens` and `lastMessage`. |
| GET /api/sends?chat=... | The sends that are not at rest, of one chat or of every chat, with the state of each. The interface reads it after a reload and does not send again. |
| GET /api/outcome?id=... | Durable operation state, actual correlated remote IDs, outcome and next action. |
| GET /api/state?chat=... | Three facts of one chat, from the records of the service: the last evidenced state at ChatGPT with its source and time, the state of the observation of the last operation in the chat (null with none), and the availability of the answer; and the execution that owns the chat, or null. No backend request. |
| GET /api/events | Authenticated local subscription: account and resource scoped snapshot/replay from local event sequence, then ordered incremental graph, list, operation, stream and sync updates. Reconnect safely after UI/service restart; a missing replay range requires a new snapshot, not a new send. |
| GET /api/log?chat=..., ?operation=..., ?sync=... | The activity log records (FR-016) of one chat, one operation or one synchronization run, oldest first, in pages. No credential and no message text. |
| GET /api/view | The owner-local view state that `POST /api/view` saved in the replica: theme, send key, the power and the version of the next send, the unread chats, the local pins, the sidebar state (`sidebar`), the list order of Recents (`organisation`: `project` or `list`) and the open chat (`chat`, null for a new or temporary chat). |
| GET /api/attachment?id=... | The stored bytes of one attachment, or a typed unavailable result. No backend request and no generic URL forwarding. |
| POST /api/attachment | `{id}`: an owner click on an attachment whose bytes are not stored. Reads the file once (`docs/chatgpt-backend-api.md`, File reads with the session), stores the bytes in the account directory and answers `{stored: true}`. An attachment that is stored answers the same with no backend request. A refusal answers its status and reason and stores nothing. The signed address is not stored and not logged. |

An attachment of a message or of a tool result has `name`, `mimeType`, `size`
(null when ChatGPT gives none) and `stored`. Three sources give attachments: the
`metadata.attachments` of the message; an image part whose file is not one of
these; and, for a reply, each file that its text names with a
`sandbox:/mnt/data/…` link. The files of a tool message belong to the `result`
step of that message, except files with `display_files_from_actions_ext`, which
belong to the reply that follows. An image pointer that names a page of a
document gives the document, not an image.

The Rust reader adds an opaque `id` to each visible attachment with a
provider file ID; for a `sandbox:` link the path takes the place of that ID. Use this value for the download. The account directory
`<account>.attachments` sits beside `<account>.sqlite`. The file name is
the chat UUID, a dot and the lowercase SHA-256 digest of the compact JSON
array of node ID, zero-based attachment index and provider file ID. The
reader verifies the reference in the current graph on each request. It
streams the cached file as an attachment with type `application/octet-stream`.
A missing file or withdrawn reference returns 404. A size conflict returns
409. A clear by the replica writer also withdraws the graph's references.

### Lists

| List | Fields of an item | Backend read |
|---|---|---|
| `links` | `id`, `title`, `chat`, `createdAt` | `GET shared_conversations?order=created`; the cursor is the next `offset` below `total` |
| `images` | `id`, `title`, `chat`, `message`, `width`, `height`, `createdAt`, `stored`. `GET` and `POST /api/attachment` accept the `id` | `GET my/recent/image_gen?limit=25` |
| `files` | `id`, `name`, `mimeType`, `size`, `category`, `chat` or null, `updatedAt`; and beside `items`, `usage` with `usedBytes` and `allowedBytes` | `POST files/library` with `limit` 25; the first page also reads `GET files/library/storage/usage` |
| `plugins` | `id`, `name`, `description`, `developer`, `scope`, `status`, `enabled`, `installedAt` | `GET ps/plugins/installed?limit=1000&includeExtensions=true` |
| `models` | `id` and `name` of a version, `powers`: `{power, model, effort}` for each available preset, `effort` null when ChatGPT gives none | `GET models`; the interface asks when it starts, and opening the control makes no request |
| `tasks` | `id`, `title`, `schedule` (the display text when ChatGPT gives one), `timeZone`, `enabled`, `chat`, `nextRunAt` or null, `lastRunAt` or null | `GET automations?filter=...&limit=25` |

A read of a list is not a body read and is outside the history-detail budget. An answer
that lacks a field of this table fails with the name of the field; it does not store the page.

Every result names the state of the cached record
([machines/CachedRecord.tla](../machines/CachedRecord.tla)), with relevant account/resource identity, local revision/event sequence,
and last successful observation. A cache read must work when upstream is down.
A request for a missing record may return a hydration state and later events;
a failed hydration must not return an invented record. UI ignores results for
a different account or obsolete navigation generation.

## Mutations and control

- POST /api/draft and /api/view: save owner-local draft/view state, scoped to
  the active account. Never send a remote message as a side effect.
- POST /api/sync: explicit bounded refresh/hydration for a semantic account,
  project or conversation scope. Return actual sync status; coalesce requests.
- POST /api/send: explicit new or existing send intent, client-local operation
  ID, account, target conversation (null only for new), the local project of
  a new chat (null for none), target parent/branch
  where applicable, draft content, supported model/effort/context/tool controls
  and attachment references. The service persists intent before dispatch,
  uses the observed direct backend operation, returns a durable receipt with
  actual state, and publishes subsequent stream/operation updates.
  `power` is the position and `version` the id of a version of the stored
  `models` list, null for the `latest` version. The service takes the model and
  the effort from that preset. A version or a position that the stored list does
  not have answers 409 with the reason and sends nothing.
  An edit is a send with the parent of the edited message, a regeneration and a
  retry are kinds of this send, and a branch in a new chat is a first send with
  `branchFrom`.
- POST /api/say: one command in a chat: client-local operation ID, kind (`new`,
  `say`, `interrupt`, `revive`), chat (null only for new), text and optional
  power. Send only when the last turn of the chat is known to have ended;
  `interrupt` asks for the stop first and `revive` recovers the last operation
  first. Answer the chat, the stop result (`stopped`, `alreadyEnded`,
  `unconfirmed` or `unavailable`), the recovery, `sent` (null when the delivery
  is not known), the state of the operation and the reason of a refusal. A
  refusal sends nothing and keeps no message. The same operation ID gives the
  state of the same send.
- POST /api/recent: read the first page of the chat list, or the body of one
  chat, for the given account, and store it. Answer the operation ID. The
  scheduled synchronization reads the remaining pages.
- POST /api/organize: typed local actions on the local tree and the local
  places (ui.md section 13): project new (name, parent), project rename,
  project move (parent, position), project delete (its sub-projects and chats
  go to its parent), and chat place (one or more chats, a local project or
  none, and a position or none). Refuse an unknown id and a move of a project
  into itself or into one of its sub-projects. Answer the new local tree and
  publish a list event. No backend request.
- POST /api/operation: typed discriminated actions for stopping,
  rename/archive/delete, the selection of a reply version (`select`), the settings of the ChatGPT project linked to a local project (ui.md section 15),
  and supported tool permission interactions. Require the relevant target IDs, real capability and evidence.
  Never accept an arbitrary backend method/path/body as an action.
  The kind `projectSettings` takes the local project and one or more of `name`,
  `instructions`, `emoji`, `theme` and `memoryScope`. The service reads the
  project, puts the given fields over the values it read and sends
  `PATCH projects/{id}`, because ChatGPT requires the first four together. The
  kinds `projectFileAdd` (a file of `POST /api/upload`) and
  `projectFileRemove` (a file ID of the settings) change the files of the project.
- POST /api/upload: explicit authorized upload of owner-selected content,
  with size/media validation and the actual upload outcome.
- POST /api/cache: explicit owner clear action with scope and effect
  stated before destructive changes; no deletion of the remote conversation
  as a cache-clearing side effect.

A local operation ID deduplicates repeated submissions to this service; it
does not imply upstream idempotency. Persist the outgoing correlation before
dispatch. The operation states and their recovery are
[machines/SendOperation.tla](../machines/SendOperation.tla). Receipt creation is not
server acceptance. Unknown delivery must be reconciled rather than replayed.
Errors provide a typed category, plain statement of what is known, whether
dispatch/acceptance occurred, and next action. Preserve observed Retry-After
and relevant upstream restriction semantics without leaking secrets.
