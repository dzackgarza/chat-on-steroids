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

- [X] T001 `src/main/scheduled/states.ts` has the closed lists: run statuses, wait reasons,
  turn results, evidence sources, targets, power positions, and the permitted transitions
- [X] T002 `docs/scheduled-work-states.md` lists each external state with the date of its
  live observation
- [X] T003 `CONTRIBUTING.md` has the first lessons (EVID001 to EVID003, STATE001, STATE002,
  TEST001, LOAD001, LEAK001), each with a bad example and its replacement

## Phase 2: Foundation (each story uses these)

- [X] T004 The app reads the page's network exchange through the Chrome DevTools Protocol in
  `src/main/scheduled/cdp.ts` and `src/main/scheduled/deliver.ts`. No separate recorder script
  exists.
- [X] T005 The reader in `src/main/scheduled/reader.ts`: one page of the ChatGPT origin, one
  queue for full conversation reads, and the one record of when ChatGPT permits the next
  full read. The extension has no part in it.
- [X] T006 The truth audit: `audit` in `src/main/scheduled/report.ts`, the route
  `GET /recurring-tasks/audit`, and `just schedule-audit [hours]` in
  `scripts/scheduled-work.mjs`
- [X] T007 `scripts/live-scheduled-work.mjs` has the live checks. A check that fails also
  archives its conversations and deletes its tasks.
- [X] T008 The send observer is the `Fetch.requestPaused` gate on
  `POST /backend-api/f/conversation` in `src/main/scheduled/deliver.ts`. It reads the message
  id, the model, the effort, the conversation and the digest of the text before the request
  leaves, and it stops a request that does not match the run.
- [X] T009 Spike S5 is not necessary: the app opens and closes the page of a run, and the
  extension does not reload it
- [X] T010 `src/main/scheduled/tasks.ts`: the task of [data-model.md](./data-model.md)
- [X] T011 `src/main/scheduled/runs.ts`: the run record, the evidence file of each run, and
  the check of each transition

## Phase 3: User Story 1 - A new-chat task starts on time and its record is true (P1)

- [X] T012 [US1] The checks `long` and `facts` showed the defect of the old code: its
  acceptance compared page text, and it failed above 10,240 characters and with Markdown
- [X] T013 [US1] `src/main/scheduled/deliver.ts`: the checks before a send, one page for one
  try, and the outcome as a tagged value
- [X] T014 [US1] `extension/chatgpt-dom.js` has `setPower` and `sendControl`. The app calls
  them in the isolated world of the extension. `extension/content.js` is not changed.
- [X] T015 [US1] `sent` comes from the answer to the send request and is confirmed by the
  message-existence call
- [X] T016 [US1] `unresolved` is decided from ChatGPT's records: the conversations since the
  try, the message-existence call, and the digest of the first user message
- [X] T017 [US1] `POST /recurring-tasks/tick` and `POST /recurring-tasks/run` in
  `src/main/scheduled/routes.ts`
- [X] T018 [US1] The old recurring path is deleted from `src/main/bridge.ts`,
  `src/main/workstreams.ts` and `src/main/recurring-tasks.ts`, with its simulated tests
- [X] T019 [US1] `one-run`, `long`, `two-signals`, `tab-lost` and the audit pass on the
  deployed host

## Phase 4: User Story 2 - The owner sees what each run did (P1)

- [X] T020 [US2] The check `facts`
- [X] T021 [US2] `working` comes from a connector call that claims the workstream of the run
- [X] T022 [US2] The tracker in `src/main/scheduled/engine.ts` reads the stream status and
  one full conversation read for the end of the turn. Each read that gives no answer writes
  one line to the run evidence.
- [X] T023 [US2] The run record names the recording of the run's workstream
- [X] T024 [US2] `facts` passes

## Phase 5: User Story 3 - A finished run holds nothing (P1)

- [X] T025 [US3] The check `tabs`
- [X] T026 [US3] The page of a run closes when the try ends. The workstream of a new-chat
  run ends when the run ends, or when the last schedule that sends to its chat is gone
  (`workstreamHeld` in the run record).
- [X] T027 [US3] `scripts/convert-scheduled-tasks.mjs` removes the rows of old runs that ended
- [X] T028 [US3] `tabs` passes: five runs, no more pages after them

## Phase 6: User Story 4 - An occurrence that cannot start is not lost (P2)

- [X] T029 [US4] The checks `browser-down` and `restart <status>` are in
  `scripts/live-scheduled-work.mjs`
- [ ] T029b [US4] Add the checks V11 (the window ends: `not_sent`), V12 (the app is down:
  a late start and `missed`), V18 (the task is disabled while a run waits) and V19 (the
  records cannot be written) to `scripts/live-scheduled-work.mjs`. The code for these states
  exists; no live check has run it.
- [X] T030 [US4] `waiting` with the reasons of [data-model.md](./data-model.md)
- [X] T031 [US4] A new try starts on each timer signal for a run that waits, until the window
  ends
- [X] T032 [US4] The calendar is compared with the records at each timer signal; an
  occurrence whose window ended with no run is `missed`
- [ ] T033 [US4] Run V11, V12, V18 and V19. `browser-down`, `restart sending` and
  `restart sent` pass.

## Phase 7: User Story 5 - The owner selects the model and the effort (P2)

- [X] T034 [US5] The checks `power <position>` and `wrong-setting`
- [X] T035 [US5] The send gate stops a request whose model or effort the task does not permit
- [ ] T036 [US5] Change the schema of the two connector tools in `src/main/mcp/tools-core.ts`
  in one step with a refresh of the ChatGPT connector
  (`steward-dashboard/tools/refresh-core-app.mjs`), at a time when no fleet chat works: add
  `power`, `model` and `continuation`, add the action `runs`, and remove `timezone`,
  `workstream_prefix` and `auto_advance`. Until then a task that a tool makes has the power
  Extra High, and the handlers refuse the three old arguments with an instruction. A change
  of the tool list while chats work removed their tools for 35 minutes on an earlier day.
- [X] T037 [US5] `power Medium`, `power High` and `wrong-setting` pass. The owner's tasks run
  on Extra High.

## Phase 8: User Story 6 - A same-chat schedule wakes one long conversation (P2)

- [X] T038 [US6] The checks `same-chat` and `cron-tool`
- [X] T039 [US6] Same-chat tasks: the `cron` tool in `src/main/mcp/tools-core.ts` makes and
  removes them for the chat that calls. A chat that a scheduled run started can call it too;
  the run record gives its conversation.
- [X] T040 [US6] A same-chat send opens the conversation, waits for the page's own read of
  it, and sends with the same gate
- [X] T041 [US6] The hand-over: on the too-long code the run is `rejected`, a hand-over run
  starts a new conversation, and the task moves to it
- [ ] T041b [US6] No live run has shown a hand-over. It needs a conversation that ChatGPT
  refuses as too long. When one occurs in real use, read its run records with
  `just runs <task>` and add the date to `docs/scheduled-work-states.md`.
- [X] T042 [US6] The cron mode is deleted: `src/main/workstream-cron.ts`, the cron fields
  and functions of `src/main/workstreams.ts`, the cron sweep, command field and three routes
  of `src/main/bridge.ts`, and the simulated tests. `scripts/convert-scheduled-tasks.mjs`
  makes a same-chat task from each cron job.
- [X] T043 [US6] `same-chat` passes (three sends into one conversation, two waits for the
  read limit) and `cron-tool` passes
- [ ] T043b [US6] Run V17 (the chat generates when an occurrence is due) and V21 (ten
  minutes of one-minute tasks). No check for them is in the script.

## Phase 9: User Story 7 - A report in plain language (P3)

- [X] T044 [US7] The report text in `src/main/scheduled/report.ts`, `just tasks` and
  `just runs`
- [ ] T045 [US7] Run V20 as a written check: each run of the report has a status, one
  sentence and the next action. The report is in use; no check asserts its text.

## Phase 10: Documents and the audit of real use

- [X] T046 `AGENTS.md` and `README.md` describe scheduled work as built
- [X] T047 `docs/chatgpt-backend-api.md` has the facts of 2026-11-25
- [ ] T047b Add the message-existence route to the `OBSERVED` table of
  `scripts/chatgpt-openapi.py` and regenerate `docs/chatgpt-backend-api.openapi.json`. On
  2026-11-25 the generator stopped with "no webpack runtime chunk map found in the entry
  chunks": the page's bundles have a different form now, and the generator must read that
  form first.
- [ ] T048 Run V22 on the owner's real tasks each day for some days:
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
