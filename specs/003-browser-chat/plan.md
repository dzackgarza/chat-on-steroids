# Implementation Plan: Independent local-first ChatGPT client

**Feature**: 003-browser-chat | **Spec**: [spec.md](spec.md)

## Architecture and authority

The service runs on the owner's laptop (owner decision, 2026-12-04); ChatGPT is
its only data source. It keeps the access protections of the former sidecar: an
owner-only socket, a nonce header and one loopback port. It serves the selected
reference interface, and one backend client does every read, send and change.
The service is independent of the official website runtime, except for the
challenge tokens of a send, which an isolated headless Chromium computes
([spec.md](spec.md), "The send challenge").

## Milestone deliverables

[The plan](plan.json) assigns the work and budgets. [The task list](tasks.md)
gives an inspection for each result. The phases below explain how the parts
fit together. The reference spike supplies the first history view. Its local
send route establishes no claim about direct delivery.

| Result | What to inspect |
| --- | --- |
| v1.1 Private history | Reopen the right account’s branch offline and check its freshness. |
| v1.2 Interrupted send | Count sends and compare the recovered reply with the stored message. |
| v1.3 Service administration | Inspect permissions and recorded work after a client crash. |
| v1.4 Organization | Reopen a pinned project and locate a moved chat. |
| v1.5 Cited export | Follow a source and compare the exported path with the selected branch. |
| v1.6 Conversation control | Edit, retry and branch with the selected model. |
| v1.7 Tools and files | Verify an actual permission decision and retrieve the result. |
| v1.8 Independent chat | Use the whole private interface without a workstream. |
| v1.9 Client continuity | Recover the same running operation from the CLI and the Rust client. |

T020 integrates model and mutation work. T022 covers the entire file and
tool exchange. T032 joins the account features in [ui.md](ui.md) section 15.
Apply its observation rule to each action. Preserve every request limit and
each unavailable state. A task checkmark records its own evidence. The
[acceptance matrix](acceptance.md) records which live cases remain open.
Keep `just test-commit` and `just test-push` in the native workflow.

### Checks on the original interface

These commits record the task checkmarks for the fork, service and protocol. Keep the [draft work for project settings and retry](https://github.com/dzackgarza/chat-on-steroids/issues/23#issuecomment-8039053139) with T032 and T022. The live connector and project exercises remain open.

| Task | Commit |
| --- | --- |
| T013 | [b228572af](https://github.com/dzackgarza/chat-on-steroids/commit/b228572af82190881bf65a6d3ccd6c323008521d) |
| T018 | [3d173bdd0](https://github.com/dzackgarza/chat-on-steroids/commit/3d173bdd0d3f55d9d0a9fde63cea2bcd105bfc3a) |
| T021 | [608176941](https://github.com/dzackgarza/chat-on-steroids/commit/6081769410fbfc001974dd6224242d178c9b04dd) |
| T037 | [29fa1e4b9](https://github.com/dzackgarza/chat-on-steroids/commit/29fa1e4b923a5784eaaf4e5c9d8f92914d622ddf) |
| T039 | [a67c4ad2e](https://github.com/dzackgarza/chat-on-steroids/commit/a67c4ad2e2feb5ba700944f23e23dcba7a9ee09d) |
| T040 | [51dcdecd2](https://github.com/dzackgarza/chat-on-steroids/commit/51dcdecd22f20408269e103666fadae357712fbb) |
| T041 | [3001ac91b](https://github.com/dzackgarza/chat-on-steroids/commit/3001ac91b7f0a4b5747b6c2b6fc8f3e3b3fee3c9) |
| T042 | [3cd38a583](https://github.com/dzackgarza/chat-on-steroids/commit/3cd38a583d80419bbb92a5117c792ef96136af4d) |
| T043 | [198a60941](https://github.com/dzackgarza/chat-on-steroids/commit/198a60941ff8584f585439a486cd59423c6151e8) |
| T044 | [cb37cd0c9](https://github.com/dzackgarza/chat-on-steroids/commit/cb37cd0c970d407b58488217e524cdc878b4abcf) |
| T047 | [3c7944b1f](https://github.com/dzackgarza/chat-on-steroids/commit/3c7944b1facb406fe23e79e014d5f995c1c49f37) |

## Construction order (FR-013, SC-007)

The client is an assembly. [research.md](research.md) names the reference for
each part. Work in this order:

1. **Spike (done 2026-12-04; research.md, Decisions).** The two candidate
   bases were copied and built, and the spike selected the fork of Open WebUI.
   The service serves conversation summaries and bodies from the export
   library through the private surface, and the fork shows real lists, a real
   conversation and a real branch. It makes no backend request and needs no
   browser. It is not acceptance of the transport.
2. **Grafts.** Add each new function to the running spike, in the phase order
   below: direct transport, replica and synchronization, delivery and streams,
   the interface regions, app integration. Each graft replaces one data source
   or one callback of the spike.

Before a part is written, look for it in the references. Copy it with its
license notice and source when it exists.

The parts of the client and the paths between them are the graph
[architecture.dot](architecture.dot) (`just machine specs/003-browser-chat/architecture.dot`
parses it; `dot -Tsvg` draws it). The state machines are the TLA+ modules of
[machines/](machines/); the code of each part implements its checked model.

The account backend owns remote identities, accepted mutations, and recorded
conversation state. The local service owns cached copies, durable drafts,
outgoing intents, the event cursor when one exists, and sync checkpoints. A
local stream event is evidence, not a guarantee that a terminal message has been
stored. The recorder's workstream-local session is not a replacement for the
account's conversation graph. See [data-model.md](data-model.md).

## Phase 0 — Establish the real protocol (FR-001, FR-012)

Start with [research.md](research.md), the existing API catalogue, generated
OpenAPI and CDP/bundle extraction. Observe real authorized flows for session
establishment/renewal, existing/new sends, model/effort, stream frames and
termination/resume, graph mutations, paging/deltas, files, projects and enabled
tools. Correlate request, response, subsequent stored record and account scope.
Document field/operation/stream evidence and unknowns; regenerate OpenAPI rather
than hand-writing its generated JSON. Establish a direct-client live proof of
authentication, one read and one short send with a real incremental reply,
without native page execution. Respect server authentication/challenges/limits;
do not imitate a successful result from a failed or unavailable operation.

## Phase 1 — Backend client and durable replica (FR-001–003, FR-006–008, FR-011)

- Put the protocol boundary in a reusable TypeScript module under
  `src/main/` (locate and reuse existing compatible auth, typed read, network,
  rate-limit and evidence code first). Extract semantics from
  `src/main/scheduled/reader.ts`, `src/main/scheduled/deliver.ts` and the API research without
  inheriting their CDP execution or composer dependencies. Keep credentials in
  an owner-only credential provider, not the HTTP UI or conversation database.
  No official-site script or browser runtime for chat operations.
- Keep `src/main/browser-chat/server.ts` as the private surface. Split the
  service into coherent protocol, storage, synchronization and delivery owners
  only as warranted by their contracts. Reuse the existing durable/evidence
  mechanisms where they satisfy the data model; use a transactional local
  SQLite replica for account graphs, indexes, outbox and checkpoints, with
  `node:sqlite`, the driver of the Node runtime that runs the service (Node 25.8
  on the laptop and Node 25.6 in the units on rack, checked 2026-12-04); no dependency is added.
  Do not create a second independent workstream execution ledger.
- Implement migrations, partitioning, stable graph identities, durable
  transactions, local search and cache-first reads. Import existing compatible
  owner-controlled conversation records only with account provenance, merge
  rather than destroy, and reconcile against current server state. Preserve
  legacy recorded workstreams independently of the owner's Clear of the cache.
- Port the change detection of `chatgpt-web-export` (index hash, detail hash,
  complete-copy test, project move without a detail request, bound on detail
  requests, pause between detail requests) as the first sync engine. Import its
  export library as the first replica content, with account provenance.
- Extend that engine using observed list/project pagination and metadata,
  change notifications or delta/history endpoints where verified. Never invent
  a server cursor. Persist page progress only with the corresponding data.
  Coalesce duplicate refreshes by account/conversation, share budget/backoff
  across local readers, prioritize active/explicitly opened chats and perform
  bounded resumable hydration. No unbounded startup fetch of all histories.
- For outgoing operations, persist the intent and protocol correlation IDs
  before sending, record actual response/stream evidence and reconcile uncertain
  sends without replay. Keep remote truth distinct from local provisional
  presentation. Persist stream updates transactionally and recover a running
  operation independently of UI attachment.

## Phase 2 — Complete the independent interface (FR-002–009)

[ui.md](ui.md) is the specification of the interface: regions, controls,
states, keys, the operation of each control and its request-load rule. Build
each region from the source that its rows name. The interface is the selected
reference base from the spike (the fork of Open WebUI, research.md Decisions),
not a new design. Connect it through the table of `src/lib/cos.ts` in the fork:
the replica graph supplies the message tree, `/api/list` and `/api/projects`
supply the chat lists, and the send, edit, regenerate, stop and Branch in new
chat controls call `/api/send` and `/api/operation`. Take each renderer (Markdown, code, attachments, tool rows)
from the base or from another surveyed reference before one is written. Render
mathematics with MathJax. Keep the identity/epoch-safe navigation rule of the
former assets. Provide durable draft/navigation restore, cached lists
and local search, full conversation tree and the versions dialog, rich content
rendering, attachments, account-supported model/effort and project/context
controls, tool/permission interactions, conversation management and direct
composer submission. UI subscribes to the service's local event projection;
the service consumes upstream streams even when the UI closes. Reconnect from
a local event sequence or snapshot plus replay, not from another upstream send.
The safe renderer for untrusted content is the one of the base: `marked` tokens, with DOMPurify on each HTML token (`Messages/Markdown/HTMLToken.svelte`, `MarkdownInlineTokens.svelte`), under the content security policy of the private surface (`script-src 'self'`). Mutations start only from explicit owner actions.

Parts of the fork that the client does not use:

| Part of Open WebUI | In the client |
|---|---|
| Python server and its database | Do not run. The table of `src/lib/cos.ts` answers each API path from the LOCAL routes. |
| Socket (`socket.io`) | Does not connect. One `EventSource` on `GET /api/events` takes its place: `src/lib/cos.ts` gives each local event to `chatEventHandler` of `components/chat/Chat.svelte` in the form of the socket event that the handler reads (`chat:message:delta`, `chat:message`, `chat:title`), and gives list events to the stores of the sidebar. |
| Controls with no LOCAL route: Workspace, Playground, Admin Panel, the model management and voice controls of Open WebUI, its sign-in pages | Removed from the fork. A control of ui.md takes the place of each where ui.md has one. |
| Branch selection held in the page | Removed. The thread shows the server branch (ui.md section 6). |

## Independent chat acceptance for v1.8 (T045)

The owner can use the complete [chat interface](ui.md) on the laptop with a
signed-in account and no active workstream. Judge this release on the
[independent client criteria](acceptance.md#independent-client-milestone).
The same criteria apply whichever service implements the private API.

## Phase 3 — Clients of the running service (FR-010, FR-011)

Judge the Rust chat client on continuity of conversations across service
reconnects (T046). Judge the administrative client on control of the running
service (T047). The [execution contract](../../docs/workstream-execution-contract.md)
governs workstream identity and recovery. The active-chat CLI has its own
real-account exercise (A12).

The [native service](../../docs/workstream-execution-contract.md#native-service-boundary)
owns the chat runtime. The Rust client requests account operations from
that running service. The administrative console uses the same service with
its own authority. Verify both can reconnect while the original operation
completes. `cos-admin` is the administrative client: it reads and changes
the settings, folders, tunnel credential, connection and execution controls
of the running service, and shows its diagnostics, log and command results.
#12:T003 adds the recorded sessions and #8:T005 the Desktop tools.
T023 and T026 record evidence for the earlier host arrangement.
For the replacement, verify service ownership under #8, direct delivery
under #11 and the actual installed clients under #7. Preserve these
observations at the direct transport boundary:

- before a send leaves, `noteAppOriginatedSend` registers it, so the recorder
  takes the turn as the app's own and not as a send from outside;
- the user message, the turn start, the reply, the title, the turn end and the
  request ids of the stream's messages (`metadata.request_id`, the join between
  a chat and the connector request that ChatGPT stamps) go to
  `recordChatObservations`.

The MCP endpoint takes no part: it is the surface that ChatGPT calls.

Reuse current session recorder and correlation owners with a transport-neutral
evidence producer. Map account conversation, remote message/turn, local command,
workstream and invocation only using established identity evidence. A standalone
chat need not have a workstream. When it does, retain the existing
[workstream execution contract](../../docs/workstream-execution-contract.md):
same authorization, disposition, recovery fencing and real MCP outcome
semantics. Preserve active work during cutover. Use direct delivery and the
shared account request budget.

## Phase 4 — Combined system acceptance and deployment for v1.9 (T025, FR-011–012, all SC)

Extend `scripts/test-browser-chat-spike.ts` to exercise the actual local
entry point, with authenticated direct transport and the native frontend,
extension delivery and CDP absent in the isolated test environment. Inspect
outgoing network evidence and independently compare server records. Run the
matrix in [acceptance.md](acceptance.md); a successful receipt without a stored
message, a rate-limited read, a mocked server, or a send through the old bridge
is not acceptance. Check privacy, type/build and packaging appropriate to the
change; install the private service without disrupting unrelated live work.
Verify the deployed entry point and its persistent storage on the laptop. Preserve
old service configuration/data during migration; no public listener.

## Resource and performance contract

Measure operation cost, request counts, transferred bytes, stage timings and
cache hit/miss before tuning. Cache hits require no upstream history request.
Bound concurrent requests and persisted queue/event growth; use observed
server limits and shared account budget. Store durable graph data independently
of in-memory projections; paginate UI and stream only needed events. Release
network resources when operations finish, and handle cancellation and shutdown
without abandoning uncertain operation evidence. No runtime native conversation
tabs; any separate authentication/research browser is explicitly accounted for
and released. The owner's Clear must not remove pending operations or
silently convert an incomplete cache into authoritative absence.

| Resource (constitution VI) | Held | Released |
|---|---|---|
| Disk | One SQLite database for each account under `~/.local/share/chat-on-steroids/browser-chat/`, mode 0600: the graphs, the journal, the checkpoints and the activity log; beside it the attachment bytes that the owner opened. Measured on 2026-12-04: the export library of the account holds 2,204 chats in 2.9 GB of JSON and Markdown files; 120 bodies are larger than 5 MB and the largest is 79 MB. The database holds each body one time, so about 1.5 GB for this account, and it grows with the chats of the account. One log record is under 1 KB; the first synchronization writes about 2,300 records. | The owner's Clear (FR-011). Nothing leaves by age. |
| Memory | The summaries of the lists (about 0.5 KB for each chat, 1.1 MB for 2,204 chats) and the open requests. A body is read from the database for each request and is not kept; the largest body is 79 MB. | The end of the request |
| History-detail budget | The body reads of rules L3 and L5 (ui.md) | The bounds of rule L5 |
| Send quota | One `f/conversation` request for each owner Send or Retry; none by the service alone | The end of the operation |
| Connections | One stream for each send operation that runs; one request at a time for each read of rule L8 | The terminal event or the end of recovery; the answer |
| Browser tabs, browser command lease | None | Not applicable |

## Constitution check

I: Owner directs work; no new agent policy or automatic normal sends.
II: Direct wire, stored backend and local execution evidence have distinct
authority; DOM is research-only.
III: Typed, observed external states; unknown does not trigger normal behaviour.
IV: Real direct-client acceptance, bounded 2-minute smoke/15-minute matrix;
local durability uses real file/database/process oracles.
V: Plain outcomes, evidence and next actions.
VI: No native chat tabs held, bounded shared resources and quota cooperation.
VII: Durable operation/sync evidence, request costs and timing from first version.
VIII: The connector keeps claims, roots, recording and receipts; the client
supplies evidence to the recorder and makes no second claim system (Phase 3).
