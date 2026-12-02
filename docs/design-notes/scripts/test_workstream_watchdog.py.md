# Design notes: `scripts/test_workstream_watchdog.py`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `test_no_work_turn_never_restarts_or_replaces_its_healthy_tool_claim`

A later real tool call clears that diagnostic in the workstream owner, after which ordinary inactivity recovery is eligible again.

## `test_owner_five_minute_failure_horizon_keeps_live_calls_safe`

No elapsed-time observation can evict a call still in flight.

## `test_sage_2026_11_19_missing_binding_does_not_spawn_replacement`

Observed 04:30 UTC: the binding was lost on claim rotation and the newest claimant was already in retiredConversations. The watchdog issued /replace without a single /recover delivery to this chat. A missing browser identity is a real unresolved incident, not a successful watchdog pass or proof that replacement is safe.

## `test_dry_run_does_not_act_and_real_run_records_recovery`

A legitimate 409 (e.g. claimant retired) is not a crashed daemon, and cannot prove the original chat cannot be continued.

## `test_bridge_outage_is_repaired_not_just_reported`

Real cold start on 2026-10-25 retained sessions for minutes before exposing the bridge. Never bounce an already-running daemon just because its listener is not yet ready at the old 15-second boundary. Run the real subprocess adapter with a cron-like empty environment. The restart attempt must still receive the user-bus runtime directory.

## `test_concurrent_worker_resume_does_not_trigger_a_restart`

Admission of a new call can race with a refused recover even if the row's observed phase and timestamps have not changed yet.
