# Operational evidence · [Operational evidence #6](https://github.com/dzackgarza/chat-on-steroids/issues/6)

Apply the [plan](plan.md), [model](data-model.md), [caller contract](contracts/evidence.md) and [verification instructions](quickstart.md). Use the first ready unit on main. Use separate disposable profiles for independent caller observations. Keep one writer for the shared service files.

Each unit lands through the native test-commit and test-push checkpoints. Extend the named Rust process tests in place. Preserve the service checks, run the relevant model checks through `just machine`, and retain external observations privately outside the hooks. Require both local and applicable live evidence before marking a unit complete. Apply the whole cited [success criterion](spec.md#measurable-outcomes) at each boundary. T002 and T004 divide SC-04, as their acceptance states.

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: service/src/chat/budget.rs, service/src/chat/evidence.rs, service/src/chat/send.rs, service/src/chat/send/delivery.rs, service/src/chat/send/transport.rs, service/src/store.rs, service/tests/chat_recovery.rs, service/tests/chat_send.rs, service/tests/chat_send/**, service/tests/common/**, specs/003-browser-chat/machines/Upstream.*, Cargo.toml, justfile

- [ ] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#11:T003"]
    requirements = ["FR-01", "FR-06", "SC-01"]
    evidence = {"pending": "014-typed-evidence T001 acceptance"}
    goals = []
    description = "[US1] Enforce FR-01 and FR-06 at the direct request budget and first send. Persist and validate the account hold, strikes, last counted signal and deadline evidence in the selected profile. Classify each observation with the evidence table of FR-06. Add the limit check, one `POST /backend-api/conversation/init`, as its own class of the account request budget. Add thirty seconds to each supplied send reset, and return the supplied reset and the effective deadline."
    acceptance = "In `service/tests/chat_send.rs` exercise the actual admission decision under `just test-chat-send`. Verify SC-01, including corrupted and unreadable state, both signal kinds, the bare 429 on a send, supplied and computed deadlines, the limit check and its failure, the repair text of a damaged state, unaffected work and no send on expiry. In `service/tests/chat_send/budget.rs` require refusal at the supplied reset and admission thirty seconds after it. Use recorded long holds without inducing a restriction."

### Unit 2: T002
Paths: service/src/chat/send.rs, service/src/chat/send/**, service/src/chat/budget.rs, service/src/store.rs, service/src/mcp.rs, service/tests/chat_worker.rs, service/tests/chat_send.rs, service/tests/chat_send/**, service/tests/common/**, src/main/browser-chat/challenge.ts, specs/003-browser-chat/machines/SendOperation.*, specs/003-browser-chat/machines/OneShot.*, justfile

- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#11:T004", "dzackgarza/chat-on-steroids#11:T010"]
    requirements = ["FR-03", "FR-05", "SC-02", "SC-04"]
    evidence = {"pending": "014-typed-evidence T002 acceptance"}
    goals = []
    description = "[US2] Apply FR-03 and the direct preparation part of FR-05 to private and Core invocations. Store each confirmed delivery failure with its attempt identity, and return both failures and the exhausted state in the status. Return the stage and cause of a failure before dispatch. Preserve the current claim, attempt and conversation through interruption, restart and reconciliation. Extend `just test-chat-worker` and `just test-chat-send` at their existing Rust callers."
    acceptance = "Verify SC-02 and the direct delivery cases of SC-04. Compare provider identities and request counts with the returned receipt for pre-dispatch, accepted and interrupted operations. Check both failure decisions, the results that do not count, a successor claim and the effect of stop, pause and release."

### Unit 3: T004
Paths: service/src/**, service/tests/chat_worker.rs, service/tests/chat_installed.rs, service/tests/common/**, src/main/**, extension/**, scripts/**, justfile

- [ ] T004 id = "T004"
    order = 2
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-04", "FR-05", "SC-04"]
    evidence = {"pending": "014-typed-evidence T004 acceptance"}
    goals = []
    description = "[US2] Finish FR-04 and FR-05 at the installed caller boundary with Feature 012."
    acceptance = "Verify all of SC-04 on the installed Linux service. Inspect the bridge, scheduler and extension for the title tests and the closer of execution tabs only. dzackgarza/chat-on-steroids#8:T003 owns `src/main/browser-chat` and its host, the administrative consumers of `src/main/ipc.ts` and the owner control routes of `src/main/bridge.ts` that are still in use. Exercise changed ownership before closure for each remaining independent closer. Compare actual preparation lifetime and delivery outcomes with T002 evidence. Run `just test-chat-installed` and `just live-agent-one-shot` with the connector and its present schema. Retain the live provider observations required by the specification."

<!-- itree-task-document:v1:end -->
