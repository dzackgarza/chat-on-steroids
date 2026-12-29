# Tasks: chat features only; temporary chats stay temporary
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `007-chatgpt-scope-removal`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Reach the account’s chat controls from the sidebar and composer
Deliverable: The rail, Settings, composer and project dialog expose the intended chat actions. The owner can reach each retained control and attach a file.
Inspect: Inspect the rail before opening Settings and the project dialog. Exercise the actual browser picker, inspect the completed PNG and run the full FR-006 request inventory on both service paths and the interface fork.
Acceptance: just test

### Unit U01: T001
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#23:T028"]
    requirements = ["FR-001"]
    evidence = {"pending": "007-chatgpt-scope-removal T001 acceptance"}
    goals = []
    description = "[FR-001] Rail foot (plan, Design 1; the change is in fork commit 1f2fa298d). Run the inventory case and record its evidence."
    acceptance = "Done when: the inventory run lists, at the foot of the rail, the Settings button and nothing else, and a click on Settings opens the Settings dialog. Done (2026-12-24): `just test-script scripts/test-browser-chat-spike.ts` on interface build 7a802797f: 21 of 21 cases pass, with the case that lists every control of the rail."

### Unit U02: T002
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/ui.md, src/main/browser-chat/**, service/src/chat/**, service/tests/**, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["dzackgarza/chat-on-steroids#23:T028"]
    requirements = ["FR-003"]
    evidence = {"pending": "007-chatgpt-scope-removal T002 acceptance"}
    goals = []
    description = "[FR-003] Settings (plan, Design 2; the deletions are in fork commit 1f2fa298d). Put the group list of `scripts/test-browser-chat-spike.ts` and `sectionNine` of the fork in the order of spec FR-003."
    acceptance = "Done when: the inventory run lists the Settings groups of spec FR-003 in its order; `rg -l \"cos_personalization|cos_account|Personalization.svelte|Settings/Audio.svelte\"` over `src/` of the fork finds nothing; the service has no `POST /api/sync` scope `account`; the Settings case of `scripts/test-browser-chat-spike.ts` passes with the group list of spec FR-003. Done (2026-12-24): `just test-script scripts/test-browser-chat-spike.ts` on interface build 7a802797f: 21 of 21 cases pass, with the case that opens each group of the Settings dialog."

### Unit U03: T003
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts, scripts/browser-chat-spike-page.ts
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["dzackgarza/chat-on-steroids#23:T028"]
    requirements = ["FR-002", "FR-004"]
    evidence = {"pending": "007-chatgpt-scope-removal T003 acceptance"}
    goals = []
    description = "[FR-002, FR-004] Composer and project dialog (plan, Design 3 and 4; the deletions are in fork commit 1f2fa298d). Bug route: first the start flags of the harness and the red cases for the screenshot chip, for a failed capture and for a PNG added with Upload Files in a regular chat and in a temporary chat; then the route from the picture to the upload. For the project dialog, first the red case for its complete control list; then delete the controls that spec FR-004 excludes."
    acceptance = "Done when: the inventory run lists, in the composer bar, the \"+\" menu, the power control, Dictate and Send, in this order; the \"+\" menu lists Upload Files, Screenshot and Tools, and Tools is \"not available yet\"; a screenshot made with the Screenshot entry shows as an attachment chip that goes to Complete, and the upload is a PNG of more than 100 bytes; a capture that the browser refuses (`NotAllowedError`, the error of a cancelled picker) leaves the composer unchanged with no message; a PNG added with Upload Files, with paste and with drop in a regular chat, and with Upload Files in a temporary chat, is uploaded with the bytes of the file, and the send carries the attachment; the `Content-Security-Policy` header of the page is unchanged; the complete list of the controls of the project dialog, opened from the project home, equals spec FR-004, and a new name that Save stored shows in the sidebar and in the dialog when it opens again; `rg -l \"IntegrationsMenu|MachineMenu|AdvancedParams|chat-variables-button|model-valves-button\"` over `src/` of the fork finds nothing; `npm run check` of the fork reports no new error. Done (2026-12-24): `just test-script scripts/test-browser-chat-spike.ts` on interface build 7a802797f: 21 of 21 cases pass, with the cases for the composer, the \"+\" menu, Screenshot, the uploads and the project dialog. After that run the case for the refused capture was replaced by one that uses the refusal of Chromium itself, through the permissions policy of the page; it passes alone."

### Unit U04: T004
Paths: specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["dzackgarza/chat-on-steroids#23:T028"]
    requirements = ["FR-005", "FR-001"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "7a37794d3acd097777d368e891851ef1f7873bbd", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/7a37794d3acd097777d368e891851ef1f7873bbd"}]}
    goals = []
    description = "[FR-005] ui.md and tasks.md of feature 003."
    acceptance = "Before the edit, `git diff` and `git log -3` of both files show no edit of another worker in progress. The edit covers the rows of spec FR-005: ui.md section 1 (rows Icon rail and Account), section 2 (the sentence on the account controls), section 7 (Branch in new chat), section 8 (Tools, Draft), the first line of section 9, the row Personalization of section 9, section 12 (Notification), the rows Custom instructions, Memory, and Upgrade plan and Help of section 15, the rows of rule L8 for the profile menu and for Personalization; and the texts of the open tasks 003 T013 (with the observation of Branch in new chat in a temporary chat), 003 T029 and 003 T032. Done when: `rg -n \"Upgrade plan|Custom instructions|Saved memories|Personalization|profile avatar|profile menu|profiles/me|user_segments|pageConfigs|wham/accounts|memories\" specs/003-browser-chat/ui.md` finds nothing; the same search over `specs/003-browser-chat/tasks.md` finds only lines of completed tasks (`- [x]`) and Done evidence; section 1 has the row Settings of spec FR-001; and the one-line reference to this feature in ui.md is deleted with the rows it points to. Done (2026-12-05): the edit is the commit that marks this task. Before it, `git diff` of both files was empty and `git log -3` showed the last commit of another worker (c6c575e7) committed. The `rg` above finds nothing in ui.md; in tasks.md it finds the Done evidence of 003 T029 and T032 and the completed 003 T036 only, after the \"Open:\" clause of 003 T029 lost its Personalization item in the next commit. Section 1 has the row Settings; the reference line of this feature is deleted. The Account group of section 9, its read time and its Refresh reads in rule L8 are deleted in the commit of the owner decision of 2026-12-05."

### Unit U05: T005
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/007-chatgpt-scope-removal/**
Budget: 1h
Agent: standard
- [x] T005 id = "T005"
    order = 4
    prerequisites = ["T001", "T002", "T003", "T004"]
    requirements = ["FR-006", "SC-001"]
    evidence = {"pending": "007-chatgpt-scope-removal T005 acceptance"}
    goals = []
    description = "[FR-006, SC-001] Acceptance of US1."
    acceptance = "Done when: `scripts/test-browser-chat-spike.ts` passes whole; an inventory run opens every kept control of the rail, the composer, the Settings dialog and the project dialog; in a Chromium with a window on the owner's desktop, which opens the address of the spike harness while the harness holds it open after its cases, and in which the agent selects the tab of its own test page as the source, Screenshot opens the picker of the browser and a selected source gives a chip that goes to Complete; and `rg -n \"profiles/me/stats/streak|user_segments|pageConfigs/usage_limits|wham/accounts/check|memories\\?include_memory_entries|memories/about_you/summary/stream\"` over `src/main/` and `service/src/` of this repository and `src/` of the fork finds no request of spec FR-006. Done (2026-12-24): `just test-script scripts/test-browser-chat-spike.ts` on interface build 7a802797f: 21 of 21 cases pass. In a visible Chromium the browser's own picker opened, the selected tab gave one chip that went to Complete, and the upload was a PNG of 1130 x 1200 pixels and 96378 bytes. The search for the requests of FR-006 found nothing."

## Milestone v1.2: Keep a temporary conversation private until Save
Deliverable: A temporary turn leaves no persistent local trace in the replica, recorder, browser or exports. An explicit Save makes the intended conversation available after reload.
Inspect: Send a marked disposable temporary message and inspect each storage surface and background read. Exercise Save and reload, then compare the resulting history and the request log with the live checks in T028 and T029.
Acceptance: just test

### Unit U06: T006
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T006 id = "T006"
    order = 5
    prerequisites = ["dzackgarza/chat-on-steroids#23:T028"]
    requirements = ["FR-008"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "4898891253de2dec04c9fc130ce6bcc7c218937b", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/4898891253de2dec04c9fc130ce6bcc7c218937b"}]}
    goals = []
    description = "[FR-008] The Temporary chat control is \"not available yet\" (bug route: the fork shows it enabled while the send carries no temporary field; research.md, The temporary chat in this client today). First commit a red case in `scripts/test-browser-chat-spike-states.ts`: the control is disabled with the tooltip \"Not available yet\", and a click starts no request."
    acceptance = "Done when: the same case passes after plan, Design 5. Done (2026-12-05): red at 29b7870b on the fork build of `da1d0e617` (the control enabled; a click set `/?temporary-chat=true` and the Temporary Chat label); green on the build of fork `cd8d70169`, which also removes the toggle handler, so the `/temporary` command is not offered."

### Unit U40: T040
Paths: docs/chatgpt-backend-api.md, scripts/chatgpt-page-steps/**, specs/003-browser-chat/tasks.md
Budget: 1h
Agent: standard
- [x] T040 id = "T040"
    order = 6
    prerequisites = ["dzackgarza/chat-on-steroids#23:T012"]
    requirements = ["FR-008"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "7b842e396e0783f7144dcea0e0dbecc7fd74697a", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/7b842e396e0783f7144dcea0e0dbecc7fd74697a"}]}
    goals = []
    description = "[FR-008] The send field of a temporary chat (with 003 T013)."
    acceptance = "Done when: the BUNDLE place and a stopped send of the page at `/?temporary-chat=true` (`just chatgpt-page-probe` with `scripts/chatgpt-page-steps/temporary-chat.steps`) name the field, T043 confirms it live, and `docs/chatgpt-backend-api.md` records it. Done (2026-12-05, commit 942e0ff4): BUNDLE builds `history_and_training_disabled: !!isTemporaryChat`; the stopped send names that field and `temporary_chat_requests_personalization` in `f/conversation`, `f/conversation/prepare` and `conversation/init`. T043 confirms the first two live. The fields and results are in `docs/chatgpt-backend-api.md`, Temporary chats, and in the generated OpenAPI."

### Unit U41: T041
Paths: scripts/test-browser-chat-*
Budget: 1h
Agent: standard
- [x] T041 id = "T041"
    order = 7
    prerequisites = ["T040"]
    requirements = ["FR-007", "FR-009", "FR-010", "FR-011"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "7b842e396e0783f7144dcea0e0dbecc7fd74697a", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/7b842e396e0783f7144dcea0e0dbecc7fd74697a"}]}
    goals = []
    description = "[FR-007, FR-009, FR-010, FR-011] Red cases through the service paths in `scripts/test-browser-chat-replica.ts` and `scripts/test-browser-chat-evidence.ts`: a temporary send carries the field and the choice, and does not leave from a page template without the field; the stored temporary chat is in no list, search or count; the leave deletes its rows, and the replica file and its WAL file then hold neither its title, nor its message text, nor the stored bytes of its body; no body read follows the leave; a start of the service deletes temporary rows; the recorder gets no message text and no title of a temporary send."
    acceptance = "Done when: the cases are committed red, then pass after plan, Design 7 (service). Done (2026-12-05): red at 6aff5b67 on 48988912 and at 2624f743 on 432c65e2; green at 432c65e2 and 46633e9c. Current proof: `node --import tsx --test --test-force-exit --test-name-pattern 'temporary' scripts/test-browser-chat-replica.ts` passes 2/2 (/tmp/opencode/t041-replica-green.log); `node --import tsx --test --test-force-exit --test-name-pattern '^a temporary send' scripts/test-browser-chat-evidence.ts` passes 1/1 (/tmp/opencode/e938ab61-final-evidence.log). In the final full replica-file run (/tmp/opencode/e938ab61-final-replica.log), all temporary cases passed. The only two failures were `local_project already exists` and a project-title order assertion, introduced by the separate local-project work in commits `6484bba8` and `183dc0c5`; they are preserved other work, not evidence against this work unit."

### Unit U42: T042
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T042 id = "T042"
    order = 8
    prerequisites = ["T006", "T040"]
    requirements = ["FR-008", "FR-007", "FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "7b842e396e0783f7144dcea0e0dbecc7fd74697a", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/7b842e396e0783f7144dcea0e0dbecc7fd74697a"}]}
    goals = []
    description = "[FR-008, FR-007, FR-009] Red cases of the fork in `scripts/test-browser-chat-spike-states.ts`: the control toggles, the choice Personalized or Unpersonalized shows in the empty temporary chat, the send carries `temporary`, the temporary chat has no sidebar row, the opening of a new chat posts the leave and the service then holds no row of the chat, Save is available, and Branch in new chat is \"not available yet\"."
    acceptance = "Done when: the cases are committed red, then pass after plan, Design 7 (fork), with screenshots at 1440 and 500 px. Done (2026-12-05): red at 918caba4 on fork cd8d70169 (`The Temporary chat control is still disabled`, /tmp/opencode/t042-red.log); green on fork 899b7c255 with the unchanged case, 150 private-origin requests, exit 0 (/tmp/opencode/t042-green.log). Screenshots at both widths in /tmp/opencode/t042-green-shots show the empty and open temporary chat; `bun run cos:build` passes and the fork is pushed. The old Save-unavailable assertion was superseded when T013 observed Save and T029 implemented it; the case now requires the enabled Save control. Verified again on the final integrated revision with the pinned interface from CI run 47650039111: 143 private-origin requests, one pass, zero failures, 5.3 s (/tmp/opencode/e938ab61-t042-final.log), screenshots at 1440 and 500 px in /tmp/opencode/e938ab61-t042-final-shots.R4qxJl."

### Unit U43: T043
Paths: scripts/live-browser-chat-temporary.ts, docs/chatgpt-backend-api.md
Budget: 1h
Agent: standard
- [x] T043 id = "T043"
    order = 9
    prerequisites = ["T040", "T041", "T042"]
    requirements = ["FR-007", "FR-009", "SC-003"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "2bb6d54ef3cfbd4bf93362cde94a3ad085831ffa", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/2bb6d54ef3cfbd4bf93362cde94a3ad085831ffa"}]}
    goals = []
    description = "[FR-007, FR-009, SC-003] Live check of one disposable temporary send through the send operation of the service (`scripts/live-browser-chat-temporary.ts`)."
    acceptance = "Done when: the body carried the field and the choice, the first page of the sidebar list does not hold the chat, every observed backend report of `is_temporary_chat` is true, after the leave the replica file and its WAL file hold no copy of the marker, and the result is recorded in `docs/chatgpt-backend-api.md` and under 003 T013. Done (2026-12-06): the live send and the local-copy evidence are complete. The final bounded live check (`/tmp/opencode/e938ab61-t043-t028-live-5.log`) proved `terminalConfirmed`; `history_and_training_disabled: true`; `temporary_chat_requests_personalization: false`; one attachment; first list page status 200 with `holdsChat: false`; the real post-leave `sync.listCheck` with status 200, `holdsChat: false` and `sync.error: null`; `postLeaveCalls: []`; marker counts `[0,0]` in the replica file and WAL; and no recorder, export-library or profile copies. The original 2026-12-05 send also observed the singular body read 404 `conversation_inaccessible`, `can_retry: false`, DELETE 404 and zero marker counts. Protocol evidence: no retained backend response reports `is_temporary_chat: true` for the temporary chat. The singular and plural body reads, batch read with and without full history, and stream events reported no flag; `conversation/{id}/stream_status` answered 200 with only `{\"status\":\"COMPLETE\"}` (/tmp/opencode/t043-stream-status.log, /tmp/opencode/e938ab61-temporary-flag-probe.log). The locally synthesized body's true flag is not backend evidence. The absence is not evidence of a true value. No contradictory reported flag was observed. T028 remains complete for the sidebar and local-copy obligations. The third contribution review used the superseded unconditional body-field requirement; its verdict remains unchanged in the native run and does not establish contribution acceptance."

### Unit U20: T020
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T020 id = "T020"
    order = 10
    prerequisites = ["T041"]
    requirements = ["FR-009", "FR-010"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009] Replica tables: `chat`, `chat_text`, `send`, `draft`, `log` (`src/main/browser-chat/replica.ts`, `sync.ts`, `send.ts`, `service.ts`)."
    acceptance = "Done when: each write to each table is listed with its result, and the `log` records of a chat are shown to hold no title and no message text (spec FR-010). Done (2026-12-06): startup `replica.ts:139-145` and export import `:402-421` purge/checkpoint; body upsert `:154-199` stores body/title but no temporary FTS; list input `:257-281` ignores temporary items; send intent `:343-346`, draft upsert `:383-387`; stream body `send.ts:255-263`; and leave `replica.ts:354-365` delete all such rows. `send.ts:829-853` forgets replica/sync state. `sync.ts:164,179,208,228,250,279,294,303,310` and send/replica logs record ids and facts, never titles or text. Real test `/tmp/opencode/t041-replica-green.log` passes list/search/count and the log assertion at `scripts/test-browser-chat-replica.ts:689`."

### Unit U21: T021
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T021 id = "T021"
    order = 11
    prerequisites = ["T020"]
    requirements = ["FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009] SQLite remnants. With a copy of a replica, store a body that holds a unique marker, delete the chat by the code path that the client uses when the owner leaves a temporary chat, and checkpoint."
    acceptance = "Done when: `grep -c MARKER` over the database file and its `-wal` file gives 0; if it does not, the correction task names the setting (`secure_delete` or a `VACUUM`) and its check is this one. Done (2026-12-06): `replica.ts:93` enables `secure_delete`; `:354-365` commits deletion and `wal_checkpoint(truncate)`. The real test at `:660-699` stores marker title/text/draft and gzip bytes, leaves, and finds none in either file. Both startup cleanup cases pass in /tmp/opencode/t041-replica-green.log. No VACUUM is needed."

### Unit U22: T022
Paths: src/main/browser-chat/evidence.ts, src/main/session/**
Budget: 1h
Agent: standard
- [x] T022 id = "T022"
    order = 12
    prerequisites = ["T041", "dzackgarza/chat-on-steroids#23:T023"]
    requirements = ["FR-009", "FR-010"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009, FR-010] Recorder (`src/main/browser-chat/evidence.ts`, `src/main/session/recorder.ts`, `store.ts`)."
    acceptance = "Done when: each record kind that a send of this client writes is listed with whether it holds message text or the title, and with the path of the store; the records of the connector call log are listed apart (they stay, spec FR-010). Done (2026-12-06): `evidence.ts:50-75` restricts temporary sends to `turn_start`, allowed `tool_evidence`, and `turn_end` without detail. No user/assistant message or title record exists. Session `events.jsonl` keeps ids, times and outcomes; `messages/*.json`/assets hold no text; generated title never reaches `meta.json`/`meta.backup.json`; correlation state holds only request/message/chat ids. The completed case is in /tmp/opencode/t041-evidence-green.log. The arbitrary-error case at b52c6e38 passes with no marker in real `sessions/` or `state/`. Connector `tool_call` records and argument/result assets are separately retained by FR-010."

### Unit U23: T023
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T023 id = "T023"
    order = 13
    prerequisites = ["T041", "dzackgarza/chat-on-steroids#23:T017"]
    requirements = ["FR-011"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-011] Background reads (`src/main/browser-chat/sync.ts`; the list check, the batch call of the opened chats of `SyncCheck.tla`, recovery polling of `SendOperation.tla`, the import of the export library)."
    acceptance = "Done when: each path is listed with whether it can read or store a temporary chat after the owner left it. Done (2026-12-06): `sync.ts:142-171` rejects left body reads and raced bodies; `:223-230` applies only ordinary list items while `replica.ts:257-281` ignores temporary ones; `:244-252` and `:286-319` exclude left opens through `sync.forget`; recovery branch `send.ts:125-147` does not poll temporary rows. `send.ts:228-249` now rechecks abandonment after resume backoff, proved by /tmp/opencode/t023-red.log and /tmp/opencode/t023-green.log with no resume after leave. Export import now skips each body with `is_temporary_chat` true at `replica.ts:854-866`. The real import regression passes in /tmp/opencode/t030-import-green.log after red in /tmp/opencode/t030-import-red.log. `send.ts:692` also rejects abandonment before terminal storage, so a leave between the terminal event and iterator completion cannot recreate rows; /tmp/opencode/t023-terminal-red.log and /tmp/opencode/t023-terminal-green.log prove it."

### Unit U24: T024
Paths: interface/open-webui/**, scripts/test-browser-chat-spike*.ts
Budget: 1h
Agent: standard
- [x] T024 id = "T024"
    order = 14
    prerequisites = ["T042"]
    requirements = ["FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "1c671684d5dcf1ce3578eb4519389428dcd119cf", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/1c671684d5dcf1ce3578eb4519389428dcd119cf"}]}
    goals = []
    description = "[FR-009] Interface origin (the fork: `localStorage`, `sessionStorage`, IndexedDB, Cache Storage, the notification of ui.md section 12)."
    acceptance = "Done when: each key or store that the fork writes with chat content is listed (for example the input key of `getChatInputKey`), with whether it outlives the open chat, and the text of the notification at the end of a reply is stated. Done (2026-12-06): `chat-input`, `chat-input-<chatId>` and `chat-input-folder-<folderId>` could persist prompt and attached filename in `sessionStorage`. A failed send restored both through unguarded `keepText`. Fork commit 2e9a2507a restores memory-only and purges matching keys/drafts, validated by /tmp/opencode/t024-green.log. ID `cosLastChat` contains only UUID; selectedModels settings contain no chat text. IDBFS is disabled by the local configuration; pyodide uses in-memory. No Cache Storage writer exists and responses are `Cache-Control: no-store`. Notifications use title `Temporary chat` and body `The reply ended.`, no generated title/text. A second real navigation case found that opening an existing chat changed the selected id before leaving temporary mode, so no leave reached the outgoing chat. Red proof: /tmp/opencode/t024-existing-red-focused.log (commit 0891a6e1). Fork 471237811 now disables temporary mode before selecting the destination. The real CI-built interface exposed the further missing temporary flag in the body projection; service c1e24c7e and fork 1a95514f correct that boundary. Test 7c82b0d1 waits for initial and destination network completion without weakening assertions. The exact focused case passed on local integrated service revision 32bcae95 and fork artifact from run 47650039111: 263 private-origin requests, one pass, zero failures, exit 0, 4.9 seconds. Retained log /tmp/opencode/t024-ci-7c82b0d1.log. Verified again on the final integrated service revision bc8ccac6 and the pinned interface artifact from CI run 47650039111: 263 private-origin requests, one pass, zero failures, exit 0, 3.9 s (/tmp/opencode/e938ab61-t024-final.log)."

### Unit U25: T025
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T025 id = "T025"
    order = 15
    prerequisites = ["T041"]
    requirements = ["FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009] Output of the service process (`console.*` in `src/main/browser-chat/`, and where the app writes that output)."
    acceptance = "Done when: each line that can name a chat is listed with whether it holds a title or message text. Done (2026-12-06): service import/listening lines contain counts and addresses. `evidence.ts` recorder failures, `service.ts` request failures and `server.ts` startup failures print a fixed diagnostic plus error name, never error objects/messages, path text or titles. The real child regression with a unique failing path passes without the marker in output (/tmp/opencode/t025-green.log). Output is captured by the parent launcher (terminal or service journal), not a browser-chat-specific file."

### Unit U26: T026
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T026 id = "T026"
    order = 16
    prerequisites = ["T041"]
    requirements = ["FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009] Headless Chromium of a send (`src/main/browser-chat/challenge.ts`)."
    acceptance = "Done when: the review shows the line that deletes the profile on every exit of the send, and that the page of the profile receives only the placeholder text. Done (2026-12-06): spawn/setup starts inside the protected region; child `error` and `exit` both settle before recursive removal. `challenge.ts:26-61` uses a bounded five-second termination and `rm(profile, {recursive:true,force:true})` on every path. Page input is exactly `\"ok\"`; actual message text and attachments enter only the direct HTTP body. A real nonexistent-Chromium case rejects normally and creates no profile (/tmp/opencode/t026-green.log)."

### Unit U27: T027
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**
Budget: 1h
Agent: standard
- [x] T027 id = "T027"
    order = 17
    prerequisites = ["T041"]
    requirements = ["FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009] Attachments of a temporary chat (`src/main/browser-chat/upload.ts`, the attachment bytes of the replica)."
    acceptance = "Done when: each place that keeps the bytes or the name of an uploaded file is listed with what deletes it when the owner leaves the chat. Done (2026-12-06): upload buffers and attachment metadata are request-scoped memory. No attachment table or local byte sidecar exists. A synthesized temporary body may contain upload metadata only while open; `replica.forget` deletes it and checkpoints the WAL. Upload name metadata from a failed draft is purged by the T024 correction. `upload.ts` intentionally sends bytes and filename to ChatGPT/Azure library storage. Those remote records remain under the service's retention policy, not local FR-009 store claims."

### Unit U30: T030
Paths: scripts/test-browser-chat-*, specs/007-chatgpt-scope-removal/**
Budget: 1h
Agent: standard
- [x] T030 id = "T030"
    order = 18
    prerequisites = ["T023"]
    requirements = ["FR-009", "FR-011"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "18edef76ec614467cf02729c9af13244571bd3cc", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/18edef76ec614467cf02729c9af13244571bd3cc"}]}
    goals = []
    description = "[FR-009, FR-011] Export library (the library of `chatgpt-web-export` that the replica imports, and the import code of `src/main/browser-chat/`)."
    acceptance = "Done when: the review states which list and body reads write the library, and whether a temporary chat can enter it before or after the owner leaves it. Done (2026-12-06): list reads of `chatgpt-web-export/src/chatgpt_web_export/sync.py:21-56` hold only metadata in memory. Detail reads of `sync.py:77-100` abort on a temporary 404 in the observed protocol. The writer and hydration paths also now explicitly exclude flagged content, and indexed temporary entries skip detail fetching and discard previous exports (`library.py`, `sync.py`; agent-conversations 7410ed1 merged at 6fb3fe1). Red/green proof on the rack: .git/ai-review-ci/test-focus/run-318uwsgm/output.log and run-hsofe8tx/output.log; the upstream duplicate-directory case also passes at run-fr_d_e83. Replica import independently skips temporary bodies (T023). No observed backend flag is treated as a readable server body; T043 stays open separately."

### Unit U28: T028
Paths: scripts/live-browser-chat-temporary.ts
Budget: 1h
Agent: standard
- [x] T028 id = "T028"
    order = 19
    prerequisites = ["T040", "T043", "T020", "T021", "T022", "T023", "T024", "T025", "T026", "T027", "T030"]
    requirements = ["FR-007", "FR-009", "FR-011", "SC-003"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "5905fc186fe7268283686ff2f9ef8acf449e78c2", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/5905fc186fe7268283686ff2f9ef8acf449e78c2"}]}
    goals = []
    description = "[FR-007, FR-009, FR-011, SC-003] Live check, after T013 of feature 003 observes the send field and the Save request of a temporary chat, and after the corrections of T020 to T027 and T030. Triggers: one send, one attachment upload, the wait for one background list check (plan, Constitution Check VI). Send a temporary chat with the choice Unpersonalized, a unique marker and one attachment, wait for the reply, open another chat, wait for one background list check."
    acceptance = "Done when: the send carried the temporary field and the choice; `grep -c MARKER` over each store of spec FR-009 gives 0; the sidebar list page of the background list check does not hold the chat; the request log shows no read of the chat after it was left; the commands and outputs are recorded here. Done (2026-12-06): `COS_BROWSER_CHAT_CHROME=/bin/chromium COS_BROWSER_CHAT_LIBRARY=/home/dzack/agent-transcripts/chatgpt-browser timeout 120 node --import tsx scripts/live-browser-chat-temporary.ts` completed in under 15 s with `terminalConfirmed`; `history_and_training_disabled: true`, `temporary_chat_requests_personalization: false`; one attachment; first list page status 200 and `holdsChat: false`. `sends.leave` returned true and the real `sync.listCheck` produced one first page with status 200, `holdsChat: false` and `sync.error: null`. The replica file and its WAL held zero marker occurrences; recorder, export library and headless profile held none; no request after leave named the chat. Full output: /tmp/opencode/e938ab61-t043-t028-live-5.log. Earlier 429 answers are preserved in /tmp/opencode/t028-live.log and /tmp/opencode/e938ab61-t043-t028-live.log."

### Unit U29: T029
Paths: scripts/live-browser-chat-temporary.ts, docs/chatgpt-backend-api.md
Budget: 1h
Agent: standard
- [x] T029 id = "T029"
    order = 20
    prerequisites = ["T028"]
    requirements = ["FR-007", "FR-009"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "fa8b75c8dd9c5337b6de29b32e11361cec832b62", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/fa8b75c8dd9c5337b6de29b32e11361cec832b62"}]}
    goals = []
    description = "[FR-007, FR-009, Edge Cases] Live check of Save, and the reload on the page. Triggers: one page load, one send and one reload on the page of ChatGPT in one tab of the owner's Chromium, closed at the end; one send, one Save and one Refresh in the client (plan, Constitution Check VI). On the page, observe whether a reload of an open temporary chat reopens it. In the client, send a temporary chat, save it, and press Refresh."
    acceptance = "Done when: the observation and the count of the requests of the tab are recorded in `docs/chatgpt-backend-api.md` with the date; what the client does on a reload of an open temporary chat is recorded here, and when it differs from the page, a correction task in this file makes the client do what the page does; the saved chat is a regular chat in the replica, in the sidebar and in the sidebar list page that Refresh reads. Done (2026-12-06): service Save posted the stored `selected_leaf_id` and returned a new conversation id, whose refreshed body was ordinary (`is_temporary_chat: false`). Red/green identity and rebind proofs: /tmp/opencode/t029-save-identity-red.log and /tmp/opencode/t029-save-identity-green.log. The real Save then reached a first-sidebar Refresh blocked by 429 (/tmp/opencode/t029-live-save.log), but the unchanged Refresh later answered 200 with the saved id and `is_temporary_chat: false` (/tmp/opencode/t029-refresh-green.log); cleanup answered 200 (/tmp/opencode/t029-cleanup.log). Replica search/list and subsequent temporary leave behavior are also covered by the service and fork regressions. On ChatGPT.com the open temporary route showed the marker and Temporary Chat label before reload and neither afterward. Its network log recorded one list response, status 200 (/tmp/opencode/t029-page-reload.log). The client likewise deletes temporary rows on restart, so no correction of reload behavior is required. `docs/chatgpt-backend-api.md` records the Save identity, the reload observation and the earlier 429. The saved row is searchable in the replica, and the later Refresh confirmed the saved id in the sidebar list with `is_temporary_chat: false` (/tmp/opencode/t029-refresh-green.log)."

<!-- itree-task-document:v1:end -->
