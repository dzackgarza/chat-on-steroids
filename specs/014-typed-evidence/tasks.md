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
    acceptance = "In `service/tests/chat_send.rs` exercise the actual admission decision under `just test-chat-send`. Verify SC-01, including corrupted and unreadable state, both signal kinds, supplied and computed deadlines, unaffected work and no send on expiry. Use recorded long holds without inducing a restriction."

### Unit 2: T002
Paths: service/src/chat/send.rs, service/src/chat/send/**, service/src/chat/budget.rs, service/src/store.rs, service/src/mcp.rs, service/tests/chat_worker.rs, service/tests/chat_send.rs, service/tests/chat_send/**, service/tests/common/**, specs/003-browser-chat/machines/SendOperation.*, specs/003-browser-chat/machines/OneShot.*, justfile

- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#11:T004"]
    requirements = ["FR-03", "FR-05", "SC-02", "SC-04"]
    evidence = {"pending": "014-typed-evidence T002 acceptance"}
    goals = []
    description = "[US2] Apply FR-03 and the direct preparation part of FR-05 to private and Core invocations. Preserve the current claim, attempt and conversation through interruption, restart and reconciliation. Extend `just test-chat-worker` and `just test-chat-send` at their existing Rust callers."
    acceptance = "Verify SC-02 and the direct delivery cases of SC-04. Compare provider identities and request counts with the returned receipt for pre-dispatch, accepted and interrupted operations. Check both failure decisions and the effect of stop, pause and release."

### Unit 3: T003
Paths: service/src/mcp.rs, service/src/recording.rs, service/src/recording/**, service/src/control.rs, service/src/main.rs, service/src/computer/**, service/src/terminal.rs, service/tests/recording.rs, service/tests/recording/**, service/tests/service.rs, service/tests/common/**, justfile

- [ ] T003 id = "T003"
    order = 2
    prerequisites = ["dzackgarza/chat-on-steroids#12:T002"]
    requirements = ["FR-02", "SC-03"]
    evidence = {"pending": "014-typed-evidence T003 acceptance"}
    goals = []
    description = "[US3] Apply FR-02 before publication and at diagnostic construction."
    acceptance = "Verify SC-03 with `just test-recording`, `just test-service` and the actual Windows clipboard operations. Compare caller output, pending JetStream deliveries, committed PostgreSQL rows and the shared report independently. Exercise mixed actions, errors, structured and ordinary content, disabled recording and Temporary Chat. Preserve existing retention and output bounds."

### Unit 4: T004
Paths: service/src/**, service/tests/chat_worker.rs, service/tests/chat_installed.rs, service/tests/common/**, src/main/**, extension/**, scripts/**, justfile

- [ ] T004 id = "T004"
    order = 3
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-04", "FR-05", "SC-04"]
    evidence = {"pending": "014-typed-evidence T004 acceptance"}
    goals = []
    description = "[US2] Finish FR-04 and FR-05 at the installed caller boundary with Feature 012."
    acceptance = "Verify all of SC-04, including removal of the old execution consumers in the bridge, scheduler and extension. Exercise changed ownership before closure for each remaining independent closer. Compare actual preparation lifetime and delivery outcomes with T002 evidence. Run `just test-chat-installed` and the refreshed `just live-agent-one-shot` exercise. Check the native Core platforms and retain the live provider observations required by the specification."

<!-- itree-task-document:v1:end -->
