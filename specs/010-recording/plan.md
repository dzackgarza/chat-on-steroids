# Record service activity without gating execution

Work on main against [#12](spec.md) in the Rust 2024 service. Use the [ownership decisions](research.md), [identities](data-model.md) and interfaces for [callers](contracts/recording.md) and [history](contracts/history.md). Keep local claim changes in the existing SQLite transaction. Use maintained Rust JetStream and PostgreSQL clients. Keep the sink declarative. The infrastructure owner is dzackgarza/agent-conversations. The designated storage is the database `recording` of the PostgreSQL cluster that dzackgarza/agent-conversations#8 operates. T005 deploys the stream, sink, migrations, SQL roles and monitoring there. Backup and recovery are the Dropbox storage of that cluster, proved by a restore of the recording database from it; T005 adds no second backup. The stream keeps its files on the local disk of the serving host as a delivery buffer. From the SQL commit until the storage of the cluster is confirmed, a recording exists only on the disk of the serving host. `memory status` of that cluster gives the count of commits in that interval, and T005 reports it as recording health. This is before the installed service replaces the TypeScript host, because the new service has no other source of history. A read opens its own connection, with at most eight at a time. Scripts of `exec` run in QuickJS in the service process, with the limits of the history contract.

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/010-recording/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

Use the [implementation record for T003](https://github.com/dzackgarza/chat-on-steroids/issues/12#issuecomment-8041086457). The interrupted 100-read exercise supplies no terminal outcome. Repeat checkout-specific live checks when the inputs change.

The [memory database](https://github.com/dzackgarza/agent-conversations/blob/main/specs/002-memory-database/tasks.md) T004 supplies the designated cluster. #11 T018 supplies the service configuration used at installation. T005 verifies those settings, permissions, durable storage and recovery before #11 T006 tests the installed clients. Keep the local stream as a buffer and the cluster’s Dropbox storage as the backup. T004 owns the retained corpus and reader transition.

## Acceptance boundaries

- A disconnected caller can recover registration and retrieve the same command result in bounded pages. Exercise US1 through the running service with the recording store inaccessible. Preserve independent observer reads and distinguish actual delivery evidence.
- A real command commits through the broker and SQL sink. Exercise US2 against disposable services, including recording disabled and loss of either dependency. Use independent SQL reads and broker state. Exercise direct calls in A1 and complete A2 and A3. The two 60-second fault intervals for unavailable and locked storage require separate milestone evidence outside the 60-second edit loop. Give each interval a 120-second process budget including setup and reconciliation.
- A caller reads committed history. Exercise US3, all of A1 and A4 through actual producers, the owner client, CLI and session tools. Preserve account-replica access. Coordinate direct conversation evidence with #11 and nested tools with their actual owners.
- A5 and A6 follow the deployment of T005. They require the designated database storage, the cluster of dzackgarza/agent-conversations#8, with verified durable writes, locking and crash recovery. Run the two imports against the retained corpus. Reconcile at writer quiescence, move all consumers, verify the real deployment and retire the old engine and mount dependency. A database outside that cluster cannot satisfy placement.

The workflow runs the focused service acceptance on service changes. Its recording check uses isolated services with prepared dependencies. The [quickstart](quickstart.md) gives the checks. Keep private evidence with the run. Reuse unchanged observations. Automatic push CI is deferred for the rewrite.

## Constitution

Principles I–III and VIII preserve configured access, evidence attribution and one authority per fact. IV requires real processes. VI–VII require bounded delivery resources, the bounds of a script and of the reader connections in the history contract, timestamps and observed failure evidence. The API names the command, session and recording outcome independently so a caller knows what can be retried.
