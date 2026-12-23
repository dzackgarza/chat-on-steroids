# Feature Specification: Independent local-first ChatGPT client

**Feature**: 003-browser-chat | **Created**: 2026-11-28 | **Revised**: 2026-12-03
**Status**: Replacement specification; implementation and live acceptance outstanding.

**Input**: A replacement interface for ChatGPT.com. The owner uses this client
in place of the official site for the actual ChatGPT.com account. The client uses
the real ChatGPT web backend protocol directly. The application owns its UI, local
conversation state, caching, synchronization and recovery. The official website
is a reference implementation to investigate with DevTools and its actual client
code, not the component that performs chat operations for this client. The client
is assembled from existing reference implementations. New code is limited to the
functions that no reference supplies.

## Architectural requirements (non-negotiable)

- This is a locally owned application surface for the owner's existing account,
  not a webview, iframe, proxy of the official frontend, DOM scraper, or alternative
  composer that drives another browser tab. Both reads and writes use the actual
  ChatGPT backend protocol through a locally owned client implementation.
- The running chat service MUST NOT depend on the official site's page lifecycle,
  scripts, React/Fiber state, selectors, extension, CDP connection, tab registry,
  composer or the legacy browser-driven send bridge. A native browser may be used
  for authorized sign-in or session renewal if required; it must not execute
  conversation operations. The service may use the official website in separate
  research/verification sessions. These are not runtime dependencies.
- The service MUST own a durable local replica of relevant account state, including
  full conversation graphs and rich visible message data, not just the selected
  branch or flattened text. ChatGPT remains authoritative for remote records,
  permissions and accepted mutations. The local store owns drafts, cached records,
  pending operations, sync progress and locally observed stream events.
- The replica keeps the request load on the ChatGPT backend low. A read that the
  replica can answer makes no backend request. Synchronization requests only the
  records that change evidence shows as changed.
- Reverse-engineer the real protocol and the behaviour of the official page with
  DevTools and a real signed-in browser: current page source, loaded/lazy
  JavaScript, network traces and independent live observations. Cover the backend
  functions and their APIs, the request sequences and state handling of the page,
  project organization, transcript updates, chat contents, streams, model
  controls, attachments and tool calls. Extend the existing
  generated OpenAPI and evidence catalogue. Do not invent the protocol, substitute
  the separately billed model API, or assume extracted endpoint names imply support.
  Respect authentication, account entitlements, server challenges and rate limits;
  do not bypass them. If an authorized direct operation cannot yet be established,
  that operation is an open implementation gap, not permission to fall back to
  website automation.

## Construction requirements (non-negotiable)

This client reproduces an interface that many implementations already supply.
Build it from those implementations. Do not design or write again what a
reference supplies.

- **Reuse first.** Before a component is written, find its existing
  implementation in the references below, then copy or adapt that
  implementation. Copy code freely, from every reference. The license of a
  reference sets what the copy carries (a notice, a license text, the license
  of the copied files); it is not a reason to write the part again. Keep the
  license notice and the source of each copied part. A component written from nothing states in
  [research.md](research.md) which references were examined and why none fits.
- **Least novelty.** Use the smallest amount of code, the fewest parts and the
  fewest new ideas. New design is limited to the functions that no reference
  supplies: the direct ChatGPT web backend transport, the durable local replica
  and its synchronization, delivery recovery, and the integration with the
  existing owners in this app.
- **Spike first.** The first deliverable is a working spike assembled from the
  references: a copied reference interface that shows real account records
  through the local service. Each new function is then grafted onto that spike.
  A custom design is not completed before the spike runs.
- **Open questions are settled from the references.** A question that this
  specification leaves open (which base, which layout, which behaviour) is
  settled from the prior art and the references by the rule of least novelty,
  and the document records the result with its evidence.
- **State machines are models, not prose.** Each state machine of this client
  is a TLA+ module in [machines/](machines/) that TLC checks, and each graph is
  a DOT file that Graphviz checks (`just machine FILE`). A document links to
  the model and says what it models; it does not restate the states,
  transitions or edges. The code implements the checked model.
- **The interface is specified by its references.** [ui.md](ui.md) states each
  region, control, state and key of the interface, the operation that each
  control starts, and the reference that each behaviour copies. Where ui.md is
  silent, the behaviour of the ChatGPT web application is the requirement.
- **The send challenge (owner decision, 2026-12-04).** ChatGPT accepts a send only
  with challenge tokens that the scripts of its page compute. For each send the
  service starts one isolated headless Chromium with the stored session. The page
  prepares a send request with a placeholder text. The service stops that request
  before it leaves the browser and takes its headers and the form of its body.
  The service then sends the message of the owner itself, in one direct request,
  and reads the stream itself. The headless Chromium sends no message, and it ends
  before the request of the service leaves. This is the only use of a page in the
  running service; the other requirements above stay in force.
- **Reuse is not a runtime dependency.** Code and protocol knowledge taken from
  the Chrome extension, the export tool or the official page do not make the
  page, the extension or a CDP connection part of the running chat service. The
  architectural requirements above stay in force.

| Need | Reference to reuse |
|---|---|
| Interaction model for many chats: sidebar, projects, search, archive, switching between chats, state of each chat | The ChatGPT and Claude desktop apps. Reproduce their model. |
| Interface code: layout, thread view, composer, Markdown/math/code rendering, branch controls, attachments, tool rows | An open-source interface in the ChatGPT.com style (the model that the ChatGPT, Qwen and DeepSeek sites and many public clones share), or the Codex and Claude Code desktop apps and their open-source equivalents. [research.md](research.md) records the surveyed candidates and the selected base. |
| Backend protocol and page behaviour | The observed API catalogue, generated OpenAPI and live schemas in `docs/`, and the Chrome extension in `extension/`, which already encodes page structure, React evidence, backend calls, turn lifecycle and archive handling. |
| Backend tool calls | The interpretation of backend tool calls that this app already has: the recorder, the correlation and MCP call evidence, and the tool-row logic of the extension. |
| Comparison and update of chats | The sibling `chatgpt-web-export` tool: index and detail hashes, the test for a complete local copy, project moves without a new detail request, a bound on detail requests, and conversion of a conversation body to Markdown. |

## User Scenarios & Testing

### US1 — Open the account and use its history locally (P1)

The owner signs in to the real account through the authorized session mechanism,
opens the local interface and sees real chats, archives and projects. They can
search, paginate and open a known accessible conversation ID/URL. The service
hydrates missing records and keeps the conversation graph locally. Cached chats
and their branches, attachments' metadata and rich responses render immediately
without a history request. Closing/reopening the UI or restarting the service does
not discard the cache, drafts or selected conversation. The owner can read
previously cached non-temporary conversations while upstream is unavailable and
sees when state was last synchronized.

**Independent test**: Compare an authenticated live list and graph, including a
real fork, with independently obtained server records. Reopen cached chats after
disconnecting upstream and restarting the service. Trace outgoing requests:
cached selection causes no history read; an uncached accessible ID hydrates from
the real backend; a stale A response cannot overwrite selection B or a later A.

### US2 — Send, stream and control a real conversation (P1)

The owner starts a conversation or sends to an existing branch, using model,
thinking effort, project/context and enabled tools appropriate to their account.
The local composer and client build the real request, send it directly and consume
the actual event stream. While a reply runs, the interface shows its live progress;
the complete reply then renders once, with structured content, tool activity and
attachments. Existing-chat sends use the
correct parent and account; a newly created conversation takes its actual server
ID. The owner can stop generation, edit a previous message, regenerate, view the
versions of a message and branch a version into a new chat using observed
backend operations. A submitted message is never silently
duplicated if delivery is uncertain.

**Independent test**: With all official ChatGPT tabs closed, the extension/bridge
delivery path unavailable and CDP disabled, create a disposable real chat and
receive a streamed reply through the local UI, send a follow-up, change the
supported model/effort, exercise a real branch operation and stop a running turn.
Compare server IDs, stored graph, request parameters and terminal state using
independent backend observations.

### US3 — Synchronize across sessions and recover interruption (P1)

The owner can use the account from the official site or another local client.
The local service detects and reconciles external creation, edits, branch changes,
title/archive/project moves and confirmed deletion. It retains already known
records through a temporary outage or HTTP 429. After a service or UI restart
during generation it restores the local conversation, pending send and last
observed stream state, determines what the backend actually accepted and resumes
or reconciles the reply. Uncertain submissions remain identifiable until resolved;
a timeout is not a failed send.

**Independent test**: Change a disposable chat from an independent session and
observe the local replica converge. Interrupt the local service during a real send
and generation, restart without opening the native site, reconcile the same
message/turn and compare the resulting graph with the backend. Verify that neither
duplicates nor loss of previously durable content occurs.

### US4 — Full ordinary chat interaction and local integration (P1)

The owner uses ordinary account chat workflows without returning to the native
site: formatted Markdown/math/code, supported rich/structured response types,
attachments (upload, display/download where authorized), model controls,
conversation management and available chat tools/connectors, including tool
permission interactions the account exposes. The interface reports real tool
activity and actual outcomes, not simulated chat or tool messages. Chat On
Steroids' MCP tools remain available on their existing capability surfaces;
workstream, recorder and delivery identities do not depend on a fabricated tab
identity. The existing native-site integration can coexist without either path
silently sending the other's pending operation.

**Independent test**: Use a real supported attachment and a real account-enabled
tool in a disposable chat, compare the server records and the actual local MCP
execution evidence where applicable, and exercise the relevant consent/permission
flow when exposed. Test title/archive/project management and a native-site chat
in parallel. Confirm that local delivery never opens or controls a native tab.

## Requirements

- **FR-001 — Account transport**: A reusable authenticated protocol client for the
  actual ChatGPT web backend. Keep credentials private, renew via authorized
  mechanisms and bind requests and local state to the correct account/workspace.
  Expose actual authorization failures and account restrictions. The session
  is the file `~/.config/chat-on-steroids/chatgpt-session.json` (access token,
  account id, cookies, expiry). `scripts/sync-rack-session.ts` writes it from
  the owner's signed-in Chromium and copies it to rack once for each token
  lifetime. The service reads the file for each request and never writes it.
  The account id of the file selects the partition of the replica. A file of
  another account opens another partition; the interface has no control that
  switches accounts.
- **FR-002 — Discovery**: Enumerate, search and page conversations, archives and
  projects; open any known accessible ID. Persist summaries, membership, cursors
  and sync evidence without treating a partial page as the whole account.
- **FR-003 — Graph and rendering**: Persist conversation/message/node identities,
  parent/child edges, server current node, all accessible branches, content types,
  visible structured response data, attachment references and relevant metadata.
  Render the current branch of the server faithfully, show the other versions
  as ChatGPT does ([ui.md](ui.md) section 6), and preserve unsupported authorized
  visible types for future rendering; never flatten away the graph. Do not seek
  hidden reasoning or unrelated sensitive account data.
- **FR-004 — Direct mutations**: Directly implement authorized new/existing sends,
  edits, regeneration, Branch in new chat, stopping and rename/archive/delete.
  Use observed protocol fields, actual remote outcomes and
  current account controls; no legacy composer limit or browser-dependent path.
- **FR-005 — Streams**: Consume and interpret the actual backend event protocol
  incrementally, preserving relevant identities, structured deltas, terminal
  evidence and typed errors. HTTP success alone is not completion. Reconcile
  stream results with stored server state. No full-history polling as a substitute
  for streaming.
- **FR-006 — Local-first persistence**: Durable owner-controlled storage survives
  process restart. Read cached records immediately, retain them on transient
  failure, persist drafts, navigation, operation journal and sync checkpoints,
  isolate account partitions and honor owner cache deletion
  and temporary-chat semantics. Cached content is not a fabricated current
  server result.
- **FR-007 — Synchronization**: Initial paged hydration and ongoing reconciliation
  using observed change indicators, message/branch identities, incremental
  fetches where supported, targeted refresh otherwise, and authoritative
  confirmation of removals. Deduplicate requests/events, reject stale responses,
  respect shared history quotas and Retry-After, and keep sync and generation
  independent of UI visibility. No blanket repeated history fetches. A backend
  request is made only for a record that is absent or that has change evidence.
  A list read is the evidence for an archive and a move that another client
  made. A deletion by another client shows when a body read of the chat
  answers 404; the absence of a chat from the list pages is no evidence
  ([machines/CachedRecord.tla](machines/CachedRecord.tla)).
  The background check covers the contents of the chats the owner has open,
  not the list alone: it also makes one batch call with the chats that the
  interface opened in this service run (the 10 most recent), so an open chat
  that the sidebar list pages do not hold, a project chat among them, gets its
  change evidence; the body of each chat that the check shows changed is read.
  A synchronization run of the whole list is a check too. The owner sees the
  age of the last complete check and whether the data may be out of date
  ([machines/SyncCheck.tla](machines/SyncCheck.tla)).
  While the service runs it repeats the background list check of rule L8
  ([ui.md](ui.md)) at an interval of 5 minutes. When the times at which the
  page reads its sidebar list again are observed, the check takes those
  times; when the page has no such read, the interval stays 5 minutes
  ([research.md](research.md), Decisions).
- **FR-008 — Delivery recovery**: Persist a local operation and its correlation
  identities before dispatch. The states of a send operation, the evidence of
  each transition and its recovery are the model
  [machines/SendOperation.tla](machines/SendOperation.tla), which copies the
  recovery of the ChatGPT page. Recover pending
  work without blind replay; retry only when non-delivery is established or
  verified server idempotency makes the retry safe. Surface unresolved
  uncertainty and allow explicit owner-directed resolution. The owner's
  controls are those of the page: Retry on the failed message, and Refresh of
  the chat (one body read), which shows what the server stored.
- **FR-009 — Ordinary chat capabilities**: Local rendering and controls for model
  and effort, projects/context, rich content, branch workflows, attachments and
  supported account tools/permission interactions. Validate actual account
  availability; distinguish an unimplemented client operation from an upstream
  restriction. The visible application is not a permanently text-only prototype.
- **FR-010 — Integration**: Preserve existing MCP capability boundaries and durable
  workstream/assignment/invocation semantics. Supply direct-transport evidence to
  the existing recorder/correlation owners using stable real identities; no
  fabricated browser observations or second competing delivery ledger. Do not
  alter existing native-tab workers or add autonomous sends beyond existing owner
  authorization.
- **FR-011 — Privacy and deployment**: Private owner-only service and local UI, no
  public listener, no arbitrary upstream proxy, no credentials exposed to the UI
  or logs, no real account data in source control. Account-specific data is stored
  with private permissions outside the checkout. Bound process lifetimes
  and traffic; provide owner-controlled cache inspection/clear and safe migrations.
  The replica removes no record by age or by size. Clear has three scopes: one
  chat, all chats, the activity log. [plan.md](plan.md) (Resource and
  performance contract) states what each resource holds.
- **FR-012 — Evidence and independence**: Maintain a dated protocol evidence
  catalogue and live acceptance for every implemented remote operation, including
  failures, quotas, wire and stored state. Accept only real direct-operation
  evidence with the native frontend and legacy delivery path disabled for the
  test. Maintain a bounded verification loop and never weaken requirements to
  declare the prior facade complete.
- **FR-013 — Reuse-first construction**: Assemble the client from the references
  in the construction requirements. The interface comes from an existing
  implementation. The comparison and update logic comes from the export tool.
  Protocol and tool-call interpretation come from the catalogue, the extension
  and the recorder in this repository. Record the source and license of each
  reused part. New code exists only for a function that no reference supplies.
- **FR-014 — Interface**: Implement the interface in [ui.md](ui.md): layout and
  shell, sidebar, search, thread view, tool-call rows, versions of a message, edit,
  regenerate and stop, composer, settings, delivery states, chat state and
  freshness, activity view, projects and chats in parallel, keys, and the other
  ChatGPT features (section 15). Each control starts only the local operation
  and the backend requests that its row states, and obeys the request-load rules
  L1 to L8. Projects are local (owner decision, 2026-12-05): the client keeps
  its own tree of projects and sub-projects and the place of each chat in it,
  and a change of them makes no backend request; the projects of ChatGPT stay
  in the replica as observed data (ui.md section 13).
- **FR-015 — Active chats in the CLI**: The command-line control plane lists
  the chats of the account that are active now. The default list holds only
  the active chats; `minutes=0` gives every candidate chat, and
  `archived=true` reads the archived chats in place of the live chats.
  A chat is active when a turn generates now or its newest message is inside
  a window of 10 minutes (the `minutes` argument changes it), by evidence of
  the chat itself and not by the sidebar list time. Each row gives the title
  of the chat, the time of its newest message, the model that answered last
  and its length: the count of messages, the count of tool messages, and the
  visible text in tokens at four characters for each token. The list needs no
  browser and no desktop application: it reads through the transport of the
  service, so it runs on a host with no display. A running state that the
  command cannot establish shows as not known, never as idle; a chat inside
  the window is listed with that state. A stream flag that stays set while
  the newest message of the chat is older than the window (`stream_status`
  `IS_STREAMING`, or `async_status` 3 in the batch call) shows as the state
  `unverified`, and the default list holds that chat. The flag is the server
  flag of the mark "running not confirmed" in
  [machines/ChatMark.tla](machines/ChatMark.tla). It is the state from which
  the page reaches its banner "Message delivery timed out", and it is not
  proof of a running turn. The page computes the banner; no stored message
  holds it (`docs/chatgpt-backend-api.md`, recovery rules). When the owner's
  Chromium answers on its DevTools port and has a tab of the chat open, the
  list shows the banner of that tab as `alert`; the list does not need the
  browser. For a chat whose tab shows the banner while `stream_status` is
  `COMPLETE` (seen 2026-11-22) no backend evidence is known, and the list
  with no browser does not show the banner for it. The default run reads exact times only for the 20
  newest chats by list time (the `candidates` argument changes it), because
  fewer than 10 chats are active at one time (the owner's statement of
  2026-11-22), and it ends in less than 60 seconds. A chat outside the
  candidates that generates is not listed; a larger `candidates` covers it. Each column says what it measures.
  `scripts/chat-list.py` (recipe `chats`; `docs/justfile.md`) is the command.
- **FR-016 — Activity log**: The service writes one log record for each of
  these events, with its time and the ids of the account, the chat and the
  operation: each backend request (its trigger of rule L8 in [ui.md](ui.md),
  method, path, status, duration and `Retry-After`); each transition of a
  cached record, a list read, a metadata mutation and a send operation (the
  models of [machines/](machines/)), with the evidence of the transition; and
  each reconciliation of the replica with the server (what differed, and what
  the replica took from the server). The server record is the authority in
  each reconciliation. A record holds no credential and no message text
  (FR-011). The owner can read the log of one chat, of one operation and of
  one synchronization run: `GET /api/log` ([contracts/http.md](contracts/http.md))
  and the recipe `chat-log`. The records are rows of the replica database
  ([data-model.md](data-model.md)).

## Success Criteria

- **SC-001**: Independent runtime: a live new chat, follow-up, stream and history
  retrieval succeed with no native ChatGPT page, extension send path or CDP
  runtime; network evidence establishes direct authorized client requests.
- **SC-002**: Cached account data and a multi-branch conversation remain correctly
  usable after restart and upstream outage; cached selection generates zero
  history requests. Rich visible state is retained.
- **SC-003**: Live cross-client mutations and interrupted generation reconcile
  with server records without losing durable data, mixing accounts/branches or
  duplicating a send. Actual 429 and auth failure preserve known cache and report
  the next action.
- **SC-004**: Ordinary chat workflows in US2/US4 work against the real account,
  including model/effort, branch operations, attachments, enabled tools, stop
  and conversation management; no official frontend required to execute them.
- **SC-005**: Owner-only access, credential isolation, safe content rendering,
  cache controls and account partitioning pass negative checks. Legacy native
  workflows remain operational and local MCP tool attribution agrees with the
  actual call log and workstream execution contract.
- **SC-006**: A minimal direct live smoke uses one short prompt and bounded reads
  and completes in under two minutes on a healthy account. Full live acceptance
  fits the constitution's 15-minute window; evidence records exact calls, timing
  and outcomes. Failed or unavailable checks remain open.
- **SC-007**: The spike runs before other work: a copied reference interface
  shows real account lists, a real conversation and a real branch through the
  local service. Each later function is a graft onto it. The delivered client
  has no hand-written substitute for a component that a selected reference
  supplies.
- **SC-008**: Each acceptance scenario in [ui.md](ui.md) passes on the real
  local entry point. The request log of each scenario shows only the backend
  requests that the rows of that region permit.
- **SC-009**: With one chat that generates and one chat whose newest message
  is older than the window, the default list of FR-015 has the first and not
  the second, with the model and the length of the first. The run reads
  exact times for no more candidate chats than its stated bound and ends in
  less than 60 seconds. A chat whose stream flag stays set while its newest
  message is older than the window is in the default list with the state
  `unverified`, not idle.

## Scope

Initial deployment: Linux rack or another owner-controlled Linux host, with
Chromium on the owner's desktop using the local service (SSH forwarding for a
remote host). Chromium is the one supported browser; each check of the
interface runs in it. The client replaces the ChatGPT.com interface for the account: each
view and control of the signed-in page is in scope ([ui.md](ui.md), section 15
for the views outside the core conversation workflows). A control whose
request is not yet observed is built after task T013 observes it. Existing
authenticated account/backend semantics,
not the public model API, determine available capabilities. The former
text-only sidecar is historical implementation material, not an alternative
definition of completion. Its hand-written interface is not the base of this
client; the selected reference interface replaces it.
