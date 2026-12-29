# Execution control work unit [dzackgarza/chat-on-steroids#5](https://github.com/dzackgarza/chat-on-steroids/issues/5)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `011-execution-control`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Intervene in one execution while another continues
Deliverable: An operator can recover or cancel the selected execution under its own grants. Other work keeps its claims and continues unchanged.
Inspect: Exercise two real executions, a conflicting observation and a transferred claim. Run the installed transfer and watchdog cases in quickstart.md. Compare the selected target, permissions, receipts and effects on every supported platform.
Acceptance: just test

### Unit U01: T001
Paths: service/src/**, service/tests/service.rs
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#8:T002", "dzackgarza/chat-on-steroids#12:T001", "dzackgarza/chat-on-steroids#12:T002"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "9a0ac0884245e48e4e5fc4599cecedad6d20ba51", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/9a0ac0884245e48e4e5fc4599cecedad6d20ba51"}]}
    goals = []
    description = "[US1] [US2] Implement FR-01–04 for the headless Rust service in control.rs, store.rs, mcp.rs, config.rs and terminal.rs."
    acceptance = "Exercise `independent_executions` in service/tests/service.rs through `just test-execution`. Use two isolated services with matching names and separate credentials. Check a wrong host, missing authorization, an unknown capability, a stale generation and predecessor denial. Pause either name, including orchestrator, across restart. Verify peer continuation, rejected takeover, completed work, no replay, receipts while paused, blocked terminal input and targeted process interruption with independent effects. Check effective command, read and browse permissions, live service revocation and persistence through handoff. Verify old claims cannot affect new ones."

### Unit U02: T002
Paths: scripts/**, service/**, justfile, README.md, AGENTS.md, docs/**, systemd/**
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-05"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "c3d26c383f2570b27c732489800b93da8bcbb12c", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/c3d26c383f2570b27c732489800b93da8bcbb12c"}]}
    goals = []
    description = "[US3] Implement FR-05 for explicit external watchdog selection."
    acceptance = "Exercise the installed no-argument form and explicit IDs, reversing the same stale evidence for orchestrator and a peer. Observe actual selected operations, dry runs, empty selection, failed discovery, required calendar checks, paused, stopped, released, and superseded targets. Include real caller configuration and verify neither selection nor intervention derives from a role. Preserve authorized monitoring and the recovery evidence rules. Use the focused watchdog case and the real service. Expose the focused case to the commit check with its consumer."

### Unit U04: T004
Paths: service/**, src/**, scripts/**, extension/**, specs/**, docs/**, AGENTS.md, README.md, justfile, systemd/**, .github/**, package.json, bun.lock
Budget: 4h
Agent: standard
- [ ] T004 id = "T004"
    order = 2
    prerequisites = ["T001", "T002", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#8:T005", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05", "FR-06", "FR-07"]
    evidence = {"pending": "011-execution-control T004 acceptance"}
    goals = []
    description = "Move the watchdog caller and the remaining direct and nested controls to the Rust execution owner. Route an intervention by explicit execution identity and current permissions."
    acceptance = "Select one execution for recovery while a second continues. Check release, expiry, replacement and stale claims against the running service and the independent tool effects."

### Unit U03: T003
Paths: service/**, src/**, scripts/**, extension/**, specs/**, docs/**, AGENTS.md, README.md, justfile, systemd/**, .github/**, package.json, bun.lock
Budget: 4h
Agent: standard
- [ ] T003 id = "T003"
    order = 3
    prerequisites = ["T001", "T002", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#8:T005", "dzackgarza/chat-on-steroids#11:T006", "T004"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05", "FR-06", "FR-07"]
    evidence = {"pending": "011-execution-control T003 acceptance"}
    goals = []
    description = "[US2] [US3] [US4] With the #11 direct runtime, #12 recorder and nested tool owner, enforce FR-01–05 on the remaining consumers. Replace the watchdog caller with Rust and retire the old broker, role permissions, privileged names, automatic selection, browser-specific recovery and obsolete fixtures."
    acceptance = "Exercise genuine selected conversation recovery, unrelated execution continuation and cancellation under external control. Update the surviving models and check them with TLC. Run FR-06–07 and the complete [transfer cases](https://github.com/dzackgarza/chat-on-steroids/issues/5#issuecomment-7650759554) on the installed hosts. Check conflicting observations and actual outcomes, independent attribution, scoped claims, cache bounds, release and invalidation, request counts, historical retention, expiry and replacement on retained control surfaces. Verify the deployed consumers with #10 and #7. Verify native control, permissions and restart on Linux, macOS and Windows and actual Desktop on Windows. Use the [installed checks](quickstart.md) and verify the complete issue before retirement."

<!-- itree-task-document:v1:end -->
