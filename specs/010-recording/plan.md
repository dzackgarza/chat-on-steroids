# Record service activity without gating execution

Work on main against [#12](spec.md) in the Rust 2024 service. Use the [ownership decisions](research.md), [identities](data-model.md) and interfaces for [callers](contracts/recording.md) and [history](contracts/history.md). Keep local claim changes in the existing SQLite transaction. Use maintained Rust JetStream and PostgreSQL clients. Keep the sink declarative. The infrastructure owner decides the placement of the stream and the database and supplies the storage and its credentials. T005 deploys the stream, sink, migrations, SQL roles, monitoring and backup there and proves recovery. This is before the installed service replaces the TypeScript host, because the new service has no other source of history. A read opens its own connection, with at most eight at a time. Scripts of `exec` run in QuickJS in the service process, with the limits of the history contract.

## Acceptance boundaries

- A disconnected caller can recover registration and retrieve the same command result in bounded pages. Exercise US1 through the running service with the recording store inaccessible. Preserve independent observer reads and distinguish actual delivery evidence.
- A real command commits through the broker and SQL sink. Exercise US2 against disposable services, including recording disabled and loss of either dependency. Use independent SQL reads and broker state. Exercise direct calls in A1 and complete A2 and A3. The two 60-second fault intervals for unavailable and locked storage require separate milestone evidence outside the 60-second edit loop. Give each interval a 120-second process budget including setup and reconciliation.
- A caller reads committed history. Exercise US3, all of A1 and A4 through actual producers, the owner client, CLI and session tools. Preserve account-replica access. Coordinate direct conversation evidence with #11 and nested tools with their actual owners.
- A5 and A6 follow the deployment of T005. They require the operator's designated database storage with verified durable writes, locking and crash recovery. Run the two imports against the retained corpus. Reconcile at writer quiescence, move all consumers, verify the real deployment and retire the old engine and mount dependency. A test database on rack cannot satisfy placement.

The workflow runs the focused service acceptance on service changes. Its recording check uses isolated services with prepared dependencies. The [quickstart](quickstart.md) gives the checks. Keep private evidence with the run. Reuse unchanged observations. Automatic push CI is deferred for the rewrite.

## Constitution

Principles I–III and VIII preserve configured access, evidence attribution and one authority per fact. IV requires real processes. VI–VII require bounded delivery resources, the bounds of a script and of the reader connections in the history contract, timestamps and observed failure evidence. The API names the command, session and recording outcome independently so a caller knows what can be retried.
