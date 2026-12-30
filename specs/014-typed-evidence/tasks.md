# Operational evidence · [Operational evidence #6](https://github.com/dzackgarza/chat-on-steroids/issues/6)

Apply the [plan](plan.md), [model](data-model.md), [caller contract](contracts/evidence.md) and [verification instructions](quickstart.md). Use the first ready unit on main. T003 requires the installed Windows computer caller for the clipboard checks. Use separate disposable profiles for independent caller observations. Keep one writer for the shared service files.

Each unit lands through the native test-commit and test-push checkpoints. Extend the named Rust process tests in place. Preserve the service checks, run the relevant model checks through `just machine`, and retain external observations privately outside the hooks. Require both local and applicable live evidence before marking a unit complete. Apply the whole cited [success criterion](spec.md#measurable-outcomes) at each boundary.

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: service/src/chat/budget.rs, service/src/chat/send.rs, service/src/chat/send/delivery.rs, service/src/chat/send/transport.rs, service/src/store.rs, service/tests/chat_send.rs, service/tests/chat_send/**, service/tests/common/**, specs/003-browser-chat/machines/Upstream.*, justfile

- [ ] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#11:T003"]
    requirements = ["FR-01", "FR-06", "SC-01"]
    evidence = {"pending": "014-typed-evidence T001 acceptance"}
    goals = []
    description = "[US1] Enforce FR-01 and FR-06 at the direct request budget and first send. Persist and validate the account hold, strikes, last counted signal and deadline evidence in the selected profile."
    acceptance = "In `service/tests/chat_send.rs` exercise the actual admission decision under `just test-chat-send`. Apply [admission fields](data-model.md#admission-fields) and the [classification evidence](research.md#classification-evidence). Verify SC-01 including all restriction scopes, no account change after unrelated list/clipboard failure, corrupt/unreadable state, both signal kinds, supplied/computed deadlines, conflicting observations, concurrent check exclusion, two-minute spacing, failed/negative/earlier-reset checks, unaffected work and no send on expiry. Establish the missing catalogued account rate-only input before accepting this unit. Check the amended Upstream model and implement and run `just live-evidence-admission` as specified in [Tier 1](quickstart.md#feature-specific-tier-1-live-checks). Use recorded long holds without inducing a restriction."

### Unit 2: T002
Paths: service/src/chat/send.rs, service/src/chat/send/**, service/src/chat/budget.rs, service/src/store.rs, service/src/mcp.rs, service/tests/chat_worker.rs, service/tests/chat_send.rs, service/tests/chat_send/**, service/tests/common/**, specs/003-browser-chat/machines/SendOperation.*, specs/003-browser-chat/machines/OneShot.*, justfile

- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#11:T004"]
    requirements = ["FR-03", "FR-05", "SC-02", "SC-04"]
    evidence = {"pending": "014-typed-evidence T002 acceptance"}
    goals = []
    description = "[US2] Apply FR-03 and the direct preparation part of FR-05 to private and Core invocations. Preserve the current claim, attempt and conversation through interruption, restart and reconciliation. Extend `just test-chat-worker` and `just test-chat-send` at their existing Rust callers."
    acceptance = "Verify SC-02 and the direct delivery cases of SC-04. Compare provider identities and request counts with the returned receipt for pre-dispatch, accepted and interrupted operations. Use the [receipt and recovery fields](data-model.md#receipt-and-recovery-fields) and precise FR-03 count/exclusion/reset predicates. Verify both failure decisions, conflicting observations and authoritative resolution across restart, and the effect of stop, pause and release. Implement and run `just live-evidence-recovery` under [Tier 1](quickstart.md#feature-specific-tier-1-live-checks)."

### Unit 3: T003
Paths: service/src/mcp.rs, service/src/recording.rs, service/src/recording/**, service/src/control.rs, service/src/main.rs, service/src/computer/**, service/src/terminal.rs, service/tests/recording.rs, service/tests/recording/**, service/tests/service.rs, service/tests/common/**, justfile

- [ ] T003 id = "T003"
    order = 2
    prerequisites = ["dzackgarza/chat-on-steroids#12:T002"]
    requirements = ["FR-02", "SC-03"]
    evidence = {"pending": "014-typed-evidence T003 acceptance"}
    goals = []
    description = "[US3] Apply FR-02 before publication and at diagnostic construction."
    acceptance = "Verify SC-03 with `just test-recording`, `just test-service` and the actual Windows clipboard operations. Compare caller output, pending JetStream deliveries, committed PostgreSQL rows and the shared report independently. Apply [disclosure fields](data-model.md#disclosure-fields). Exercise each distinct SC-03 canary across text, structured results, mixed actions, errors, raw uploads, overflow assets, pending deliveries, committed rows and diagnostics, verifying the difference between display IDs and grants. Exercise disabled recording and Temporary Chat. Preserve existing retention and output bounds. Implement and run `just live-evidence-recording` under [Tier 1](quickstart.md#feature-specific-tier-1-live-checks)."

### Unit 4: T004
Paths: service/src/**, service/tests/chat_worker.rs, service/tests/chat_installed.rs, service/tests/common/**, src/main/**, extension/**, scripts/**, justfile

- [ ] T004 id = "T004"
    order = 3
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-04", "FR-05", "SC-04"]
    evidence = {"pending": "014-typed-evidence T004 acceptance"}
    goals = []
    description = "[US2] Finish FR-04 and FR-05 at the installed caller boundary with Feature 012."
    acceptance = "Verify all of SC-04, including removal of the old execution consumers in the bridge, scheduler and extension. Exercise changed ownership before closure for each remaining independent closer. Compare actual preparation lifetime and delivery outcomes with T002 evidence. Run `just test-chat-installed` and the refreshed `just live-agent-one-shot` exercise. Check the native Core platforms and retain the live provider observations required by the specification. Implement and run `just live-evidence-installed` under [Tier 1](quickstart.md#feature-specific-tier-1-live-checks)."

<!-- itree-task-document:v1:end -->
