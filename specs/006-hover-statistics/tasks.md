# Tasks: Statistics on hover

Inputs: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md). Each task
records its evidence under it when it is done ("Done (date): …"), as feature 003 does.

The native workflow runs `just test-commit` and `just test-push`. Commit references identify the recorded checkmarks. Retain the separate live acceptance and any later corrections. The order against 003 T046 is in the [plan](plan.md) (Technical Context, Rust service).

## Phase 1 — Counts in the service (foundation of US1 and US2)

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: package.json, bun.lock

- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"pending": "006-hover-statistics T001 acceptance"}
    goals = []
    description = "Add `gpt-tokenizer` 4.1.2 to `package.json` and `bun.lock`."
    acceptance = "Done when: `bun pm ls gpt-tokenizer` shows 4.1.2, and the resident size of the `o200k_base` table in a Node process (the difference of `process.memoryUsage().rss` before and after the first `countTokens`) is recorded under this task (plan, Constitution Check VI)."

### Unit 2: T003, T002
Paths: src/main/browser-chat/stats.ts, scripts/test-browser-chat-stats.ts

- [ ] T003 id = "T003"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-002", "FR-003", "FR-004", "SC-004"]
    evidence = {"pending": "006-hover-statistics T003 acceptance"}
    goals = []
    description = "[FR-002, FR-003, FR-004, SC-004] Write `scripts/test-browser-chat-stats.ts` with two cases. Case `tokens equal tiktoken` compares the token count of `stats.ts` with `tiktoken` on the fixed text of SC-004. The oracle is `uvx --from tiktoken python -c` with `get_encoding(\"o200k_base\").encode(text, disallowed_special=())`. Case `counts of a branch` gives the turns, the tokens and the last message of a body with two branches, a hidden message, reasoning and tool steps, and of a body in which no message has a time."
    acceptance = "Done when: `just test-script scripts/test-browser-chat-stats.ts` with each case name fails because the counts do not exist, and the two commands and their failing results are recorded under this task before `stats.ts` is written."

- [ ] T002 id = "T002"
    order = 2
    prerequisites = ["T001", "T003"]
    requirements = ["FR-002", "FR-003", "FR-004", "SC-004"]
    evidence = {"pending": "006-hover-statistics T002 acceptance"}
    goals = []
    description = "[FR-002, FR-003, FR-004, SC-004] Write `src/main/browser-chat/stats.ts` (plan, Design 1)."
    acceptance = "Done when: `bun run typecheck` passes; the two unchanged cases of T003 pass; the token counts of `stats.ts` and `tiktoken` are equal, and the command and both counts are recorded under this task."

### Unit 4: T004
Paths: src/main/browser-chat/replica.ts, scripts/test-browser-chat-replica.ts

- [ ] T004 id = "T004"
    order = 3
    prerequisites = ["T002"]
    requirements = ["FR-005"]
    evidence = {"pending": "006-hover-statistics T004 acceptance"}
    goals = []
    description = "[FR-005] The table `chat_stats` of the replica (plan, Design 2). Write the cases first; record their failing runs with `just test-script` under this task before `replica.ts` changes."
    acceptance = "Done when: cases of `scripts/test-browser-chat-replica.ts` show that (1) a copy of a replica without the table, made from the export library, opens with counts for each chat with a body and none for each chat without one, and `user_version` stays 6; (2) a new body stored for a chat changes its counts; (3) the clear of one chat (`POST /api/cache`) clears its counts; (4) after a second connection stores a body, and after it clears a body, with the SQL of `service/src/chat/replica.rs`, the next list read gives the new counts, and none; (5) a held body whose count fails stops the open with a message that names the chat and the error."

## Phase 2 — US1: the card of a chat (P1)

### Unit 5: T005, T006
Paths: src/main/browser-chat/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**

- [ ] T005 id = "T005"
    order = 4
    prerequisites = ["T004"]
    requirements = ["FR-005"]
    evidence = {"pending": "006-hover-statistics T005 acceptance"}
    goals = []
    description = "[FR-005] The chat summaries of the routes of plan, Design 3 (`GET /api/status` for the Activity rows) carry `createdAt`, `turns`, `tokens`, `lastMessage`; `contracts/http.md` and `data-model.md` of feature 003 state them."
    acceptance = "Done when: the check of T006 reads them from the routes."

- [ ] T006 id = "T006"
    order = 5
    prerequisites = ["T005", "dzackgarza/chat-on-steroids#23:T042"]
    requirements = ["FR-001", "FR-002", "FR-003", "FR-004", "FR-007", "FR-009", "SC-001", "SC-002"]
    evidence = {"pending": "006-hover-statistics T006 acceptance"}
    goals = []
    description = "[US1, FR-001, FR-002, FR-003, FR-004, FR-007, FR-009, SC-001, SC-002] The card of a chat in the fork (plan, Design 4), on the Activity rows that the fork branch `cos-spike` has since `8c069d4a3` and on the other rows of FR-001, and its check `scripts/test-browser-chat-spike-stats.ts` on the spike harness of feature 003. Fixtures: a chat with branches, a chat with tool calls, the `partial` chat of the spike cases of 003 T016, a held chat in which no message has a time, a chat made not held by a clear of one chat, and a held archived chat; the chats with branches, with tool calls, `partial` and not held are in one local project. The check hovers the row of each chat in the sidebar, the Organize view, the Activity view and the Search dialog (a text query and the empty query), the title of each chat of that project on its page in the layouts List and Board, the rows of Recent chats on the new-chat screen, and the title of the archived chat in Archived chats of Settings, and records the request events of the browser from the start of each hover to the close of its card. The oracle is that of SC-001."
    acceptance = "Done when: each card shows the values and the foot of FR-007 for its body; the values equal the oracle; the page of the project shows the statistics card and no message preview; the browser made no request; after the clear of a held chat and the reload of the list, its card shows the not-held display, also in the Activity view when it opens again; the chat with no time shows Last message \"not known\"; at 500 px the card remains within the viewport, at the bottom when the right side does not fit, keyboard focus opens it on the sidebar and Activity rows, the Recent chats rows and the chat titles of the project page and of Archived chats, and Escape closes it; arrow selection in the Search dialog opens no card; with a card open in the Search dialog, the Activity view, the Organize view and Archived chats of Settings, the first Escape closes only the card and the second closes the view; with the existing hover-preview preference off no card shows; opening a second row's card leaves only that card; screenshots at 1440 and 500 px are inspected."

## Phase 3 — US2: the card of a project (P2)

### Unit 7: T007, T008, T009
Paths: src/main/browser-chat/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**

- [ ] T007 id = "T007"
    order = 6
    prerequisites = ["T004", "dzackgarza/chat-on-steroids#23:T039"]
    requirements = ["FR-006", "FR-005"]
    evidence = {"pending": "006-hover-statistics T007 acceptance"}
    goals = []
    description = "[FR-006, FR-005] The `stats` of plan, Design 2 and 3 in `GET /api/projects`, stated in `contracts/http.md` of feature 003."
    acceptance = "Done when: the check of T009 reads them from the route."

- [ ] T008 id = "T008"
    order = 7
    prerequisites = ["T006", "T007", "dzackgarza/chat-on-steroids#23:T042"]
    requirements = ["FR-001", "FR-008"]
    evidence = {"pending": "006-hover-statistics T008 acceptance"}
    goals = []
    description = "[US2, FR-001, FR-008] The card of a project in the fork (plan, Design 4) on the project rows of the sidebar, the entries of the project tree of the Organize view and the project result rows of the Search dialog."
    acceptance = "Done when: the check of T009 passes."

- [ ] T009 id = "T009"
    order = 8
    prerequisites = ["T006", "T007", "T008"]
    requirements = ["FR-006", "FR-008", "FR-009", "SC-001", "SC-002", "SC-003"]
    evidence = {"pending": "006-hover-statistics T009 acceptance"}
    goals = []
    description = "[US2, FR-006, FR-008, FR-009, SC-001, SC-002, SC-003] Extend `scripts/test-browser-chat-spike-stats.ts`: make a local project with a sub-project, put read chats in both, the `partial` chat and one not-held chat in the sub-project, put one read archived chat and one `confirmedRemoved` chat in the project, make one project whose only chat is not held, one project whose only read chat has no message with a time, and one empty project; hover their rows in each view of T008. The oracle sums the SC-001 oracle values over the chats of the project and its sub-project, with the archived chat and without the `confirmedRemoved` chat."
    acceptance = "Done when: the card values equal the oracle, the prefix \"at least\" and the row Read show as FR-008 requires, the project with no read chat shows Chats, Read 0, First chat and the line \"Turns, tokens and last message: not read yet\", the project whose read chat has no time shows Last message \"not known\", the empty project shows \"No chats\", the existing hover-preview preference suppresses every project card, opening another row's card leaves only that card, at 500 px the project card remains within the viewport, keyboard focus opens it on the sidebar rows and the project tree entries, the first Escape closes only the card, and the browser made no request during the hovers."

<!-- itree-task-document:v1:end -->
