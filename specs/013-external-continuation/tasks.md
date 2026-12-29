<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# External continuation delivery · External continuation #28 (dzackgarza/chat-on-steroids#28)

- **Feature:** `013-external-continuation`
- **Workflow:** `owner-sdd`

## Milestone v1.0: External continuation delivery · External continuation #28
- **Deliverable:** External continuation delivery · External continuation #28
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 3h

### U01 (T001) — 1h [standard]
Paths: continuation/**, Cargo.toml, Cargo.lock
- [x] T001 [US1] Deliver the independent library and cos-check in continuation/src with the package manifest and lock.
  - Acceptance: Verify FR-01–02 and SC-01 through the real command in continuation/tests/check.rs using `just test-deferral`. Check each rule, the three sanitized incidents, exclusions, exact Unicode spans, invalid input and an undecided miss. Compare the independently frozen replies and report false positives and misses per rule separately. No upstream requests.

### U02 (T002) — 1h [standard]
Paths: continuation/**, Cargo.lock, service/tests/continuation.rs
- [x] T002 [US2] Use T001 in the external cos-continue command with the authorized MCP client. Preserve T001 and deliver FR-03–05, SC-02–03 and all of #28. *(after: T001, dzackgarza/chat-on-steroids#8:T001, dzackgarza/chat-on-steroids#11:T004)*
  - Acceptance: Test service/tests/continuation.rs via `just test-continuation` against the prepared driver and isolated service. Verify live identity, private result and reason, final text, status-only and unconfigured callers, repeated deferral, cancellation, actual pause, owner stop, release, permission denial, lost reply, conflicts and no replay via `just live-continuation`. Use the four sends and zero-send observations in the specification within the fifteen-minute tier. Measure actual request counts and elapsed time. Keep the original role and assignment. Verify the same reviewer returns its verdict.

### U03 (T003) — 1h [standard]
Paths: justfile
- [x] T003 Restore the staged and public-history privacy checks at the active commit and push boundaries alongside shared QC. *(after: T002)*
  - Acceptance: Verify both checks on the contribution through the native workflow. See Feature 000 US2 (missing, CRITICAL).
