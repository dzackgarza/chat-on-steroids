# Tasks: Independent local-first ChatGPT client

The 2026-11-30 specification replaces the facade design.
Historical T001–T010 and the 2026-11-28 deployment are not acceptance of this
scope; see the dated [acceptance record](acceptance.md) and git history.
No task below is complete merely because the legacy UI or send bridge exists.
Run the associated independent acceptance checks as part of each task.

Every task follows FR-013: find the part in the references in
[research.md](research.md) and copy or adapt it before code is written.

## Phase S — Spike from references (first; FR-013, SC-007)

- [x] T027 [FR-013, SC-007] Copy the two candidate bases of research.md (Decisions) and build each: `assistant-ui` from its upstream example for an external message store and a custom thread list, and Open WebUI at a recorded revision. Record the upstream revision and license with the copied files. The `assistant-ui` copy includes the MathJax chain of research.md ("Mathematics with MathJax"): `remark-math` and `rehype-mathjax` in `MarkdownTextPrimitive`, the display-delimiter `preprocess` before `normalizeMathDelimiters`, and the `PACKAGE_VERSION` define in the Vite configuration.
- [x] T028 [US1, FR-013, SC-007] Assemble the spike on each base: serve summaries and bodies from the export library through the private surface, map the body graph to the message tree of the base, and reach the result of research.md (Decisions) in the copied interface: the sidebar lists, local search, a real conversation with MathJax mathematics, a real branch, the settings view, and a send that reaches the send route of the local service. Verify zero backend requests and no native page. For each base, count the lines written for this client (copied and removed lines do not count). The base with the smaller count is the base: record the two counts and the result in research.md, and give ui.md the source keys of the selected base.

## Phase 0 — Prove the transport (foundational; fastest discriminating checks)

- [ ] T011 [FR-001/012, SC-001/006] Inspect live site code and DevTools/network evidence; establish authorized session bootstrap/renewal and direct read with no native page runtime. Record actual errors and account binding.
- [ ] T012 [FR-004/005/012, SC-001/006] Observe the real new/existing send protocol and stream grammar, including terminal/error/identity evidence. Prove a direct authorized short streamed send and follow-up with the native frontend, CDP and extension/bridge send path absent; verify stored results. No browser fallback.
- [ ] T013 [FR-002–005/007/009/012] Establish the remaining real list/search/project, branch/mutation, sync/delta (with the times at which the page reads its sidebar list again with no owner action), resume, model/effort, attachment and tool/permission contracts from actual website code and live traces. Update evidence catalogue and generated OpenAPI, preserving uncertainty; continue verifying each operation as it is implemented. Include each ui.md row whose source has a `?`, and each request that ui.md marks as not yet observed:
  - the server responses of the menu writes in the `API` write table that are recorded only with a fake `200` (a successful Pin, a real Unpin, Archive, Rename, Move, Remove, Delete, New project, Delete project), the form of the delete response, and whether Move to project changes `update_time`;
  - the requests of Lock, Share prompt, Pin project, Share project and Project home, the response of `conversation/new_branch`, and what Lock does when it is clicked (the page's locked-chats flow);
  - the selection of one of several responses (`BUNDLE`: `PATCH conversation/{id}` with `current_node_id`), and the control and request for the versions of a regenerated reply;
  - the delete request with the "Delete files" option off, and whether the project chat lists and `pins?item_type=` answer while the history-detail budget is spent;
  - the edit and regenerate send requests, Stop, the attachment upload, and the send fields for a temporary chat, a GPT and the first send in a project; the temporary-chat Save;
  - the statuses of a refused body read (inaccessible), the meaning of `finish_details.type: skipped`, and the permission protocol;
  - for the send operation (machines/SendOperation.tla): the Retry request after a recovery timeout and after a send that did not leave (then set the matching constant of the model to TRUE), the recovery of a first send to a new chat that has no conversation id yet, the stop request, and the states that only the page's scripts show: a resume 404 `conduit_miss`, `stream_status` `FAILURE`, the end after 30 failed rounds, a 429 or 503 with a retry time during polling, the polling interval and time limit from message metadata (`poll_interval_ms`, `poll_freshness_max_mins`) and for image generation and pro models, and the error codes for which the page gives no Retry (`model_cap_exceeded`, `work_usage_limit_exceeded`, a deleted or not-found conversation, `detail.can_retry: false`);
  - the requests for many selected chats, read aloud, Share and shared-link delete, the custom-instructions save, memory delete and the memory switch, project settings, the GPT read, the stored form of a canvas, and the scheduled-task actions;
  - the requests of the Space view beyond `files/library`, of the Plugins and Sites views, of Dot (messaging and agent requests), of dictation and a voice conversation, and what Upgrade plan and Help open;
  - the request or stream event that gives the title of a new chat (the sidebar list and the batch call gave `New chat` for a chat that had its title, 2026-11-24);
  - the read that confirms Remove from project, New project and Delete project (machines/Mutation.tla).

## Phase 1 — Independent service, durable state and reads

- [ ] T014 [FR-001/011] Implement reusable independent typed backend transport and private credential/account lifecycle; replace browser-bound reads for this client. Preserve server restrictions and shared quota semantics. The transport writes the log record of each backend request (FR-016).
- [ ] T015 [FR-003/006/011, SC-002/005] Implement transactional account-scoped durable graph/cache, drafts, operation and sync records, safe migrations and retention/clear. Verify actual persistence, graph integrity and partition isolation across restart.
- [ ] T016 [US1, FR-002/003/006/007, SC-002/003] Implement cached account/project lists, local search, full graph hydration, the versions dialog and freshness/completeness projections. Write the log records of each cached-record transition and each list read (FR-016). Test real records, offline cached reads and zero history calls on cached selection.
- [ ] T017 [US3, FR-007/013/016, SC-003] Port the change detection of `chatgpt-web-export` as the first sync engine, then implement bounded resumable synchronization, coalesced refreshes, observed remote deltas/change detection or targeted reconciliation, removal verification, the timed background list check (research.md, Decisions) and durable backoff, with the log records of FR-016; exercise live external mutations and rate-limit/outage handling.

## Phase 2 — Delivery, streams and recovery

- [ ] T018 [US2, FR-004/005/008/016, SC-001/003] Implement durable intents, direct new/existing send, actual correlation, incremental upstream streaming, persisted events and terminal reconciliation, with the log records of FR-016. Wire the local HTTP contract; remove legacy bridge/composer and CDP dependencies from this service.
- [ ] T019 [US3, FR-005/007/008, SC-003] Recover UI/service disconnect and process restart, reconcile uncertain delivery, resume where the observed backend supports it and otherwise recover confirmed stored state. Prove no duplicate send and no lost durable state.
- [ ] T020 [US2/US4, FR-004/009, SC-004] Implement actual model/effort/context and project selection, edits/regenerate/Branch in new chat/stop and conversation management using observed direct operations, with the log record of each mutation transition (FR-016); test real backend outcomes.

## Phase 3 — Complete local interface and existing integration

- [ ] T021 [US1/US2/US3, FR-002–009/013, SC-001–004/007] Complete the independent UI on the spike's interface base, with renderers taken from the references: cache-first graph, durable drafts/navigation, rich visible rendering, local stream subscription/reconnect through `GET /api/events` in place of the socket of the fork, sync/error/recovery controls. Remove the parts of the fork that plan.md (Phase 2) lists. Use real local entry-point acceptance; no native page embedding or dependency.
- [ ] T029 [FR-014, SC-008] Sidebar, search, projects and settings of ui.md sections 1–3, 9 and 13 on the base's thread-list elements: the Recents options, pinned, row menu, inline rename, archived view, local search, list states. Run the acceptance scenarios of those sections.
- [ ] T030 [FR-014, SC-008] Thread view, tool-call rows, versions of a message and message controls of ui.md sections 4–7: renderers from the references, MathJax, the versions dialog from the replica graph, edit, regenerate, stop, Branch in new chat. Run the acceptance scenarios of those sections.
- [ ] T031 [FR-014, SC-008] Composer, delivery states, chat state, freshness, banners, activity view and keys of ui.md sections 8, 10–12 and 14, and the Activity log group of section 9 with `GET /api/log` and the recipe `chat-log` (FR-016). Run the acceptance scenarios of those sections and compare the request log with rules L1 to L8.
- [ ] T032 [FR-014, SC-008] Other ChatGPT features of ui.md section 15: project settings, GPTs, custom instructions, memory, shared links, canvas, image generation and library, Space and file library, Plugins, Sites, Dot, dictation and voice, Upgrade plan and Help, scheduled tasks. Build each control only after T013 observes its request; until then the control has the state "not yet available (T013)" of ui.md. Run the acceptance scenario of section 15 and compare the request log with rules L1 to L8.
- [ ] T022 [US4, FR-003/009, SC-004] Implement authorized attachments and rich/structured response rendering, account-enabled tools and permission interactions. Verify real file/tool lifecycle and visible results.
- [ ] T023 [US4, FR-010, SC-005] Integrate transport-neutral evidence with existing recorder/correlation and workstream execution owners. Verify actual MCP outcomes, identity/recovery fencing and parallel native-site use, without changing legacy workers or adding normal-turn authorization.
- [ ] T024 [FR-011, SC-005] Verify private access, credential isolation, account switching, safe rendering, cache retention/clear, migrations, resource bounds and shutdown against independent local or live authority.

## Phase 4 — Complete acceptance and deployment

- [ ] T025 [FR-012, SC-001–006] Extend real local entry-point acceptance to the complete matrix; run the direct independence smoke in under two minutes and bounded full live checks. Record dated wire/stored evidence, request counts and timings. Fix failures rather than accepting a legacy transport, mocked backend or incomplete receipt.
- [ ] T026 [FR-011/012, SC-001–006] Run applicable compiler/privacy/build checks, install the independent service privately (the unit gives the service its arguments; the checkout on rack stays at the facade revision `ad127df6` until then), preserve existing data and legacy worker operation, and verify deployed behavior against the same real criteria. Update quickstart, architecture record and acceptance evidence to describe the implementation actually verified. Check that each part copied after the spike has its source and license recorded (FR-013).
- [ ] T033 [FR-015, SC-009] Run acceptance A12 on the list of active chats (`scripts/chat-list.py`, recipe `chats`) against the real account with one disposable chat that generates, and record the run time. Before that, make the list read through the transport of the service and not through a browser tab, and observe what the backend holds for a chat whose tab shows the delivery time-out while `stream_status` is `COMPLETE` (seen 2026-11-22); the script shows that chat only from the banner of its open tab. `scripts/tests/test_chat_list.py` holds its focused tests.
