<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Canonical ChatGPT store

- **Feature:** `008-canonical-chatgpt-store`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Canonical ChatGPT store
- **Deliverable:** Canonical ChatGPT store
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 4h

### U01 (T001, T002) — 1h [standard]
Paths: src/main/browser-chat/replica.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, justfile
- [x] T001 [US2] Implement FR-006 and the temporary exclusion in FR-010. *(after: dzackgarza/chat-on-steroids#23:T015)*
  - Acceptance: Exercise the real command with `just test-script scripts/test-chat-import-library.ts`. Independently check unlisted files, project and local placement, newer and older bodies, missing bodies, temporary input, mismatched IDs, malformed input, reconciliation totals and repeat import.
- [x] T002 [US2] With the old writer stopped, compare the local materialization with Dropbox. *(after: T001)*
  - Acceptance: Run the import against the account replica. Independently verify every persistent ID and timestamp, skipped temporary files, manifest digest and reconciliation log. Preserve the original library. Resolve all failures before retirement.

### U2a (T007) — 1h [standard]
Paths: src/main/browser-chat/sync.ts, src/main/browser-chat/service.ts, src/main/browser-chat/replica.ts, scripts/chat-sync.ts, scripts/test-chat-sync.ts, justfile
- [ ] T007 [US1] from T003,T004. After T001 and T002, bring the account to the US1 starting condition through the existing full synchronization. Use scripts/chat-sync.ts and `just chat-sync` on the authenticated socket with scheduled origin and the session file. Preserve 003 and interactive reads. Private commit recipe `just _accept-sync-queue` in justfile must check actual account run records against the replica and GET /api/account. Pass only if the final successful ID covers contiguous page ranges through the end of both sidebar lists and all project cursors and lists, reconciliation precedes eligible body reads, and the terminal count, pending rows and upstream.sync agree on zero unread. Use the real page lengths. A partial list, failed run or old complete_list_at cannot establish completion. *(after: T001, T002, dzackgarza/chat-on-steroids#11:T013)*
  - Acceptance: Check at most 100 bodies per run, five seconds between reads and retention of pending work across bounded runs. Use existing activity for long periods. This establishes the FR-002 listing and queue prerequisite of T004. The command, service and replica work together without a timer, so this commit can pass its own checks before deployment.

### U2b (T008) — 1h [standard]
Paths: systemd/chat-on-steroids-sync.service, systemd/chat-on-steroids-sync.timer, scripts/test-chat-sync.ts, scripts/chat-sync.ts, src/main/browser-chat/service.ts, src/main/browser-chat/sync.ts, src/main/browser-chat/replica.ts, justfile
- [ ] T008 [US1] from T003,T004. After T007, deploy the hourly units and prove the closed-interface change on the same account. Private commit recipe `just _accept-scheduled-sync` in justfile must check the focused result and the live evidence below together. *(after: T007)*
  - Acceptance: Require the real process, socket and SQLite case to overlap a list check, observe a separate full run and match only its terminal ID even with early event delivery. Check FR-003 including stream loss after acceptance, and preserve offline and sign-in checks. Require service activity, restart policy, socket response, persistent hourly schedule and next firing from the installed units. Recheck the empty queue immediately before the US1 changes. Match the new and archived website IDs to the stored body and flag, exactly one body read for the new chat, complete lists, scheduled request records and the command line for that run. Require all original audit outcomes, including live failure and later recovery evidence. Check FR-004 and FR-005 on the delivered service. Fail on missing evidence or evidence invalidated by a change. T007 supplies the executable and synchronized replica. These units and checks need no collector or library retirement. This establishes deployment and all remaining T003 and T004 clauses. The following original acceptance applies in full at this commit.

### U03 (T005, T006) — 1h [standard]
Paths: src/main/browser-chat/replica.ts, src/main/browser-chat/service.ts, src/main/browser-chat/server.ts, src/main/config.ts, src/shared/types.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, scripts/spike-library.ts, scripts/browser-chat-spike-page.ts, scripts/live-browser-chat-temporary.ts, scripts/test-browser-chat-*.ts, justfile, specs/003-browser-chat/*.md, specs/003-browser-chat/architecture.dot, README.md
- [ ] T005 [US3] After T002 and T008 require agent-conversations #4 receipts for FR-008–011. *(after: T002, T008)*
  - Acceptance: Verify the US3 independent reader and the published passage, surrounding CLI turns, rename, archive change, repeat, identity and temporary exclusion. Check one real scheduled arrival, recovery after the cap and the preserved manifests.
- [ ] T006 [US4] After T005 retire the importer, library setting and startup reads. Convert the spike and access fixtures to replica subsets. Update 003 and operator instructions per FR-007 and FR-013. *(after: T005)*
  - Acceptance: Run `just test-script scripts/test-browser-chat-replica.ts` on the resulting store. Verify startup without library access, active website callers and each research inventory disposition under US4 and FR-012. Retain the four CLI producers and historical evidence.
