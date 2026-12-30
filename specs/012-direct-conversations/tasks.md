# Issue 11 delivery [dzackgarza/chat-on-steroids#11](https://github.com/dzackgarza/chat-on-steroids/issues/11)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `012-direct-conversations`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Send a direct request and recover its answer with the viewer closed
Deliverable: A caller can find the right account and branch, start a direct conversation and retrieve the exact final answer after reconnecting.
Inspect: Close the viewer, select a cached branch and attachment, send a disposable request and inspect the stream and durable receipt. Exercise the actual one-shot caller, repeat the winning decision and verify release.
Acceptance: just test

### Unit U01: T001
Paths: service/src/**, service/tests/**, service/Cargo.toml, service/Cargo.lock
Budget: 1h
Agent: standard
- [x] T001 id = "T001"
    order = 0
    prerequisites = ["dzackgarza/chat-on-steroids#8:T001", "dzackgarza/chat-on-steroids#23:T015"]
    requirements = ["FR-09", "FR-10"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "8f453c64e69933e8a4f5a569542cce25ef058b50", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/8f453c64e69933e8a4f5a569542cce25ef058b50"}]}
    goals = []
    description = "[US3] Supply the offline account, list, projects, project, status and search operations of FR-09–10 on the existing Unix socket in the Rust service. Use main.rs, chat.rs and the version 6 database."
    acceptance = "Verify via `just test-account` with service/tests/account.rs and real openReplica output. Compare authenticated results with the independent writer including page boundaries, local placement and pinning, archived, removed and temporary records, FTS, status, stale state and absent IDs. Verify zero upstream calls, key continuity, origin and credential denials, missing session and cache, expired session, isolation, version mismatch, writer updates, restart and listener release. Keep Core usable on account failure. Isolate other process fixtures."

### Unit U02: T002
Paths: service/**, scripts/**, justfile, specs/003-browser-chat/**
Budget: 1h
Agent: standard
- [x] T002 id = "T002"
    order = 1
    prerequisites = ["T001", "dzackgarza/chat-on-steroids#23:T016"]
    requirements = ["FR-10"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "96defc6843836c9d0bb63db79bc49dc8e815be47", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/96defc6843836c9d0bb63db79bc49dc8e815be47"}]}
    goals = []
    description = "[US3] Complete the cached graph and asset side of FR-10 in service/src/chat and the private read interface."
    acceptance = "Use `just test-chat-graph` with a real retained graph, branches, message versions, visible structured content, cached attachments, missing and conflicting data, updates, clearing and concurrent readers. Compare independently against the original stored body and known visible results. Verify the cache-only cases of #27 including zero provider access across restart, scroll, search and navigation. Preserve the Feature 008 direct reader."

### Unit U03: T003
Paths: service/**, scripts/**, src/main/browser-chat/**, justfile, specs/003-browser-chat/**, docs/**
Budget: 1h
Agent: standard
- [x] T003 id = "T003"
    order = 2
    prerequisites = ["T002", "dzackgarza/chat-on-steroids#5:T001"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-05", "FR-06", "FR-07", "FR-11"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "360e74a45f484fd103a8b8ede99917f0b40e1838", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/360e74a45f484fd103a8b8ede99917f0b40e1838"}]}
    goals = []
    description = "[US1] [US2] Deliver the direct authenticated sender, stream, durable receipt, private status and result, stop and recovery owners for one authorized caller under FR-01–03 and FR-05–07. Establish common budget and scoped holds under FR-11 at the first remote call."
    acceptance = "Verify through `just test-chat-send`, the coend stream and stored answer, upstream marker cases, retained sanitized observed records and real private sends. Exercise actual renewal, unavailable session, active generation, lost status, disconnected stream, ordinary restart and evidence of acceptance without replay. Check real personalized temporary isolation and the #11 marker, missing answer and diagnostic cases. Update and check the sender and message models with TLC. Retain actual account claim and timing evidence. Apply #12 evidence at the producer."

### Unit U04: T004
Paths: service/**, scripts/**, src/**, specs/**, docs/**, justfile
Budget: 1h
Agent: standard
- [x] T004 id = "T004"
    order = 3
    prerequisites = ["T003", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T001"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-04", "FR-05"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "b7ebccede8d4e23e248ab5faa0f738f5807d8def", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/b7ebccede8d4e23e248ab5faa0f738f5807d8def"}]}
    goals = []
    description = "[US1] Expose independent MCP one-shot execution, continuation and explicit release under FR-01–05 with the same owner."
    acceptance = "Use `just test-chat-worker` with a local MCP workspace call. Exercise full final result comparison, interrupted retrieval by the original caller, transient status failure and temporary uncertainty after exit. Verify the deferred review reaches a verdict by a caller decision in the original Temporary Chat. Demonstrate concurrent callers, denial, stale parent, conflicts, duplicates, privacy, resource release and #28 caller consumption. No application verdict."

## Milestone v1.2: Manage and synchronize account conversations from the command line
Deliverable: An operator can search, update and resume a conversation through private commands while the stored replica stays current.
Inspect: Run the US2 caller table without a viewer. Exercise the signed-in scheduled synchronization through the body cap. Compare actual IDs, status, request counts, stored changes and recovery with the independent account record.
Acceptance: just test

### Unit U5a: T007
Paths: service/src/chat.rs, service/src/chat/queries.rs, service/src/chat/replica.rs, service/src/chat/replica.sql, service/src/chat/budget.rs, service/src/chat/send.rs, service/src/chat/send/delivery.rs, service/src/chat/send/transport.rs, service/src/chat/send/mutation.rs, service/src/chat/send/sync.rs, service/tests/chat_recovery.rs, scripts/chat-manage.py, justfile, docs/chatgpt-backend-api.md, specs/003-browser-chat/machines/Mutation.*, specs/003-browser-chat/machines/CachedRecord.*
Budget: 1h
Agent: standard
- [x] T007 id = "T007"
    order = 4
    prerequisites = ["T004"]
    requirements = ["FR-11"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "98ba46750713b27e4e804fd85b0b005d07f1f956", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/98ba46750713b27e4e804fd85b0b005d07f1f956"}]}
    goals = []
    description = "[US3] from T005. After T004, move the management commands in scripts/chat-manage.py and justfile to the Rust private operation endpoint. Use an independently confirmed disposable saved conversation in the authorized account for the project check. Establish its identity from the matching operation, outgoing message and authoritative conversation record before acting. Preserve uncertain receipts and request counts without resubmission. Do not use a scheduled list scan, an inactive flag or a guessed target to establish identity."
    acceptance = "Extend service/tests/chat_recovery.rs so private `just test-commit` checks the management case through `just test-chat-recovery` and checks its retained live evidence at the commit. Fail on missing, failed or stale evidence. Keep signed-in operations out of the hook. Require the real CLI to reject an expired session without upstream effects and to preserve the disposition of an unresolved operation. For the same check require signed-in `just live-chat-projects` evidence on that verified target. Compare CLI results and replica changes with independent upstream evidence for rename, archive and unarchive, pin and unpin, project creation and listing, move, refusal to delete a nonempty project without consent, removal from a project and authorized deletion. Exercise selection and any other observed management actions through their existing private callers. An accepted but unconfirmed action fails the success check. Match repeated operation IDs to the original effects across restart. This establishes the FR-11 mutation and CLI clauses. It lands with the version 6 writer, account checks, request accounting and project paging used by these operations. T003 already provides direct sends and receipts. No scheduled sync route or binary is needed here."

### Unit U5b1: T012
Paths: service/src/chat.rs, service/src/chat/**, service/src/main.rs, service/src/config.rs, service/src/store.rs, service/src/mcp.rs, service/tests/chat_recovery.rs, service/tests/common/**, scripts/chat-list.py, src/main/browser-chat/**, src/main/chatgpt-backend.ts, src/main/chatgpt-request-pacer.ts, justfile, docs/chatgpt-backend-api.md, specs/003-browser-chat/machines/**
Budget: 1h
Agent: standard
- [x] T012 id = "T012"
    order = 5
    prerequisites = ["T007"]
    requirements = ["FR-09", "FR-10", "FR-11"]
    evidence = {"resolved": [{"kind": "commit", "repository": "dzackgarza/chat-on-steroids", "sha": "39d84ee31eaeb81b77345076efb8f89bbf0270e0", "url": "https://github.com/dzackgarza/chat-on-steroids/commit/39d84ee31eaeb81b77345076efb8f89bbf0270e0"}]}
    goals = []
    description = "[US3] from T008. After T007, make private account operations use the version 6 writer and shared request budget for confirmed changes. In service/src/chat.rs and service/src/chat, supply the authenticated Unix socket and Windows loopback in contracts/runtime.md. Connect scripts/chat-list.py to that service for activity and to the same database for offline reads. Complete the account controls, cached reads, change detection, incremental refresh and history admission that the scheduled caller will consume."
    acceptance = "Extend service/tests/chat_recovery.rs and justfile. Acceptance is private `just test-commit` passing the account case through `just test-chat-recovery` and checking the matching signed-in observations through `just _management-evidence`. Extend the existing `just live-chat-projects` case outside the hook to cover these account operations with the disposable target and the existing T003 sender. Bind all affected service, test and CLI inputs. Reject missing, failed or stale results. Verify separate private, MCP and administrative credentials, authorized renewal, isolated account switching, expired access, distinct FR-09 failures and valid empty results, independent Core commands, local placement and pins, drafts, explicit clearing and imported history. Require zero attributable upstream requests for every FR-10 cached read under normal, offline and held conditions across restart. Compare a real external change against the refreshed graph and prove unchanged bodies are reused. Check the five-minute list check from actual timing records and incremental resumption on an authorized trigger without restarting an incomplete scan. Check the incomplete list refusal separately against retained real evidence and a populated replica for no inferred deletion. Compare independent transport counts by class and cause with the service ledger. Check coalescing, execution and recovery priority, pauses of at least 500 ms after a page and five seconds after a body, other class pacing, typed scoped restrictions, actual deadlines and unaffected operations across restart under #27. Use recorded long holds without inducing limits. Run TLC for changed models. This proves FR-09, FR-10 and the reusable FR-11 behavior. T001–T003 and T007 already supply private account access, graph reads, direct sending, history requests and the writer. These callers can exercise the account case without the scheduled binary, subscription, systemd units or a full-cap run. Keep all references to the scheduled client and its live selector in T013."

### Unit U5b2: T013
Paths: service/src/bin/chat-sync.rs, service/src/chat.rs, service/src/chat/queries.rs, service/src/chat/replica.rs, service/src/chat/replica.sql, service/src/chat/send.rs, service/src/chat/send/delivery.rs, service/src/chat/send/mutation.rs, service/src/chat/send/organize.rs, service/src/chat/send/sync.rs, service/src/chat/send/transport.rs, service/tests/chat_recovery.rs, service/tests/common/**, scripts/chat-list.py, scripts/chat-log.ts, scripts/chat-sync.ts, scripts/test-chat-sync.ts, src/main/browser-chat/service.ts, src/main/browser-chat/sync.ts, systemd/chat-on-steroids-sync.service, systemd/chat-on-steroids-sync.timer, service/Cargo.toml, Cargo.lock, justfile, docs/chatgpt-backend-api.md, specs/003-browser-chat/machines/ListRead.*, specs/003-browser-chat/machines/SyncCheck.*, specs/003-browser-chat/machines/CachedRecord.*
Budget: 1h
Agent: standard
- [x] T013 id = "T013"
    order = 6
    prerequisites = ["T012"]
    requirements = ["FR-11"]
    evidence = {"pending": "012-direct-conversations T013 acceptance"}
    goals = []
    description = "[US3] from T008. After T012, deliver one complete scheduled synchronization through the cap on the integrated service. Land service/src/bin/chat-sync.rs, its authenticated event subscription, scheduled replica writes and the systemd entry point together. In service/tests/chat_recovery.rs and justfile require private `just test-commit` to pass `just test-chat-recovery` and validate the matching signed-in `just live-chat-sync` result through `just _chat-evidence sync`. In the local case validate the candidate user units with systemd and check their effective settings. Fail unless chat-on-steroids-sync.timer runs hourly with Persistent=true and targets chat-on-steroids-sync.service, whose working directory and ExecStart invoke this checkout's `just chat-sync`. That recipe runs the built service/src/bin/chat-sync.rs. The command and the units need no service of the desktop app."
    acceptance = "Exercise that command in the isolated profile. No installation or wait for an hourly tick. One real `just chat-sync` run in the signed-in isolated profile makes the records of the signed-in case. `just live-chat-sync-run` starts the service, does that one run and then starts one synchronization of a partly read project, whose first two bodies are the records of the incremental work. `just live-chat-sync` audits the retained records of that completed run, sends no request to ChatGPT and stays in the tier 2 limit of 15 minutes. In that audit independently observe exactly one subscription before one scheduled POST and match its receipt and terminal ID to provider requests and responses, the ledger, version 6 commits, GET /api/account and the offline direct reader. Check complete ordinary, archived and project traversal, including membership, with more eligible records than the cap. Require exactly 100 distinct changed or missing body reads and positive remaining work retained for resumption. Each successful read has a matching committed record and counts in `read`. Each read that ChatGPT refuses for that conversation has its recorded state of FR-11 and does not end the run. Verify pauses from completion of at least 500 ms between pages and five seconds between bodies. A refused list, a refused session, a limit, an interruption or a partial operation fails the success check. In the local case refuse one body and require the next bodies, the recorded state, no second read of the refused conversation in the next run and a read after its list entry changes. Verify the scheduled path uses T012 admission, priority, hold and coalescing behavior and that subsequent incremental work uses the retained pending identities and reuses unchanged bodies. Preserve the independent refusal and account checks. Check the applicable T012 and T007 signed-in results through `just _chat-evidence projects` on the integrated inputs. Reject missing, failed or stale results. Keep all signed-in operations outside the hook. Run TLC for changed models. This establishes the scheduled FR-11 obligation using T012's account operations, T007 history requests and the T003 sender. It can land before T009 conversation commands and T006 installed verification. Require `just chat-sync` to run the built program, and to fail with an error when that program is missing. Require one JSON line with id, listed, read, remaining, elapsedMs and error. When no service answers, and when the event stream closes before the end of the run, require that error in the line and a failure exit. When bodies remain and the run has no other error, require a null error and a success exit. Verify that the command and its user units need no service of the desktop app."

### Unit U5c: T009
Paths: service/src/chat.rs, service/src/chat/**, service/src/control.rs, service/src/store.rs, service/src/main.rs, service/src/recording.rs, service/src/mcp.rs, service/tests/chat_recovery.rs, service/tests/common/**, scripts/chat-list.py, scripts/tests/test_chat_list.py, scripts/chat-backend.ts, scripts/live-browser-chat-send.ts, src/main/browser-chat/**, src/main/bridge.ts, justfile, docs/chatgpt-backend-api.md, docs/agents/driving-chats.md, docs/agents/steward.md, docs/justfile.md, AGENTS.md, FANOUT-SCHEDULE.md, specs/003-browser-chat/machines/**
Budget: 1h
Agent: standard
- [x] T009 id = "T009"
    order = 7
    prerequisites = ["T013"]
    requirements = ["FR-06", "FR-07"]
    evidence = {"pending": "012-direct-conversations T009 acceptance"}
    goals = []
    description = "[US2] from T005. After T013, move ordinary conversation callers and the commands of the US2 table in justfile to the direct service. Complete FR-06 and ordinary FR-07."
    acceptance = "Extend service/tests/chat_recovery.rs so private `just test-commit` checks the ordinary recovery case through `just test-chat-recovery` and checks its retained live evidence at the commit. Fail on missing, failed or stale evidence. Keep signed-in operations out of the hook. Require signed-in `just live-chat-recovery` evidence for the same check. Compare new and existing turns including an externally opened conversation, power, model, attachment, branch, edit, retry and regenerate with the actual upstream graph and selected parent. Verify preparation has ended before dispatch, streamed content, tool evidence, typed errors, reconciliation and resume under the stated limits. Lose a subscription and stop the selected live generation. Distinguish all four stop results using independent termination evidence. Exercise an actual interruption, interrupt and continue, timeout, lost delivery evidence and restart during execution. Match receipts, recovered complete results, cached messages and actual effects by exact identity. Require one provider send per authorized operation and no successor on uncertainty. These callers use T013 accounting and cache writes and can complete without a configured driver or schedule. This establishes ordinary delivery and recovery. In the common sender, replay the retained no-progress transport observations through the actual service boundary: EOF without terminal evidence, 200 with zero new admitted events at the same offset, and definitive resume refusal or exhaustion. Verify every actual resume counts against the original operation-wide bound across restart; typed read/decode/provider errors retain their safe source diagnostic. Compare a genuinely advancing resume and matching final result. No unknown observation becomes a new send. Run each command of the US2 table in a terminal with no viewer and no ChatGPT tab. Require `just chats` to show the chats that work now or changed recently, also a chat that another client opened, each with its state, last activity, model and length. Require `just new` to give the identity of the new chat. Require `just say` to send in a chat whose turn has ended. While a turn runs, and while its end is not established, require a refusal, no provider send and no message kept for later. Require `just state` to give the last evidenced state at ChatGPT, the state of the observation and the availability of the answer as separate facts. Require `just who` to give the owning execution, or the fact that none does. Require `just interrupt` to give the stop result first, to send after stopped and after already ended, and to send nothing and say so after unconfirmed and after unavailable. Require `just revive` to recover the observation of the last operation in the chat and then to follow the rule of `say`, also in a chat that has no earlier operation of this service. With no service, require each command to say so and to exit with an error, except the explicit offline read of `just chats`. Close the terminal during a turn and require the complete result from its receipt. Run TLC for changed models."

## Milestone v1.3: Run scheduled and driven work from the Rust execution owner
Deliverable: Scheduled and driven callers use one execution owner. An accepted invocation survives interruption, and the current claimant can read its result after a successor takes over.
Inspect: Run the scheduled, driven and one-shot successor cases of quickstart.md. Compare the occurrence and claim before and after a competing tick, and check the refusal of stale and unrelated claims.
Acceptance: just test

### Unit U15: T015
Paths: service/src/**, service/tests/chat_recovery.rs, service/tests/chat_worker.rs, service/tests/common/**, service/tests/watchdog.rs, scripts/scheduled-work.mjs, scripts/driven-tasks.mjs, scripts/live-scheduled-work.mjs, scripts/live-driven-tasks.mjs, scripts/workstream_watchdog.py, scripts/test_workstream_watchdog.py, src/main/scheduled/**, src/main/driven/**, src/main/bridge.ts, src/main/headless.ts, src/main/workstreams.ts, justfile, docs/chatgpt-backend-api.md, docs/scheduled-work-states.md, docs/agents/steward.md, specs/003-browser-chat/machines/**, specs/005-workstream-completion-release/machines/**
Budget: 4h
Agent: standard
- [ ] T015 id = "T015"
    order = 8
    prerequisites = ["T009", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#29:T048"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-05", "FR-06", "FR-07", "FR-11"]
    evidence = {"pending": "012-direct-conversations T015 acceptance"}
    goals = []
    description = "Move schedule arithmetic, timer signals, scheduled callers and local administration to the Rust execution owner. Carry the temporary-run semantics of #29 T048 across the move."
    acceptance = "Run one-run, same-chat and restart against the migrated caller. Compare the occurrence and claim before and after a competing tick. Changing, disabling or deleting the task preserves recovery of the accepted invocation."

### Unit U16: T016
Paths: service/src/**, service/tests/chat_recovery.rs, service/tests/chat_worker.rs, service/tests/common/**, service/tests/watchdog.rs, scripts/scheduled-work.mjs, scripts/driven-tasks.mjs, scripts/live-scheduled-work.mjs, scripts/live-driven-tasks.mjs, scripts/workstream_watchdog.py, scripts/test_workstream_watchdog.py, src/main/scheduled/**, src/main/driven/**, src/main/bridge.ts, src/main/headless.ts, src/main/workstreams.ts, justfile, docs/chatgpt-backend-api.md, docs/scheduled-work-states.md, docs/agents/steward.md, specs/003-browser-chat/machines/**, specs/005-workstream-completion-release/machines/**
Budget: 4h
Agent: standard
- [ ] T016 id = "T016"
    order = 9
    prerequisites = ["T009", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#29:T048"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-05", "FR-06", "FR-07", "FR-11"]
    evidence = {"pending": "012-direct-conversations T016 acceptance"}
    goals = []
    description = "Connect the driven caller and its external controls to the same execution owner. Distinguish the configured next message after healthy work from recovery of an interrupted invocation."
    acceptance = "Run steps, stop and done with the real connector. Compare authorized effects, held requests, independent admissions and the no-progress case with its progressing neighbour."

### Unit U17: T017
Paths: service/src/**, service/tests/chat_recovery.rs, service/tests/chat_worker.rs, service/tests/common/**, service/tests/watchdog.rs, scripts/scheduled-work.mjs, scripts/driven-tasks.mjs, scripts/live-scheduled-work.mjs, scripts/live-driven-tasks.mjs, scripts/workstream_watchdog.py, scripts/test_workstream_watchdog.py, src/main/scheduled/**, src/main/driven/**, src/main/bridge.ts, src/main/headless.ts, src/main/workstreams.ts, justfile, docs/chatgpt-backend-api.md, docs/scheduled-work-states.md, docs/agents/steward.md, specs/003-browser-chat/machines/**, specs/005-workstream-completion-release/machines/**
Budget: 4h
Agent: standard
- [ ] T017 id = "T017"
    order = 10
    prerequisites = ["T009", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#29:T048"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-05", "FR-06", "FR-07", "FR-11"]
    evidence = {"pending": "012-direct-conversations T017 acceptance"}
    goals = []
    description = "Return a one-shot answer to the current execution claim after a successor takes over. Use the same observation, reconciliation and delivery evidence for all status callers."
    acceptance = "Exercise the FR-05 successor with a real Temporary Chat. Inspect the full final answer under the original run_id, stale and unrelated claims, missing capture and status reads with zero extra provider calls. Check the OneShot model."

### Unit U5d: T010
Paths: service/src/**, service/tests/chat_recovery.rs, service/tests/chat_worker.rs, service/tests/common/**, service/tests/watchdog.rs, scripts/scheduled-work.mjs, scripts/driven-tasks.mjs, scripts/live-scheduled-work.mjs, scripts/live-driven-tasks.mjs, scripts/workstream_watchdog.py, scripts/test_workstream_watchdog.py, src/main/scheduled/**, src/main/driven/**, src/main/bridge.ts, src/main/headless.ts, src/main/workstreams.ts, justfile, docs/chatgpt-backend-api.md, docs/scheduled-work-states.md, docs/agents/steward.md, specs/003-browser-chat/machines/**, specs/005-workstream-completion-release/machines/**
Budget: 4h
Agent: standard
- [ ] T010 id = "T010"
    order = 11
    prerequisites = ["T009", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#29:T048", "T015", "T016", "T017"]
    requirements = ["FR-01", "FR-02", "FR-03", "FR-05", "FR-06", "FR-07", "FR-11"]
    evidence = {"pending": "012-direct-conversations T010 acceptance"}
    goals = []
    description = "[US2] from T005. After T009, move the scheduled and driven callers, the schedule arithmetic, the timer signal and their external controls in scripts/scheduled-work.mjs, scripts/driven-tasks.mjs and justfile to the same Rust execution owner. Move the temporary runs that dzackgarza/chat-on-steroids#29:T048 completes with their behavior and live checks. The recovery of an accepted same-chat run in its conversation continues after a change, a disable or a delete of its task (001 spec.md, \"Edge Cases\"), and does not use the changed prompt. Give the present claim of the requester's execution access to its one-shot invocations under FR-05, and state that rule in `Owner` and `Authorized` of `specs/003-browser-chat/machines/OneShot.tla`."
    acceptance = "Extend service/tests/chat_recovery.rs so private `just test-commit` checks the configured continuation case through `just test-chat-recovery` and checks its retained live evidence at the commit. Fail on missing, failed or stale evidence. Keep signed-in operations out of the hook. Require live evidence through `node scripts/live-scheduled-work.mjs --live one-run`, its same-chat and restart scenarios (001 V16 and V13) and `node scripts/live-driven-tasks.mjs --live steps` with stop and done scenarios against these migrated callers. Compare actual accepted operations, claims and tool effects with the occurrence and driver records. A healthy result permits one configured next message only for continuing work. Recover an interrupted occurrence as the original invocation across a competing tick and restart. Exercise driven interruption and continuation separately. Pause, stop, cancel and release must prevent unauthorized effects. Check concurrent ordinary work, denied operations, current permissions, #5 generation fences and #12 attribution. Fail on an extra send, a fabricated occurrence or a competing recovery. This completes the FR-07 delivery-policy distinction. Both modes consume T009 recovery and can pass with the existing conversation intact. Use the same current operation evidence for one-shot agents status, private outcome, scheduled and driven status: immediately distinguish lost observation/reconciliation, held requests, last known provider state and unavailable final result even with previous tool calls. Preserve the exact original invocation; a COMPLETE flag without the final record cannot authorize replay, recovery of a successor or success. Assert identical facts and no additional provider calls from status reads. Exercise the retained no-progress sequence and its genuinely progressing neighbor under the migrated consumers. Verify the independent one-shot and migrated ordinary/scheduled/driven admission paths share request accounting but not a broker-wide active-chat cap; a retained unresolved one-shot does not block a distinct authorized invocation. Use the isolated service admission case beyond the former cap, including different callers, with exact claim capacity and idempotency controls; reuse live request evidence without deliberately inducing a provider limit. Exercise the successor case of FR-05 with a real Temporary Chat that has commentary, tool calls and a final answer: end the requester before it reads the answer, continue its workstream, and compare the complete answer that the successor reads by the same run_id with the upstream final message. Verify the refusal of the retired claim and of another execution, the exact state of an answer that was never captured or that a service exit removed, and that no other invocation starts. Run TLC for changed models."

## Milestone v1.3b: Continue external work across a full conversation
Deliverable: An accepted invocation survives a switch to a successor conversation. Only the current claimant can act or retrieve its result.
Inspect: Fill a disposable conversation and verify exactly one replacement, the original invocation and rejection of the old claim. Exercise failed replacement separately.
Acceptance: just test

### Unit U5e: T011
Paths: service/src/**, service/tests/chat_recovery.rs, service/tests/common/**, service/tests/watchdog.rs, scripts/live-chatgpt-workstream.mjs, scripts/live-driven-tasks.mjs, scripts/live-scheduled-work.mjs, scripts/driven-tasks.mjs, scripts/scheduled-work.mjs, scripts/workstream_watchdog.py, scripts/test_workstream_watchdog.py, src/main/workstreams.ts, src/main/bridge.ts, src/main/scheduled/**, src/main/driven/**, justfile, docs/chatgpt-backend-api.md, docs/scheduled-work-states.md, docs/workstream-execution-contract.md, docs/agents/driving-chats.md, AGENTS.md, docs/agents/steward.md, specs/003-browser-chat/machines/**, specs/005-workstream-completion-release/machines/**
Budget: 4h
Agent: standard
- [ ] T011 id = "T011"
    order = 12
    prerequisites = ["T010", "dzackgarza/chat-on-steroids#5:T001", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#6:T002"]
    requirements = ["FR-08"]
    evidence = {"pending": "012-direct-conversations T011 acceptance"}
    goals = []
    description = "[US2] [US3] from T005. After T010, complete FR-08 for external workflow controls and all migrated consumers in service/src/control.rs and justfile."
    acceptance = "Extend service/tests/chat_recovery.rs so private `just test-commit` checks the replacement case through `just test-chat-recovery` and checks its retained live evidence at the commit. Fail on missing, failed or stale evidence. Keep signed-in operations out of the hook. Require `node scripts/live-chatgpt-workstream.mjs --live` against the direct service for the same check. Follow quickstart.md with a genuinely full disposable chat. Use existing records only for the long lead-up. Confirm exhaustion independently from a timeout, hold or lost stream. Verify one external bootstrap into a fresh conversation, the same execution, a newly authorized holder reading the actual Spec Kit run and continuing the assignment, rejection of the predecessor and matching receipts and effects. Exercise failed replacement separately with no second accepted send, duplicate claim or invented completion. Check the current route across ordinary, scheduled and driven recovery, including later same-chat delivery. Compare the actual calls and recorder evidence under #5 and #12. This lands on the T010 callers with no dependency on T006 retirement. Require FR-06 to FR-11 on the combined result. Keep valid earlier evidence and recheck every affected clause on this integration. Run TLC for changed models."

## Milestone v1.4: Use the direct conversation service from the remaining clients on Linux
Deliverable: The ordinary, scheduled, driven and one-shot callers use the running service, which starts from its systemd unit. The older hosts can then be removed.
Inspect: Exercise the four callers and compare real results with their receipts. Check a clean start and restart on Linux with one private listener, and verify the owner and the session after reconnect.
Acceptance: just test

### Unit U14: T014
Paths: service/**, src/**, scripts/**, specs/**, docs/**, justfile, systemd/**, extension/**, .github/**, AGENTS.md, README.md, FANOUT-SCHEDULE.md, MIGRATION-TO-REMOTE-RACK.md, package.json, bun.lock, electron-builder.yml
Budget: 4h
Agent: standard
- [ ] T014 id = "T014"
    order = 13
    prerequisites = ["T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#23:T021"]
    requirements = ["FR-12"]
    evidence = {"pending": "012-direct-conversations T014 acceptance"}
    goals = []
    description = "Move the remaining direct conversation consumers to the live service with #5, #7, #8, #10, #12 and #23. Expose the working caller paths before the obsolete hosts are removed."
    acceptance = "Exercise the ordinary, scheduled, driven and one-shot callers and compare real results with their receipts. Verify chat, administration and recorded identities with the replacement routes available to #8 T003."

### Unit U18: T018
Paths: service/**, src/**, scripts/**, specs/**, docs/**, justfile, systemd/**, extension/**, .github/**, AGENTS.md, README.md, FANOUT-SCHEDULE.md, MIGRATION-TO-REMOTE-RACK.md, package.json, bun.lock, electron-builder.yml
Budget: 3h
Agent: standard
- [ ] T018 id = "T018"
    order = 14
    prerequisites = ["T014"]
    requirements = ["FR-12"]
    evidence = {"pending": "012-direct-conversations T018 acceptance"}
    goals = []
    description = "Supply the Linux systemd service unit and installation step with the socket, listener and recording settings needed by the running service."
    acceptance = "Check a clean start and restart on Linux with one private listener. Record the settings used by #12 T005. Verify the owner and the session after reconnect."

## Milestone v1.5: Use the installed direct clients after the old hosts retire
Deliverable: The owner can restart the installed service and use the packaged clients and connector against the same account, with no dependency on the retired runtime.
Inspect: Run just live-agent-one-shot and just test-chat-installed on the required hosts. Inspect listeners, renewed session, live workspace read, full final result and attribution. Check independent admissions and the absence of the superseded runtime.
Acceptance: just test

### Unit U06: T006
Paths: service/**, src/**, scripts/**, specs/**, docs/**, justfile, systemd/**, extension/**, .github/**, AGENTS.md, README.md, FANOUT-SCHEDULE.md, MIGRATION-TO-REMOTE-RACK.md, package.json, bun.lock, electron-builder.yml
Budget: 4h
Agent: standard
- [ ] T006 id = "T006"
    order = 15
    prerequisites = ["T011", "dzackgarza/chat-on-steroids#12:T003", "dzackgarza/chat-on-steroids#12:T005", "dzackgarza/chat-on-steroids#8:T003", "dzackgarza/chat-on-steroids#23:T021", "T014", "T018"]
    requirements = ["FR-12"]
    evidence = {"pending": "012-direct-conversations T006 acceptance"}
    goals = []
    description = "[US1] [US2] [US3] Finish FR-12 and the complete issue acceptance after the new callers are live. Move remaining consumers with #5, #7, #8, #10, #12 and #23. Retire all superseded implementations, resources and tests specified in #11. Leave `src/main/browser-chat` and its host, the administrative consumers of `src/main/ipc.ts` and each owner control route of `src/main/bridge.ts` that is still in use to dzackgarza/chat-on-steroids#8:T003. Add the systemd unit of the Rust service for Linux and its installation step. Update Features 001–005, documentation, machine models and installation at their owners."
    acceptance = "Run TLC for changed models. Run `just live-agent-one-shot` with the connector and its present schema. Verify progress, a real ChatGPT workspace read and the complete final result. Verify `just test-chat-installed` on Linux with the running Rust service, renewed session, listener and process observations, caller matrix, the hourly synchronization and the connector with its present schema. Use a host where the TypeScript chat service does not listen on the same private socket. #7 owns the packaged clients, native Core on each supported host and Windows Desktop. [Feature 008](../008-canonical-chatgpt-store/tasks.md) T008 owns the hourly timer on the owner's laptop. #10 owns the connector refresh. Verify actual attribution, replay, independent features, privacy and uninterrupted unrelated work. Measure removals and inspect deployment for legacy dependencies. No CI dependency during the refactor. Repeat the shared observation-loss and no-progress status cases of T009/T010 on the actual installed caller surfaces; verify no independent legacy liveness/retry store remains. Remove the legacy global multiAgent.maxWorkers configuration, UI, slot accounting/reservation, NO_FREE_SLOT admission and waiting guidance with the retired broker; verify the installed caller paths have no replacement global active-chat cap. Preserve existing per-workstream claim capacity and account-aware pacing/holds; repeat the independent admission case of T010 and verify actual migrated one-shot callers. At final acceptance also verify the actual installed packaged Rust clients, native Core on each supported host and Windows Desktop against #7, and the refreshed ChatGPT connector from #10. Keep the present-schema checks and the new connector observations separately."

<!-- itree-task-document:v1:end -->
