# Check recording and recovery

Run `just test-service` against a prepared checkout. Use one disposable service profile and no history mount. The exercise checks the command marker, original identity, interrupted reply, repeat reads, restart and denial results.

For the recording exercise prepare the [pinned infrastructure](research.md) on PATH, including the PostgreSQL bin directory. Use `just test-recording` with an isolated data directory. Verify SQL contents independently, stop the sink on both sides of commit, inspect the broker and compare subsequent history with the command marker. Use the outage and saturation exercises in [#12](../spec.md) before cutover. Do not interrupt the live recorder to create a fault.
