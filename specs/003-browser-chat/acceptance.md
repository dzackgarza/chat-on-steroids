# Acceptance: independent local-first ChatGPT client

On 2026-12-04 the composer showed the stored reply to a new message (A01).
The service also recovered a reply after an interrupted stream without a
second send (A05). A03 and A05 list the individual cases verified while
broader checks remain open. The November record covers the earlier bridge.

## Independent client milestone

T045 answers whether the full client is ready for independent use. Verify
A00–A07 and A09–A11 on the private laptop interface under SC-006. Reuse
valid evidence for unchanged inputs. A11 covers every scenario in sections
1–15 of [ui.md](ui.md), including account features, interactive replies,
citations, export, projects and the request limits. A01 alone proves only
the basic send. Record the tested revisions and dated evidence for each
case. An open, unavailable or failed case keeps the milestone open.

Use an ordinary chat without a workstream. Keep account tools and permission
interactions in A07. Evaluate workstream attribution and coexistence in A08
and the active-chat CLI in A12 for combined acceptance (T025). Rust migration
and administrative controls have their own acceptance under [#23](https://github.com/dzackgarza/chat-on-steroids/issues/23).

## Required acceptance matrix

Use the actual private entry point and real signed-in backend, with disposable
subjects and no interference with active workers. Establish each result against
the authority that owns it, not a fake ChatGPT response. Observe direct outgoing
service requests and compare real server records independently. Keep credentials,
private content and real identifiers out of committed evidence.

| Check | Requirements | Required observable evidence | Status |
|---|---|---|---|
| A00 Spike from references | FR-013, SC-007 | The copied reference interface, served through the private entry point, shows real account lists, a real conversation and a real branch from the local store. The request log shows zero backend requests and no native page. The copied files carry their upstream revision and license. | Pass (2026-12-04), with the export library as the local store. `scripts/test-browser-chat-spike.ts` passes its 8 steps on the built fork of Open WebUI (commit `e8a14e810`) through the private socket and a loopback relay on port 8780, in an isolated headless Chromium: the pinned chats, the projects and the first 100 recent chats equal the library files; search by message text opens the conversation; each message of the current branch shows, with one MathJax formula for each delimiter pair; the versions control shows the other version with no request to the service; the archived list equals the library files. Request log: every request goes to the private origin, the only refused request is the one `POST /api/send` (501), and the service process holds no TCP or UDP socket. The same steps passed on the `assistant-ui` copy at commit `f437f29c`. Revision and license: `interface/open-webui/UPSTREAM.md`, and `LICENSE` in the fork. On 2026-12-04 the same 8 steps pass on the SQLite replica that the service imports from the export library (fork commit `8a2252f66`), with an ended session: the service opens no network socket. |
| A01 Independent smoke | FR-001/004/005/012, SC-001/006 | In an isolated test environment with no native ChatGPT frontend, no CDP and no extension/bridge delivery, one short new chat sends directly, shows live progress and reaches a real stored reply; bounded list/read verifies IDs. Repeat for an existing chat in A03. | Pass (2026-12-04). With no ChatGPT tab, no CDP connection to a browser of the owner and no extension, `POST /api/send` of the service made a new disposable chat: the operation went prepared, dispatching, streaming, terminalConfirmed in about 40 s, the reply text arrived in operation events, and the read of the chat stored the reply. The service made one `f/conversation` request, one batch call and one body read; the isolated headless Chromium of the send challenge (spec.md) made the page requests of one preparation and sent no message. The same send from the composer of the interface showed Pending and then the stored reply. |
| A02 Local-first graph | FR-002/003/006, SC-002 | Compare real multi-branch graph, summary/project membership, content and IDs with backend. Switch A-B-A; restart service and UI; with upstream disconnected reopen cached graph and draft. Record zero upstream history requests on a cache hit; the freshness line shows the record's state and the time of its last body read. | Open |
| A03 Direct controls | FR-004/005/009, SC-001/004 | Direct existing-chat follow-up, real model/effort/context, edit/regenerate, Branch in new chat, stop and management operations. Observe request and terminal stream/stored graph/metadata, not composer activity or a bridge receipt. No official frontend to execute operation. | Open. Live through the service on disposable chats (2026-12-04): a follow-up, a regenerate, an edit as a sibling branch, a stop of a running reply (the stored reply was partial), rename, archive, unarchive, unpin and delete, each with its request in the activity log and its confirming read. Not run: model and effort, Branch in new chat. |
| A04 External changes | FR-002/003/007, SC-003 | Create/edit/branch/archive/rename/move/delete disposable records through a separate authorized session, then observe targeted local sync and matching remote records. Partial pages and failed reads do not delete cached records. | Open |
| A05 Recovery | FR-005–008, SC-003 | Disconnect UI and interrupt service during real dispatch/stream. Restart, restore durable intents and projection, reconcile actual stored message/turn, resume if supported, and reach correct terminal state without duplicate send or durable state loss. Record both definitive refusal and uncertain outcome handling. | Open. Live (2026-12-04, disposable chats): the service process was ended with SIGKILL while a reply streamed; after the restart the operation went uncertain and then terminalConfirmed by reads of the chat, the stored reply was complete, and the log of the operation has one `f/conversation` request. A send whose request failed with a connection error ended recoveryEnded, no chat resulted, and nothing was sent again. A send with an ended session ends notSent with no request (`scripts/test-browser-chat-access.ts`). Not run live: a disconnect of the interface during a stream, a refusal by the server, and the resume request (the service polls). |
| A06 Quota/auth | FR-001/006–008/011, SC-003/005 | Observe actual relevant quota/auth failure (or use dated real-use evidence where unsafe to induce); retain cache, respect Retry-After, avoid retrying uncertain sends, separate accounts on renewal/switch. No uncontrolled request load. | Open |
| A07 Rich capabilities | FR-003/009, SC-004 | Actual attachment upload/use/retrieval, rich rendered response, supported tool and permission interaction. Compare visible content/IDs and real tool result; unsupported or unavailable capability is not claimed complete. | Open |
| A08 App identity/coexistence | FR-010, SC-005 | Real MCP calls attributed to correct conversation and workstream/invocation using direct evidence; actual recorder output, no fake tab identity. Legacy native chat and independent chat coexist; no duplicate delivery or unauthorized new turn. | Open |
| A09 Security/durability | FR-006/011, SC-005 | Owner-only socket, reject wrong origin/nonce, unrecognized route and cross-account access; no secret in UI/log/cache/source. Real storage survives restart; owner clearing is local, preserves unrelated recorder data and unresolved operations. Safe untrusted rich rendering. | Open. `scripts/test-browser-chat-access.ts` passes (2026-12-04): owner-only socket and replica file, rejection of a wrong host, origin and nonce, fixed routes, no credential in an answer or in the replica. The cross-account case is in `scripts/test-browser-chat-replica.ts`. Safe rendering and the recorder data are not checked. |
| A10 Deployment | FR-011/012, SC-001–006 | Compiler/privacy/build and real deployed local entry-point checks. Verify service can run and restart independently of native website/bridge/CDP; no disturbance of unrelated workers. | Open |
| A11 Interface regions | FR-014, SC-008 | Each acceptance scenario of [ui.md](ui.md) sections 1 to 15 passes in the real interface on the private entry point. For each scenario the request log shows only the backend requests that the region permits (rules L1 to L8). Rows whose source has a `?` are confirmed against the live application first. | Open |
| A12 Active chats in the CLI | FR-015, SC-009 | With one disposable chat that generates and one whose newest message is older than the window, the default list has the first and not the second, with its model and length; a chat whose running state is not established shows as not known. The run reads exact times for no more candidate chats than its stated bound and ends in less than 60 seconds. A chat whose stream flag stays set while its newest message is older than the window shows that state and not idle. Each row has the title and the time of the newest activity. The run uses no browser. | Open. The list reads through the transport of the service with no browser tab; one default run took 8 s (2026-12-04). Live (2026-12-04): while a disposable chat generated (sent through `POST /api/send` at Instant), the default run (`scripts/chat-list.py`, 10 minutes, 20 candidates) listed it as busy with model `gpt-6-2` and its message counts, every listed row had a title and a newest activity inside the window, and the run took 18.5 s with no browser. Live (2026-12-24, 10 minutes, no browser): with 40 candidates, a chat with `stream_status` `IS_STREAMING` and a newest message 4 days old was in the list as `unverified` with the reason "IS_STREAMING without recent activity"; the run took 49 s. With 5 candidates, a disposable chat that generated was `busy`; the run took 25 s. In a second run a local relay cut the connection during the `stream_status` reads, and each chat inside the window was `unverified` with "Stream state unavailable: ERROR"; the run took 4 s. Not observed: the backend state of a chat whose tab shows the delivery time-out (T033). |

The smallest smoke (A01) must finish within two minutes on a healthy account
and declare a bounded request count. The full live matrix uses short real
actions and fits the constitution's 15-minute window; durable real-use records
supply evidence for conditions unsafe to induce on demand. Log stage times,
request counts, bytes, cache hits, observed states and source of evidence.
Use real file/database/process oracles for local durability and access checks.
A browser-mediated send, missing reply, unsupported protocol guess, failed
request or self-authored mock is not acceptance. Close every row only after its
actual required evidence exists.

---

## Historical live acceptance — 2026-11-28 (superseded facade)

All checks used the rack checkout, the real signed-in account reader and the real local app bridge. No conversation contents or authentication tokens are included in this record.

| Requirement | Observed result |
|---|---|
| FR-001 sidebar | HTTP 200: 50 recent, 50 archived, 13 projects, 10 conversations in the first project. Isolated Chrome rendered the recent, archived and project lists and switched among them. |
| FR-002 transcript | Live Chrome requested a selected conversation; the server returned HTTP 429, the client showed the actual retry time, and the next attempt after the time returned another HTTP 429. Current-branch rendering and identity-switch acceptance remain open. |
| FR-003 send and fresh chat | POST to the private surface returned HTTP 202 and the actual app command receipt. GET outcome returned HTTP 200, state queued. The bridge reports an in-flight local tool call and refuses to type while it runs. No turn-start or stored reply was observed; no second test send was submitted. |
| FR-004 updates | UI honors history Retry-After; generation/response update acceptance awaits a successful transcript and send. |
| FR-005 access | Missing nonce and external origin returned HTTP 403; unrecognized API route returned HTTP 404. Browser missing-nonce and unrecognized-route checks also passed. Socket and its directory were owner-only. The isolated test relay is loopback-only, header-protected, and temporary. |
| FR-006 deployment | Enabled systemd user service; app and authenticated browser not restarted. TypeScript check, JavaScript syntax check, repository verification and public-history privacy gate passed. |

The application is installed, not fully accepted. Both unresolved live checks were recorded in the original convergence tasks; neither an HTTP 202 nor an HTTP 429 counts as successful chatting.
