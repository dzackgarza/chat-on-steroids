# Tasks: chat features only; temporary chats stay temporary

Inputs: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md). Each task
records its evidence under it when it is done ("Done (date): …", with the command and
its output). The inventory run is the method of research.md: Playwright with the system
Chromium on the built interface, only `GET` requests.

## Phase 1 — US1: the interface has the chat features of the account only (P1)

- [ ] T001 [FR-001] Rail foot (plan, Design 1). Done when: the inventory run lists, at
  the foot of the rail, the Usage button and the Settings button and nothing else, and
  a click on Settings opens the Settings dialog.
- [ ] T002 [FR-003] Settings (plan, Design 2). Done when: the inventory run lists the
  Settings groups of spec FR-003, and `rg -l "cos_personalization|Personalization.svelte"`
  over `src/` of the fork finds nothing.
- [ ] T003 [FR-002] Composer (plan, Design 3). Done when: the inventory run lists, in the
  composer bar, the "+" menu, the power control, Dictate and Send, in this order; the
  "+" menu lists Upload Files and Screenshot; a screenshot made with the Screenshot entry
  shows as an attachment chip; `npm run check` of the fork reports no new error.
- [ ] T004 [FR-004] ui.md and tasks.md of feature 003. Before the edit, `git diff` and
  `git log -3` of both files show no edit of another worker in progress. Done when:
  `rg -n "Upgrade plan|Custom instructions|Saved memories|profiles/me|user_segments|pageConfigs|wham/accounts|memories" specs/003-browser-chat/ui.md specs/003-browser-chat/tasks.md`
  finds nothing, section 1 has the row Settings of spec FR-001, and the one-line
  reference to this feature in ui.md is deleted with the rows it points to.
- [ ] T005 [FR-005, SC-001] Acceptance of US1. Done when: an inventory run opens every
  kept control of the rail, the composer and the Settings dialog, and the request log
  of the service for the time of the run (`GET /api/log`) holds none of the reads of
  spec FR-005.

## Phase 2 — US2: a temporary chat is temporary (P1)

- [ ] T006 [FR-007] The Temporary chat control is "not available yet" (bug route: the
  fork shows it enabled while the send carries no temporary field; research.md, The
  temporary chat in this client today). First commit a red case in
  `scripts/test-browser-chat-spike-states.ts`: the control is disabled with the tooltip
  "Not available yet", and a click starts no request. Done when: the same case passes
  after plan, Design 4.

Reviews. Each review reads the code at the revision it names and records, for each
place that writes the store, the file and line and whether a left, unsaved temporary
chat keeps content there. A departure from spec FR-008 to FR-010 gets a correction task
in this file, red check first.

- [ ] T020 [FR-008] Replica tables: `chat`, `chat_text`, `send`, `draft`, `log`
  (`src/main/browser-chat/replica.ts`, `sync.ts`, `send.ts`, `service.ts`). Done when:
  each write to each table is listed with its result, and the `log` records of a chat
  are shown to hold no title and no message text (spec FR-009).
- [ ] T021 [FR-008] SQLite remnants. With a copy of a replica, store a body that holds a
  unique marker, delete the chat by the code path that the client uses when the owner
  leaves a temporary chat, and checkpoint. Done when: `grep -c MARKER` over the database
  file and its `-wal` file gives 0; if it does not, the correction task names the
  setting (`secure_delete` or a `VACUUM`) and its check is this one.
- [ ] T022 [FR-008, FR-009] Recorder (`src/main/browser-chat/evidence.ts`,
  `src/main/session/recorder.ts`, `store.ts`). Done when: each record kind that a send of
  this client writes is listed with whether it holds message text or the title, and with
  the path of the store; the records of the connector call log are listed apart
  (they stay, spec FR-009).
- [ ] T023 [FR-010] Background reads (`src/main/browser-chat/sync.ts`; the list check,
  the batch call of the opened chats of `machines/SyncCheck.tla`, recovery polling of
  `machines/SendOperation.tla`, the import of the export library). Done when: each path
  is listed with whether it can read or store a temporary chat after the owner left it.
- [ ] T024 [FR-008] Interface origin (the fork: `localStorage`, `sessionStorage`,
  IndexedDB, Cache Storage, the notification of ui.md section 12). Done when: each key or
  store that the fork writes with chat content is listed (for example the input key of
  `getChatInputKey`), with whether it outlives the open chat, and the text of the
  notification at the end of a reply is stated.
- [ ] T025 [FR-008] Output of the service process (`console.*` in
  `src/main/browser-chat/`, and where the app writes that output). Done when: each line
  that can name a chat is listed with whether it holds a title or message text.
- [ ] T026 [FR-008] Headless Chromium of a send (`src/main/browser-chat/challenge.ts`).
  Done when: the review shows the line that deletes the profile on every exit of the
  send, and that the page of the profile receives only the placeholder text.
- [ ] T027 [FR-008] Attachments of a temporary chat (`src/main/browser-chat/upload.ts`,
  the attachment bytes of the replica). Done when: each place that keeps the bytes or
  the name of an uploaded file is listed with what deletes it when the owner leaves the
  chat.
- [ ] T028 [FR-006, FR-008, FR-010, SC-003] Live check, after T013 of feature 003
  observes the send field and the Save request of a temporary chat, and after the
  corrections of T020 to T027. Send a temporary chat with a unique marker and one
  attachment, wait for the reply, open another chat, wait for one background list
  check. Done when: `grep -c MARKER` over each store of spec FR-008 gives 0; a list read
  of the account does not hold the chat; the request log shows no read of the chat
  after it was left; the commands and outputs are recorded here.
- [ ] T029 [FR-006, Edge Cases] Live check of Save and of a reload. On the page of
  ChatGPT, observe whether a reload of an open temporary chat reopens it; give the
  client the same behaviour for a reload of the interface and a restart of the service.
  Then save a temporary chat in the client. Done when: the observation is recorded in
  `docs/chatgpt-backend-api.md` with its date; the client reload and restart cases do
  what the page does; the saved chat is a regular chat in the replica, in the sidebar
  and in a list read of the account.
