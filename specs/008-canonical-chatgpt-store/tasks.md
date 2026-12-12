# Canonical ChatGPT store

Use the [plan](plan.md) and [contracts](data-model.md). Each unit lands through the native workflow after its named focused case and operational evidence. Apply the constitution's type, privacy and live checks at their assigned boundaries. Keep private receipts in the run.

### Unit 1: T001, T002

Paths: src/main/browser-chat/replica.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, justfile

- [x] T001 [US2] Implement FR-006 and the temporary exclusion in FR-010. Exercise the real command with `just test-script scripts/test-chat-import-library.ts`. Independently check unlisted files, project and local placement, newer and older bodies, missing bodies, temporary input, mismatched IDs, malformed input, reconciliation totals and repeat import.
- [x] T002 [US2] With the old writer stopped, compare the local materialization with Dropbox. Run the import against the account replica. Independently verify every persistent ID and timestamp, skipped temporary files, manifest digest and reconciliation log. Preserve the original library. Resolve all failures before retirement.

### Unit 2: T003, T004

Paths: src/main/browser-chat/sync.ts, src/main/browser-chat/service.ts, src/main/browser-chat/replica.ts, scripts/chat-sync.ts, scripts/test-chat-sync.ts, justfile, systemd/chat-on-steroids-sync.service, systemd/chat-on-steroids-sync.timer

- [ ] T003 [US1] Implement FR-002–005 on the existing service. Use `just test-script scripts/test-chat-sync.ts` to check local run correlation during a list check, output fields, exit status and offline socket behavior. Preserve interactive behavior and the 003 synchronization model.
- [ ] T004 [US1] Install the persistent hourly user timer and service through the owning deployment. Verify FR-014, the next timer run and the closed-interface scenario in US1 with a complete initial queue. Compare the actual log, stored new body, archived flag and output with the website changes. Audit live run records for list and project requests, scheduled origin, failed upstream reads, expired session, body cap, remaining count and subsequent recovery under FR-002.

### Unit 3: T005, T006

Paths: src/main/browser-chat/replica.ts, src/main/browser-chat/service.ts, src/main/browser-chat/server.ts, src/main/config.ts, src/shared/types.ts, scripts/chat-import-library.ts, scripts/test-chat-import-library.ts, scripts/spike-library.ts, scripts/browser-chat-spike-page.ts, scripts/live-browser-chat-temporary.ts, scripts/test-browser-chat-*.ts, justfile, specs/003-browser-chat/*.md, specs/003-browser-chat/architecture.dot, README.md

- [ ] T005 [US3] After T002 and T004 require agent-conversations #4 receipts for FR-008–011. Verify the US3 independent reader and the published passage, surrounding CLI turns, rename, archive change, repeat, identity and temporary exclusion. Check one real scheduled arrival, recovery after the cap and the preserved manifests.
- [ ] T006 [US4] After T005 retire the importer, library setting and startup reads. Convert the spike and access fixtures to replica subsets. Update 003 and operator instructions per FR-007 and FR-013. Run `just test-script scripts/test-browser-chat-replica.ts` on the resulting store. Verify startup without library access, active website callers and each research inventory disposition under US4 and FR-012. Retain the four CLI producers and historical evidence.
