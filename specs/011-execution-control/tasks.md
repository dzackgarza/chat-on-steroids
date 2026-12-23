# [Execution control work unit](https://github.com/dzackgarza/chat-on-steroids/issues/5)

Apply the [specification](spec.md), [owner contract](contracts/control.md) and [plan](plan.md). The native workflow runs test-commit and test-push. Service changes run _service-acceptance. Record selectors, timings, request counts and private evidence in the run. Each unit depends on its predecessor. Preserve existing registration, terminal and recording guarantees.

<!-- itree-task-document:v1:start -->

### Unit 1: T001
Paths: service/src/**, service/tests/service.rs

- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#12:T001", "dzackgarza/chat-on-steroids#12:T002"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "9a0ac0884245e48e4e5fc4599cecedad6d20ba51", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/9a0ac0884245e48e4e5fc4599cecedad6d20ba51"}]}
    goals = []
    description = "[US1] [US2] Implement FR-01–04 for the headless Rust service in control.rs, store.rs, mcp.rs, config.rs and terminal.rs."
    acceptance = "Exercise `independent_executions` in service/tests/service.rs through `just test-execution`. Use two isolated services with matching names and separate credentials. Check a wrong host, missing authorization, an unknown capability, a stale generation and predecessor denial. Pause either name, including orchestrator, across restart. Verify peer continuation, rejected takeover, completed work, no replay, receipts while paused, blocked terminal input and targeted process interruption with independent effects. Check effective command, read and browse permissions, live service revocation and persistence through handoff. Verify old claims cannot affect new ones."

### Unit 2: T002
Paths: scripts/**, service/**, justfile, README.md, AGENTS.md, docs/**, systemd/**

- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-05"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c3d26c383f2570b27c732489800b93da8bcbb12c", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c3d26c383f2570b27c732489800b93da8bcbb12c"}]}
    goals = []
    description = "[US3] Implement FR-05 for explicit external watchdog selection."
    acceptance = "Exercise the installed no-argument form and explicit IDs, reversing the same stale evidence for orchestrator and a peer. Observe actual selected operations, dry runs, empty selection, failed discovery, required calendar checks, paused, stopped, released, and superseded targets. Include real caller configuration and verify neither selection nor intervention derives from a role. Preserve authorized monitoring and the recovery evidence rules. Use the focused watchdog case and the real service. Expose the focused case to the commit check with its consumer."

### Unit 3: T003
Paths: service/**, src/**, scripts/**, extension/**, specs/**, docs/**, AGENTS.md, README.md, justfile, systemd/**, .github/**, package.json, bun.lock

- [ ] T003 id = "T003"
    order = 2
    prerequisites = ["T001", "T002", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#8:T005", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05", "FR-06", "FR-07"]
    evidence = {"pending": "011-execution-control T003 acceptance"}
    goals = []
    description = "[US2] [US3] [US4] With the #11 direct runtime, #12 recorder and nested tool owner, enforce FR-01–05 on the remaining consumers. Replace the watchdog caller with Rust and retire the old broker, role permissions, privileged names, automatic selection, browser-specific recovery and obsolete fixtures."
    acceptance = "Exercise genuine selected conversation recovery, unrelated execution continuation and cancellation under external control. Update the surviving models and check them with TLC. Run FR-06–07 and the complete [transfer cases](https://github.com/dzackgarza/chat-on-steroids/issues/5#issuecomment-7650759554) on the installed hosts. Check conflicting observations and actual outcomes, independent attribution, scoped claims, cache bounds, release and invalidation, request counts, historical retention, expiry and replacement on retained control surfaces. Verify the deployed consumers with #10 and #7. Verify native control, permissions and restart on Linux, macOS and Windows and actual Desktop on Windows. Use the [installed checks](quickstart.md) and verify the complete issue before retirement."

T001 also verifies [decision evidence and release](spec.md#evidence-and-release) across pause, resume, release and restart. T002 wires `just test-watchdog` into test-commit for its selected consumer paths and verifies Rack's user crontab invocation. T003 consumes Feature 012 T006's removal of the legacy global slot configuration and admission paths; it preserves per-workstream claim capacity and provider request accounting. T003 verifies explicit retirement, re-registration, conflicting observation retention and all [live selectors and loads](quickstart.md#live-selectors-and-load) with the actual consumers.

<!-- itree-task-document:v1:end -->
