# Persistence choices

[PostgreSQL](https://www.postgresql.org/docs/current/sql-insert.html) owns committed records. A unique contribution key prevents duplicate effects after an ambiguous acknowledgement. A synchronous SQL call in command dispatch would make its latency depend on storage.

Use [JetStream explicit acknowledgement](https://docs.nats.io/learn/jetstream/delivery-and-acknowledgment) and [Bento parameter binding](https://warpstreamlabs.github.io/bento/docs/components/outputs/sql_raw/). Use a durable bounded work queue, synchronous broker persistence, no age expiration of pending records and rejection on saturation. Bind a durable pull consumer. The sink acknowledges after SQL commit. A local retry journal would add a second recorder to the app.

The 2026-12-12 feasibility check at service revision b2dd6b714 used PostgreSQL 16.16, nats-server 2.15.3, NATS CLI 0.5.2 and Bento 1.23.0. It interrupted the sink on both sides of a transaction commit. Three messages caused five deliveries and three committed rows. All pending deliveries drained. This checks the infrastructure pattern. The Rust producer, production failure domain and actual storage require separate proof.

## External observations on 2026-12-12

The isolated sink waited on a deferred PostgreSQL commit at 12:45 UTC. A separate reader saw no inserted rows and JetStream showed one outstanding acknowledgement. After commit a stopped sink left a visible row and an outstanding acknowledgement. The unique contribution key prevented a second insert on redelivery.

At 13:03 UTC the publisher abandoned its reply inbox. The message still reached JetStream. A full two-message stream refused a further request with code 503, error 10077 and sequence zero. The CLI exited successfully. Inspect the broker reply. Stopping the broker gave a connection failure. After restart the same disk stream retained both original sequences.

At 13:04 UTC the PostgreSQL socket was absent. The broker accepted two more messages. One waited for acknowledgement and one for delivery. On database restart the sink drained the stream with four distinct rows. Immediate redelivery consumed 1,540 attempts for one message. Use Bento's [retry output](https://warpstreamlabs.github.io/bento/docs/components/outputs/retry/) to back off during a storage outage.
