# Tasks: Scheduled Work

**Input**: Design documents from `/specs/001-scheduled-work/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/interfaces.md](./contracts/interfaces.md),
[quickstart.md](./quickstart.md)

**Checks**: each story ends with its live checks from quickstart.md (V1 to V22). A check is
written before the code that makes it pass, is run against the present code, and is committed
when it fails for the reason that the story names. No check waits for a schedule longer than
one minute. No check runs for hours.

**Order**: by the function that is missing, then by real input: a later task uses what an
earlier task makes. One agent works in this repository at a time, so no task has a parallel
mark.

## Format: `[ID] [Story] Description`

## Phase 1: Setup

- [ ] T001 Create `src/main/scheduled/states.ts` with the closed lists of
  [data-model.md](./data-model.md): the 11 run statuses (`scheduled`, `waiting`, `sending`,
  `unresolved`, `sent`, `working`, `finished`, `not_sent`, `rejected`, `missed`, `skipped`),
  the wait reasons, the turn results (`completed`, `stopped_early`, `error`, `too_long`,
  `unknown_result`) and the evidence sources (`timer`, `app_state`, `browser`, `page_stage`,
  `send_request`, `chatgpt_records`, `connector_log`)
- [ ] T002 Create `docs/scheduled-work-states.md` from the state table of
  [spec.md](./spec.md) and the facts L1 to L12 of [research.md](./research.md), with one
  row for each state, its evidence label, its date and its required result
- [ ] T003 Add the first lessons to `CONTRIBUTING.md`, each with an identifier, a bad example
  and its replacement: `EVID001` displayed text as proof of a send → the server's answer to
  the send request; `EVID002` an expired wait as a verdict → a read of ChatGPT's records;
  `STATE001` an error text classed as throttling → a typed code from the response;
  `TEST001` a test that plays the extension or ChatGPT → a live check with ChatGPT's record
  as the oracle; `LOAD001` a check that waits for a schedule or runs for hours → an immediate
  run on the fastest model and an audit of real use

## Phase 2: Foundation (each story uses these)

- [ ] T004 Write `scripts/chatgpt-wire-record.py`: a passive recorder on the browser's
  debugging interface that logs, for new tabs, the method, path, status and an allowed list
  of body fields of ChatGPT requests. It writes no token and no prompt text. Use it for
  spike S1: record three send streams and write the event that carries the conversation
  identifier into `docs/scheduled-work-states.md` and `docs/chatgpt-backend-api.md`
- [ ] T005 Add the reader to `extension/background.js` and `src/main/scheduled/reader.ts`:
  the read requests `existence`, `stream_status`, `batch`, `list_since`, `first_message`,
  `full`, `limits`, `models` of [contracts/interfaces.md](./contracts/interfaces.md) §4; one
  queue for `full` and `first_message` that obeys the wait time of a 429. Run spike S4 (ten
  reads with no ChatGPT tab open) and record the result in `research.md` §6
- [ ] T006 Add the truth audit: `src/main/scheduled/report.ts` (`audit`), the route
  `GET /recurring-tasks/audit` in `src/main/bridge.ts`, `scripts/schedule-audit.py` and the
  `schedule-audit` recipe in `justfile`. It reads the present ledger too. Its first run on
  the deployed host must list the false rows of research.md §2.1
- [ ] T007 Write `scripts/live-scheduled-work.mjs` with the checks V1, V4 and V5 of
  [quickstart.md](./quickstart.md), with the audit of T006 as the oracle and a title prefix
  and archive step for check conversations. Run it on the present code. V4 and V5 must fail
  because the run record names no conversation. Commit the failing checks
- [ ] T008 Add the send observer to `extension/fiber.js` and its relay in
  `extension/content.js` and `extension/background.js`: for each
  `POST /backend-api/f/conversation` it reports the send report of
  [data-model.md](./data-model.md) (`outcome`, `httpStatus`, `contentType`, `errorCode`,
  `messageId`, `conversation`, `model`, `effort`, `parent`, `textLength`, `textDigest`) to a
  new bridge route in `src/main/bridge.ts`. It reports no prompt text
- [ ] T009 Run spike S5: log each reload and re-injection in `extension/background.js` with
  its caller for three runs. Then delete the re-offer with ping, re-injection and reload,
  and the close after 150 seconds, for a tab whose run is in `sending`
- [ ] T010 Create `src/main/scheduled/tasks.ts` with the task of
  [data-model.md](./data-model.md): `title` 1 to 160 characters; `prompt` 1 to 40,000
  characters; `schedule` a five-field cron expression on the host clock; `target` `new_chat`
  or `same_chat`; `model` a slug that ChatGPT lists; `effort` a listed value or null;
  `workspace`; `enabled`. Add the conversion command for the stored tasks. Add `model` and
  `effort` to the `recurring_tasks` tool in `src/main/mcp/tools-core.ts` and do the schema
  refresh step of `AGENTS.md` §6. Run spike S6 and make the page script select any listed
  model and effort in `extension/chatgpt-dom.js`
- [ ] T011 Create `src/main/scheduled/runs.ts`: the run record of
  [data-model.md](./data-model.md), the state machine table of [plan.md](./plan.md), a
  durable write before the browser is used, one append-only evidence file for each run, and
  the stage times

**Checkpoint**: the audit, the reader, the send report and the check script work on the
present system, and V1 runs on the fastest model.

## Phase 3: User Story 1 - A new-chat task starts on time and its record is true (P1)

**Goal**: one conversation for each occurrence, and a run record that agrees with ChatGPT.

**Independent Test**: V1, V4, V5, V6, V7.

- [ ] T012 [US1] Add V6 and V7 to `scripts/live-scheduled-work.mjs`, run them on the present
  code and commit the result
- [ ] T013 [US1] Create `src/main/scheduled/deliver.ts`: the checks before a send, one tab
  and one deadline for each run, the run command to the page script, and each stage report
  recorded as a `page_stage` event that does not change the status
- [ ] T014 [US1] Change `extension/content.js` and `extension/chatgpt-dom.js` so that the
  page script operates the controls and reports stages only. Delete the 30-second wait for
  equal displayed text, the acknowledgment as proof, and the clearing of the prompt box
  after a "not accepted" result
- [ ] T015 [US1] In `src/main/scheduled/runs.ts`, set `sent` from the send report, confirm it
  with the `existence` read, and record the conversation, the message identifier, the model
  and the effort
- [ ] T016 [US1] In `src/main/scheduled/runs.ts`, decide `unresolved` with `list_since` and
  `first_message` through the reader: `sent` when a conversation has the digest of the
  prompt, `waiting` when none has
- [ ] T017 [US1] Make `POST /recurring-tasks/tick` and `POST /recurring-tasks/run` in
  `src/main/bridge.ts` create run records by `(task, scheduled instant)`, and make the timer
  script in `src/main/scheduled/tasks.ts` write each failed call to the timer log
- [ ] T018 [US1] Delete from `src/main/bridge.ts`, `src/main/workstreams.ts` and
  `src/main/recurring-tasks.ts`: the rescue at the deadline, the class of "did not accept
  the bootstrap send" as throttling, the "opening retry" for a claimed row, the blank-tab
  recovery timers and the first-message digest from the recorder. Delete
  `scripts/test-recurring-delivery.ts`, `scripts/test-same-chat-delivery.ts` and
  `scripts/test-delivery-evidence.mjs`
- [ ] T019 [US1] Run V1, V4, V5, V6, V7 and `just schedule-audit 1` on the deployed host

**Checkpoint**: a run of any prompt length and form gives one conversation and a true record.

## Phase 4: User Story 2 - The owner sees what each run did (P1)

**Goal**: each run record has the facts of FR-018.

**Independent Test**: V8.

- [ ] T020 [US2] Add V8 to `scripts/live-scheduled-work.mjs`, run it on the present code and
  commit the result
- [ ] T021 [US2] In `src/main/scheduled/runs.ts` and `src/main/workstreams.ts`, set `working`
  when a connector call claims the workstream of a run, and keep `firstCallAt`,
  `lastCallAt` and `callCount` from the connector log
- [ ] T022 [US2] Run spike S3. Create `src/main/scheduled/finish.ts`: poll `stream_status`,
  and when it is `COMPLETE` and the connector log is quiet make one `full` read; set
  `finished`, `turnResult`, `finishedAt`, `finalAnswer`, and confirm the model and effort
- [ ] T023 [US2] In `src/main/session/recorder.ts`, attach the conversation of a run to the
  recording of its workstream when the run is `sent`
- [ ] T024 [US2] Run V8

## Phase 5: User Story 3 - A finished run holds nothing (P1)

**Goal**: the tab count does not grow with the number of runs.

**Independent Test**: V9.

- [ ] T025 [US3] Add V9 to `scripts/live-scheduled-work.mjs`, run it on the present code and
  commit the result
- [ ] T026 [US3] Close the tab of a new-chat run at `sent` in
  `src/main/scheduled/deliver.ts`. End the workstream of a run at each terminal status in
  `src/main/workstreams.ts`. Make the tab count of `src/main/bridge.ts` include only runs in
  `sending`
- [ ] T027 [US3] Extend the conversion command of `src/main/scheduled/tasks.ts` to end the
  stored workstream rows of runs that ended
- [ ] T028 [US3] Run V9

**Checkpoint**: stories 1 to 3 are the first usable release.

## Phase 6: User Story 4 - An occurrence that cannot start is not lost (P2)

**Goal**: each occurrence that did not start has a reason, and is tried again inside its
window when no server accepted its message.

**Independent Test**: V10, V11, V12, V13, V18, V19.

- [ ] T029 [US4] Add V10, V11, V12, V13, V18 and V19 to `scripts/live-scheduled-work.mjs`,
  run them on the present code and commit the result
- [ ] T030 [US4] In `src/main/scheduled/deliver.ts`, set `waiting` with the reasons that were
  seen live and their facts: `records_not_writable`, `browser_not_reachable`,
  `verification_page`, `prompt_box_not_ready`, `foreign_draft`, `usage_limit` (from the
  `limits` read, before a tab is opened), `tab_limit`, `task_changed`, and `unknown_state`
  for each other result
- [ ] T031 [US4] In `src/main/scheduled/runs.ts`, start a new try on each timer signal for a
  run that is `waiting`, only when no send request was accepted; set `not_sent` when the
  window ends
- [ ] T032 [US4] In `src/main/scheduled/runs.ts`, compare the calendar with the records at
  start: start an occurrence that is inside its window, and write `missed` for each
  occurrence whose window ended
- [ ] T033 [US4] Run V10, V11, V12, V13, V18, V19

## Phase 7: User Story 5 - The owner selects the model and the effort (P2)

**Goal**: no message leaves with a model or effort that the task did not name.

**Independent Test**: V14, V15, and V1 in less than two minutes.

- [ ] T034 [US5] Add V14 and V15 to `scripts/live-scheduled-work.mjs`, run them on the
  present code and commit the result
- [ ] T035 [US5] Run spike S2. In `extension/fiber.js`, stop a send request whose `model` or
  `thinking_effort` differs from the task and report `stopped_by_check`; in
  `src/main/scheduled/runs.ts`, set `waiting` with `wrong_setting_in_request`
- [ ] T036 [US5] In `src/main/mcp/tools-core.ts` and `src/main/scheduled/tasks.ts`, check
  `model` and `effort` against the `models` read when a task is set, and answer with the
  valid list; set `setting_not_offered` when ChatGPT's picker does not offer the setting
- [ ] T037 [US5] Run V14, V15 and V1

## Phase 8: User Story 6 - A same-chat schedule wakes one long conversation (P2)

**Goal**: same-chat messages use the same run machine and the same evidence.

**Independent Test**: V16, V17, V21.

- [ ] T038 [US6] Add V16, V17 and V21 to `scripts/live-scheduled-work.mjs`, run V16 on the
  present code and commit the result
- [ ] T039 [US6] Create `src/main/scheduled/same-chat.ts`: same-chat tasks from the `cron`
  tool; the idle check with `stream_status` and `batch`; `waiting` with `chat_generating`
  and the two facts; `skipped` when the turn of the last occurrence has not ended
- [ ] T040 [US6] In `src/main/scheduled/deliver.ts` and `extension/fiber.js`, send into the
  conversation of the task and compare the conversation identifier of the request with it
- [ ] T041 [US6] In `src/main/scheduled/same-chat.ts`, start the hand-over on the "too long"
  code: a new-chat run with `continuationPrompt`; move the task when that run is `sent`; set
  `hand_over_in_progress` for occurrences in that time
- [ ] T042 [US6] Delete the in-app schedule timer in `src/main/bridge.ts`, the cron fields
  and the hand-over that waits for a claim line in `src/main/workstreams.ts`,
  `src/main/workstream-cron.ts`, the routes `cron-recover`, `cron-release` and
  `cron-prune-duplicate`, and the delivery parts of `scripts/test-workstream-cron.ts`.
  Convert the stored same-chat job to a task
- [ ] T043 [US6] Run V16, V17 and V21

## Phase 9: User Story 7 - A report in plain language (P3)

**Goal**: one report that a person reads without the code.

**Independent Test**: V20.

- [ ] T044 [US7] In `src/main/scheduled/report.ts`, write the report text of
  [contracts/interfaces.md](./contracts/interfaces.md) §3 with the sentence for each
  reason; add the `tasks`, `runs` and `task-run` recipes to `justfile`; make
  `recurring_tasks list`, `recurring_tasks runs` and `cron list` in
  `src/main/mcp/tools-core.ts` answer with the same content
- [ ] T045 [US7] Run V20

## Phase 10: Documents and the audit of real use

- [ ] T046 Replace the scheduled-work text of `AGENTS.md` (§6 table rows, §11 "Workstream
  leases and recovery" paragraphs on cron mode and recurring tasks) and of `README.md` with
  the new design: what it owns, its files, its flow, what must hold, how it fails
- [ ] T047 Add the facts L1 to L10 to `docs/chatgpt-backend-api.md` and to the `OBSERVED`
  table of `scripts/chatgpt-openapi.py`
- [ ] T048 Run V22 on the owner's real tasks: `just schedule-audit 24` and
  `just schedule-audit 24 --states`. Add a row to `docs/scheduled-work-states.md` for each
  state that has none

## Dependencies & Execution Order

| Phase | Uses |
| --- | --- |
| 2 Foundation | Phase 1 |
| 3 Story 1 | T005, T006, T007, T008, T009, T010, T011 |
| 4 Story 2 | Story 1 (`sent` and the conversation), T005 |
| 5 Story 3 | Story 1 (`sent`), Story 2 (`finished`) |
| 6 Story 4 | Story 1 (the try and its evidence) |
| 7 Story 5 | T008, T010 |
| 8 Story 6 | Stories 1, 2 and 4 (the run machine, the turn end, `waiting`) |
| 9 Story 7 | The run record of stories 1 to 6 |
| 10 | All stories |

Stories 4 and 5 do not use each other. Story 6 is the last function, because it replaces a
second mechanism with the first.

## Implementation Strategy

1. Phase 2 gives the instruments that show the defect on the present system: the audit and
   the failing checks V4 and V5.
2. Stories 1, 2 and 3 are the first release. After them the owner's four new-chat tasks have
   true records, facts for each run, and no tab growth.
3. Stories 4 and 5 remove the silent loss and the fixed setting.
4. Story 6 moves the same-chat schedule to the same machine and deletes the old one.
5. Story 7 and phase 10 give the report and the documents.

Each story is complete when its checks pass on the deployed host and `just schedule-audit 1`
finds zero differences.
