# Data model: durable local replica and operation journal

The account backend is authoritative for remote records, entitlements, and
accepted changes. The local service is authoritative for local intents, drafts,
observations, cache completeness and synchronization progress. Account
conversation identity is distinct from a workstream's local recorder/session
identity. Every remote identity is scoped to the authenticated account/workspace.

| Entity | Durable contents and identity |
|---|---|
| Account partition | Verified account/workspace key, connection/entitlement metadata, local cache policy and schema version; credentials separately protected. Never resolve an ID in the wrong partition. |
| Conversation summary | Remote conversation ID, title, timestamps/change indicators, archive membership, the ChatGPT project of the chat (observed; not shown), the pin of ChatGPT (`is_starred`) and other observed relevant metadata; last verification, hydration/completeness state; `createdAt`; and `turns`, `tokens` and `lastMessage` of the held copy, null when the replica holds no body (`lastMessage` also when no message of the branch has a time). |
| Conversation graph | Remote conversation ID, remote current node, node/message mapping with parent and children, branches, authorized visible content and metadata; verified revision/evidence, last sync. Preserve graph topology even when some node content is hidden/unavailable. |
| Message/node | Distinct observed node and message IDs, parent/children, role, content discriminator, relevant structured/visible payload, status and attachment/tool references. Preserve unknown authorized visible representations without unsafe execution. Do not acquire hidden reasoning. |
| Attachment | Remote file/reference ID, owning scope, media type, metadata, authorized retrieval status and locally cached content if permitted; explicit completeness. Do not persist expiring access tokens/URLs as usable credentials. |
| ChatGPT project | Remote ID, display metadata and chat membership as observed, the pin of ChatGPT (the pins list of `item_type` project), per-list completeness/checkpoint. Not shown: it gives the first local tree and the link of a local project ([ui.md](ui.md) section 13, row Seed). |
| Local project | Local ID, name, parent local project (none at the top level), position among the projects of its parent, and the linked ChatGPT project (none for a project made in this client). Local state; no request changes it. |
| Local place | For each chat: its local project (none: the chat is in no project) and its position in that project for the sort Manual order. Local state, separate from the observed ChatGPT project of the chat. |
| Local view and draft | Account, selected conversation, navigation epoch, the local pins (chats and projects, each with its pin time; no limit), whether the local tree was seeded, unsent draft and intended controls/context; local draft ID for a not-yet-created chat. Not a remote conversation identity. |
| Operation | Durable local command ID, account, target conversation or new-chat intent, target parent, operation kind, payload or private reference, client message/remote correlation IDs where observed, state, evidence and timing. Pending intents survive restart. |
| Stream projection | Operation/remote turn and message identities, applied event IDs/cursor if the real protocol provides them, locally monotonic event sequence, relevant content deltas and terminal observation. Distinguish a partial streamed projection from a confirmed stored graph. |
| Sync checkpoint | Account, resource/list scope, observed paging/change token or last checked metadata, cache completeness, last successful verification, backoff deadline, in-flight generation and error. No invented server watermark or cursor. |
| Activity log record | Local sequence number, time, account, and the chat, operation and synchronization run where they apply; the kind (backend request, state transition, reconciliation) and its facts of FR-016. No credential and no message text. Removed only by the owner's Clear of the log. |
| Chat mark | For each chat: the Unread mark and the Pending change mark of [machines/ChatMark.tla](machines/ChatMark.tla). Local state; no remote identity. |
| Execution evidence link | Established mapping to existing local workstream/session/invocation and actual tool request IDs where relevant. Do not create fake tab IDs or duplicate the workstream ledger. |

## Invariants

- Only the server assigns authoritative remote conversation identity. Preserve
  real IDs and parent relationships; local provisional/draft state never
  masquerades as accepted remote state. The thread shows the remote current
  node. The Versions dialog of a user message changes no selection (observed
  2026-12-02; ui.md section 6).
- Use transactional upserts and graph validation. Check account and conversation
  scope, referential consistency and acyclic ancestry before a graph snapshot
  replaces its prior verified version. Missing partial edges must remain marked
  incomplete; don't infer deletion from partial data.
- Commit sync checkpoint changes with the records they cover. Deduplicate by
  stable observed identities; reject stale in-flight generations and avoid
  overwriting newer confirmed state with older observations. Timestamps are
  change hints unless the protocol establishes stronger ordering.
- Use explicit cache states. The states of a cached record, the one evidence
  that sets each (constitution II) and the causes of a body read are the model
  [machines/CachedRecord.tla](machines/CachedRecord.tla). TLC checks that a
  failed request never destroys a valid copy and that elapsed time sets no
  state. A failed request does not establish absence. A `stream_status` of
  `COMPLETE` is not evidence of removal. On revocation/sign-out prevent
  cross-account access; honor owner and upstream privacy/temporary semantics.
- Persist outgoing intent before dispatch and actual evidence as it arrives.
  The states of a send operation, their evidence, display, controls and
  recovery are the model
  [machines/SendOperation.tla](machines/SendOperation.tla), which copies the
  recovery of the ChatGPT page. The protocol
  observation catalogue maps real external states to these internal states.
  Acceptance and terminal completion require independent wire/stored evidence;
  uncertainty is durable and not automatically resent.
- Recover local projections and incomplete operations from the store after
  restart. Reconcile with upstream using observed identity/stream/status
  mechanisms, never generate a duplicate from an ambiguous outcome.
- The local tree is a forest: no local project is inside itself or inside one of
  its sub-projects, and a change that would make one is refused. A chat has at
  most one local place. A read that changes the observed ChatGPT project of a
  chat that the replica holds does not change its local place. The owner's
  Clear keeps the local projects and the local places.
- Store only relevant authorized account data outside source control under
  owner-only permissions. Provide cache inspection and explicit
  clearing. Clear must not discard unresolved operation evidence, local
  drafts or unrelated existing recorder data. Protect credentials independently.
