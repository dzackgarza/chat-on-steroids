# Canonical ChatGPT store
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `008-canonical-chatgpt-store`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Search a single up-to-date conversation archive with the interface closed
Deliverable: The service maintains the account replica while the interface is closed. The independent reader finds the new passage and adjacent turns after a rename, archive change or restart.
Inspect: Reconcile the old library twice. Start from an empty queue, change a real conversation and observe the hourly run. Compare the stored body, flags and search result with the website. Check temporary exclusion, failure recovery and a startup without the library.
Acceptance: just test

### Unit U01: T001, T002
Paths: src/main/browser-chat/replica.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, justfile
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#23:T015"]
    requirements = ["FR-006", "FR-010"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "daf6bb82f5ae96340af0b1ce10e33b7345c59b13", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/daf6bb82f5ae96340af0b1ce10e33b7345c59b13"}]}
    goals = []
    description = "[US2] Implement FR-006 and the temporary exclusion in FR-010."
    acceptance = "Exercise the real command with `just test-script scripts/test-chat-import-library.ts`. Independently check unlisted files, project and local placement, newer and older bodies, missing bodies, temporary input, mismatched IDs, malformed input, reconciliation totals and repeat import."
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "daf6bb82f5ae96340af0b1ce10e33b7345c59b13", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/daf6bb82f5ae96340af0b1ce10e33b7345c59b13"}]}
    goals = []
    description = "[US2] With the old writer stopped, compare the local materialization with Dropbox."
    acceptance = "Run the import against the account replica. Independently verify every persistent ID and timestamp, skipped temporary files, manifest digest and reconciliation log. Preserve the original library. Resolve all failures before retirement."

### Unit U2a: T007
Paths: src/main/browser-chat/sync.ts, src/main/browser-chat/service.ts, src/main/browser-chat/replica.ts, service/src/**, service/tests/**, justfile, scripts/chat-sync.ts, scripts/test-chat-sync.ts
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 2
    prerequisites = ["T001", "T002", "dzackgarza/chat-on-steroids#11:T013"]
    requirements = ["FR-002"]
    evidence = {"pending": "008-canonical-chatgpt-store T007 acceptance"}
    goals = []
    description = "[US1] from T003,T004. After T001 and T002, bring the account to the US1 starting condition through the existing full synchronization. Use `just chat-sync`, the program that dzackgarza/chat-on-steroids#11:T013 delivers, on the authenticated socket with scheduled origin and the session file. Preserve 003 and interactive reads. Private commit recipe `just _accept-sync-queue` in justfile must check actual account run records against the replica and GET /api/account. Pass only if the final successful ID covers contiguous page ranges through the end of both sidebar lists and all project cursors and lists, reconciliation precedes eligible body reads, and the terminal count, pending rows and upstream.sync agree on zero unread. Use the real page lengths. A partial list, failed run or old complete_list_at cannot establish completion."
    acceptance = "Check at most 100 bodies per run, five seconds between reads and retention of pending work across bounded runs. Use existing activity for long periods. This establishes the FR-002 listing and queue prerequisite of T004. The command, service and replica work together without a timer, so this commit can pass its own checks before deployment."

### Unit U2b: T008
Paths: systemd/chat-on-steroids-sync.service, systemd/chat-on-steroids-sync.timer, service/src/**, service/tests/**, src/main/browser-chat/service.ts, src/main/browser-chat/sync.ts, src/main/browser-chat/replica.ts, justfile, scripts/test-chat-sync.ts, scripts/chat-sync.ts
Budget: 4h
Agent: standard
- [ ] T008 id = "T008"
    order = 3
    prerequisites = ["T007"]
    requirements = ["FR-003", "FR-004", "FR-005"]
    evidence = {"pending": "008-canonical-chatgpt-store T008 acceptance"}
    goals = []
    description = "[US1] from T003,T004. After T007, deploy the hourly units and prove the closed-interface change on the same account. Private commit recipe `just _accept-scheduled-sync` in justfile must check the focused result and the live evidence below together."
    acceptance = "Require the real process, socket and SQLite case to overlap a list check, observe a separate full run and match only its terminal ID even with early event delivery. Check FR-003 including stream loss after acceptance, and preserve offline and sign-in checks. Require service activity, restart policy, socket response, persistent hourly schedule and next firing from the installed units. Recheck the empty queue immediately before the US1 changes. Match the new and archived website IDs to the stored body and flag, exactly one body read for the new chat, complete lists, scheduled request records and the command line for that run. Require all original audit outcomes, including live failure and later recovery evidence. Check FR-004 and FR-005 on the delivered service. Fail on missing evidence or evidence invalidated by a change. T007 supplies the executable and synchronized replica. These units and checks need no collector or library retirement. This establishes deployment and all remaining T003 and T004 clauses. The following original acceptance applies in full at this commit. T003 [US1] Implement FR-002–005 on the existing service. Use `just test-chat-recovery` to check local run correlation during a list check, output fields, exit status and offline socket behavior. Preserve interactive behavior and the 003 synchronization model. T004 [US1] Install the persistent hourly user timer and service through the owning deployment. Verify FR-014, the next timer run and the closed-interface scenario in US1 with a complete initial queue. Compare the actual log, stored new body, archived flag and output with the website changes. Audit live run records for list and project requests, scheduled origin, failed upstream reads, expired session, body cap, remaining count and subsequent recovery under FR-002."

### Unit U03: T005
Paths: src/main/browser-chat/replica.ts, src/main/browser-chat/service.ts, src/main/browser-chat/server.ts, src/main/config.ts, src/shared/types.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, scripts/spike-library.ts, scripts/browser-chat-spike-page.ts, scripts/live-browser-chat-temporary.ts, scripts/test-browser-chat-*.ts, justfile, specs/003-browser-chat/*.md, specs/003-browser-chat/architecture.dot, README.md
Budget: 4h
Agent: standard
- [ ] T005 id = "T005"
    order = 4
    prerequisites = ["T002", "T008", "dzackgarza/agent-conversations#8:T018"]
    requirements = ["FR-008", "FR-009", "FR-010", "FR-011"]
    evidence = {"pending": "008-canonical-chatgpt-store T005 acceptance"}
    goals = []
    description = "[US3] After T002 and T008 require agent-conversations #4 receipts for FR-008–011."
    acceptance = "Verify the US3 independent reader and the published passage, surrounding CLI turns, rename, archive change, repeat, identity and temporary exclusion. Check one real scheduled arrival, recovery after the cap and the preserved manifests."

### Unit U04: T006
Paths: src/main/browser-chat/replica.ts, src/main/browser-chat/service.ts, src/main/browser-chat/server.ts, src/main/config.ts, src/shared/types.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, scripts/spike-library.ts, scripts/browser-chat-spike-page.ts, scripts/live-browser-chat-temporary.ts, scripts/test-browser-chat-*.ts, justfile, specs/003-browser-chat/*.md, specs/003-browser-chat/architecture.dot, README.md
Budget: 3h
Agent: standard
- [ ] T006 id = "T006"
    order = 5
    prerequisites = ["T005"]
    requirements = ["FR-007", "FR-013", "FR-012"]
    evidence = {"pending": "008-canonical-chatgpt-store T006 acceptance"}
    goals = []
    description = "[US4] After T005 retire the importer, library setting and startup reads. Convert the spike and access fixtures to replica subsets. Update 003 and operator instructions per FR-007 and FR-013."
    acceptance = "Run `just test-script scripts/test-browser-chat-replica.ts` on the resulting store. If #8 T003 deletes that test before this task lands, planning names its check of the Rust service. Verify startup without library access, active website callers and each research inventory disposition under US4 and FR-012. Retain the four CLI producers and historical evidence."

<!-- itree-task-document:v1:end -->
