# Tasks: chat features only; temporary chats stay temporary

Inputs: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md). Each task
records its evidence under it when it is done ("Done (date): …", with the command and
its output). The inventory run is the method of research.md: Playwright with the system
Chromium on the built interface, only `GET` requests, served by the spike harness of
feature 003 (an ended session, no network). Machine paths are those of
`specs/003-browser-chat/machines/`.

## Phase 1 — US1: the interface has the chat features of the account only (P1)

- [ ] T001 [FR-001] Rail foot (plan, Design 1). Done when: the inventory run lists, at
  the foot of the rail, the Settings button and nothing else, and
  a click on Settings opens the Settings dialog.
- [ ] T002 [FR-003] Settings (plan, Design 2). Done when: the inventory run lists the
  Settings groups of spec FR-003; `rg -l "cos_personalization|cos_account|Personalization.svelte|Settings/Audio.svelte"`
  over `src/` of the fork finds nothing; the service has no `POST /api/sync` scope
  `account`; `scripts/test-browser-chat-spike.ts` passes
  with the group list of spec FR-003.
- [ ] T003 [FR-002, FR-004] Composer and project dialog (plan, Design 3 and 4). Done
  when: the inventory run lists, in the composer bar, the "+" menu, the power control,
  Dictate and Send, in this order; the "+" menu lists Upload Files, Screenshot and
  Tools, and Tools is "not available yet"; a screenshot made with the Screenshot entry
  shows as an attachment chip; the project dialog opened from the project home lists
  the fields of spec FR-004;
  `rg -l "IntegrationsMenu|MachineMenu|AdvancedParams|chat-variables-button|model-valves-button"`
  over `src/` of the fork finds nothing; `npm run check` of the fork reports no new
  error.
- [x] T004 [FR-005] ui.md and tasks.md of feature 003. Before the edit, `git diff` and
  `git log -3` of both files show no edit of another worker in progress. The edit
  covers the rows of spec FR-005: ui.md section 1 (rows Icon rail and Account),
  section 2 (the sentence on the account controls), section 7 (Branch in new chat),
  section 8 (Tools, Draft), the first line of section 9, the row
  Personalization of section 9, section 12 (Notification), the
  rows Custom instructions, Memory, and Upgrade plan and Help of section 15, the rows
  of rule L8 for the profile menu and for Personalization; and the texts of the open
  tasks 003 T013 (with the observation of Branch in new chat in a temporary chat),
  003 T029 and 003 T032. Done when:
  `rg -n "Upgrade plan|Custom instructions|Saved memories|Personalization|profile avatar|profile menu|profiles/me|user_segments|pageConfigs|wham/accounts|memories" specs/003-browser-chat/ui.md`
  finds nothing; the same search over `specs/003-browser-chat/tasks.md` finds only lines
  of completed tasks (`- [x]`) and Done evidence; section 1 has the row Settings of spec
  FR-001; and the one-line reference to this feature in ui.md is deleted with the rows
  it points to.
  Done (2026-12-05): the edit is the commit that marks this task. Before it,
  `git diff` of both files was empty and `git log -3` showed the last commit of another
  worker (c6c575e7) committed. The `rg` above finds nothing in ui.md; in tasks.md it
  finds the Done evidence of 003 T029 and T032 and the completed 003 T036 only, after
  the "Open:" clause of 003 T029 lost its Personalization item in the next commit. Section
  1 has the row Settings; the reference line of this feature is deleted. The Account
  group of section 9, its read time and its Refresh reads in rule L8 are deleted in the
  commit of the owner decision of 2026-12-05.
- [ ] T005 [FR-006, SC-001] Acceptance of US1. Done when: an inventory run opens every
  kept control of the rail, the composer, the Settings dialog and the project dialog;
  and `rg -n "profiles/me/stats/streak|user_segments|pageConfigs/usage_limits|wham/accounts/check|memories"`
  over `src/main/` of this repository and `src/` of the fork finds no request of spec
  FR-006.

## Phase 2 — US2: a temporary chat is temporary (P1)

- [x] T006 [FR-008] The Temporary chat control is "not available yet" (bug route: the
  fork shows it enabled while the send carries no temporary field; research.md, The
  temporary chat in this client today). First commit a red case in
  `scripts/test-browser-chat-spike-states.ts`: the control is disabled with the tooltip
  "Not available yet", and a click starts no request. Done when: the same case passes
  after plan, Design 5. Done (2026-12-05): red at 29b7870b on the fork build of
  `da1d0e617` (the control enabled; a click set `/?temporary-chat=true` and the
  Temporary Chat label); green on the build of fork `cd8d70169`, which also removes
  the toggle handler, so the `/temporary` command is not offered.

Real temporary chats (plan, Design 7), on the bug route: red checks first.

- [x] T040 [FR-008] The send field of a temporary chat (with 003 T013). Done when: the
  BUNDLE place and a stopped send of the page at `/?temporary-chat=true`
  (`just chatgpt-page-probe` with `scripts/chatgpt-page-steps/temporary-chat.steps`)
  name the field, T043 confirms it live, and `docs/chatgpt-backend-api.md` records it.
  Done (2026-12-05, commit 942e0ff4): BUNDLE builds
  `history_and_training_disabled: !!isTemporaryChat`; the stopped send names that field and
  `temporary_chat_requests_personalization` in `f/conversation`, `f/conversation/prepare` and
  `conversation/init`. T043 confirms the first two live. The fields and results are in
  `docs/chatgpt-backend-api.md`, Temporary chats, and in the generated OpenAPI.
- [x] T041 [FR-007, FR-009, FR-010, FR-011] Red cases through the service paths in
  `scripts/test-browser-chat-replica.ts` and `scripts/test-browser-chat-evidence.ts`: a
  temporary send carries the field and the choice, and does not leave from a page
  template without the field; the stored temporary chat is in no list, search or count;
  the leave deletes its rows, and the replica file and its WAL file then hold neither
  its title, nor its message text, nor the stored bytes of its body; no body read
  follows the leave; a start of the service deletes temporary rows; the recorder gets
  no message text and no title of a temporary send. Done when: the cases are committed
  red, then pass after plan, Design 7 (service). Done (2026-12-05): red at 6aff5b67 on
  48988912 and at 2624f743 on 432c65e2; green at 432c65e2 and 46633e9c. Current proof:
  `node --import tsx --test --test-force-exit --test-name-pattern 'temporary'
  scripts/test-browser-chat-replica.ts` passes 2/2 (/tmp/opencode/t041-replica-green.log);
  `node --import tsx --test --test-force-exit --test-name-pattern '^a temporary send'
  scripts/test-browser-chat-evidence.ts` passes 1/1 (/tmp/opencode/t041-evidence-green.log).
- [x] T042 [FR-008, FR-007, FR-009] Red cases of the fork in
  `scripts/test-browser-chat-spike-states.ts`: the control toggles, the choice
  Personalized or Unpersonalized shows in the empty temporary chat, the send carries
  `temporary`, the temporary chat has no sidebar row, the opening of a new chat posts
  the leave and the service then holds no row of the chat, Save and Branch in new chat
  are "not available yet". Done when: the cases are committed red, then pass after
  plan, Design 7 (fork), with screenshots at 1440 and 500 px. Done (2026-12-05): red at
  918caba4 on fork cd8d70169 (`The Temporary chat control is still disabled`,
  /tmp/opencode/t042-red.log); green on fork 899b7c255 with the unchanged case, 150
  private-origin requests, exit 0 (/tmp/opencode/t042-green.log). Screenshots at both
  widths in /tmp/opencode/t042-green-shots show the empty and open temporary chat;
  `bun run cos:build` passes and the fork is pushed.
- [x] T043 [FR-007, FR-009, SC-003] Live check of one disposable temporary send through
  the send operation of the service (`scripts/live-browser-chat-temporary.ts`). Done
  when: the body carried the field and the choice, the first page of the sidebar list
  does not hold the chat, the server body read answers 404 `conversation_inaccessible`
  (no readable body or batch item carries a temporary flag), after the leave the replica
  file and its WAL file hold no copy of the marker, and the result is recorded in
  `docs/chatgpt-backend-api.md` and under 003 T013. Done (2026-12-05, commit 46633e9c):
  terminalConfirmed; `history_and_training_disabled: true`,
  `temporary_chat_requests_personalization: false`; list absent; leave true; marker 0
  in the replica file and 0 in its WAL; DELETE 404. The body read answered 404
  `conversation_inaccessible`, `can_retry: false`, and the stream carried no
  `is_temporary_chat`. `docs/chatgpt-backend-api.md`, Temporary chats, records the
  facts; 003 T013 records the fields and the body-read status.

Reviews. Each review reads the code at the revision it names and records, for each
place that writes the store, the file and line and whether a left, unsaved temporary
chat keeps content there. A departure from spec FR-007 to FR-011 gets a correction task
in this file, red check first.

- [ ] T020 [FR-009] Replica tables: `chat`, `chat_text`, `send`, `draft`, `log`
  (`src/main/browser-chat/replica.ts`, `sync.ts`, `send.ts`, `service.ts`). Done when:
  each write to each table is listed with its result, and the `log` records of a chat
  are shown to hold no title and no message text (spec FR-010).
- [ ] T021 [FR-009] SQLite remnants. With a copy of a replica, store a body that holds a
  unique marker, delete the chat by the code path that the client uses when the owner
  leaves a temporary chat, and checkpoint. Done when: `grep -c MARKER` over the database
  file and its `-wal` file gives 0; if it does not, the correction task names the
  setting (`secure_delete` or a `VACUUM`) and its check is this one.
- [ ] T022 [FR-009, FR-010] Recorder (`src/main/browser-chat/evidence.ts`,
  `src/main/session/recorder.ts`, `store.ts`). Done when: each record kind that a send of
  this client writes is listed with whether it holds message text or the title, and with
  the path of the store; the records of the connector call log are listed apart
  (they stay, spec FR-010).
- [ ] T023 [FR-011] Background reads (`src/main/browser-chat/sync.ts`; the list check,
  the batch call of the opened chats of `SyncCheck.tla`, recovery polling of
  `SendOperation.tla`, the import of the export library). Done when: each path is listed
  with whether it can read or store a temporary chat after the owner left it.
- [ ] T024 [FR-009] Interface origin (the fork: `localStorage`, `sessionStorage`,
  IndexedDB, Cache Storage, the notification of ui.md section 12). Done when: each key or
  store that the fork writes with chat content is listed (for example the input key of
  `getChatInputKey`), with whether it outlives the open chat, and the text of the
  notification at the end of a reply is stated.
- [ ] T025 [FR-009] Output of the service process (`console.*` in
  `src/main/browser-chat/`, and where the app writes that output). Done when: each line
  that can name a chat is listed with whether it holds a title or message text.
- [ ] T026 [FR-009] Headless Chromium of a send (`src/main/browser-chat/challenge.ts`).
  Done when: the review shows the line that deletes the profile on every exit of the
  send, and that the page of the profile receives only the placeholder text.
- [ ] T027 [FR-009] Attachments of a temporary chat (`src/main/browser-chat/upload.ts`,
  the attachment bytes of the replica). Done when: each place that keeps the bytes or
  the name of an uploaded file is listed with what deletes it when the owner leaves the
  chat.
- [ ] T030 [FR-009, FR-011] Export library (the library of `chatgpt-web-export` that the
  replica imports, and the import code of `src/main/browser-chat/`). Done when: the
  review states which list and body reads write the library, and whether a temporary
  chat can enter it before or after the owner leaves it.
- [ ] T028 [FR-007, FR-009, FR-011, SC-003] Live check, after T013 of feature 003
  observes the send field and the Save request of a temporary chat, and after the
  corrections of T020 to T027 and T030. Triggers: one send, one attachment upload,
  the wait for one background list check (plan, Constitution Check VI). Send a
  temporary chat with the choice Unpersonalized, a unique marker and one attachment, wait for the reply, open another
  chat, wait for one background list check. Done when: the send carried the temporary
  field and the choice; `grep -c MARKER` over each store of spec FR-009 gives 0; the
  sidebar list page of the background list check does not hold the chat; the request log shows no read of the chat
  after it was left; the commands and outputs are recorded here.
- [ ] T029 [FR-007, FR-009, Edge Cases] Live check of Save, and the reload on the page.
  Triggers: one page load, one send and one reload on the page of ChatGPT in one tab of the owner's
  Chromium, closed at the end; one send, one Save and one Refresh in the client (plan,
  Constitution Check VI). On the page, observe whether a reload of an open temporary
  chat reopens it. In the client, send a temporary chat, save it, and press Refresh.
  Done when: the observation and the count of the requests of the tab are recorded in
  `docs/chatgpt-backend-api.md` with the date; what the client does on a reload of an
  open temporary chat is recorded here, and when it differs from the page, a correction
  task in this file makes the client do what the page does; the saved chat is a regular chat in the replica, in the sidebar and in the sidebar list
  page that Refresh reads.
