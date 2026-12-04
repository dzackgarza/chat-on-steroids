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
| GET /api/list, /api/projects, /api/project, /api/search | Paged cached summaries, membership, query results and completeness/freshness; bounded remote hydration or search on request as appropriate. |
| GET /api/chat?id=... | Cache-first graph snapshot, remote current node, every branch of the graph, visible content, attachments, known freshness and completeness. Absence triggers explicit hydration rather than an invented empty transcript. |
| GET /api/status?id=... | Last known and observed generation/sync state, with evidence and timestamp. |
| GET /api/outcome?id=... | Durable operation state, actual correlated remote IDs, outcome and next action. |
| GET /api/events | Authenticated local subscription: account and resource scoped snapshot/replay from local event sequence, then ordered incremental graph, list, operation, stream and sync updates. Reconnect safely after UI/service restart; a missing replay range requires a new snapshot, not a new send. |
| GET /api/log?chat=..., ?operation=..., ?sync=... | The activity log records (FR-016) of one chat, one operation or one synchronization run, oldest first, in pages. No credential and no message text. |
| GET /api/view | The owner-local view state that `POST /api/view` saved in the replica: theme, send key, the power of the next send, the unread chats and the local pins. |
| GET /api/attachment?id=... | Authorized attachment metadata/content or a typed unavailable result. No generic URL forwarding. |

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
  ID, account, target conversation (null only for new), target parent/branch
  where applicable, draft content, supported model/effort/context/tool controls
  and attachment references. The service persists intent before dispatch,
  uses the observed direct backend operation, returns a durable receipt with
  actual state, and publishes subsequent stream/operation updates.
- POST /api/operation: typed discriminated actions for editing, regenerating,
  branch in new chat, stopping, rename/archive/delete, project management,
  supported tool permission interactions and the Retry of a failed send. Require the relevant target IDs, real capability and evidence.
  Never accept an arbitrary backend method/path/body as an action.
- POST /api/attachment: explicit authorized upload of owner-selected content,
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
