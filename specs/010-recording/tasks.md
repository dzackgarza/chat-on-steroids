<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Recording work unit (dzackgarza/chat-on-steroids#12)

- **Feature:** `010-recording`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Recording work unit
- **Deliverable:** Recording work unit
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 5h

### U01 (T001) — 1h [standard]
Paths: service/src/**, service/tests/service.rs, service/Cargo.toml, service/Cargo.lock
- [x] T001 [US1] In store.rs and mcp.rs commit the private registration key and request identity with the claim. Recover the same registration after response loss, including continue, and reject conflicting or stale credentials. In terminal.rs and the same receipt owner preserve publication evidence, signal exit, byte length, truncation and non-consuming UTF-8 pages. Use service/tests/service.rs with unavailable history. Break a real registration reply, restart, verify a single claim and the unrelated caller, release, continue, missing identity, original and superseded claims. Break a command reply and check repeated and concurrent caller and observer reads, zero bytes, late terminal output, signal exit, multiple Unicode pages, the one marker effect and unchanged session after restart. Preserve remote uncertainty. *(after: dzackgarza/chat-on-steroids#8:T001)*
  - Acceptance: Check each omitted page option, rejected release with active work, retained output after a lost reply and retirement at successful release or replacement.

### U02 (T002) — 1h [standard]
Paths: service/**, justfile, specs/010-recording/research.md
- [x] T002 [US2] Before handling any external state, capture it live and date the evidence in research.md, including disconnection, SQL blocking, lost acknowledgement and saturation. Connect the service to isolated JetStream, Bento and PostgreSQL. Add the Rust publisher and authenticated recording observations in service/src, declarative sink and versioned SQL migrations in service/recording and real service exercise in service/tests/recording.rs. Cover FR-01 through FR-04 for every current native producer. Bound unconfirmed publications. Keep recording off and temporary content private. *(after: T001)*
  - Acceptance: In addition to the focused check, run the plan's real A2–A3 exercises and the direct-command portion of A1 with independent side effects, timing distributions, broker state and SQL observations. Include the lost response and retrieval cases during storage failure. No production fault injection.

### U03 (T003) — 1h [standard]
Paths: service/**, scripts/**, justfile, Cargo.lock, specs/010-recording/**
- [ ] T003 [US3] Implement FR-04 through FR-06 for live commands and the remaining producers at their actual owners, including direct account evidence from #11 and nested tools. Use the [history contract](contracts/history.md) for SQL search, history, pagination, summary, deletion and retention in the Rust service and its callers. *(after: T002, dzackgarza/chat-on-steroids#11:T012, dzackgarza/chat-on-steroids#11:T013)*
  - Acceptance: Run complete A1 with nested calls and explicit history queries, then A4 on the real service. Prove isolation, deduplication, revision order, query completeness, overflow and asset content, delayed evidence and temporary exclusion. Check both consumers, including the independent Feature 008 reader. Exercise the real nested dispatcher in the Rust MCP service within this unit. Calls through the old TypeScript host cannot prove A1 or A4.

### U05 (T005) — 1h [standard]
Paths: service/recording/**, scripts/**, systemd/**, justfile, docs/**, specs/010-recording/**
- [ ] T005 [US3] Deploy the stream, sink, migrations, scoped broker permissions, SQL roles and monitoring of T003 on the designated storage: the database `recording` of the PostgreSQL cluster that dzackgarza/agent-conversations#8 operates. The backup is the Dropbox storage of that cluster; add no second backup. The stream keeps its files on the local disk of the serving host as a delivery buffer. Report as recording health the count of commits that the storage of the cluster has not yet confirmed (`memory status`): until that confirmation a recording exists only on the disk of the serving host. Record the settings that the systemd unit of dzackgarza/chat-on-steroids#11:T006 gives to the service. Move no old recordings: T004 imports them. State in the operating guidance that recordings from before the cutover are not in the session tool until T004 imports them. *(after: T003, dzackgarza/agent-conversations#8:T004)*
  - Acceptance: On the designated storage, verify durable writes, locking and crash recovery. Restore the recording database from the Dropbox storage of the cluster into a separate cluster and compare it with the source. With the deployed roles, the producer can only publish contributions and read the state of the consumer `sink`, the sink can only consume and write, and the reader can only read and delete recordings. A marker from a service that runs against this storage comes back through its session tool and through cos-admin. Stop the database, run a command, start the database, and find that command one time. Use no storage outside that cluster.

### U04 (T004) — 1h [standard]
Paths: service/**, scripts/**, src/**, docs/**, specs/**, AGENTS.md, README.md, justfile, package.json, bun.lock, systemd/**
- [ ] T004 [US3] Use verified storage, access and recovery at the designated infrastructure owner. Complete all five migration and removal requirements and A5–A6. Independently inventory and digest the actual retained corpus and control ledgers, import twice, resolve discrepancies, reconcile at quiescence and verify the real readers and deployed service after removing the superseded runtime, file engine, startup scans, obsolete tooling and mount dependencies. Preserve original records and unrelated writers. Update the operating guidance and report removed source and the remaining storage responsibilities. *(after: T003, T005, dzackgarza/chat-on-steroids#8:T003, dzackgarza/chat-on-steroids#11:T006)*
  - Acceptance: Verify #8 consumer retirement against the actual replacement. Coordinate #10 refresh and verify discovery and a fresh ChatGPT caller using registration_key, cursor and max_bytes, with one session call and one exec call. All FR-01 through FR-06, A1–A6 and the result delivery requirements remain required at delivery.
