# [Issue 11](https://github.com/dzackgarza/chat-on-steroids/issues/11) delivery

Use the [specification](spec.md), [plan](plan.md), [private contract](contracts/runtime.md) and [verification instructions](quickstart.md). Units depend on their predecessors. Each uses the native workflow, test-commit with _service-acceptance for service changes, and test-push. T002–T006 each supply the corresponding chat_graph, chat_send, chat_worker, chat_recovery and chat_installed integration test in service/tests with the same case name. Keep private logs of selectors, timings, load and independent evidence. Each delivery must preserve the earlier checks.

T003–T005 require a dated live observation for every handled external state in the existing protocol catalogue before handling it. Reuse valid entries. T003 covers HTTP 200 stream errors, stale and other-branch answers, interrupted versus truncated content, scoped holds, preparation and unconfirmed stop. T004 races two distinct decisions for one final ID, repeats the winner and verifies explicit release. T005 exercises the live full-context workflow in quickstart.md. T006 verifies Windows private access and compares actual rendered output and Activity with the same canonical marker records, one-shot result, receipt, diagnostic and external driver's observation with #26–28.

### Unit 1: T001
Paths: service/src/**, service/tests/**, service/Cargo.toml, service/Cargo.lock

- [x] T001 [US3] Supply the offline account, list, projects, project, status and search operations of FR-09–10 on the existing Unix socket in the Rust service. Use main.rs, chat.rs and the version 6 database. Verify via `just test-account` with service/tests/account.rs and real openReplica output. Compare authenticated results with the independent writer including page boundaries, local placement and pinning, archived, removed and temporary records, FTS, status, stale state and absent IDs. Verify zero upstream calls, key continuity, origin and credential denials, missing session and cache, expired session, isolation, version mismatch, writer updates, restart and listener release. Keep Core usable on account failure. Isolate other process fixtures.

### Unit 2: T002
Paths: service/**, scripts/**, justfile, specs/003-browser-chat/**

- [x] T002 [US3] Complete the cached graph and asset side of FR-10 in service/src/chat and the private read interface. Use `just test-chat-graph` with a real retained graph, branches, message versions, visible structured content, cached attachments, missing and conflicting data, updates, clearing and concurrent readers. Compare independently against the original stored body and known visible results. Verify the cache-only cases of #27 including zero provider access across restart, scroll, search and navigation. Preserve the Feature 008 direct reader.

### Unit 3: T003
Paths: service/**, scripts/**, src/main/browser-chat/**, justfile, specs/003-browser-chat/**, docs/**

- [x] T003 [US1] [US2] Deliver the direct authenticated sender, stream, durable receipt, private status and result, stop and recovery owners for one authorized caller under FR-01–03 and FR-05–07. Establish common budget and scoped holds under FR-11 at the first remote call. Verify through `just test-chat-send`, the coend stream and stored answer, upstream marker cases, retained sanitized observed records and real private sends. Exercise actual renewal, unavailable session, active generation, lost status, disconnected stream, ordinary restart and evidence of acceptance without replay. Check real personalized temporary isolation and the #11 marker, missing answer and diagnostic cases. Update and check the sender and message models with TLC. Retain actual account claim and timing evidence. Apply #12 evidence at the producer.

### Unit 4: T004
Paths: service/**, scripts/**, src/**, specs/**, docs/**, justfile

- [x] T004 [US1] Expose independent MCP one-shot execution, continuation and explicit release under FR-01–05 with the same owner. Use `just test-chat-worker` with a local MCP workspace call. Exercise full final result comparison, interrupted retrieval by the original caller, transient status failure and temporary uncertainty after exit. Verify the deferred review reaches a verdict by a caller decision in the original Temporary Chat. Demonstrate concurrent callers, denial, stale parent, conflicts, duplicates, privacy, resource release and #28 caller consumption. No application verdict.

### Unit 5: T005
Paths: service/**, scripts/**, src/**, specs/**, docs/**, justfile, systemd/**

- [ ] T005 [US2] [US3] Move ordinary, scheduled and driven consumers, CLI and external workflow controls to the direct service. Complete FR-06–11. Preserve synchronization, mutations, request accounting, account renewal and held requests across restart. Verify `just test-chat-recovery`, live-driven-tasks, live-scheduled-work and live-chatgpt-workstream. Run actual new and existing turns, power, model, attachment, branch, edit, retry, regenerate, stop after lost subscription, interrupt and continue, configured driving, timeouts and genuine full context with successful and failed replacement. Check no duplicate sends. Verify all observed management actions, external-client changes, real synchronization caps, #27 independent counts and hold evidence. Verify TLC for modified models. Coordinate attribution and caller migration with #5 and #12.

### Unit 6: T006
Paths: service/**, src/**, scripts/**, specs/**, docs/**, justfile, systemd/**, extension/**, .github/**, AGENTS.md, README.md, MIGRATION-TO-REMOTE-RACK.md, package.json, bun.lock, electron-builder.yml

- [ ] T006 [US1] [US2] [US3] Finish FR-12 and the complete issue acceptance after the new callers are live. Move remaining consumers with #5, #7, #8, #10, #12 and #23. Retire all superseded implementations, resources and tests specified in #11. Update Features 001–005, documentation, machine models and installation at their owners. Run TLC for changed models. Run `just live-agent-one-shot` with the refreshed connector from #10. Verify progress, a real ChatGPT workspace read and the complete final result. Verify `just test-chat-installed` with real packaged Rust clients, actual installed services, renewed session, listener and process observations, caller matrix, native Core on each supported host, Windows Desktop and the refreshed ChatGPT connector. Verify actual attribution, replay, independent features, privacy and uninterrupted unrelated work. Measure removals and inspect deployment for legacy dependencies. No CI dependency during the refactor.
