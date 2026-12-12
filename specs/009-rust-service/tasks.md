# GitHub work unit [#8](https://github.com/dzackgarza/chat-on-steroids/issues/8)

Use the [service acceptance exercises](../../docs/workstream-execution-contract.md#native-service-boundary). The native Git workflow runs `test-commit` for each unit and `test-push` for publication. The former includes `_service-acceptance` for staged service changes. Prepare dependencies and compile separately from the bounded process check. Retain verification from the same inputs.

### Unit 1: T001, T002
Paths: service/**, .gitignore, justfile, .github/workflows/ci.yml

- [ ] T001 [US1] Implement the headless service, profile, public MCP and tunnel in `service/src/`. Preserve execution identity, configured authority, rules coverage, local transactional claims and receipts, command admission and result retrieval. In `service/tests/service.rs` exercise real command side effects, unavailable history, claim isolation, denied requests, dropped first response and reconnect without replay. Record a real tunnel continuity check separately.
- [ ] T002 [US2] Serve the authenticated controls in `service/src/` from that same process. In `service/tests/service.rs` exercise two clients, settings and events, roots, credentials, diagnostics, explicit disconnect/reconnect, second-start refusal, shutdown under load, child cleanup, committed receipts and permissions after restart. Run the same check in Linux CI.

### Unit 2: T003
Paths: src/**, scripts/**, docs/**, AGENTS.md, README.md, package.json, justfile, .github/**, service/**, specs/003-browser-chat/**

- [ ] T003 [US1] [US2] Move surviving consumers of `src/main/ipc.ts` to the running service. Retire runtime construction and teardown in `src/main/index.ts` and `src/main/headless.ts` and update their launch references and architecture map. Verify existing chat and administrator callers against real operations before removing their hosts. Preserve the direct chat, recorder and client obligations in #11, #12 and #23. Check type, privacy and applicable real connector behavior at delivery. Both unit checkpoints require the same service behavior. #7 owns final installed cross-host verification.

T001 acceptance includes the [declaration contract](spec.md#resources-and-platform-evidence). Use concurrent callers with distinct authorization, change roots and permissions during publication, compare the served list to publication evidence, and invoke from stale discovery. Exercise claim-scoped receipt lookup with repeated command text and a lost first reply without an HTTP request ID. Check interrupted and unresolved evidence. T003 reuses the unit 1 service result only when all relevant inputs are unchanged. Otherwise rerun the service check against the changed consumer integration before delivery.
