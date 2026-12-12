# One local ChatGPT store

This implementation plan covers [feature 008](spec.md). A researcher can close the interface, let the service update the replica and find surrounding turns in the shared archive. [Research](research.md) compares the existing exporter with the app. [The data model](data-model.md) defines the typed boundaries. The service and the existing synchronization model own the operation. No additional website client or database is needed.

## Reconcile the library (US2)

Use the existing Node SQLite replica and body parser in a one-time operator command. Read the complete library, including project directories and files absent from the manifest. Use a quiescent exporter and a local materialization of the verified archive for the actual import. Preserve the original manifest and reviews. Prove the merge against independently constructed input files and a separately queried replica. Include an older body, a newer one, a missing body with a newer list time, a temporary chat, a mismatched ID, a malformed file and an existing local placement. Verify the digest, read times, totals, repeat behavior and exit status. Any unresolved file blocks retirement.

## Run the existing synchronization without the interface (US1)

Use the authenticated Unix socket and existing event stream. Subscribe before requesting the scheduled run. Correlate the final event by the returned ID, including an event that arrives before the HTTP response. A concurrent list check must finish without absorbing this request. Preserve interactive synchronization. Use existing list pagination, body limit and delay. Test through the service with a local backend fixture and real SQLite. Observe the requested pages, body calls, activity log, stdout and exit status independently. Cover a remaining queue, expired credentials, no listener and a failed read. Use the existing test pause injection for fixtures.

## Switch readers and retire the library (US3 and US4)

Coordinate with [collector issue 4](https://github.com/dzackgarza/agent-conversations/issues/4). Verify the read-only WAL reader against committed changes with the service open and closed. Require the published search and metadata checks in US3. Preserve archive inputs. Retire startup import and the temporary command only after reconciliation and consumer proof. Convert spike fixtures to replica subsets and update feature 003 at the points listed in FR-013. Inspect the actual enabled units and verify the socket, service restart setting, hourly timer and scheduled run. Validate website ownership against the inventory in research.md.

## Acceptance

During editing run one named case or small script with `just test-script FILE [CASE]` under the repository limit. Retain the selector, elapsed time, status and logs in the run. Workflow checkpoints own compilation and wider checks. The live import and scheduled run are separate operational checks. Use the account's actual queue and the limits in FR-002. Reuse the collector's verified transfer receipts and the Control Plane unit receipt. Keep secrets and transcript content out of public evidence. This follows the constitution's independent observation rule and preserves the existing user session.
