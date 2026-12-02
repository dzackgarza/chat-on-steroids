# Design notes: `scripts/workstream_watchdog.py`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `DEFAULT_IDLE_MINUTES`

The cron cadence is thirty minutes, but the owner's §19 failure horizon is five minutes of no workstream activity with no call in flight. Do not add another full half-hour of inactivity before native recovery becomes eligible.

## `NOT_DELIVERED`

Run statuses of a scheduled message that ended with no message in the chat.

## `_restart_daemon`

Cron normally has no XDG_RUNTIME_DIR, so `systemctl --user` cannot find the existing user bus even though the service itself is healthy.

## `_discover`

The daemon exposes the bridge only after restoring durable sessions. A running daemon may take considerably longer than its systemd start acknowledgement to finish that restoration. Restarting it in this state discards its progress and can perpetuate the outage. An actually stopped daemon needs native service recovery.

## `latest_nonpoll_tool`

discard the partial initial JSON line Reading the completed result of a process is a meaningful transition; polling a process which has not finished is not.

## `action_allowed`

A recent polling call is deliberately NOT a substitute for a non-polling action. Use admitted-call activity only when the recorder has no such evidence. The recorder exists but the visible tail has only polling calls. Never interpret those calls' refreshed lease as forward motion. This is evaluated BEFORE the lease/phase/cooldown rules. An overlong tool is a serious execution/workflow defect, not proof of progress. The scheduled watchdog reports it to the model steward; elapsed time does not authorize the watchdog to kill the call or restart the daemon. The controller deliberately withheld the next automatic send after a completed turn with no successful ordinary tool result. Treating the resulting idle time as a stalled page would undo that decision: the watchdog would revive and eventually replace the same chat forever. Preserve tool access and exact conversation ownership; a model steward can diagnose the missing work and explicitly choose a correction. A new substantive tool call proves the last intervention achieved activity. A new browser turn, renewed lease or poll alone does not. A blocked row is not evidence that its ChatGPT conversation is dead. In particular, a failed browser binding can leave a still-usable chat unbound while the old claimant is marked retired. A new chat would merely displace it. The bridge/owner must diagnose that exact route. The bridge tracks delivery, the model-response window and exhaustion. The watchdog has no evidence that a revive was actually delivered: an accepted /recover POST alone cannot justify a replacement. The watchdog records only that the bridge accepted its request, not that ChatGPT received it. Never promote elapsed time or missing tools into a proof that the old conversation cannot be continued. A lost binding or stale retired flag does not prove that the last chat cannot be continued. This was the Nov-19 Sage failure: replacement was requested without one attempted delivery to that still-live chat.

## `restart_controller`

On 2026-10-25 the real service needed about 17 seconds from the restart request to the bridge listener. The former 15-second probe exhausted just as the bridge opened, misclassifying a successful restart as a failed recovery. Allow a bounded 45-second readiness window; a restart ACK alone is never treated as a live bridge.

## `clear_overlong_call`

The original conversation can legitimately finish or be replaced between our GET and POST. That race is success, not a reason to restart the daemon and disrupt unrelated work. The installed watchdog may precede its daemon's updated HTTP route. A daemon still blocked after cancellation must be restarted, rather than merely logging a permanent wedge for an absent human reader.

## `run_watchdog`

The bridge intentionally returns at most 50. A truncated census cannot prove that any particular workstream has no running calls. Scheduled messages to a workstream's chat (same-chat tasks). The app owns their delivery and their record; this pass reports what the record says and changes nothing. A schedule is the only driver of the chat that it sends to. No recovery or replacement here. No automatic replacement does not mean recovery is complete. An unbound/retired claimant or a rejected recovery needs an externally verified browser identity before any next action. Surface that as an actionable failure, not a successful idle tick. Another recovery bound a successor while cancellation was running. Never interrupt that new chat on stale facts. Owner decisions override an external watchdog tick even when they arrive during its bounded cancellation. The daemon was restarted yet the existing handoff remained stranded. This phase already fences the previous worker. Open a fresh controller bootstrap with the existing durable brief instead of waiting another thirty minutes on a dead transition. Concurrent progress invalidates the old observation. Refusing same-chat recovery is not proof the conversation is unrevivable. In particular, the caller may have lost its browser binding or been marked retired prematurely. Do not convert a 409 into an unconditional /replace.
