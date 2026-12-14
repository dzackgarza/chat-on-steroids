# Tasks: Statistics on hover

Inputs: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md). Each task
records its evidence under it when it is done ("Done (date): …"), as feature 003 does.

The native workflow runs `just test-commit` and `just test-push`. Commit references identify the recorded checkmarks. Retain the separate live acceptance and any later corrections.

## Phase 1 — Counts in the service (foundation of US1 and US2)

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: package.json, bun.lock

- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"pending": "006-hover-statistics T001 acceptance"}
    goals = []
    description = "Add `gpt-tokenizer` 4.1.2 to `package.json` and `bun.lock`."
    acceptance = "Done when: `bun pm ls gpt-tokenizer` shows 4.1.2, and the resident size of the `o200k_base` table in a Node process (the difference of `process.memoryUsage().rss` before and after the first `countTokens`) is recorded under this task (plan, Constitution Check VI)."

### Unit 2: T002, T003, T004
Paths: src/main/browser-chat/stats.ts, src/main/browser-chat/replica.ts, scripts/test-browser-chat-replica.ts, service/src/chat/**, service/tests/**

- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-002", "FR-003", "FR-004"]
    evidence = {"pending": "006-hover-statistics T002 acceptance"}
    goals = []
    description = "[FR-002, FR-003, FR-004] Write `src/main/browser-chat/stats.ts` (plan, Design 1)."
    acceptance = "Done when: `bun run typecheck` passes, and T003 and the cases of T004 pass."

- [ ] T003 id = "T003"
    order = 2
    prerequisites = ["T002"]
    requirements = ["FR-003", "SC-004"]
    evidence = {"pending": "006-hover-statistics T003 acceptance"}
    goals = []
    description = "[FR-003, SC-004] Compare the token count of `stats.ts` with `tiktoken` on the fixed text of SC-004. The oracle is `uvx --from tiktoken python -c` with `get_encoding(\"o200k_base\").encode(text, disallowed_special=())`."
    acceptance = "Done when: the two counts are equal, and the command and both counts are recorded under this task."

- [ ] T004 id = "T004"
    order = 3
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#23:T037", "dzackgarza/chat-on-steroids#23:T039"]
    requirements = ["FR-005"]
    evidence = {"pending": "006-hover-statistics T004 acceptance"}
    goals = []
    description = "[FR-005] Replica schema (plan, Design 2)."
    acceptance = "Done when: cases of `scripts/test-browser-chat-replica.ts` show that (1) a copy of a replica of the earlier version, made from the export library, opens with counts for each chat with a body and none for each chat without one; (2) a new body stored for a chat changes its counts; (3) the clear of one chat (`POST /api/cache`) clears its counts."

## Phase 2 — US1: the card of a chat (P1)

### Unit 5: T005, T006
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**

- [ ] T005 id = "T005"
    order = 4
    prerequisites = ["T004"]
    requirements = ["FR-005"]
    evidence = {"pending": "006-hover-statistics T005 acceptance"}
    goals = []
    description = "[FR-005] The chat summaries of the routes of plan, Design 3 carry `createdAt`, `turns`, `tokens`, `lastMessage`; `contracts/http.md` and `data-model.md` of feature 003 state them."
    acceptance = "Done when: the check of T006 reads them from the routes."

- [ ] T006 id = "T006"
    order = 5
    prerequisites = ["T005", "dzackgarza/chat-on-steroids#23:T031", "dzackgarza/chat-on-steroids#23:T042"]
    requirements = ["FR-001", "FR-007", "FR-009", "SC-001", "SC-002"]
    evidence = {"pending": "006-hover-statistics T006 acceptance"}
    goals = []
    description = "[US1, FR-001, FR-007, FR-009, SC-001, SC-002] The card of a chat in the fork (plan, Design 4) and its check `scripts/test-browser-chat-spike-stats.ts` on the spike harness of feature 003. Fixtures: a chat with branches, a chat with tool calls, the `partial` chat of the spike cases of 003 T016, and a chat made not held by a clear of one chat. The check hovers the row of each chat in the sidebar, the Organize view, the Activity view and the Search dialog, and records the request events of the browser from the first hover to the last close. The oracle is that of SC-001."
    acceptance = "Done when: each card shows the values and the foot of FR-007 for its body; the values equal the oracle; the browser made no request; after the clear of a held chat and the reload of the list, its card shows the not-held display; at a window width below `md` no card shows; a screenshot of one card is in the output of the check."

## Phase 3 — US2: the card of a project (P2)

### Unit 7: T007, T008, T009
Paths: src/main/browser-chat/**, service/src/chat/**, service/tests/**, interface/open-webui/**, scripts/test-browser-chat-spike*.ts, specs/003-browser-chat/**

- [ ] T007 id = "T007"
    order = 6
    prerequisites = ["T004"]
    requirements = ["FR-006", "FR-005"]
    evidence = {"pending": "006-hover-statistics T007 acceptance"}
    goals = []
    description = "[FR-006, FR-005] The `stats` of plan, Design 2 and 3 in `GET /api/projects`, stated in `contracts/http.md` of feature 003."
    acceptance = "Done when: the check of T009 reads them from the route."

- [ ] T008 id = "T008"
    order = 7
    prerequisites = ["T006", "T007", "dzackgarza/chat-on-steroids#23:T031", "dzackgarza/chat-on-steroids#23:T042"]
    requirements = ["FR-001", "FR-008"]
    evidence = {"pending": "006-hover-statistics T008 acceptance"}
    goals = []
    description = "[US2, FR-001, FR-008] The card of a project in the fork (plan, Design 4) on the project rows of the sidebar, the entries of the project tree of the Organize view and the project result rows of the Search dialog."
    acceptance = "Done when: the check of T009 passes."

- [ ] T009 id = "T009"
    order = 8
    prerequisites = ["T006", "T007", "T008"]
    requirements = ["SC-003", "SC-001", "FR-008"]
    evidence = {"pending": "006-hover-statistics T009 acceptance"}
    goals = []
    description = "[US2, SC-003] Extend `scripts/test-browser-chat-spike-stats.ts`: make a local project with a sub-project, put read chats in both, the `partial` chat and one not-held chat in the sub-project, and make one empty project; hover their rows in each view of T008. The oracle sums the SC-001 oracle values over the chats of the project and its sub-project."
    acceptance = "Done when: the card values equal the oracle, the prefix \"at least\" and the row Read show as FR-008 requires, the empty project shows \"No chats\", and the browser made no request during the hovers."

<!-- itree-task-document:v1:end -->
