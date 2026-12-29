<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Execution control work unit (dzackgarza/chat-on-steroids#5)

- **Feature:** `011-execution-control`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Execution control work unit
- **Deliverable:** Execution control work unit
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 3h

### U01 (T001) — 1h [standard]
Paths: service/src/**, service/tests/service.rs
- [x] T001 [US1] [US2] Implement FR-01–04 for the headless Rust service in control.rs, store.rs, mcp.rs, config.rs and terminal.rs. *(after: dzackgarza/chat-on-steroids#8:T002, dzackgarza/chat-on-steroids#12:T001, dzackgarza/chat-on-steroids#12:T002)*
  - Acceptance: Exercise `independent_executions` in service/tests/service.rs through `just test-execution`. Use two isolated services with matching names and separate credentials. Check a wrong host, missing authorization, an unknown capability, a stale generation and predecessor denial. Pause either name, including orchestrator, across restart. Verify peer continuation, rejected takeover, completed work, no replay, receipts while paused, blocked terminal input and targeted process interruption with independent effects. Check effective command, read and browse permissions, live service revocation and persistence through handoff. Verify old claims cannot affect new ones.

### U02 (T002) — 1h [standard]
Paths: scripts/**, service/**, justfile, README.md, AGENTS.md, docs/**, systemd/**
- [x] T002 [US3] Implement FR-05 for explicit external watchdog selection. *(after: T001)*
  - Acceptance: Exercise the installed no-argument form and explicit IDs, reversing the same stale evidence for orchestrator and a peer. Observe actual selected operations, dry runs, empty selection, failed discovery, required calendar checks, paused, stopped, released, and superseded targets. Include real caller configuration and verify neither selection nor intervention derives from a role. Preserve authorized monitoring and the recovery evidence rules. Use the focused watchdog case and the real service. Expose the focused case to the commit check with its consumer.

### U03 (T003) — 1h [standard]
Paths: service/**, src/**, scripts/**, extension/**, specs/**, docs/**, AGENTS.md, README.md, justfile, systemd/**, .github/**, package.json, bun.lock
- [ ] T003 [US2] [US3] [US4] With the #11 direct runtime, #12 recorder and nested tool owner, enforce FR-01–05 on the remaining consumers. Replace the watchdog caller with Rust and retire the old broker, role permissions, privileged names, automatic selection, browser-specific recovery and obsolete fixtures. *(after: T001, T002, dzackgarza/chat-on-steroids#11:T011, dzackgarza/chat-on-steroids#12:T003, dzackgarza/chat-on-steroids#8:T003, dzackgarza/chat-on-steroids#11:T006)*
  - Acceptance: Exercise genuine selected conversation recovery, unrelated execution continuation and cancellation under external control. Update the surviving models and check them with TLC. Run FR-06–07 and the complete [transfer cases](https://github.com/dzackgarza/chat-on-steroids/issues/5#issuecomment-7650759554) on the installed hosts. Check conflicting observations and actual outcomes, independent attribution, scoped claims, cache bounds, release and invalidation, request counts, historical retention, expiry and replacement on retained control surfaces. Verify the deployed consumers with #10 and #7. Verify native control, permissions and restart on Linux, macOS and Windows and actual Desktop on Windows. Use the [installed checks](quickstart.md) and verify the complete issue before retirement.
