# Deployment of the recording store (draft)

Done and checked in an isolated cluster, broker and sink:

- `service/recording/deploy/roles.sql`: the roles `recording_sink` (only `recording_apply`) and `recording_reader` (reads, search functions, `recording_remove`, `recording_retain`). The three functions that write run with the rights of the database owner.
- `service/recording/deploy/broker.conf`: two accounts. The producer sees only `cos.recording` and the state of the consumer `sink`; it cannot see the replies of the sink.
- `just _deploy-recording-store`: tables, functions, roles, stream and consumer.
- `just recording-settings DATABASE_SOCKET_DIRECTORY NAMESPACE`: writes `recording-broker.env`, `recording-sink.env` and `recording-service.env`. The last one is what the systemd unit of 012 T006 gives to the service.
- `systemd/chat-on-steroids-recording-{broker,sink}.service`.
- `just test-recording-deployment`: the rights of each role with the real programs, 8 s.

One run of the recording suite of T003 with a temporary fixture that used these files passed all twelve cases. So the service needs no change.

`pg_hba.conf` of the cluster has only `local all all peer`, and all programs run under one system account. The connection setting `options='-c role=...'` therefore selects the role. It limits a program; it is no protection against that account.

Open, on the serving host, after dzackgarza/agent-conversations#8:T004:

- run the recipes and the units there; durable writes, locks and crash recovery
- restore of the database `recording` from the Dropbox storage with `memory-db restore`, and the comparison with `memory-db compare-point`
- the count of unconfirmed commits from `memory status` as recording health
- a marker through the session tool and `cos-admin`; the stop of the database during one command
- the operating guidance: recordings from before the cutover are absent until T004
- the cluster accepts only its Unix socket, so the service must run on the serving host
