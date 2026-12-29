# One local ChatGPT store

This implementation plan covers [feature 008](spec.md). A researcher can close the interface, let the service update the replica and find surrounding turns in the shared archive. [Research](research.md) compares the existing exporter with the app. [The data model](data-model.md) defines the typed boundaries. The service and the existing synchronization model own the operation. No additional website client or database is needed.

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/008-canonical-chatgpt-store/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

The [collector correction](https://github.com/dzackgarza/agent-conversations/issues/4#issuecomment-8038738654) places the independent reader in [the memory database](https://github.com/dzackgarza/agent-conversations/blob/main/specs/002-memory-database/tasks.md). T005 uses its installed T018 result, including the T016 ChatGPT replica reader. Apply all FR-008–011 receipts before T006 retires the importer. Preserve the original scripts/chat-sync.ts checks against the actual owner. The operator command in T007 is the Rust `just chat-sync` supplied by #11 T013. Preserve the original manifest, command results and interactive operation throughout.

## Reconcile the library (US2)

Use the existing Node SQLite replica and body parser in a one-time operator command. Read the complete library, including project directories and files absent from the manifest. Use a quiescent exporter and a local materialization of the verified archive for the actual import. Preserve the original manifest and reviews. Prove the merge against independently constructed input files and a separately queried replica. Include an older body, a newer one, a missing body with a newer list time, a temporary chat, a mismatched ID, a malformed file and an existing local placement. Verify the digest, read times, totals, repeat behavior and exit status. Any unresolved file blocks retirement.

## Run the existing synchronization without the interface (US1)

Use the authenticated Unix socket and existing event stream. Subscribe before requesting the scheduled run. Correlate the final event by the returned ID, including an event that arrives before the HTTP response. A concurrent list check must finish without absorbing this request. Preserve interactive synchronization. Use existing list pagination, body limit and delay. Use the real socket, process and SQLite for local assertions. Verify upstream outcomes only from live service activity and stored results. Retain the run IDs and corresponding request records.

## Switch readers and retire the library (US3 and US4)

Coordinate with [collector issue 4](https://github.com/dzackgarza/agent-conversations/issues/4). Verify the read-only WAL reader against committed changes with the service open and closed. Require the published search and metadata checks in US3. Preserve archive inputs. Retire startup import and the temporary command only after reconciliation and consumer proof. Convert spike fixtures to replica subsets and update feature 003 at the points listed in FR-013. Inspect the actual enabled units and verify the socket, service restart setting, hourly timer and scheduled run. Validate website ownership against the inventory in research.md.

## Acceptance

During editing run one named case or small script with `just test-script FILE [CASE]` under the repository limit. Retain the selector, elapsed time, status and logs in the run. Workflow checkpoints own compilation and wider checks. The live import and scheduled run are separate operational checks. Use the account's actual queue and the limits in FR-002. Reuse the collector's verified transfer receipts and the Control Plane unit receipt. Keep secrets and transcript content out of public evidence. This follows the constitution's independent observation rule and preserves the existing user session.
