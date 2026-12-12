# Persistence choices

[PostgreSQL](https://www.postgresql.org/docs/current/sql-insert.html) owns committed records. A unique contribution key prevents duplicate effects after an ambiguous acknowledgement. A synchronous SQL call in command dispatch would make its latency depend on storage.

Use [JetStream explicit acknowledgement](https://docs.nats.io/learn/jetstream/delivery-and-acknowledgment) and [Bento parameter binding](https://warpstreamlabs.github.io/bento/docs/components/outputs/sql_raw/). Use a durable bounded work queue, synchronous broker persistence, no age expiration of pending records and rejection on saturation. Bind a durable pull consumer. The sink acknowledges after SQL commit. A local retry journal would add a second recorder to the app.

The 2026-12-12 feasibility check at service revision b2dd6b714 used PostgreSQL 16.16, nats-server 2.15.3, NATS CLI 0.5.2 and Bento 1.23.0. It interrupted the sink on both sides of a transaction commit. Three messages caused five deliveries and three committed rows. All pending deliveries drained. This checks the infrastructure pattern. The Rust producer, production failure domain and actual storage require separate proof.
