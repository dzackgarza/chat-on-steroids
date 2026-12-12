# [Recording work unit](https://github.com/dzackgarza/chat-on-steroids/issues/12)

Apply [the complete acceptance](spec.md), including the registration and publication cases. The native workflow owns test-commit and test-push. Service changes run _service-acceptance. Recording changes additionally run _recording-acceptance against prepared isolated services. Keep live evidence private. The [plan](plan.md) distinguishes focused feedback from service fault and cutover checks.

### Unit 1: T001
Paths: service/src/**, service/tests/service.rs, service/Cargo.toml, service/Cargo.lock

- [x] T001 [US1] In store.rs and mcp.rs commit the private registration key and request identity with the claim. Recover the same registration after response loss, including continue, and reject conflicting or stale credentials. In terminal.rs and the same receipt owner preserve publication evidence, signal exit, byte length, truncation and non-consuming UTF-8 pages. Use service/tests/service.rs with unavailable history. Break a real registration reply, restart, verify a single claim and the unrelated caller, release, continue, missing identity, original and superseded claims. Break a command reply and check repeated and concurrent caller and observer reads, zero bytes, late terminal output, signal exit, multiple Unicode pages, the one marker effect and unchanged session after restart. Preserve remote uncertainty. Check each omitted page option, rejected release with active work, retained output after a lost reply and retirement at successful release or replacement.

### Unit 2: T002
Paths: service/**, justfile, specs/010-recording/research.md

- [ ] T002 [US2] Before handling any external state, capture it live and date the evidence in research.md, including disconnection, SQL blocking, lost acknowledgement and saturation. Connect the service to isolated JetStream, Bento and PostgreSQL. Add the Rust publisher and authenticated recording observations in service/src, declarative sink and versioned SQL migrations in service/recording and real service exercise in service/tests/recording.rs. Cover FR-01 through FR-04 for every current native producer. Bound unconfirmed publications. Keep recording off and temporary content private. In addition to the focused check, run the plan's real A2–A3 exercises and the direct-command portion of A1 with independent side effects, timing distributions, broker state and SQL observations. Include the lost response and retrieval cases during storage failure. No production fault injection.

### Unit 3: T003
Paths: service/**, scripts/**, justfile

- [ ] T003 [US3] Implement FR-04 through FR-06 for live commands and the remaining producers at their actual owners, including direct account evidence from #11 and nested tools. Use the session and owner contracts for SQL search, history, pagination, summary, deletion and retention in the Rust service and its callers. Run complete A1 with nested calls and explicit history queries, then A4 on the real service. Prove isolation, deduplication, revision order, query completeness, overflow and asset content, delayed evidence and temporary exclusion. Check both consumers, including the independent Feature 008 reader.

### Unit 4: T004
Paths: service/**, scripts/**, src/**, docs/**, specs/**, AGENTS.md, README.md, justfile, package.json, bun.lock, systemd/**

- [ ] T004 [US3] Use verified storage, access and recovery at the designated infrastructure owner. Complete all five migration and removal requirements and A5–A6. Independently inventory and digest the actual retained corpus and control ledgers, import twice, resolve discrepancies, reconcile at quiescence and verify the real readers and deployed service after removing the superseded runtime, file engine, startup scans, obsolete tooling and mount dependencies. Preserve original records and unrelated writers. Update the operating guidance and report removed source and the remaining storage responsibilities. Verify #8 consumer retirement against the actual replacement. Coordinate #10 refresh and verify discovery and a fresh ChatGPT caller using registration_key, cursor and max_bytes. All FR-01 through FR-06, A1–A6 and the result delivery requirements remain required at delivery.
