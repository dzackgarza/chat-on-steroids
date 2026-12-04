# Tasks: Statistics on hover

Inputs: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md). Each task
records its evidence under it when it is done ("Done (date): …"), as feature 003 does.

## Phase 1 — Counts in the service (foundation of US1 and US2)

- [ ] T001 Add `gpt-tokenizer` 4.1.2 to `package.json` and `package-lock.json`. Done when:
  `npm run typecheck` passes with an import of `countTokens` from `gpt-tokenizer` in
  `src/main/browser-chat/stats.ts`.
- [ ] T002 [FR-002, FR-003, FR-004] Write `src/main/browser-chat/stats.ts`: from a raw
  body, the turns, the tokens and the time of the last message (plan, Design 1). Done
  when: T003 and the replica case of T004 pass.
- [ ] T003 [FR-003, SC-004] Compare the token count of `stats.ts` with OpenAI's
  `tiktoken`: one fixed text with Markdown, TeX, a code block, non-Latin script and the
  string `<|endoftext|>`; the oracle is
  `uvx --from tiktoken python -c` with `get_encoding("o200k_base").encode(text, disallowed_special=())`.
  Done when: the two counts are equal, and the command and both counts are recorded
  under this task.
- [ ] T004 [FR-005] Replica schema version 5 (plan, Design 2): the columns, the write in
  `storeBody`, null at the clear of a body, and the count of each held body when a file
  of version 4 opens. Done when: a case of `scripts/test-browser-chat-replica.ts` opens a
  copy of a version-4 replica made from the export library, and each chat with a body
  has counts and each chat without a body has none; a second case stores a new body of
  a chat and its counts change.

## Phase 2 — US1: the card of a chat (P1)

- [ ] T005 [FR-005] `GET /api/list` and `GET /api/project` rows carry `turns`, `tokens`,
  `lastMessage`; `contracts/http.md` of feature 003 states the fields. Done when: the
  spike check of T006 reads them from the routes.
- [ ] T006 [US1, FR-001, FR-007, SC-001, SC-002] The card of a chat in the fork (plan,
  Design 4) and its check `scripts/test-browser-chat-spike-stats.ts` on the spike
  harness of feature 003. The check hovers the rows of four chats of the replica: one
  with branches, one with a gap (`partial`), one with tool calls, one with no body
  (`absent`). For each chat with a body the oracle reads `GET /api/chat` (the data of
  the thread), walks from the current message to the root, counts the user messages
  and sums the token counts of the message texts, and reads the largest `create_time`
  on the path from the raw body. Done when: each card shows the values and the foot of
  spec FR-007 for its state; the values equal the oracle; the request log
  (`GET /api/log`) and the request list of the browser show no request between the
  start and the end of the hovers; a screenshot of one card is in the output of the
  check.

## Phase 3 — US2: the card of a project (P2)

- [ ] T007 [FR-006, FR-005] `replica.projects()` and `GET /api/projects` give `chats`,
  `read`, `turns`, `tokens`, `firstChat`, `lastMessage` and `complete` (plan, Design 2
  and 3). Done when: the check of T009 reads them from the route.
- [ ] T008 [US2, FR-001, FR-008] The card of a project in the fork
  (`layout/Sidebar/RecursiveFolder.svelte` and the new component of plan, Design 4).
  Done when: the check of T009 passes.
- [ ] T009 [US2, SC-003] Extend `scripts/test-browser-chat-spike-stats.ts`: hover one
  project row with read and unread chats and one project with no chat. The oracle sums
  the oracle values of T006 over the rows of `GET /api/project` for the project. Done
  when: the card values equal the oracle, the prefix "at least" shows where spec
  FR-008 requires it, the empty project shows "No chats", and no request is made
  during the hovers.
