# GitHub work unit [#8](https://github.com/dzackgarza/chat-on-steroids/issues/8)

Use the [service acceptance exercises](../../docs/workstream-execution-contract.md#native-service-boundary). The native Git workflow runs `test-commit` for each unit and `test-push` for publication. The former includes `_service-acceptance` for staged service changes. Prepare dependencies and compile separately from the bounded process check. Retain verification from the same inputs.

<!-- itree-task-document:v1:start -->

### Unit 1: T001, T002
Paths: service/**, .gitignore, justfile, .github/workflows/ci.yml

- [x] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "b2dd6b71402ea2741850609bc2f52d7da79d0721", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/b2dd6b71402ea2741850609bc2f52d7da79d0721"}]}
    goals = []
    description = "[US1] Implement the headless service, profile, public MCP and tunnel in `service/src/`. Preserve execution identity, configured authority, rules coverage, local transactional claims and receipts, command admission and result retrieval."
    acceptance = "In `service/tests/service.rs` exercise real command side effects, unavailable history, claim isolation, denied requests, dropped first response and reconnect without replay. Record a real tunnel continuity check separately."

- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "b2dd6b71402ea2741850609bc2f52d7da79d0721", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/b2dd6b71402ea2741850609bc2f52d7da79d0721"}]}
    goals = []
    description = "[US2] Serve the authenticated controls in `service/src/` from that same process."
    acceptance = "In `service/tests/service.rs` exercise two clients, settings and events, roots, credentials, diagnostics, explicit disconnect/reconnect, second-start refusal, shutdown under load, child cleanup, committed receipts and permissions after restart. Run the same check in Linux CI."

### Unit 3: T004
Paths: service/**, src/main/**, src/renderer/**, scripts/test-sandbox-approved-alias.ts, package.json, bun.lock, electron-builder.yml, docs/**, AGENTS.md, justfile, specs/009-rust-service/**

- [ ] T004 id = "T004"
    order = 2
    prerequisites = ["T001", "T002"]
    requirements = []
    evidence = {"pending": "009-rust-service T004 acceptance"}
    goals = []
    description = "[US1] [US2] Give a relocated workspace the same access under the owner's current grants ([Relocated workspaces](spec.md#relocated-workspaces), [plan](plan.md#workspace-repair-for-18)). Select an independently approved destination and use its directory capability at each file operation of `service/src/` and of the Core tools that still serve the connector. Let the owner add a folder that contains or lies in an approved folder. Restore the logical path of an earlier registration and give the owner the recovery operation. Delete the enforcement that this replaces."
    acceptance = "In `service/tests/workspace.rs` first show the refusal across two approved folders, then pass the same case and the cases that the plan lists: both grant orders, nested and moved folders, new files, dangling links, traversal, retargeting during use, revocation, stale claims, read-only mode, restart, and the upgrade of an earlier profile with and without its recorded start. `scripts/test-sandbox-approved-alias.ts` passes for Core. An unrelated folder stays usable and a destination outside each grant is refused with no content and no change. #13, #15 and #16 verify their callers; #7 and #10 verify the installed connector and the other hosts."

### Unit 2: T003
Paths: src/**, scripts/**, docs/**, AGENTS.md, README.md, package.json, justfile, .github/**, service/**, specs/003-browser-chat/**

- [ ] T003 id = "T003"
    order = 3
    prerequisites = ["T001", "T002", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#23:T046", "dzackgarza/chat-on-steroids#23:T047"]
    requirements = []
    evidence = {"pending": "009-rust-service T003 acceptance"}
    goals = []
    description = "[US1] [US2] Move surviving consumers of `src/main/ipc.ts` to the running service. Retire runtime construction and teardown in `src/main/index.ts` and `src/main/headless.ts` and update their launch references and architecture map."
    acceptance = "Verify existing chat and administrator callers against real operations before removing their hosts. Preserve the direct chat, recorder and client obligations in #11, #12 and #23. Check type, privacy and applicable real connector behavior at delivery. Both unit checkpoints require the same service behavior. #7 owns final installed cross-host verification."

T001 acceptance includes the [declaration contract](spec.md#resources-and-platform-evidence). Use concurrent callers with distinct authorization, change roots and permissions during publication, compare the served list to publication evidence, and invoke from stale discovery. Exercise claim-scoped receipt lookup with repeated command text and a lost first reply without an HTTP request ID. Check interrupted and unresolved evidence. T003 reuses the unit 1 service result only when all relevant inputs are unchanged. Otherwise rerun the service check against the changed consumer integration before delivery.

<!-- itree-task-document:v1:end -->
