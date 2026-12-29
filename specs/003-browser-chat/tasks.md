# Tasks: Independent local-first ChatGPT client · Chat client #23 [dzackgarza/chat-on-steroids#23](https://github.com/dzackgarza/chat-on-steroids/issues/23)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `003-browser-chat`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Search and reopen private account history offline
Deliverable: The owner can reopen a cached branch, search its messages and tell how current the local copy is. Accounts have separate histories.
Inspect: Compare a real branch with the server, disconnect and reopen it after a restart. Check cached selection makes zero history calls. Switch accounts and inspect the other partition. Use A00, A02, A04 and A06 in acceptance.md.
Acceptance: just test

### Unit U27: T027
Paths: interface/**, specs/003-browser-chat/research.md
Budget: 1h
Agent: standard
- [x] T027 id = "T027"
    order = 0
    prerequisites = []
    requirements = ["FR-013", "SC-007"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "42013088dbb976d32c8b6a4c7b12582e7661769e", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/42013088dbb976d32c8b6a4c7b12582e7661769e"}]}
    goals = []
    description = "[FR-013, SC-007] Copy the two candidate bases of research.md (Decisions) and build each: `assistant-ui` from its upstream example for an external message store and a custom thread list, and Open WebUI at a recorded revision. Record the upstream revision and license with the copied files. The `assistant-ui` copy includes the MathJax chain of research.md (\"Mathematics with MathJax\"): `remark-math` and `rehype-mathjax` in `MarkdownTextPrimitive`, the display-delimiter `preprocess` before `normalizeMathDelimiters`, and the `PACKAGE_VERSION` define in the Vite configuration."
    acceptance = "Build both reference bases with their recorded revisions and licenses."

### Unit U28: T028
Paths: interface/**, scripts/*spike*, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T028 id = "T028"
    order = 1
    prerequisites = ["T027"]
    requirements = ["FR-013", "SC-007"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "42013088dbb976d32c8b6a4c7b12582e7661769e", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/42013088dbb976d32c8b6a4c7b12582e7661769e"}]}
    goals = []
    description = "[US1, FR-013, SC-007] Assemble the spike on each base: serve summaries and bodies from the export library through the private surface, map the body graph to the message tree of the base, and reach the result of research.md (Decisions) in the copied interface: the sidebar lists, local search, a real conversation with MathJax mathematics, a real branch, the settings view, and a send that reaches the send route of the local service."
    acceptance = "Verify zero backend requests and no native page. For each base, count the lines written for this client (copied and removed lines do not count). The base with the smaller count is the base: record the two counts and the result in research.md, and give ui.md the source keys of the selected base."

### Unit U11: T011
Paths: docs/chatgpt-backend-api.md, scripts/chatgpt-*, src/main/browser-chat/**
Budget: 1h
Agent: standard
- [x] T011 id = "T011"
    order = 2
    prerequisites = []
    requirements = ["FR-001", "FR-012", "SC-001", "SC-006"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c61ae8e0804872562e91a63b6de6e2c06fcb2ddb", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c61ae8e0804872562e91a63b6de6e2c06fcb2ddb"}]}
    goals = []
    description = "[FR-001/012, SC-001/006] Inspect live site code and DevTools/network evidence; establish authorized session bootstrap/renewal and direct read with no native page runtime. Record actual errors and account binding. Evidence (2026-12-04): with the session file and no browser, `GET /backend-api/me` and the sidebar list answered 200; the first synchronization of the service read 2525 list entries in 98 requests, all 200 (`docs/chatgpt-backend-api.md`, Transport and authentication). The session file comes from the session timer of the owner's Chromium (FR-001)."
    acceptance = "Retain dated session and direct-read evidence without a native page."

### Unit U14: T014
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T014 id = "T014"
    order = 3
    prerequisites = ["T011"]
    requirements = ["FR-001", "FR-011", "FR-016"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c61ae8e0804872562e91a63b6de6e2c06fcb2ddb", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c61ae8e0804872562e91a63b6de6e2c06fcb2ddb"}]}
    goals = []
    description = "[FR-001/011] Implement reusable independent typed backend transport and private credential/account lifecycle; replace browser-bound reads for this client. Preserve server restrictions and shared quota semantics. The transport writes the log record of each backend request (FR-016). Done: `src/main/browser-chat/transport.ts`."
    acceptance = "Exercise the independent transport and check every request log under FR-016."

### Unit U15: T015
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T015 id = "T015"
    order = 4
    prerequisites = ["T014"]
    requirements = ["FR-003", "FR-006", "FR-011", "SC-002", "SC-005"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "446d18c41a4e06f2f75a00f53e8304153fff7caa", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/446d18c41a4e06f2f75a00f53e8304153fff7caa"}]}
    goals = []
    description = "[FR-003/006/011, SC-002/005] Implement transactional account-scoped durable graph/cache, drafts, operation and sync records, safe migrations and the owner's Clear. Import the export library as the first replica content, with account provenance."
    acceptance = "Verify actual persistence, graph integrity and partition isolation across restart. Done: the replica (`src/main/browser-chat/replica.ts`, `node:sqlite`, one file for each account, mode 0600), the import, Clear, and the restart and other-account cases of `scripts/test-browser-chat-replica.ts`. Drafts are rows of the replica (`GET` and `POST /api/draft`). Operation records: each send is a row of the `send` table (operation id, kind, chat, message, state, reason) written before its request, and each mutation and send transition is a log record with its operation id; the replica case of a restart with a send not at rest reads them back."

### Unit U16: T016
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T016 id = "T016"
    order = 5
    prerequisites = ["T015", "T028"]
    requirements = ["FR-002", "FR-003", "FR-006", "FR-007", "SC-002", "SC-003", "FR-016"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "38358e597fc3cb26cb4b1f94f1bb6df873fc315d", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/38358e597fc3cb26cb4b1f94f1bb6df873fc315d"}]}
    goals = []
    description = "[US1, FR-002/003/006/007, SC-002/003] Implement cached account/project lists, local search, full graph hydration, the versions dialog and freshness/completeness projections. Write the log records of each cached-record transition and each list read (FR-016)."
    acceptance = "Test real records, offline cached reads and zero history calls on cached selection. Done: lists, projects, search, the body graph with models, attachments, reasoning, tool steps and citation links, the versions dialog, the freshness line and the log records from the replica; `scripts/test-browser-chat-spike.ts` runs with an ended session and the service opens no network socket. A body whose first stored node has a parent that the mapping lacks is stored as partial, and the thread shows a line before the first message after the gap, with \"Partly loaded\" in the freshness line (`2cd5a8e9`, fork `48f5230af`; replica and spike cases). Nothing of the interface is open."

### Unit U17: T017
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T017 id = "T017"
    order = 6
    prerequisites = ["T014", "T015", "T016"]
    requirements = ["FR-007", "FR-013", "FR-016", "SC-003"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e229cae4cf9f7c7066c84be4a2d7916301fb7bc9", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e229cae4cf9f7c7066c84be4a2d7916301fb7bc9"}]}
    goals = []
    description = "[US3, FR-007/013/016, SC-003] Port the change detection of `chatgpt-web-export` as the first sync engine, then implement bounded resumable synchronization, coalesced refreshes, observed remote deltas/change detection or targeted reconciliation, removal verification, the timed background list check (research.md, Decisions) and durable backoff, with the log records of FR-016;"
    acceptance = "exercise live external mutations and rate-limit/outage handling. Done: `src/main/browser-chat/sync.ts` and `scripts/test-browser-chat-replica.ts`; live on 2026-12-04 the first list read found 6 changed chats among 2201 imported and 555 chats that the export did not hold. Live (2026-12-04, disposable chat): an archive made by another client was not shown by the two timed list checks after it (they read only the live list, and absence is no evidence, rule L8), and was shown by the owner refresh of the chat (one body read); a delete made by another client then gave a body read 404 and the state confirmedRemoved. Live 429 (2026-12-04): a body read answered 429 with Retry-After 4; the service logged the Upstream transition to history limited, and the limit had ended at the next account read. Live outage (2026-12-04): the service ran as a transient user unit with `RestrictAddressFamilies=AF_UNIX`, so no request could reach the network. A list read and an account read set the connection to offline with the reason \"connection error\"; a send ended notSent with \"No response from ChatGPT. Check your connection.\" (the headless Chromium could not start its page) and no `f/conversation` request. Under the normal unit, one list read set the connection to available, and the notSent send stayed notSent with no second request. An outage on the side of ChatGPT (a 5xx) is not reproducible on demand; its answers take the path of every non-200 answer."

### Unit U34: T034
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T034 id = "T034"
    order = 7
    prerequisites = ["T017"]
    requirements = ["FR-007"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "af4a352fea0df22027658ffe599d7d5892a1844b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/af4a352fea0df22027658ffe599d7d5892a1844b"}]}
    goals = []
    description = "[US1, FR-007] Sync status. The background check makes the batch call of the open chats and reads the bodies of the chats it shows changed; the replica keeps the times of the last complete check and of the last check that was not complete, with its reason; `GET /api/account` gives them; the sidebar shows `StatusLine` and the freshness line adds `FreshnessNote` ([machines/SyncCheck.tla](machines/SyncCheck.tla); ui.md, sidebar row Sync status and section 11)."
    acceptance = "Done when: a test through the real sync with a fake backend shows that an open project chat changed on the server is read again by the timed check, that a check whose body read answers 429 is not complete and keeps the time of the last complete one, that the times survive a restart, and that a later complete check clears the failure; the spike states test shows the failed state in the interface; screenshots at 1440 and 500 px are inspected. Done (2026-12-05): `src/main/browser-chat/sync.ts` (the batch call of the open chats, the body reads of every stale chat, the outcome of the background check and of a synchronization run of the whole list), `replica.ts` (`stale`), `service.ts` (`GET /api/chat` adds the chat to the open chats); the fork's `CosSyncStatus.svelte`, `cos.ts` (`syncStatus`) and `CosFreshness.svelte`. The case of `scripts/test-browser-chat-replica.ts` failed before the change and passes after it; the spike states test passes with the line \"Sync failed just now; no sync has completed\" of the spike service, whose session has ended; screenshots at 1440 and 500 px inspected."

## Milestone v1.2: Resume an interrupted conversation without a duplicate send
Deliverable: A direct send shows live progress. After a disconnect the owner sees the stored reply or a precise unresolved state and can see why an action is unavailable.
Inspect: Send a new message and a follow-up from the private interface. Interrupt the stream, reconnect and compare terminal state, message IDs and the number of sends with the server. Exercise A01 and A05 and inspect the disabled controls.
Acceptance: just test

### Unit U12: T012
Paths: docs/chatgpt-backend-api.md, scripts/chatgpt-*, src/main/browser-chat/**
Budget: 1h
Agent: standard
- [x] T012 id = "T012"
    order = 8
    prerequisites = ["T011"]
    requirements = ["FR-004", "FR-005", "FR-012", "SC-001", "SC-006"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "f0f7658e44d66959aa8b0eadd7a501e992ce5b08", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/f0f7658e44d66959aa8b0eadd7a501e992ce5b08"}]}
    goals = []
    description = "[FR-004/005/012, SC-001/006] Observe the real new/existing send protocol and stream grammar, including terminal/error/identity evidence."
    acceptance = "Prove a direct authorized short streamed send and follow-up with the native frontend, CDP and extension/bridge send path absent; verify stored results. No browser fallback. Done (2026-12-04): the owner allows an isolated headless Chromium to compute the challenge tokens of each send (spec.md, the send challenge). A new chat and a follow-up went out as direct requests of the service with a streamed reply and a stored result, with no ChatGPT tab, no CDP connection to a browser of the owner and no extension (`docs/chatgpt-backend-api.md`, Transport and authentication)."

### Unit U19: T019
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T019 id = "T019"
    order = 9
    prerequisites = ["T012", "T014", "T015"]
    requirements = ["FR-005", "FR-007", "FR-008", "SC-003"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5b99578c8e8fa7a138050f5dcef288daa256eed1", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5b99578c8e8fa7a138050f5dcef288daa256eed1"}]}
    goals = []
    description = "[US3, FR-005/007/008, SC-003] Recover UI/service disconnect and process restart, reconcile uncertain delivery, resume where the observed backend supports it and otherwise recover confirmed stored state."
    acceptance = "Prove no duplicate send and no lost durable state. Done: a dropped stream and a start of the service with a send not at rest go to uncertain and end by reads of the chat, with no second send (case in the replica test). Live (2026-12-04): a SIGKILL of the service during a stream, then a restart, ended terminalConfirmed with the complete stored reply and one send request. Resume: a stream that drops before its terminal event sends `f/conversation/resume` with the conversation id and the count of data events received (the encoding event included) at the delays of rule L8; a 200 continues the reply, and a 404 or the twelfth failed try starts polling (two replica cases). The resume carries the token of the stream's `resume_conversation_token` event as `x-conduit-token`; with no token there is no resume, as in the page, so a send that the service finds not at rest after a restart polls at once. Live (2026-12-04): a probe that closed its stream after 6 events resumed at offset 6 with no gap and no repeat (`scripts/chatgpt-send-probe.ts`). Live (2026-12-04, disposable chat): the event subscription of the interface (`GET /api/events`) was closed after the second streaming event and opened again 4 s later; the new subscription began with its snapshot, the send ended terminalConfirmed with the complete reply, and the operation log has one `f/conversation` request."

### Unit U18: T018
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*, justfile
Budget: 1h
Agent: standard
- [x] T018 id = "T018"
    order = 10
    prerequisites = ["T012", "T014", "T015", "T019"]
    requirements = ["FR-004", "FR-005", "FR-008", "FR-016", "SC-001", "SC-003"]
    evidence = {"pending": "003-browser-chat T018 acceptance"}
    goals = []
    description = "[US2, FR-004/005/008/016, SC-001/003] Implement durable intents, direct new/existing send, actual correlation, incremental upstream streaming, persisted events and terminal reconciliation, with the log records of FR-016. Wire the local HTTP contract; remove legacy bridge/composer and CDP dependencies from this service. Done: `POST /api/send` stores the intent, takes the page tokens (`challenge.ts`), sends `f/conversation` directly, publishes operation events with the reply text, and ends by a read of the chat (`send.ts`, table `send`, log records of machine SendOperation; cases in `scripts/test-browser-chat-replica.ts`; live new chat and follow-up). The interface sends through `POST /api/send` and shows the states of the operation events and of `GET /api/sends` (fork `4bb93bf82`; `scripts/test-browser-chat-spike-send.ts` and `scripts/test-browser-chat-spike-states.ts`). Stop: `POST /api/operation` kind `stop` sends `stop_conversation` with the headers of the send; live on a disposable chat (2026-12-04) the stream ended and the stored reply was partial. Regenerate: `POST /api/send` kind `regenerate` sends the variant request that the page sends; an edit is a send with the parent of the edited message; both ran live on a disposable chat (2026-12-04). The interface sends `kind: \"next\"`, regenerates with `kind: \"regenerate\"`, edits with `kind: \"next\"` and the parent of the edited message, and stops through `POST /api/operation` (fork `ce1b2f300`; `scripts/test-browser-chat-spike-send.ts` and `scripts/test-browser-chat-spike-actions.ts`). Power: `POST /api/send` takes `power` (instant, medium, high, extraHigh, pro) and sends the model and effort that the page sends for it; a live send at Instant got a `gpt-6-2` reply (2026-12-04). The power control of the interface (\"Select ChatGPT model\", fork `3e1e6b8c2`) sends its position as `power` with send, regenerate and edit. Retry: `POST /api/send` kind `retry` (`conversationId`, `parentId` of the failed message) sends the variant with `regeneration_source: \"error_retry\"`; live, it made a second reply (2026-12-04). Branch in new chat: `POST /api/send` kind `next` with `branchFrom` (`conversation`, `message`), no `conversationId` and `parentId` = the message, sends the branching fields of the page; live, it made a new chat (2026-12-04). The interface sends Retry of a refused send with a chat id as kind `retry`, and the first send of Branch in new chat with `branchFrom` (fork `7fb3cf949`; `scripts/test-browser-chat-spike-states.ts` and `scripts/test-browser-chat-spike-versions.ts`). Open: the removal of the legacy parts."
    acceptance = "Require SC-001 and SC-003 and verify removal of the remaining legacy dependencies."

### Unit U21: T021
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/spike-*, justfile
Budget: 1h
Agent: standard
- [x] T021 id = "T021"
    order = 11
    prerequisites = ["T016", "T017", "T018", "T019", "T028"]
    requirements = ["FR-002", "FR-003", "FR-004", "FR-005", "FR-006", "FR-007", "FR-008", "FR-009", "FR-013", "SC-001", "SC-002", "SC-003", "SC-004", "SC-007"]
    evidence = {"pending": "003-browser-chat T021 acceptance"}
    goals = []
    description = "[US1/US2/US3, FR-002–009/013, SC-001–004/007] Connect the spike's interface base to the service: the replica routes in place of the export library, local stream subscription and reconnect through `GET /api/events` in place of the socket of the fork, durable navigation. Remove the parts of the fork that plan.md (Phase 2) lists. T029 to T032 build the regions. Use real local entry-point acceptance; no native page embedding or dependency. Done: the replica routes, the banner of the account state, the wait for a body read and the reload on list events (fork commit `8a2252f66`). Done: one `EventSource` on `GET /api/events` gives the operation events of a send to `chatEventHandler` as `chat:message:delta`, `chat:message` and `chat:title`, and list events to the sidebar; a `snapshot` reads the account and the sends again with no new send; the socket.io client does not load; Workspace, Playground, Admin Panel, the admin settings, voice mode, the sign-in pages and the local branch selection are removed with the components only they used (fork commit `e1c1e86de`); `test-browser-chat-spike-send.ts` asserts the word count of the streamed reply in its progress row and the not-found view on the removed routes. Open: `scripts/test-browser-chat-spike.ts` not run; `just spike-library` fails (top-level await in a CommonJS transform)."
    acceptance = "Run the real local entry-point and spike checks for SC-001–003 and SC-007. For SC-004, verify the interface integration through the replica routes, event stream, reconnect and durable navigation."

### Unit U35: T035
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T035 id = "T035"
    order = 12
    prerequisites = ["T028"]
    requirements = ["FR-014"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "af4a352fea0df22027658ffe599d7d5892a1844b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/af4a352fea0df22027658ffe599d7d5892a1844b"}]}
    goals = []
    description = "[FR-014] The interface shows no task id or other text of this specification: a control whose request T013 has not observed shows the reason \"Not available yet\" (ui.md, rules)."
    acceptance = "Done when: no visible string, title or tooltip of the fork's build names a task id, and the spike tests that read these reasons pass. Done (2026-12-05): the fork's `later` and the two Sidebar tooltips read \"Not available yet\"; no task id is left in the fork's `src` outside the locale files, which hold none; `scripts/test-browser-chat-spike.ts` (13 cases) and the states test pass."

### Unit U36: T036
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T036 id = "T036"
    order = 13
    prerequisites = ["T035"]
    requirements = ["FR-014"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "e183c73d7fc0fb834448af8524519d74abda5612", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/e183c73d7fc0fb834448af8524519d74abda5612"}]}
    goals = []
    description = "[FR-014] A disabled control of the interface is greyed out with its own label, and only its hover tooltip gives the reason (ui.md, rules, row Control)."
    acceptance = "Done when: no disabled control of the fork shows the reason as visible text or as its label; the spike test hovers a not-yet-available sidebar entry and a Settings button, sees the tooltip with the reason, and sees no reason text on the page; screenshots inspected. Done (2026-12-05): the fork's `Sidebar/Unavailable.svelte` (rows, menu entries and rail icons), Data Controls (Import, Export, Archive All, Delete All, Manage), Personalization (Edit, Manage) and Shared links (Manage) wrap the greyed-out control in the tooltip of the reason; the Images and Documents entries of the search filter give it as their hover title. The Settings case of `scripts/test-browser-chat-spike.ts` failed on the old build and passes on the new one; screenshots of both tooltips inspected."

### Unit U38: T038
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T038 id = "T038"
    order = 14
    prerequisites = ["T012", "T016"]
    requirements = ["FR-005", "FR-014"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "dc8a801ca0f73767d669959277ac505fe12406e0", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/dc8a801ca0f73767d669959277ac505fe12406e0"}]}
    goals = []
    description = "[FR-005/014] Reply in progress (ui.md section 10). A streaming reply shows the spinner, the word count and the timer, and renders once when its operation comes to rest. Before the change, record a fixture of a real streamed reply to the prompt \"What is a coend?\": the stream events in order with their arrival times, and DOM dumps and screenshots of the reply at intervals while it streams."
    acceptance = "Done when: the fixture is in the repository; a test replays the fixture into the interface and sees no reply text before the end, a growing word count, and at the end the render of the stored reply. Done (2026-12-05): the fixture is `scripts/fixtures/browser-chat-coend-stream` (118 operation events in 61 s, DOM and screenshots every 5 s, the stored reply), made by `scripts/record-browser-chat-stream.ts`; the fork's `ReplyProgress.svelte` and `ResponseMessage.svelte` show the progress row (fork `0679d0d2b`), whose timer counts from the send time that `GET /api/sends` gives, also after a reload (fork `fda3d3e90`; the reload case of `scripts/test-browser-chat-spike-send.ts` and `scripts/test-browser-chat-access.ts`). `scripts/test-browser-chat-spike-progress.ts` failed on the build of fork `c79490529` (no progress row) and passes on the new build: only the row in the reply, a word count equal to the words received at each event, a timer that counts up, and at the end a render equal to the render of the stored chat after a reload; screenshots at 1440 and 500 px inspected. The text of a send operation was not the stored reply while it streamed (it lost the first part of the reply, then showed a later part with each piece twice), so the word count was wrong: the stream sends each text piece to a hidden fragment and to the visible merged message, and the field `c` of an event names its message. The reducer of `src/main/browser-chat/send.ts` keeps each message by `c`, gives the text of the last visible assistant text message, and applies each operation of a patch event by itself (a `remove` operation has no value). Done (2026-12-05, `96163c43`, `23dea85e`): the recorded-stream case, which asserts that each streaming text extends the one before it, of `scripts/test-browser-chat-replica.ts` (fixture `scripts/fixtures/chatgpt-conversation-stream-coend.json`, made by `scripts/record-chatgpt-conversation-stream.ts`; red at `8388acc1` and `7a44585c`) passes; one live send through `scripts/live-browser-chat-send.ts` streams 145 texts that each extend the one before and end at the stored text part; the header of `scripts/fixtures/browser-chat-coend-stream/events.json` states that its operation events show the defect."

## Milestone v1.3: Control and audit the running private service
Deliverable: The owner can change permissions, inspect activity and identify the workstream behind a call across restarts. Only the authenticated owner can change service state.
Inspect: Use cos-admin against the running service. Inspect permissions, diagnostics and the recorder after disconnect, crash, second-client access and reconnect. Check the owner-only socket and deployed entry point under A08–A10 and #23.
Acceptance: just test

### Unit U23: T023
Paths: src/main/session/**, src/main/browser-chat/**, src/main/workstreams.ts, scripts/test-browser-chat-*
Budget: 1h
Agent: standard
- [x] T023 id = "T023"
    order = 15
    prerequisites = ["T012", "T014", "T015"]
    requirements = ["FR-010", "SC-005"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "f6de6aae465e6d0bb05fbc418633b430490f795f", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/f6de6aae465e6d0bb05fbc418633b430490f795f"}]}
    goals = []
    description = "[US4, FR-010, SC-005] Integrate transport-neutral evidence with existing recorder/correlation and workstream execution owners."
    acceptance = "Verify actual MCP outcomes, identity/recovery fencing and parallel native-site use, without changing legacy workers or adding normal-turn authorization. The app hosts the service, and the evidence goes to the recorder by direct calls (owner decision, 2026-12-04; plan.md Phase 3). Done when: the desktop app and the headless daemon start the service from their configuration; a send registers its origin and its observations, request ids included, reach the recorder of the same process (test through the real recorder with a temporary data directory); the units of `deploy/` and their recipe are removed and quickstart.md describes the hosted service. Done (2026-12-04): `src/main/browser-chat/host.ts`, `service.ts` and `evidence.ts`; the app configuration has `browserChat`; `scripts/test-browser-chat-evidence.ts` (the real recorder: every event has source app, the turn start has send origin app, and a `metadata.request_id` of the turn is joined to the chat); the units and their recipe are deleted. Live on the laptop: the installed desktop app started the service on its socket and 127.0.0.1:8780, and a disposable chat sent through it left a session in the app recorder with session start, user message, final reply, turn start (send origin app) and turn end, each with source app; the chat was deleted. The headless daemon, run on the laptop with a copy of that configuration and no tunnel, started the service on the socket and 127.0.0.1:8780, answered the page and the account read, and stopped with exit 0."

### Unit U24: T024
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, scripts/test-browser-chat-*
Budget: 1h
Agent: standard
- [x] T024 id = "T024"
    order = 16
    prerequisites = ["T014", "T015", "T016"]
    requirements = ["FR-011", "SC-005"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "2463bfaff9045e579836af076ead26e9fb96030e", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/2463bfaff9045e579836af076ead26e9fb96030e"}]}
    goals = []
    description = "[FR-011, SC-005] Verify private access, credential isolation, a session file of another account (it opens another partition), safe rendering, the owner's Clear, migrations, resource bounds and shutdown against independent local or live authority. Done: `scripts/test-browser-chat-access.ts` (owner-only socket and replica file, host, origin and nonce checks, fixed routes, no credential in an answer or in the replica). Chat Markdown shows HTML, images and frames as text, the source list loads no favicon, and the spike test checks a fixture body with a script, remote images, frames, a remote font and media (fork `48f5230af`, `9ad120f5`); the replica test checks the bound of 100 body reads in one run, and the access test checks that SIGTERM exits 0, removes the socket and closes the replica (`2cd5a8e9`). The replica test checks that a synchronization run waits for each answer before its next request, that a second Synchronize joins the run in progress, that two reads of one body in flight make one request, and that each read of a chat takes its body from the database (a body written through a second connection shows at the next read). The access test starts the service again with a session file of another account: it opens a second replica file, shows the default view and no sends, and does not write the first file. The replica test opens a file of schema version 3 and finds it at version 4 with its sends kept."
    acceptance = "Check SC-005 against the independent local and live authorities."

### Unit U26: T026
Paths: systemd/**, scripts/**, justfile, README.md
Budget: 1h
Agent: standard
- [x] T026 id = "T026"
    order = 17
    prerequisites = ["T016", "T017", "T019", "T023", "T024"]
    requirements = ["FR-011", "FR-012", "SC-001", "SC-002", "SC-003", "SC-004", "SC-005", "SC-006", "FR-013"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "52fc14ad125589ad4441f6d684c73b097acc0c5d", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/52fc14ad125589ad4441f6d684c73b097acc0c5d"}]}
    goals = []
    description = "[FR-011/012, SC-001–006] Run applicable compiler/privacy/build checks, install the independent service privately (the unit gives the service its arguments; the checkout on rack stays at the facade revision `ad127df6` until then), preserve existing data and legacy worker operation, and verify deployed behavior against the same real criteria. Update quickstart, architecture record and acceptance evidence to describe the implementation actually verified."
    acceptance = "Check that each part copied after the spike has its source and license recorded (FR-013). Decision of the owner (2026-12-04): the browser chat runs on the laptop, not on rack. Done: the app hosts the service (T023); quickstart.md has the configuration and the places. The unit of the facade on rack is stopped and disabled. The architecture record is [architecture.dot](architecture.dot), with the modules of `src/main/browser-chat/`, and the first section of plan.md."

### Unit U47: T047
Paths: service/**, src/**, scripts/**, specs/003-browser-chat/**, justfile
Budget: 1h
Agent: standard
- [x] T047 id = "T047"
    order = 18
    prerequisites = ["dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#8:T002"]
    requirements = []
    evidence = {"pending": "003-browser-chat T047 acceptance"}
    goals = []
    description = "Connect settings, permissions, diagnostics and activity views to the authenticated service through the Rust administrative client under #23 (plan.md, Phase 3)."
    acceptance = "Verify each supported operation against actual service state on its platform. Exercise disconnect, crash, second-client and reconnect cases from #23 while the service retains ownership."

## Milestone v1.4: Organize chats and return to a pinned project
Deliverable: Local projects and pins retain the owner’s arrangement. Organize finds chats across projects and shows where each one belongs.
Inspect: Pin a chat and a project, move a search result and remove a local project. Reopen the client and compare order, membership, row icons and deletion with ui.md sections 2 and 13.
Acceptance: just test

### Unit U37: T037
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T037 id = "T037"
    order = 19
    prerequisites = ["T016"]
    requirements = ["FR-014"]
    evidence = {"pending": "003-browser-chat T037 acceptance"}
    goals = []
    description = "[FR-014] Local pins (ui.md section 2, rows Pinned and Row menu; section 13, Project menu). Pin and Unpin of a chat or a project change the local pins through `POST /api/view`, with no backend request and no limit; Pinned shows the local pins and not the pins of ChatGPT; the replica keeps the pin of ChatGPT of each chat and project (data-model.md). The kinds `pin` and `unpin` of `POST /api/operation` are deleted."
    acceptance = "Done when: a test through the real service pins 11 chats and a project with zero backend requests, and they show in Pinned after a restart; a chat pinned only on ChatGPT shows in Recents; the actions spike test pins and unpins through the row menu and the project menu."

### Unit U39: T039
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T039 id = "T039"
    order = 20
    prerequisites = ["T016"]
    requirements = ["FR-014"]
    evidence = {"pending": "003-browser-chat T039 acceptance"}
    goals = []
    description = "[FR-014] Local projects (ui.md section 13, rows Project list, Seed, Project chats, New project, Project menu, Move and reorder; section 2, rows Projects and Row menu; data-model.md, Local project and Local place; contracts/http.md, `POST /api/organize`). The replica holds the local tree and the local place of each chat; the service seeds the tree once from the ChatGPT projects and places new projects and chats by the rule Seed; the sidebar shows the tree with sub-projects, New sub-project, local Rename and Delete project, Move to project and Remove from project as local changes, and the drag rules copied from `OW` `Sidebar/RecursiveFolder.svelte`. The kind `move` of `POST /api/operation` and its request are deleted."
    acceptance = "Done when: a test through the real service seeds a replica that has ChatGPT projects and no tree, then makes a project and a sub-project, places three chats, moves the sub-project, renames and deletes a project, refuses a move of a project into its own sub-project, and keeps the tree and the places after a restart, with zero backend requests; a list read that shows a chat in another ChatGPT project changes its observed project and not its local place, and a ChatGPT project that the replica gets for the first time makes a top-level local project; the actions spike test makes a sub-project and drags a chat into it in the sidebar; screenshots at 1440 and 500 px are inspected."

### Unit U42: T042
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T042 id = "T042"
    order = 21
    prerequisites = ["T037", "T039"]
    requirements = ["FR-014"]
    evidence = {"pending": "003-browser-chat T042 acceptance"}
    goals = []
    description = "[FR-014] The Organize view (ui.md section 13, Organize view; contracts/http.md, `GET /api/organize/search`). The full-window view at `/organize` with the project tree, the chat table, the filters, title search with Fuse.js and content search with MiniSearch in the service, the index built at the first content search of a service run and changed with each stored body."
    acceptance = "Done when: a test through the real service finds a chat by a word of a reply with one letter changed in the scope Replies and not in My messages, and the reverse for a word of a user message, and gives the count of chats with no text; the spike test runs the four acceptance scenarios of the Organize view, with zero backend requests in the request log; screenshots at 1440 and 500 px are inspected."

### Unit U40: T040
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts, scripts/browser-chat-spike-page.ts
Budget: 1h
Agent: standard
- [x] T040 id = "T040"
    order = 22
    prerequisites = ["T016", "T042"]
    requirements = ["FR-014"]
    evidence = {"pending": "003-browser-chat T040 acceptance"}
    goals = []
    description = "[FR-014] The chat icon (ui.md section 2, row Chat row): every chat row has the chat icon (`OW` `icons/ChatBubble.svelte`) at the size and place of the folder icon of a project row."
    acceptance = "Done when: a spike test finds the icon on the chat rows of Pinned, Recents, an open project, the Activity view, the search results and the Organize view; screenshots are inspected."

## Milestone v1.5: Inspect sources and export the selected branch
Deliverable: The reader can trace a cited claim to its source and carry the selected conversation, including structured replies, into an export.
Inspect: Open a cited reply containing a component and follow the marker. Select another branch, export it and compare the messages and links with the selected path. No sibling reply belongs in the export.
Acceptance: just test

### Unit U41: T041
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, src/main/scheduled/**, scripts/test-browser-chat-replica.ts, docs/chatgpt-backend-api.md
Budget: 1h
Agent: standard
- [x] T041 id = "T041"
    order = 23
    prerequisites = ["T016"]
    requirements = ["FR-003", "FR-014"]
    evidence = {"pending": "003-browser-chat T041 acceptance"}
    goals = []
    description = "[FR-003/014] Citations (ui.md section 4, rows Citation markers and Sources; `docs/chatgpt-backend-api.md`, Citation markers in message text). The service resolves the private-use markers, the `<Cite>` elements and the lenticular markers when it makes the shown body and gives each in the one private-use form with source positions, and it removes the cited-span characters and keeps their text; the fork's citation extension matches only that form and renders the chip and the card of `OW` `Markdown/SourceToken.svelte`."
    acceptance = "Done when: a replica test with a fixture body made from the recorded shapes (no private text) gives, for a `<Cite refs>` element of two refs in the reply's own `search_result_groups`, a `<Cite ref>` that resolves in a `web.run` message of the turn, a `Cite` element of a component program whose sources are the `items` of the component result of its `__resolutionId` (row ChatGPT components), a ref that resolves only in another turn, a private-use `cite` marker, a `filecite` marker, a `hidden` marker, a lenticular marker of a `webpage_extended` entry, a lenticular marker with no entry and a span of the cited-span characters, the expected source lists and markers; the spike test renders that body with the chips of acceptance 7 of section 4, the card on hover, the text `[0,1]` unchanged, and no `<Cite`, `【` or private-use character in the page; Copy of the message gives Markdown links."

### Unit U44: T044
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, src/main/scheduled/**, scripts/test-browser-chat-replica.ts, scripts/test-browser-chat-local.ts, docs/chatgpt-backend-api.md
Budget: 1h
Agent: standard
- [x] T044 id = "T044"
    order = 24
    prerequisites = ["T041"]
    requirements = ["FR-003", "FR-014"]
    evidence = {"pending": "003-browser-chat T044 acceptance"}
    goals = []
    description = "[FR-003/014] ChatGPT components (ui.md section 4, row ChatGPT components; `docs/chatgpt-backend-api.md`, Reply components). Service: for a reply with `model_dil_v2.code`, run the program with the stubs of the row and give the shown text in the tag form of the row, with its TeX span and split-formula rules (T030 runs the program and gives the mathematics and `svg` parts; this task gives the layout, text and data elements as tags, the `state` of each capitalized element by `__resolutionId`, and each `Cite` in the private-use form of T041 with the `items` of its result). Interface: the fork's `marked` block and inline extensions read the tags with their attribute values and dedented Markdown content and render the layout, text and data components of the row, with `chart.js` for `Chart` and `@lucide/svelte` for `icon`; a click on a `button` or a `pressable` and a change of a `checkbox` send `POST /api/component` and show the new shown text; a tag with JavaScript in the text part of a reply with no program is an Unknown content block. Export removes the tags and keeps their content (T043). The tag form of this task replaces most of the interim Markdown form of T030. Handlers: `POST /api/component` runs the handler of the last run and answers the new shown text."
    acceptance = "Done when: a replica test runs every program of the replica and gives, for a fixture body made from the recorded shapes (no private text), the tag form with the `state` of each capitalized element, a `Cite` in the private-use form with the sources of its result, a loop-built `svg` as static SVG text, the k-th `Chart` widget from the text part, and the text part for a reply with no program; a test through the real service sends the handler of a fixture program with a `DIL.useState` toggle and gets the shown text of the toggled state; the spike test renders both cases of acceptance 9 of section 4 with no tag, no TeX source and no indented Markdown as raw text; screenshots of a reply with a `card` and a `grid` at 1440 and 500 px are inspected; and the rendering of `Chart` and `DisplayAutomation` (source `API?`), and a reload of the page after a toggle of an expand control, are compared with the same replies on the live page, and the row is corrected where they differ."

### Unit U43: T043
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/test-browser-chat-local.ts
Budget: 1h
Agent: standard
- [x] T043 id = "T043"
    order = 25
    prerequisites = ["T041", "T044"]
    requirements = ["FR-014"]
    evidence = {"pending": "003-browser-chat T043 acceptance"}
    goals = []
    description = "[FR-014] Export and links (ui.md section 4, row Export and links; contracts/http.md, `GET /api/export`)."
    acceptance = "Done when: a test through the real service gives for a fixture body the Markdown of `EXP` `render_markdown` over the current branch, with mathematics as stored TeX, citations as Markdown links, component tags removed with their content kept and the gap line of a partial chat, and a 404 for a chat that the replica does not hold; the spike test runs acceptance 8 of section 4 (clipboard contents, the downloaded file, zero backend requests) and sees the four entries disabled with \"Not saved yet\" in a new chat."

## Milestone v1.6: Choose a model and revise a conversation
Deliverable: The owner controls model and effort, edits a message, retries an interrupted turn and can branch from a particular version without losing the original.
Inspect: Use A03 and ui.md sections 4–8, 10–12 and 14. Compare the selected version, menu actions, retry state and activity log with the direct requests and stored graph. Check refusal, stale data and rate limiting.
Acceptance: just test

### Unit U13: T013
Paths: docs/chatgpt-*, scripts/chatgpt-*, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T013 id = "T013"
    order = 26
    prerequisites = ["T011", "T012"]
    requirements = ["FR-002", "FR-003", "FR-004", "FR-005", "FR-007", "FR-009", "FR-012"]
    evidence = {"pending": "003-browser-chat T013 acceptance"}
    goals = []
    description = "[FR-002–005/007/009/012] Establish the remaining real list/search/project, branch/mutation, sync/delta (with the times at which the page reads its sidebar list again with no owner action), resume, model/effort, attachment and tool/permission contracts from actual website code and live traces. Update evidence catalogue and generated OpenAPI, preserving uncertainty; continue verifying each operation as it is implemented. Include each ui.md row whose source has a `?`, and each request that ui.md marks as not yet observed. [docs/chatgpt-bundle-requests.md](../../docs/chatgpt-bundle-requests.md) (recipe `chatgpt-request-catalogue`, 2026-12-04) lists the request templates of the page's scripts; a request named there exists, and its body and answer stay to be observed:\n  - the server responses of the menu writes in the `API` write table that are recorded only with a fake `200` (Archive, Rename, Delete), the form of the delete response, and whether a move of a chat to a ChatGPT project by another client changes `update_time`;\n  - the requests of Lock, Share prompt, Share project and Project home, the response of `conversation/new_branch` (observed 2026-12-04: an unstored copy of the chat; the first send of the branch stores it), and what Lock does when it is clicked (the page's locked-chats flow);\n  - the selection of one of several responses (`BUNDLE`: `PATCH conversation/{id}` with `current_node_id`; LIVE 2026-12-04, and `POST /api/operation` kind `select` sends it), and the control and request for the versions of a regenerated reply;\n  - the delete request with the \"Delete files\" option off (read from the page's scripts 2026-12-04: no query), and whether the project chat lists and `pins?item_type=` answer while the history-detail budget is spent;\n  - the request of the page's own Edit control, the attachment upload, and the send fields for a GPT and the first send in a project; Branch in new chat in a temporary chat; observed 2026-12-06: Save sends `selected_leaf_id` and returns a new `conversation_id`; observed 2026-12-05: a temporary send carries `history_and_training_disabled` and `temporary_chat_requests_personalization` (`docs/chatgpt-backend-api.md`, Temporary chats);\n  - the meaning of `finish_details.type: skipped`, and the permission protocol; observed 2026-12-05: a temporary body read answers 404 `conversation_inaccessible` with `can_retry: false`;\n  - for the send operation (machines/SendOperation.tla): the Retry request after a recovery timeout (then set the matching constant of the model to TRUE; observed 2026-12-04: after a first send that did not leave, the page's Retry opens an empty new chat and sends nothing, so `RetryAfterNotSentObserved` stays FALSE), the recovery of a first send to a new chat that has no conversation id yet, and the states that only the page's scripts show: a resume 404 `conduit_miss`, `stream_status` `FAILURE`, the end after 30 failed rounds, a 429 or 503 with a retry time during polling, the polling interval and time limit from message metadata (`poll_interval_ms`, `poll_freshness_max_mins`) and for image generation and pro models, and the error codes for which the page gives no Retry (`model_cap_exceeded`, `work_usage_limit_exceeded`, a deleted or not-found conversation, `detail.can_retry: false`);\n  - the requests for many selected chats, read aloud (`BUNDLE`: `POST pronunciation/synthesize?format=mp3`, body not yet read), Share and shared-link delete, project settings, the GPT read, the stored form of a canvas, and the scheduled-task actions;\n  - the requests of the Space view beyond `files/library`, of the Plugins and Sites views, of Dot (messaging and agent requests), and of dictation and a voice conversation;\n  - the request or stream event that gives the title of a new chat (the sidebar list and the batch call gave `New chat` for a chat that had its title, 2026-11-24); observed 2026-12-04: the stream event `title_generation`, which the service now stores;\n  - the events of the page's user websocket (`celsius/ws/user`, `enable_websocket` of `conversation/init`): whether it carries a change of a chat or of the list. An event that does becomes change evidence of rule L4 in place of the timed list check."
    acceptance = "Cover the complete outstanding observation list and all cited ui.md rows with dated protocol evidence."

### Unit U48: T048
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 3h
Agent: standard
- [ ] T048 id = "T048"
    order = 27
    prerequisites = ["T013", "T018"]
    requirements = ["FR-004", "FR-009", "SC-004", "FR-016"]
    evidence = {"pending": "003-browser-chat T048 acceptance"}
    goals = []
    description = "Apply the selected model, effort, context and project to a new send and a follow-up through the observed direct operations."
    acceptance = "Compare the outgoing fields, saved conversation and visible selections on a disposable chat. Verify the FR-016 transition records."

### Unit U49: T049
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 4h
Agent: standard
- [ ] T049 id = "T049"
    order = 28
    prerequisites = ["T013", "T018"]
    requirements = ["FR-004", "FR-009", "SC-004", "FR-016"]
    evidence = {"pending": "003-browser-chat T049 acceptance"}
    goals = []
    description = "Complete the direct edit, regenerate, stop and Branch in new chat operations for the selected message, including the stored parent and terminal states."
    acceptance = "Compare the resulting versions, branch ancestry and stopped reply with the server graph. A rejected change keeps the prior branch and shows the reason."

### Unit U20: T020
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 3h
Agent: standard
- [ ] T020 id = "T020"
    order = 29
    prerequisites = ["T013", "T018", "T048", "T049"]
    requirements = ["FR-004", "FR-009", "SC-004", "FR-016"]
    evidence = {"pending": "003-browser-chat T020 acceptance"}
    goals = []
    description = "[US2/US4, FR-004/009, SC-004] Implement actual model/effort/context and project selection, edits/regenerate/Branch in new chat/stop and conversation management using observed direct operations, with the log record of each mutation transition (FR-016); test real backend outcomes. Done: rename, archive and unarchive (`src/main/browser-chat/mutation.ts`, `POST /api/operation`, the row menu of the fork), with the case in `scripts/test-browser-chat-replica.ts`. Live (2026-12-04): rename, archive and unarchive of a disposable chat, each confirmed by the batch call. Delete uses the request that the page sends (`docs/chatgpt-backend-api.md`, chat and project management); it ran live on disposable chats (2026-12-04). The interface has Delete with its dialog in the row menu, the chat menu, Archived chats and `Ctrl+Shift+Backspace`; a refusal shows the reason of the service (fork `ce1b2f300`; `scripts/test-browser-chat-spike-actions.ts`). The row shows Pending change for an accepted mutation (fork `5aa727e90`). Delete takes `deleteFiles`; with it off the request has no query (the page's scripts, 2026-12-04; replica case). The Delete files box of the three Delete dialogs starts checked and sends its value as `deleteFiles` (fork `791995825`; `scripts/test-browser-chat-spike-actions.ts`)."
    acceptance = "Confirm each actual backend operation under SC-004."

### Unit U30: T030
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T030 id = "T030"
    order = 30
    prerequisites = ["T020", "T021", "T041", "T043"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T030 acceptance"}
    goals = []
    description = "[FR-014, SC-008] Thread view, tool-call rows, versions of a message and message controls of ui.md sections 4–7: renderers from the references, MathJax, the versions dialog from the replica graph, edit, regenerate, stop, Branch in new chat."
    acceptance = "Run the acceptance scenarios of those sections. Done (fork `b7aa32bd3`, `8c069d4a3`), read side: reasoning blocks, tool-call rows, the model of each message, attachments, citation links, the Versions dialog from the replica graph, and edit, regenerate, Retry, Branch in new chat and Read aloud disabled with their reasons; the acceptance test covers versions. The list of sources below a message shows with no favicon, and an unknown content type shows as a collapsed block with its JSON text (`2cd5a8e9`, fork `48f5230af`). Edit and Retry (regenerate) send through `POST /api/send` and show the states of section 10; the new branch shows after terminalConfirmed, and an edit gives See versions with two versions. Edit of the first message is disabled with its reason: the shown body does not hold the id of the root node (fork `ce1b2f300`; `scripts/test-browser-chat-spike-actions.ts`). A reply whose `finish_details.type` is `interrupted` (`MessageState.tla`, incomplete (cancelled)) shows the mark Stopped: the shown body holds the finish type of each reply (`browserChatBodyFrom`; the replica test), fork `5aa727e90`. Regenerate and edit carry the position of the power control as `power` (fork `3e1e6b8c2`). Branch in new chat, in More actions of a reply (Branch conversation) and in the Versions dialog, opens an unsaved chat with the source up to that reply and the title `Branch · <title>`; its first send carries `branchFrom`, and the page moves to the chat that the receipt names (fork `7fb3cf949`; `scripts/test-browser-chat-spike-versions.ts`). Branch into Work mode is left out. A regenerated reply has the sibling control (previous, next, n/m); a choice sends `POST /api/operation` kind `select` with the newest node below the sibling, shows a refusal word for word and Pending change while accepted, and the thread shows the server branch when the read of the chat ends (fork `669140348`; `scripts/test-browser-chat-spike-versions.ts`). A diagram of a reply as an `<svg>` element shows as an image of that SVG, and display mathematics after a line of text and formulas with `*` in bold text render with no heading and no TeX source (ui.md section 4 acceptance 6; fork `c79490529`; `scripts/test-browser-chat-spike-math.ts`). Open: Read aloud (T013). Owner decision 2026-12-05: the component program of a reply is trusted content from OpenAI. The service runs it (`src/main/scheduled/dil.ts`) and gives the shown text from its tree; the `math`, `svg` and client widget parts take the form of the ChatGPT components row of ui.md section 4, and the other elements have an interim Markdown form until T044 gives them the tag form of the row. The service builds the interim form as an mdast tree and writes it with `mdast-util-to-markdown` and `mdast-util-gfm-table` (owner decision 2026-12-05); a node handler of the library writes each TeX span unchanged, with `\\|` for `|` in a table cell. The service finds the source of each client widget in the text part with a line scanner (`widgetSources`) that no reference defines; the owner approved it on 2026-12-05. In the replica of 2026-12-05 (95 programs with client widgets), `mdast-util-from-markdown` ends a `<CodeBlock>` or `<WritingBlock>` tag at its first blank line and reads its indented lines as code, so 40 programs get another source at a referenced index, and with `mdast-util-mdx-jsx` the parse fails for 25 programs. TeX in the strings of the program stays unescaped, and a program whose tree leaves a formula open in an element gives the text part. A content reference whose `matched_text` is blank changes no text. The fork's math rule renders formulas next to letters, display formulas after text, formulas with `|` in table cells (fork `a2e8351a3`), display formulas on the lazy lines of a list item and after a heading mark (fork `6d557840b`), and starts a block formula only at the start of a line (fork `b43b32b39`). Done (2026-12-05; `b96469c7`, `2a78745f`, `baf75d07`): the component program, formula position, split formula, list formula, code and footnote cases of `scripts/test-browser-chat-spike-math.ts` and `scripts/test-browser-chat-replica.ts` pass (red at `9f29b05a`, `53b2146e`, `e0b51d5c`, `f99710a5`, `5e8fda39`, `a7c904c9`); every program of the replica runs; no closed formula outside code shows as TeX in the shown replies of the replica (scan of 2026-12-05 with the fork's marked extensions)."

### Unit U31: T031
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/chat-log.*, justfile
Budget: 4h
Agent: standard
- [ ] T031 id = "T031"
    order = 31
    prerequisites = ["T013", "T020", "T021", "T034"]
    requirements = ["FR-014", "SC-008", "FR-016"]
    evidence = {"pending": "003-browser-chat T031 acceptance"}
    goals = []
    description = "[FR-014, SC-008] Composer, delivery states, chat state, freshness, banners, activity view and keys of ui.md sections 8, 10–12 and 14, and the Activity log group of section 9 with `GET /api/log` and the recipe `chat-log` (FR-016)."
    acceptance = "Run the acceptance scenarios of those sections and compare the request log with rules L1 to L8. Done (fork `d23bb30b0`, `b7aa32bd3`, `8c069d4a3`): the freshness line with Refresh, the one banner by the precedence of `Upstream.tla` with Local connection lost from the event stream, Send disabled with its reason and the draft kept, the empty Activity view, the \"running not confirmed\" mark from the batch call of Refresh, the keys of section 14, and the Cache, Synchronize and Activity log groups of section 9; the acceptance test covers the banners, Send, Activity and keys. The service reads `conversation/init` once at its start for the Sending blocked banner. Project Synchronize (`POST /api/sync`, scope project, through the list read of the complete read) has its control in Settings, Synchronize, and Settings, Activity log shows the records of one operation or synchronization run (`2cd5a8e9`, fork `48f5230af`). Send posts a new operation to `POST /api/send`; the thread shows the owner's message at once and the `Display` of `SendOperation.tla` for each state, the stored chat after terminalConfirmed, and a new chat at its route when its operation names the chat. A reload or a returned event connection reads `GET /api/sends` and does not send again; the composer keeps the draft on notSent and clears it on 202. Retry and Stop show disabled with \"Not yet available (T013)\". The marks of `ChatMark.tla` show in the chat list and in the Activity view (fork `4bb93bf82`). The ended session gives notSent in the test; the relay of the test gives the other states. Stop takes the place of Send while the open chat streams, Escape in the composer does the same, and a refusal of the stop shows its reason (fork `ce1b2f300`). A rename, archive or delete in state accepted shows the mark Pending change on its row until it is confirmed, and a refused one shows the reason and no mark (`Mutation.tla` Display, fork `5aa727e90`). The Activity rows show the project of the chat. The unread chats and their times are saved through `POST /api/view` (Mark all as read saves the empty set) and show again after a reload. When a reply ends in a chat that is not in view and the owner permitted notifications, the browser shows a notification with the chat title. A reload of a new chat whose send is not yet stored reads `GET /api/sends` with no chat id and shows the pending send (the send and states tests). The power control of section 8 (\"Select ChatGPT model\", `Ctrl/Cmd+Shift+M`) is a slider with the positions Instant, Medium, High, Extra High and Pro; arrow keys move it, its position is saved through `POST /api/view` and read at the start of the page, and send, regenerate and edit carry it as `power` (fork `3e1e6b8c2`; the actions test). Retry of a refused send with a chat id sends `POST /api/send` kind `retry` with the failed message as `parentId`, in the thread and in Activity; on recoveryEnded, unknownAnswer, notSent and a send with no chat id it stays disabled (fork `7fb3cf949`; `scripts/test-browser-chat-spike-states.ts`). Open: Retry after recoveryEnded and unknownAnswer, whose request T013 observed (`SendOperation.tla`, `RetryAfterRecoveryEndedObserved`); after notSent the page sends nothing, so Retry stays disabled; and the \"Latest\" list of the other models and the model names from `models` (the labels are fixed)."

## Milestone v1.7: Use account tools and files in a conversation
Deliverable: The owner can attach a file, authorize a tool and reopen the resulting content from the conversation or the account library.
Inspect: Run A07 with a disposable upload and an enabled connector. Follow the actual permission outcome, compare the stored reply and retrieved item, and check the library, canvas and plugin controls against ui.md section 15.
Acceptance: just test

### Unit U51: T051
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 3h
Agent: standard
- [ ] T051 id = "T051"
    order = 32
    prerequisites = ["T018", "T021"]
    requirements = ["FR-003", "FR-009", "SC-004"]
    evidence = {"pending": "003-browser-chat T051 acceptance"}
    goals = []
    description = "Display and retrieve authorized attachments in the reply, including files in a reopened conversation. Preserve the existing upload progress and failure behaviour."
    acceptance = "Compare the file identity and downloaded contents with the authorized stored reply. A failed upload keeps the draft. A denied download exposes no bytes."

### Unit U52: T052
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 4h
Agent: standard
- [ ] T052 id = "T052"
    order = 33
    prerequisites = ["T018", "T021"]
    requirements = ["FR-003", "FR-009", "SC-004"]
    evidence = {"pending": "003-browser-chat T052 acceptance"}
    goals = []
    description = "Connect enabled tools to the composer and show permission requests, decisions and real outcomes in the thread."
    acceptance = "Exercise approval and refusal where the account exposes them. Attribute the hosted connector call to the originating chat and compare it with the connector’s own record."

### Unit U22: T022
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**, scripts/live-browser-chat-*
Budget: 3h
Agent: standard
- [ ] T022 id = "T022"
    order = 34
    prerequisites = ["T018", "T021", "T051", "T052"]
    requirements = ["FR-003", "FR-009", "SC-004"]
    evidence = {"pending": "003-browser-chat T022 acceptance"}
    goals = []
    description = "[US4, FR-003/009, SC-004] Implement authorized attachments and rich/structured response rendering, account-enabled tools and permission interactions."
    acceptance = "Verify real file/tool lifecycle and visible results. Done: `POST /api/upload` (`src/main/browser-chat/upload.ts`) makes the file entry, uploads the bytes and processes the file; `attachments` on `POST /api/send` name the files in the user message; the upload case and the send case of `scripts/test-browser-chat-replica.ts`; LIVE 2026-12-04, a disposable chat with an attached text file had a reply that quoted the file, and its delete with its files removed it. The composer uploads each file added by the button, by paste or by drop through `POST /api/upload`, one after the other; its chip shows the name, Remove and the state (waiting, uploading with its percent, complete, error with the reason). A send waits for the uploads and carries their `attachments`; a failed upload keeps the message in the composer (fork `91fdf540d`; `scripts/test-browser-chat-spike-attach.ts`). Open: rendering of attachments in a reply, account tools and their permission interactions; with tools, a live connector call from a hosted send reaches the app of the connector and is recorded on the chat of the send."

### Unit U53: T053
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T053 id = "T053"
    order = 35
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T053 acceptance"}
    goals = []
    description = "Show an image generated by a send and reopen it from the image library, with the paging triggers of ui.md section 15."
    acceptance = "Compare the inline image and the library item with the stored result. Inspect the initial read and each additional page at the end of the list."

### Unit U54: T054
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T054 id = "T054"
    order = 36
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T054 acceptance"}
    goals = []
    description = "Show a stored canvas document beside its thread when its format is known. Preserve the section 4 fallback for unknown content."
    acceptance = "Open a conversation with a document and inspect the body and panel together. The fallback preserves unknown data. Opening the panel adds no request beyond rule L3."

### Unit U55: T055
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T055 id = "T055"
    order = 37
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T055 acceptance"}
    goals = []
    description = "Open files and sites from Space, the file library and Sites, using cached results and the section 15 triggers."
    acceptance = "Compare the visible entries with each supported account read. Reopening an entry honours the cache. Unsupported writes issue no request."

### Unit U56: T056
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T056 id = "T056"
    order = 38
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T056 acceptance"}
    goals = []
    description = "List plugins and skills and enable management actions only for the operations that T013 observed."
    acceptance = "Compare the Plugins view with the installed set. Inspect the request log after opening it and after selecting an unavailable action."

## Milestone v1.8: Use the full independent chat interface on the laptop
Deliverable: A signed-in owner can work in a project, choose an available assistant, compose a message and manage account activity and sharing from the private interface.
Inspect: Exercise every scenario in ui.md sections 1–15 under the independent client criteria in acceptance.md. Check shared links, voice, scheduled tasks, unavailable controls and request limits. T045 requires dated evidence for A00–A07 and A09–A11.
Acceptance: just test

### Unit U50: T050
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T050 id = "T050"
    order = 39
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T050 acceptance"}
    goals = []
    description = "Wire the composer to the account’s dictation and voice controls in ui.md sections 8 and 15. Apply the T013 observation rule separately to each request."
    acceptance = "Exercise the supported voice and dictation actions from the composer. Compare requests and delivery state with section 15. A control without an observed operation stays unavailable and sends nothing."

### Unit U57: T057
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T057 id = "T057"
    order = 40
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T057 acceptance"}
    goals = []
    description = "Open a linked project from the local tree and manage its instructions, memory scope and files through Project settings."
    acceptance = "Compare the saved settings, file additions and removals with a disposable linked project after reopening. Check required fields and the read and mutation limits in section 15."

### Unit U58: T058
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T058 id = "T058"
    order = 41
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T058 acceptance"}
    goals = []
    description = "Connect the chat Share action and the Shared links table in Settings to the independently observed operations."
    acceptance = "Check the live list and its columns on opening. Check availability and request counts separately for creation, update and each delete. Unobserved public operations remain disabled."

### Unit U29: T029
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 2h
Agent: standard
- [ ] T029 id = "T029"
    order = 42
    prerequisites = ["T013", "T021", "T037", "T039", "T042", "T020", "T057", "T058"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T029 acceptance"}
    goals = []
    description = "[FR-014, SC-008] Sidebar, search, projects and settings of ui.md sections 1–3, 9 and 13 on the base's thread-list elements: the Recents options, pinned, row menu, inline rename, archived view, local search, list states."
    acceptance = "Run the acceptance scenarios of those sections. Done for sections 1–3 and 13 (fork commits `0f961d483`, `b7aa32bd3`): a search result opens the chat at the first message that holds the phrase (`/api/chat` `find`), and the search dialog shows the lost local connection; the acceptance test runs. Section 9, read side (fork `48f5230af`): the dialog has the section 9 groups only; Shared links shows \"Not yet available (T013)\". General is one group with theme and send key, Shared links is its own group after Archived chats; the spike and replica tests check these. Theme and send key are saved through `POST /api/view` in the replica `meta` table, and the page reads them from `GET /api/view` at its start (fork `5aa727e90`; the access, spike and actions tests). The sidebar collapse, the list order of Recents and the open chat go through `POST /api/view` too, and a page with an empty browser storage opens with them (fork `c875ea1cb`; `scripts/test-browser-chat-spike.ts`). A pinned project shows in the section Pinned with the pinned chats, newest pin first, and leaves Projects; the sidebar shows Pinned, Projects and Recents in this order (fork commits `52021f961`, `bd5c88413`; the actions test). Open: the contents of Shared links (T013)."

### Unit U59: T059
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T059 id = "T059"
    order = 43
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T059 acceptance"}
    goals = []
    description = "Show the account’s GPTs and Dot and open their conversations with the right identity, profile and available composer actions."
    acceptance = "Read a GPT chat and the Dot thread. Compare the header, profile and cached identities with the account. Check that unavailable sends stay disabled."

### Unit U60: T060
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T060 id = "T060"
    order = 44
    prerequisites = ["T013", "T021", "T022", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T060 acceptance"}
    goals = []
    description = "Show scheduled tasks by state. Connect each task action only when T013 establishes its request."
    acceptance = "Compare Active, Paused and Finished with the account and inspect one read per opened section. Unavailable changes start no request."

### Unit U32: T032
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T032 id = "T032"
    order = 45
    prerequisites = ["T013", "T021", "T022", "T050", "T053", "T054", "T055", "T056", "T057", "T058", "T059", "T060", "T020"]
    requirements = ["FR-014", "SC-008"]
    evidence = {"pending": "003-browser-chat T032 acceptance"}
    goals = []
    description = "[FR-014, SC-008] Other ChatGPT features of ui.md section 15: project settings, GPTs, shared links, canvas, image generation and library, Space and file library, Plugins, Sites, Dot, dictation and voice, scheduled tasks. Build each control only after T013 observes its request; until then the control has the state \"not available yet\" of ui.md."
    acceptance = "Run the acceptance scenario of section 15 and compare the request log with rules L1 to L8. Done (fork commit `0f961d483`): every section 15 entry that the fork shows (Dot, Space, Scheduled, Plugins, Explore, Sites, project settings, shared chats, image and document search, dictation and voice mode) has the state \"Not yet available (T013)\"; open: building each feature after T013 observes its request."

### Unit U45: T045
Paths: specs/003-browser-chat/**, scripts/*browser-chat*, interface/open-webui/**, justfile
Budget: 4h
Agent: standard
- [ ] T045 id = "T045"
    order = 46
    prerequisites = ["T020", "T022", "T024", "T029", "T030", "T031", "T032", "T036", "T038", "T040", "T042", "T043", "T044"]
    requirements = ["FR-012", "FR-014", "FR-016", "SC-001", "SC-002", "SC-003", "SC-004", "SC-005", "SC-006", "SC-007", "SC-008"]
    evidence = {"pending": "003-browser-chat T045 acceptance"}
    goals = []
    description = "Qualify the complete independent chat experience at the private laptop entry point. Record the service and interface revisions and results in acceptance.md."
    acceptance = "Pass the independent client milestone in acceptance.md on the real account, including every ui.md scenario and request limit. Keep this milestone open for any missing, failed or unverified scenario."

## Milestone v1.9: Follow a running chat across clients and reconnects
Deliverable: The active-chat CLI and the Rust-backed interface identify the same continuing conversation. A second client can reopen it and recover the final result.
Inspect: Start a disposable generation, inspect the CLI and disconnect the window. Reopen from a second client and compare the stored result, cache and recorder. Run the complete A00–A12 matrix, including both timeout cases and the live request and timing limits.
Acceptance: just test

### Unit U33: T033
Paths: scripts/chat-list.py, service/src/chat/**, service/tests/chat_recovery.rs, justfile, specs/003-browser-chat/**
Budget: 3h
Agent: standard
- [ ] T033 id = "T033"
    order = 47
    prerequisites = ["T034", "dzackgarza/chat-on-steroids#11:T012"]
    requirements = ["FR-015", "SC-009"]
    evidence = {"pending": "003-browser-chat T033 acceptance"}
    goals = []
    description = "[FR-015, SC-009] Run acceptance A12 on the list of active chats (`scripts/chat-list.py`, recipe `chats`) against the real account with one disposable chat that generates, and record the run time. Before that, make the list read through the transport of the service and not through a browser tab, and observe what the backend holds for a chat whose tab shows the delivery time-out while `stream_status` is `COMPLETE` (seen 2026-11-22). `scripts/tests/test_chat_list.py` holds its focused tests. Done: the list reads through the transport of the service (`scripts/chat-backend.ts`); one default run with no browser path took 8 s (2026-12-04). Live (2026-12-04): with a disposable chat that generated, the default run listed it as busy with its model and took 18.5 s (acceptance.md, A12). Open: the default list keeps a chat with a set stream flag (`stream_status` `IS_STREAMING`, or `async_status` 3 in the batch call, which `POST /api/activity` must return) after the window; the backend evidence for the time-out chat; and the two A12 states that need a chat in that state."
    acceptance = "Run A12 for the real account including both outstanding timeout states and record elapsed time."

### Unit U61: T061
Paths: service/**, interface/open-webui/**, src/**, scripts/**, specs/003-browser-chat/**, justfile
Budget: 4h
Agent: standard
- [ ] T061 id = "T061"
    order = 48
    prerequisites = ["T021", "T020", "T022", "T037", "T039", "T041", "T042", "T043", "T044", "dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#11:T007", "dzackgarza/chat-on-steroids#11:T009", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#12:T003"]
    requirements = ["FR-010", "SC-005"]
    evidence = {"pending": "003-browser-chat T061 acceptance"}
    goals = []
    description = "Serve uploads, attachments, citation sources, component programs and their handlers to the existing conversation interface from the authenticated Rust service."
    acceptance = "Replay the T022, T041 and T044 fixtures and assertions through the private routes or service tests. Compare the rendered reply, source links and handler results."

### Unit U62: T062
Paths: service/**, interface/open-webui/**, src/**, scripts/**, specs/003-browser-chat/**, justfile
Budget: 4h
Agent: standard
- [ ] T062 id = "T062"
    order = 49
    prerequisites = ["T021", "T020", "T022", "T037", "T039", "T041", "T042", "T043", "T044", "dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#11:T007", "dzackgarza/chat-on-steroids#11:T009", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#12:T003"]
    requirements = ["FR-010", "SC-005"]
    evidence = {"pending": "003-browser-chat T062 acceptance"}
    goals = []
    description = "Serve pins, the local project tree and Organize search through the Rust routes used by the conversation interface."
    acceptance = "Replay T037, T039 and T042 with their existing assertions. Reopen the service and confirm that a deleted project stays deleted and search returns the right chats."

### Unit U63: T063
Paths: service/**, interface/open-webui/**, src/**, scripts/**, specs/003-browser-chat/**, justfile
Budget: 4h
Agent: standard
- [ ] T063 id = "T063"
    order = 50
    prerequisites = ["T021", "T020", "T022", "T037", "T039", "T041", "T042", "T043", "T044", "dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#11:T007", "dzackgarza/chat-on-steroids#11:T009", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#12:T003", "T031"]
    requirements = ["FR-010", "SC-005"]
    evidence = {"pending": "003-browser-chat T063 acceptance"}
    goals = []
    description = "Serve the selected branch, its export and all landed feature 006 statistics through the Rust service."
    acceptance = "Replay T043 and the landed feature 006 assertions. Compare counts with tiktoken for the chosen branch and after a store and a clear."

### Unit U46: T046
Paths: service/**, interface/open-webui/**, src/**, scripts/**, specs/003-browser-chat/**, justfile
Budget: 4h
Agent: standard
- [ ] T046 id = "T046"
    order = 51
    prerequisites = ["T021", "T020", "T022", "T037", "T039", "T041", "T042", "T043", "T044", "dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#11:T007", "dzackgarza/chat-on-steroids#11:T009", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#12:T003", "T061", "T062", "T063"]
    requirements = ["FR-010", "SC-005"]
    evidence = {"pending": "003-browser-chat T046 acceptance"}
    goals = []
    description = "Connect the existing conversation interface through the Rust client to the authenticated service under #23. Preserve the direct account operations, cache and recorder. The Rust service answers each route and field of contracts/http.md that the interface uses, with the behaviour that the TypeScript service has: upload (T022), local pins (T037), the local tree with a deleted project that stays deleted (T039), citations with their sources (T041), Organize search (T042), export (T043), component programs and their handlers (T044), and the statistics of the units of feature 006 that landed before this task."
    acceptance = "Verify the chat journeys and cache budgets on the Rust service. The Rust service gives each result that the acceptance of T022, T037, T039, T041 to T044 and the landed units of feature 006 requires, with the same fixtures and assertions, through its private routes or in its own tests. For feature 006 these are the token counts equal to `tiktoken`, the counts of the current branch, and the counts after a store and after a clear. Exercise #23 reconnect, second-client and uncertain-result cases and A08 with real calls before cutover."

### Unit U25: T025
Paths: scripts/live-browser-chat-*, scripts/test-browser-chat-*, service/tests/**, justfile, specs/003-browser-chat/**
Budget: 4h
Agent: standard
- [ ] T025 id = "T025"
    order = 52
    prerequisites = ["T045", "T023", "T033", "T046", "T047"]
    requirements = ["FR-012", "SC-001", "SC-002", "SC-003", "SC-004", "SC-005", "SC-006"]
    evidence = {"pending": "003-browser-chat T025 acceptance"}
    goals = []
    description = "[FR-012, SC-001–006] Extend real local entry-point acceptance to the complete matrix; run the direct independence smoke in under two minutes and bounded full live checks. Record dated wire/stored evidence, request counts and timings. Fix failures rather than accepting a legacy transport, mocked backend or incomplete receipt."
    acceptance = "Pass the full SC-001–006 matrix with the required live evidence. Exercise all of SC-004 on the real account, including enabled tools and permission interactions."

<!-- itree-task-document:v1:end -->
