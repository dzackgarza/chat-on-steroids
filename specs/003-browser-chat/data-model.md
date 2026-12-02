# Data model: durable local replica and operation journal

The account backend is authoritative for remote records, entitlements, and
accepted changes. The local service is authoritative for local intents, drafts,
observations, cache completeness and synchronization progress. Account
conversation identity is distinct from a workstream's local recorder/session
identity. Every remote identity is scoped to the authenticated account/workspace.

| Entity | Durable contents and identity |
|---|---|
| Account partition | Verified account/workspace key, connection/entitlement metadata, local cache policy and schema version; credentials separately protected. Never resolve an ID in the wrong partition. |
| Conversation summary | Remote conversation ID, title, timestamps/change indicators, archive/project membership and other observed relevant metadata; last verification, hydration/completeness state. |
| Conversation graph | Remote conversation ID, remote current node, node/message mapping with parent and children, branches, authorized visible content and metadata; verified revision/evidence, last sync. Preserve graph topology even when some node content is hidden/unavailable. |
| Message/node | Distinct observed node and message IDs, parent/children, role, content discriminator, relevant structured/visible payload, status and attachment/tool references. Preserve unknown authorized visible representations without unsafe execution. Do not acquire hidden reasoning. |
| Attachment | Remote file/reference ID, owning scope, media type, metadata, authorized retrieval status and locally cached content if permitted; explicit completeness and retention. Do not persist expiring access tokens/URLs as usable credentials. |
| Project | Remote ID, display metadata and membership, per-list completeness/checkpoint. |
| Local view and draft | Account, selected conversation, navigation epoch, unsent draft and intended controls/context; local draft ID for a not-yet-created chat. Not a remote conversation identity. |
| Operation | Durable local command ID, account, target conversation or new-chat intent, target parent, operation kind, payload or private reference, client message/remote correlation IDs where observed, state, evidence and timing. Pending intents survive restart. |
| Stream projection | Operation/remote turn and message identities, applied event IDs/cursor if the real protocol provides them, locally monotonic event sequence, relevant content deltas and terminal observation. Distinguish a partial streamed projection from a confirmed stored graph. |
| Sync checkpoint | Account, resource/list scope, observed paging/change token or last checked metadata, cache completeness, last successful verification, backoff deadline, in-flight generation and error. No invented server watermark or cursor. |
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
- Use explicit cache states: absent, partial, verified, stale, inaccessible,
  confirmed removed, plus an error/backoff observation. A failed request never
  destroys a valid cache or establishes absence. On revocation/sign-out prevent
  cross-account access; honor owner and upstream privacy/temporary semantics.
  Each state has one evidence (constitution II); elapsed time sets no state.

  | State | Evidence that sets it |
  |---|---|
  | absent | No stored body for the conversation id. |
  | partial | A stored body or list that a read gave only in part, or whose stored hash differs from its content (`chatgpt-web-export` `entry_is_complete`). |
  | verified | A complete body read whose index hash agrees with the last cheap read. |
  | stale | A cheap read (list, project list or batch) showed change evidence (ui.md rule L3 b) that no body read has applied. |
  | inaccessible | A body read refused with a status other than 404, 413 and 429. |
  | confirmed removed | A body read or a `PATCH` answered 404. A `stream_status` of `COMPLETE` is not this evidence. |
- Persist outgoing intent before dispatch and actual evidence as it arrives.
  Internal operation states distinguish prepared, dispatching,
  accepted, streaming, uncertain, terminal-confirmed, refused and not sent.
  An uncertain operation records whether acceptance evidence exists
  (uncertain (delivery) or uncertain (reply)). The transitions, their
  evidence, display and controls are the transition table of
  [ui.md](ui.md) section 10. The protocol
  observation catalogue maps real external states to these internal states.
  Acceptance and terminal completion require independent wire/stored evidence;
  uncertainty is durable and not automatically resent.
- Recover local projections and incomplete operations from the store after
  restart. Reconcile with upstream using observed identity/stream/status
  mechanisms, never generate a duplicate from an ambiguous outcome.
- Store only relevant authorized account data outside source control under
  owner-only permissions. Provide cache inspection, retention and explicit
  clearing. Retention must not discard unresolved operation evidence, local
  drafts or unrelated existing recorder data. Protect credentials independently.
