# Recording work unit [dzackgarza/chat-on-steroids#12](https://github.com/dzackgarza/chat-on-steroids/issues/12)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `010-recording`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Recover a command result and inspect its recorded history
Deliverable: The worker can recover the exact result after losing a response, even if recording is unavailable. When recording resumes the owner can trace the command and its nested calls in order.
Inspect: Compare the registration, result pages and nested calls with process effects and independent records. Run A1–A4 with the actual Rust dispatcher and with recording dependencies unavailable. Check both readers and the missing and duplicate cases.
Acceptance: just test

### Unit U01: T001
Paths: service/src/**, service/tests/service.rs, service/Cargo.toml, service/Cargo.lock
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#8:T001"]
    requirements = []
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "9677938a9638cc30dc7013eaded26c44a8545a9a", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/9677938a9638cc30dc7013eaded26c44a8545a9a"}]}
    goals = []
    description = "[US1] In store.rs and mcp.rs commit the private registration key and request identity with the claim. Recover the same registration after response loss, including continue, and reject conflicting or stale credentials. In terminal.rs and the same receipt owner preserve publication evidence, signal exit, byte length, truncation and non-consuming UTF-8 pages. Use service/tests/service.rs with unavailable history. Break a real registration reply, restart, verify a single claim and the unrelated caller, release, continue, missing identity, original and superseded claims. Break a command reply and check repeated and concurrent caller and observer reads, zero bytes, late terminal output, signal exit, multiple Unicode pages, the one marker effect and unchanged session after restart. Preserve remote uncertainty."
    acceptance = "Check each omitted page option, rejected release with active work, retained output after a lost reply and retirement at successful release or replacement."

### Unit U02: T002
Paths: service/**, justfile, specs/010-recording/research.md
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "4b11f630e56030f51796400d123ef2c6ebe9b242", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/4b11f630e56030f51796400d123ef2c6ebe9b242"}]}
    goals = []
    description = "[US2] Before handling any external state, capture it live and date the evidence in research.md, including disconnection, SQL blocking, lost acknowledgement and saturation. Connect the service to isolated JetStream, Bento and PostgreSQL. Add the Rust publisher and authenticated recording observations in service/src, declarative sink and versioned SQL migrations in service/recording and real service exercise in service/tests/recording.rs. Cover FR-01 through FR-04 for every current native producer. Bound unconfirmed publications. Keep recording off and temporary content private."
    acceptance = "In addition to the focused check, run the plan's real A2–A3 exercises and the direct-command portion of A1 with independent side effects, timing distributions, broker state and SQL observations. Include the lost response and retrieval cases during storage failure. No production fault injection."

### Unit U06: T006
Paths: service/**, scripts/**, justfile, Cargo.lock, specs/010-recording/**
Budget: 4h
Agent: standard
- [ ] T006 id = "T006"
    order = 2
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T013"]
    requirements = ["FR-01", "FR-02", "FR-04", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T006 acceptance"}
    goals = []
    description = "Record direct account activity and real nested tool invocations at their producers. Keep immutable event identity, parent, order and revision across retries and delayed messages."
    acceptance = "Compare the actual nested dispatcher and direct account requests with independent broker and SQL observations, including duplicate delivery and late evidence."

### Unit U07: T007
Paths: service/**, scripts/**, justfile, Cargo.lock, specs/010-recording/**
Budget: 4h
Agent: standard
- [ ] T007 id = "T007"
    order = 3
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T013", "T006"]
    requirements = ["FR-01", "FR-02", "FR-04", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T007 acceptance"}
    goals = []
    description = "Serve the history contract for scoped search, pagination, summaries, deletion, retention, overflow and assets through the Rust service and its callers."
    acceptance = "Use the owner client, CLI and session tools against the same records. Compare complete page boundaries and asset bytes with SQL. Check deletion, namespace isolation and temporary exclusion."

### Unit U03: T003
Paths: service/**, scripts/**, justfile, Cargo.lock, specs/010-recording/**
Budget: 4h
Agent: standard
- [ ] T003 id = "T003"
    order = 4
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#11:T012", "dzackgarza/chat-on-steroids#11:T013", "T006", "T007"]
    requirements = ["FR-01", "FR-02", "FR-04", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T003 acceptance"}
    goals = []
    description = "[US3] Implement FR-04 through FR-06 for live commands and the remaining producers at their actual owners, including direct account evidence from #11 and nested tools. Use the [history contract](contracts/history.md) for SQL search, history, pagination, summary, deletion and retention in the Rust service and its callers."
    acceptance = "Run complete A1 with nested calls and explicit history queries, then A4 on the real service. Prove isolation, deduplication, revision order, query completeness, overflow and asset content, delayed evidence and temporary exclusion. Check both consumers, including the independent Feature 008 reader. Exercise the real nested dispatcher in the Rust MCP service within this unit. Calls through the old TypeScript host cannot prove A1 or A4."

## Milestone v1.2: Record new commands on the designated storage and restore them
Deliverable: New commands reach the recording database through the deployed stream and SQL sink. A copy restored from the storage backup matches the source.
Inspect: Stop and restart the database around a command and find it once. Compare a separate restored database. Exercise each permitted and denied operation with the deployed roles.
Acceptance: just test

### Unit U08: T008
Paths: service/recording/**, scripts/**, systemd/**, justfile, docs/**, specs/010-recording/**
Budget: 4h
Agent: standard
- [ ] T008 id = "T008"
    order = 5
    prerequisites = ["T003", "dzackgarza/agent-conversations#8:T004", "dzackgarza/chat-on-steroids#11:T018"]
    requirements = ["FR-02", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T008 acceptance"}
    goals = []
    description = "Configure the recording stream, SQL sink, migrations and scoped producer, sink and reader permissions on the designated recording database. Connect health reporting to confirmed storage."
    acceptance = "Exercise each permitted and denied operation with the deployed roles. Compare the unconfirmed count with memory status while the database is unavailable and after recovery."

### Unit U05: T005
Paths: service/recording/**, scripts/**, systemd/**, justfile, docs/**, specs/010-recording/**
Budget: 4h
Agent: standard
- [ ] T005 id = "T005"
    order = 6
    prerequisites = ["T003", "dzackgarza/agent-conversations#8:T004", "dzackgarza/chat-on-steroids#11:T018", "T008"]
    requirements = ["FR-02", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T005 acceptance"}
    goals = []
    description = "[US3] Deploy the stream, sink, migrations, scoped broker permissions, SQL roles and monitoring of T003 on the designated storage: the database `recording` of the PostgreSQL cluster that dzackgarza/agent-conversations#8 operates. The backup is the Dropbox storage of that cluster; add no second backup. The stream keeps its files on the local disk of the serving host as a delivery buffer. Report as recording health the count of commits that the storage of the cluster has not yet confirmed (`memory status`): until that confirmation a recording exists only on the disk of the serving host. Record the settings that the systemd unit of dzackgarza/chat-on-steroids#11:T006 gives to the service. Move no old recordings: T004 imports them. State in the operating guidance that recordings from before the cutover are not in the session tool until T004 imports them."
    acceptance = "On the designated storage, verify durable writes, locking and crash recovery. Restore the recording database from the Dropbox storage of the cluster into a separate cluster and compare it with the source. With the deployed roles, the producer can only publish contributions and read the state of the consumer `sink`, the sink can only consume and write, and the reader can only read and delete recordings. A marker from a service that runs against this storage comes back through its session tool and through cos-admin. Stop the database, run a command, start the database, and find that command one time. Use no storage outside that cluster."

## Milestone v1.3: Find all retained history through the new readers after the migration
Deliverable: The owner can find prior recordings and new commands through the deployed readers after the old recording engine is removed.
Inspect: Run A5–A6 against the retained corpus and a fresh connector caller. Compare both imports and their independent inventory digests.
Acceptance: just test

### Unit U09: T009
Paths: service/**, scripts/**, src/**, docs/**, specs/**, AGENTS.md, README.md, justfile, package.json, bun.lock, systemd/**
Budget: 4h
Agent: standard
- [ ] T009 id = "T009"
    order = 7
    prerequisites = ["T003", "T005", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#11:T006"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T009 acceptance"}
    goals = []
    description = "Reconcile the retained corpus and control ledgers against the new readers before retiring the file-backed recorder. Import twice and compare independent inventory digests."
    acceptance = "Compare identifiers, hashes, counts, timestamps and representative history queries at quiescence. Resolve each discrepancy and confirm the second import adds no duplicate. Keep the original records."

### Unit U04: T004
Paths: service/**, scripts/**, src/**, docs/**, specs/**, AGENTS.md, README.md, justfile, package.json, bun.lock, systemd/**
Budget: 4h
Agent: standard
- [ ] T004 id = "T004"
    order = 8
    prerequisites = ["T003", "T005", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#11:T006", "T009"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05", "FR-06"]
    evidence = {"pending": "010-recording T004 acceptance"}
    goals = []
    description = "[US3] Use verified storage, access and recovery at the designated infrastructure owner. Complete all five migration and removal requirements and A5–A6. Independently inventory and digest the actual retained corpus and control ledgers, import twice, resolve discrepancies, reconcile at quiescence and verify the real readers and deployed service after removing the superseded runtime, file engine, startup scans, obsolete tooling and mount dependencies. Preserve original records and unrelated writers. Update the operating guidance and report removed source and the remaining storage responsibilities."
    acceptance = "Verify #8 consumer retirement against the actual replacement. Coordinate #10 refresh and verify discovery and a fresh ChatGPT caller using registration_key, cursor and max_bytes, with one session call and one exec call. All FR-01 through FR-06, A1–A6 and the result delivery requirements remain required at delivery."

<!-- itree-task-document:v1:end -->
