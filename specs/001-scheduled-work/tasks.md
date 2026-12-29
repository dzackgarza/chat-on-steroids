<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Scheduled Work · Scheduled Temporary Chats #29 (dzackgarza/chat-on-steroids#29)

- **Feature:** `001-scheduled-work`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Scheduled Work · Scheduled Temporary Chats #29
- **Deliverable:** Tasks: Scheduled Work · Scheduled Temporary Chats #29
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 53h

### U01 (T001) — 1h [standard]
Paths: src/main/scheduled/states.ts
- [x] T001 `src/main/scheduled/states.ts` has the closed lists: run statuses, wait reasons, turn results, evidence sources, targets, power positions, and the permitted transitions
  - Acceptance: Match the task and run states and transitions in data-model.md.

### U02 (T002) — 1h [standard]
Paths: docs/scheduled-work-states.md
- [x] T002 `docs/scheduled-work-states.md` lists each external state with the date of its live observation
  - Acceptance: Each external state has a dated live observation.

### U03 (T003) — 1h [standard]
Paths: CONTRIBUTING.md
- [x] T003 `CONTRIBUTING.md` has the first lessons (EVID001 to EVID003, STATE001, STATE002, TEST001, LOAD001, LEAK001), each with a bad example and its replacement
  - Acceptance: Each named lesson has a failing example and its replacement.

### U04 (T004) — 1h [standard]
Paths: src/main/scheduled/cdp.ts, src/main/scheduled/deliver.ts
- [x] T004 The app reads the page's network exchange through the Chrome DevTools Protocol in `src/main/scheduled/cdp.ts` and `src/main/scheduled/deliver.ts`. No separate recorder script exists. *(after: T001, T002, T003)*
  - Acceptance: Observe the real request and response through the app without a separate recorder.

### U05 (T005) — 1h [standard]
Paths: src/main/scheduled/reader.ts
- [x] T005 The reader in `src/main/scheduled/reader.ts`: one page of the ChatGPT origin, one queue for full conversation reads, and the one record of when ChatGPT permits the next full read. The extension has no part in it. *(after: T001, T002, T003)*
  - Acceptance: Verify serialized reads and the shared permission time on one origin page.

### U10 (T010) — 1h [standard]
Paths: src/main/scheduled/tasks.ts
- [x] T010 `src/main/scheduled/tasks.ts`: the task of [data-model.md](./data-model.md) *(after: T001)*
  - Acceptance: Check the persisted task against data-model.md.

### U11 (T011) — 1h [standard]
Paths: src/main/scheduled/runs.ts
- [x] T011 `src/main/scheduled/runs.ts`: the run record, the evidence file of each run, and the check of each transition *(after: T010)*
  - Acceptance: Validate every transition and its persisted evidence.

### U06 (T006) — 1h [standard]
Paths: src/main/scheduled/report.ts, src/main/scheduled/routes.ts, scripts/scheduled-work.mjs, justfile
- [x] T006 The truth audit: `audit` in `src/main/scheduled/report.ts`, the route `GET /recurring-tasks/audit`, and `just schedule-audit [hours]` in `scripts/scheduled-work.mjs` *(after: T005, T011)*
  - Acceptance: Compare schedule-audit output with the actual conversations.

### U07 (T007) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T007 `scripts/live-scheduled-work.mjs` has the live checks. A check that fails also archives its conversations and deletes its tasks. *(after: T002, T003)*
  - Acceptance: Exercise cleanup after a failed live check.

### U08 (T008) — 1h [standard]
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/cdp.ts
- [x] T008 The send observer is the `Fetch.requestPaused` gate on `POST /backend-api/f/conversation` in `src/main/scheduled/deliver.ts`. It reads the message id, the model, the effort, the conversation and the digest of the text before the request leaves, and it stops a request that does not match the run. *(after: T004)*
  - Acceptance: Stop a send whose observed values differ from the run.

### U09 (T009) — 1h [standard]
Paths: src/main/scheduled/cdp.ts
- [x] T009 Spike S5 is not necessary: the app opens and closes the page of a run, and the extension does not reload it *(after: T004)*
  - Acceptance: Verify one run page closes without an extension reload.

### U12 (T012) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T012 [US1] The checks `long` and `facts` showed the defect of the old code: its acceptance compared page text, and it failed above 10,240 characters and with Markdown *(after: T006, T007)*
  - Acceptance: Reproduce both old comparison failures with the live checks.

### U13 (T013) — 1h [standard]
Paths: src/main/scheduled/deliver.ts
- [x] T013 [US1] `src/main/scheduled/deliver.ts`: the checks before a send, one page for one try, and the outcome as a tagged value *(after: T008, T009, T010, T011, T012)*
  - Acceptance: Observe one page and the tagged outcome of each try.

### U14 (T014) — 1h [standard]
Paths: extension/chatgpt-dom.js, src/main/scheduled/deliver.ts
- [x] T014 [US1] `extension/chatgpt-dom.js` has `setPower` and `sendControl`. The app calls them in the isolated world of the extension. `extension/content.js` is not changed. *(after: T013)*
  - Acceptance: Exercise both controls through the extension in the isolated world.

### U15 (T015) — 1h [standard]
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/reader.ts
- [x] T015 [US1] `sent` comes from the answer to the send request and is confirmed by the message-existence call *(after: T005, T008, T013, T014)*
  - Acceptance: Confirm the accepted message ID in the conversation record.

### U16 (T016) — 1h [standard]
Paths: src/main/scheduled/deliver.ts, src/main/scheduled/reader.ts
- [x] T016 [US1] `unresolved` is decided from ChatGPT's records: the conversations since the try, the message-existence call, and the digest of the first user message *(after: T005, T015)*
  - Acceptance: Reconcile the original try with the independent conversation records.

### U17 (T017) — 1h [standard]
Paths: src/main/scheduled/routes.ts
- [x] T017 [US1] `POST /recurring-tasks/tick` and `POST /recurring-tasks/run` in `src/main/scheduled/routes.ts` *(after: T013, T016)*
  - Acceptance: Exercise both routes and inspect the real run records.

### U18 (T018) — 1h [standard]
Paths: src/main/bridge.ts, src/main/workstreams.ts, src/main/recurring-tasks.ts
- [x] T018 [US1] The old recurring path is deleted from `src/main/bridge.ts`, `src/main/workstreams.ts` and `src/main/recurring-tasks.ts`, with its simulated tests *(after: T017)*
  - Acceptance: Verify only the scheduled implementation handles a recurring run.

### U19 (T019) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T019 [US1] `one-run`, `long`, `two-signals`, `tab-lost` and the audit pass on the deployed host *(after: T006, T007, T018)*
  - Acceptance: Require all listed checks and zero audit differences.

### U20 (T020) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T020 [US2] The check `facts` *(after: T007, T019)*
  - Acceptance: Exercise facts against a real run.

### U21 (T021) — 1h [standard]
Paths: src/main/scheduled/engine.ts, src/main/mcp/kernel.ts
- [x] T021 [US2] `working` comes from a connector call that claims the workstream of the run *(after: T020, T015)*
  - Acceptance: Compare the claim on the connector call with the run workstream.

### U22 (T022) — 1h [standard]
Paths: src/main/scheduled/engine.ts, src/main/scheduled/reader.ts
- [x] T022 [US2] The tracker in `src/main/scheduled/engine.ts` reads the stream status and one full conversation read for the end of the turn. Each read that gives no answer writes one line to the run evidence. *(after: T005, T021)*
  - Acceptance: Check stream progress, terminal evidence and every missing read.

### U23 (T023) — 1h [standard]
Paths: src/main/scheduled/runs.ts, src/main/scheduled/engine.ts
- [x] T023 [US2] The run record names the recording of the run's workstream *(after: T021)*
  - Acceptance: Resolve the recorded session for the workstream.

### U24 (T024) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T024 [US2] `facts` passes *(after: T020, T022, T023)*
  - Acceptance: Match all facts with the independent conversation and call records.

### U25 (T025) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T025 [US3] The check `tabs` *(after: T007, T024)*
  - Acceptance: Record the actual browser tab count before and after the runs.

### U26 (T026) — 1h [standard]
Paths: src/main/scheduled/engine.ts, src/main/workstreams.ts
- [x] T026 [US3] The page of a run closes when the try ends. The workstream of a new-chat run ends when the run ends, or when the last schedule that sends to its chat is gone (`workstreamHeld` in the run record). *(after: T022, T025)*
  - Acceptance: Verify closure and workstream retention against the real task and run records.

### U27 (T027) — 1h [standard]
Paths: scripts/convert-scheduled-tasks.mjs
- [x] T027 [US3] `scripts/convert-scheduled-tasks.mjs` removes the rows of old runs that ended *(after: T026)*
  - Acceptance: Check that only ended runs lose their old rows.

### U28 (T028) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T028 [US3] `tabs` passes: five runs, no more pages after them *(after: T026, T027)*
  - Acceptance: Verify no tab growth after five runs.

### U29 (T029) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T029 [US4] The checks `browser-down` and `restart <status>` are in `scripts/live-scheduled-work.mjs` *(after: T007, T019)*
  - Acceptance: Observe waiting and recovery from real run state.

### U29b (T029b) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T029b [US4] The checks `window-end` (V11 and V18), `app-down` (V12) and `records` (V19) are in `scripts/live-scheduled-work.mjs`. V11 blocks the send with a model that ChatGPT does not have, so the browser of the fleet stays up; V10 (`browser-down`) covers the stopped browser. *(after: T029)*
  - Acceptance: Run V11, V18, V12 and the records check against independent evidence.

### U30 (T030) — 1h [standard]
Paths: src/main/scheduled/engine.ts, src/main/scheduled/runs.ts
- [x] T030 [US4] `waiting` with the reasons of [data-model.md](./data-model.md) *(after: T029, T029b)*
  - Acceptance: Check each wait reason against the evidence in data-model.md.

### U31 (T031) — 1h [standard]
Paths: src/main/scheduled/engine.ts
- [x] T031 [US4] A new try starts on each timer signal for a run that waits, until the window ends *(after: T030)*
  - Acceptance: Verify attempts remain inside the occurrence window.

### U32 (T032) — 1h [standard]
Paths: src/main/scheduled/engine.ts, src/main/scheduled/tasks.ts
- [x] T032 [US4] The calendar is compared with the records at each timer signal; an occurrence whose window ended with no run is `missed` *(after: T030, T031)*
  - Acceptance: Compare scheduled occurrences with their actual records after downtime.

### U33 (T033) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T033 [US4] `window-end`, `app-down`, `records`, `browser-down`, `restart sending` and `restart sent` pass. `records` failed first: an occurrence whose record could not be written was lost (fixed in dfc854f6). *(after: T029, T029b, T031, T032)*
  - Acceptance: Require the listed recovery checks to pass.

### U34 (T034) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T034 [US5] The checks `power <position>` and `wrong-setting` *(after: T007, T008, T010)*
  - Acceptance: Exercise the requested power setting and a wrong setting through the actual gate.

### U35 (T035) — 1h [standard]
Paths: src/main/scheduled/deliver.ts
- [x] T035 [US5] The send gate stops a request whose model or effort the task does not permit *(after: T008, T034)*
  - Acceptance: A mismatched model or effort prevents the upstream request.

### U36 (T036) — 1h [standard]
Paths: src/main/mcp/**, src/main/scheduled/tasks.ts
- [x] T036 [US5] The two connector tools take `power`, `model` and (for `cron`) `continuation`; `recurring_tasks` has the action `runs`; `timezone`, `workstream_prefix`, `auto_advance` and the `cron` action `enable` are gone. Live with the connector refresh of 2026-11-25; `cron-tool` passes with the power Instant. *(after: T010, T035)*
  - Acceptance: Verify the model and effort reach the scheduled run.

### U37 (T037) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T037 [US5] `power Medium`, `power High` and `wrong-setting` pass. The owner's tasks run on Extra High. *(after: T036)*
  - Acceptance: Compare the real send settings with the task.

### U38 (T038) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T038 [US6] The checks `same-chat` and `cron-tool` *(after: T019, T024, T033)*
  - Acceptance: Exercise the same-chat and cron-tool checks.

### U40 (T040) — 1h [standard]
Paths: src/main/scheduled/deliver.ts
- [x] T040 [US6] A same-chat send opens the conversation, waits for the page's own read of it, and sends with the same gate *(after: T038, T015)*
  - Acceptance: Confirm the selected conversation and send after the page read.

### U41b (T041b) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T041b [US6] `hand-over <conversation> --refused-on-send` passes on a Pro conversation of 7.4 MB that ChatGPT stopped: the send was `rejected` as too long, the hand-over run started a new conversation, the task moved to it, and the next run went there. *(after: T040)*
  - Acceptance: Verify rejection, replacement and the next run against the observed conversation IDs.

### U42 (T042) — 1h [standard]
Paths: src/main/workstream-cron.ts, src/main/bridge.ts, src/main/workstreams.ts, scripts/convert-scheduled-tasks.mjs
- [x] T042 [US6] The cron mode is deleted: `src/main/workstream-cron.ts`, the cron fields and functions of `src/main/workstreams.ts`, the cron sweep, command field and three routes of `src/main/bridge.ts`, and the simulated tests. `scripts/convert-scheduled-tasks.mjs` makes a same-chat task from each cron job. *(after: T040)*
  - Acceptance: Check each converted job and the absence of the old cron dispatch.

### U43b (T043b) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T043b [US6] `same-chat-busy` (V17) passes: one wait with `chat_generating`, then the send. `burst` (V21) is in the script. *(after: T040, T031)*
  - Acceptance: Require V17 to wait once and then deliver to the same chat.

### U44 (T044) — 1h [standard]
Paths: src/main/scheduled/report.ts, justfile, scripts/scheduled-work.mjs
- [x] T044 [US7] The report text in `src/main/scheduled/report.ts`, `just tasks` and `just runs` *(after: T024, T028, T033, T037, T040, T042)*
  - Acceptance: Compare both reports with the stored task and run records.

### U45 (T045) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs
- [x] T045 [US7] `report` (V20) passes: each run of the report has a status, one sentence and the next action. *(after: T044)*
  - Acceptance: Require V20 to explain the status and next action of each run.

### U46 (T046) — 1h [standard]
Paths: AGENTS.md, README.md
- [x] T046 `AGENTS.md` and `README.md` describe scheduled work as built *(after: T045, T041b, T043b)*
  - Acceptance: Compare operator instructions with the delivered commands.

### U47 (T047) — 1h [standard]
Paths: docs/chatgpt-backend-api.md
- [x] T047 `docs/chatgpt-backend-api.md` has the facts of 2026-11-25 *(after: T005, T015)*
  - Acceptance: Check the dated API observations against the captured calls.

### U47b (T047b) — 1h [standard]
Paths: scripts/chatgpt-openapi.py, docs/**
- [x] T047b The `OBSERVED` table of `scripts/chatgpt-openapi.py` has the message-existence route and the new rate-limit header. The generator reads the lazy chunk map with any name of the runtime variable (`m` on 2026-11-25); the regenerated file has 1,513 operations. *(after: T047)*
  - Acceptance: Check the generated operations and both recorded protocol additions.

### U39 (T039) — 1h [standard]
Paths: src/main/scheduled/routes.ts, src/main/scheduled/tasks.ts, src/main/mcp/**, service/src/**, service/tests/chat_recovery.rs, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, justfile
- [ ] T039 [US6] Preserve local creation/removal of same-chat tasks through the authenticated control plane; no ordinary worker-facing schedule action. Add the check V32 of quickstart.md. *(after: T038, T042, dzackgarza/chat-on-steroids#8:T002)*
  - Acceptance: Verify both scheduling targets: V32 passes.

### U48 (T048) — 1h [standard]
Paths: src/main/scheduled/**, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
- [ ] T048 [US1] Complete the temporary runs of the present sender (spec.md, "Temporary runs"). The Personalized Temporary Chat send, the check of the two fields, the stream resume, the saved answer and the `done` of a worker exist. Add: the reason `temporary_chat_unavailable` in place of `unknown_state`, on the page path and the direct path; case 1, in which a connector claim moves an `unresolved` run to `working`; case 2, in which a lost stream or a restart keeps `sent` or `working`, and the app reads `stream_status` and the workstream records; the authorized stop of spec.md, with `POST /recurring-tasks/stop` and `node scripts/scheduled-work.mjs stop <run id>` (contracts/interfaces.md, section 2), called by the owner or an authorized local program; case 4 from a terminal event with no saved answer, and from `done` only while no stream is observed or resumed; the record of the fields that a continuation really sends; the report sentences of contracts/interfaces.md for cases 1, 2 and 4, for an authorized stop and for a recovery that a task change stopped. `COMPLETE` and `IS_STOP_REQUESTED` do not end a run in this task. In scripts/live-scheduled-work.mjs, give the `new_chat` checks the evidence of quickstart.md for a temporary run, and add V33 to V37. Write the stream status values that V35 reads, with their date, in docs/scheduled-work-states.md. *(after: T010, T024, T044)*
  - Acceptance: V1, V8 and V33 to V37 pass with the evidence and the counts of accepted messages in quickstart.md, V34 and V35 also with a restart of the app. V16 passes with the conversation that quickstart.md gives it, and its expected records do not change. docs/scheduled-work-states.md states for each of the first three facts of spec.md that are not established what V35 showed.

### U49 (T049) — 1h [standard]
Paths: service/src/**, service/tests/**, scripts/live-scheduled-work.mjs, docs/scheduled-work-states.md
- [ ] T049 [US1] In the Rust service, the third fact of case 4 ends a temporary run: `stream_status` is `COMPLETE` or `IS_STOP_REQUESTED` for the conversation identity from the stream, no tool call of the workstream runs, and the workstream had no activity for the existing two-minute handoff time. Use it only when the evidence of T048 establishes the first three facts of spec.md. If that evidence contradicts a fact or does not establish it, this is a planning defect: do not start the task, and return it to planning. Add V38 of quickstart.md. *(after: T048, dzackgarza/chat-on-steroids#11:T010)*
  - Acceptance: docs/scheduled-work-states.md has the dated evidence of T048 for the three facts, and V38 passes on the service.

### U41 (T041) — 1h [standard]
Paths: service/src/**, service/tests/chat_recovery.rs, scripts/scheduled-work.mjs, scripts/live-scheduled-work.mjs, justfile
- [ ] T041 [US6] Deep recovery retains the original invocation/run and workstream. An exhausted or irrecoverable accepted execution of either scheduled target is recovered without a second scheduled occurrence. Future same-chat routes follow the verified replacement when the task still exists and still names the replaced conversation (US6-4). The Rust service performs the recovery (#11 T011). A same-chat send that ChatGPT refuses because the conversation is too long recovers in the same run, not in a separate hand-over run. For both targets, the first message of the replacement conversation has the parts of "Replacement of a conversation" in data-model.md. The replacement of an accepted same-chat run continues after a change, a disable or a delete of its task (spec.md, "Edge Cases"). A temporary run follows case 3 of spec.md: each recorded error code of the accepted turn starts the recovery, an exhausted or unreachable Temporary Chat is replaced by a new Personalized Temporary Chat with the old claim fenced. The report shows a run in recovery with the sentence of contracts/interfaces.md. Add the checks V25 to V28 of quickstart.md, and bring `hand-over` to V26b. *(after: T039, T040, T048, dzackgarza/chat-on-steroids#11:T011)*
  - Acceptance: Verify restart, overlap, the refused send and exact attempt receipts: V25 to V28 and V26b pass.

### U43 (T043) — 1h [standard]
Paths: scripts/live-scheduled-work.mjs, service/tests/chat_recovery.rs, justfile
- [ ] T043 [US6] Verify ordinary same-chat delivery through local control plane and recovery of a failed accepted one-shot without displacing it at the next tick. An accepted same-chat run keeps its recovery after a change, a disable and a delete of its task (spec.md, "Edge Cases"). The historical same-chat and cron-tool evidence is not acceptance of the correction. Add the checks V23, V24, V29 to V31 and V39 of quickstart.md, and bring V7, V9, V10 and V14 in the script to their methods for the service. For a temporary run, the recovery in the same Temporary Chat continues from its exact last message with the message of data-model.md. Repeat on the service each of V33 to V38 whose code T041 changed. *(after: T039, T041, T049, dzackgarza/chat-on-steroids#11:T010)*
  - Acceptance: Verify both cases against occurrence, attempt and conversation records: V16, V23, V24, V29 to V31 and V39 pass, and each of V33 to V38 has valid evidence on the service.
