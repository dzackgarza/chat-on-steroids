# External continuation delivery · External continuation #28 [dzackgarza/chat-on-steroids#28](https://github.com/dzackgarza/chat-on-steroids/issues/28)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `013-external-continuation`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Continue a deferred answer with the same reviewer
Deliverable: An authorized caller can detect a deferral, resume the same reviewer and read its verdict. The caller retains the assignment and avoids sending a second request after loss of observation.
Inspect: Compare cos-check with the frozen replies, then exercise cos-continue with the isolated service and the live cases in quickstart.md. Inspect the final text, caller identity, request count, cancellation and release. Check the staged and public-history privacy checks on the contribution.
Acceptance: just test

### Unit U01: T001
Paths: continuation/**, Cargo.toml, Cargo.lock
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-01", "FR-02", "SC-01"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "2d0447d927ec421c2384ed817a39872fe8f0b483", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/2d0447d927ec421c2384ed817a39872fe8f0b483"}]}
    goals = []
    description = "[US1] Deliver the independent library and cos-check in continuation/src with the package manifest and lock."
    acceptance = "Verify FR-01–02 and SC-01 through the real command in continuation/tests/check.rs using `just test-deferral`. Check each rule, the three sanitized incidents, exclusions, exact Unicode spans, invalid input and an undecided miss. Compare the independently frozen replies and report false positives and misses per rule separately. No upstream requests."

### Unit U02: T002
Paths: continuation/**, Cargo.lock, service/tests/continuation.rs
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001", "dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#11:T004"]
    requirements = ["FR-03", "FR-04", "FR-05", "SC-02", "SC-03"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "a6959427e68dd227f68170e38bee408e05a4a636", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/a6959427e68dd227f68170e38bee408e05a4a636"}]}
    goals = []
    description = "[US2] Use T001 in the external cos-continue command with the authorized MCP client. Preserve T001 and deliver FR-03–05, SC-02–03 and all of #28."
    acceptance = "Test service/tests/continuation.rs via `just test-continuation` against the prepared driver and isolated service. Verify live identity, private result and reason, final text, status-only and unconfigured callers, repeated deferral, cancellation, actual pause, owner stop, release, permission denial, lost reply, conflicts and no replay via `just live-continuation`. Use the four sends and zero-send observations in the specification within the fifteen-minute tier. Measure actual request counts and elapsed time. Keep the original role and assignment. Verify the same reviewer returns its verdict."

### Unit U03: T003
Paths: justfile
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T002"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "02bbad352ac28cb3bcfb56acdd0c6e8c8ce791c6", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/02bbad352ac28cb3bcfb56acdd0c6e8c8ce791c6"}]}
    goals = []
    description = "Restore the staged and public-history privacy checks at the active commit and push boundaries alongside shared QC."
    acceptance = "Verify both checks on the contribution through the native workflow. See Feature 000 US2 (missing, CRITICAL)."

<!-- itree-task-document:v1:end -->
