"""Deterministic tests for the external workstream watchdog's decisions."""

from datetime import datetime
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import workstream_watchdog as wd


NOW = 1_800_000_000_000
MINUTE = 60_000


class FakeBridge:
    def __init__(self, rows, calls=None, schema="current", tasks=None):
        self.rows = rows
        self.calls = calls or []
        self.schema = schema
        self.tasks = tasks or []
        self.timer = {"installed": True, "stopped": False, "error": None, "lastSignalAt": NOW}
        self.posts = []

    def get(self, path):
        if path == "/workstreams":
            return {"connectorSchema": {"kind": self.schema}, "workstreams": self.rows}
        if path == "/sleep/status":
            return {"inFlightCalls": self.calls}
        if path == "/recurring-tasks":
            return {"timer": self.timer, "tasks": self.tasks}
        raise AssertionError(path)

    def post(self, path, body):
        self.posts.append((path, body))
        if path == "/workstreams/cancel-overlong":
            self.calls = []
            return {"requested": 1, "unsupported": [], "remaining": 1}
        if path == "/workstreams/recover":
            return {"recovering": True}
        if path == "/workstreams/replace":
            return {"replacing": True}
        if path == "/workstreams/start":
            return {"id": body["id"], "commandId": "new-continuation-command"}
        raise AssertionError(path)


def datetime_utc_host():
    return not datetime.now().astimezone().utcoffset()


def scheduled(workstream="research", expression="*/15 * * * *", enabled=True, runs=()):
    """One entry of the app's task listing: a same-chat task of a workstream and its last runs."""
    return {
        "task": {"id": "rt_task", "target": "same_chat", "workstream": workstream, "schedule": expression,
                 "enabled": enabled, "conversation": "conversation-1"},
        "runs": [{"id": f"sr_{index}", "scheduledAt": NOW - (len(runs) - index) * 15 * MINUTE,
                  "updatedAt": NOW - MINUTE, "status": status, "reason": None,
                  "sentence": "", "next": "none"} for index, status in enumerate(runs)],
    }


def row(**overrides):
    baseline = {
        "id": "research",
        "phase": "active",
        "autoAdvance": True,
        "conversationId": "conversation-1",
        "claimedBy": ["conversation-1"],
        "sessionId": None,
        "lastActivity": NOW - 31 * MINUTE,
        "nextCheck": 0,
        "attempts": 0,
    }
    baseline.update(overrides)
    return baseline


class WatchdogTest(unittest.TestCase):
    def test_required_schedule_is_reported_when_its_task_is_gone(self):
        bridge = FakeBridge([row(autoAdvance=False)])
        requirements = self.sessions / "workstream-watchdog-requirements.json"
        requirements.write_text(json.dumps({"research": {"expression": "*/15 * * * *", "timezone": "UTC"}}))
        with (patch.object(wd, "STATE_DIR", self.sessions),
              patch.object(wd, "Bridge", return_value=bridge),
              patch.object(wd.time, "time", return_value=NOW / 1000)):
            self.assertEqual(wd.main(["--dry-run"]), 1, "no task has the required schedule")
            bridge.tasks = [scheduled()]
            self.assertEqual(wd.main(["--dry-run"]), 0)
            bridge.tasks = [scheduled(expression="0 * * * *")]
            self.assertEqual(wd.main(["--dry-run"]), 1, "a different schedule does not satisfy the requirement")
            bridge.tasks = [scheduled(enabled=False)]
            self.assertEqual(wd.main(["--dry-run"]), 1, "a disabled task sends nothing")
            bridge.tasks = [scheduled(), scheduled()]
            self.assertEqual(wd.main(["--dry-run"]), 1, "two tasks send the message two times")
            bridge.tasks = [scheduled()]
            bridge.timer["installed"] = False
            self.assertEqual(wd.main(["--dry-run"]), 1, "no task is sent when the system timer is not installed")
            self.assertFalse(bridge.posts)

    def test_zone_of_a_required_schedule_must_give_the_instants_of_this_clock(self):
        if not datetime_utc_host():
            self.skipTest("this computer's clock is not UTC")
        self.assertTrue(wd.same_instants("*/15 * * * *", "Asia/Taipei", NOW), "whole hours, minute field only")
        self.assertFalse(wd.same_instants("0 9 * * *", "Asia/Taipei", NOW), "nine o'clock in Taipei is not nine UTC")
        self.assertFalse(wd.same_instants("*/15 * * * *", "Asia/Kolkata", NOW), "a half-hour offset moves the minutes")
        self.assertTrue(wd.same_instants("0 9 * * *", "Etc/UTC", NOW))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sessions = Path(self.tmp.name)

    def decision(self, r=None, *, state=None, calls=None, now=NOW):
        state = state if state is not None else {}
        return wd.action_allowed(
            r or row(), state, now=now,
            idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
            cooldown_ms=30 * MINUTE,
            calls=calls or [], sessions_dir=self.sessions,
        )

    def test_undelivered_scheduled_message_is_reported_and_its_chat_is_left_alone(self):
        idle = row(lastActivity=NOW - 60 * MINUTE)

        def inspect(runs):
            bridge = FakeBridge([dict(idle)], tasks=[scheduled(runs=runs)])
            result = wd.run_watchdog(bridge, {"streams": {}}, sessions_dir=self.sessions, now=NOW,
                idle_ms=5 * MINUTE, call_limit_ms=5 * MINUTE, cooldown_ms=30 * MINUTE,
                selected=set(), dry_run=False)
            return result, bridge.posts

        self.assertEqual(inspect(("finished", "not_sent")), (1, []), "the newest message did not go out")
        self.assertEqual(inspect(("missed",)), (1, []))
        self.assertEqual(inspect(("not_sent", "finished")), (0, []), "a later delivery ends the problem")
        self.assertEqual(inspect(("finished", "working")), (0, []),
                         "an idle chat with a schedule is not recovered or replaced")

    def test_inactivity_recovers_existing_claimant(self):
        action, _, _ = self.decision()
        self.assertEqual(action, "recover")

    def test_no_work_turn_never_restarts_or_replaces_its_healthy_tool_claim(self):
        for age in (6, 31, 120):
            r = row(
                phase="active",
                lastActivity=NOW - age * MINUTE,
                error="auto_continue_without_successful_tool:turn-empty",
            )
            action, why, _ = self.decision(r)
            self.assertIsNone(action)
            self.assertIn("steward diagnosis", why)
        self.assertEqual(self.decision(row(error=None))[0], "recover")

    def test_recent_work_is_not_interrupted(self):
        self.assertIsNone(self.decision(row(lastActivity=NOW - 2 * MINUTE))[0])

    def test_owner_five_minute_failure_horizon_keeps_live_calls_safe(self):
        def decide(minutes, *, calls=None):
            return wd.action_allowed(
                row(lastActivity=NOW - minutes * MINUTE), {}, now=NOW,
                idle_ms=wd.DEFAULT_IDLE_MINUTES * MINUTE,
                call_limit_ms=5 * MINUTE, cooldown_ms=30 * MINUTE,
                calls=calls or [], sessions_dir=self.sessions,
            )[0]

        self.assertIsNone(decide(4))
        self.assertEqual(decide(6), "recover")
        self.assertIsNone(decide(31, calls=[{
            "workstreamId": "research", "ageMs": MINUTE,
            "tool": "exec_command",
        }]))

    def test_paused_and_non_auto_advance_are_untouched(self):
        self.assertIsNone(self.decision(row(phase="paused"))[0])
        self.assertIsNone(self.decision(row(autoAdvance=False))[0])
        self.assertIsNone(self.decision(row(id="orchestrator"))[0])

    def test_short_running_tool_prevents_recovery(self):
        calls = [{"workstreamId": "research", "ageMs": 4 * MINUTE}]
        self.assertIsNone(self.decision(calls=calls)[0])

    def test_overlong_tool_is_an_error_not_evidence_of_health(self):
        calls = [{"workstreamId": "research", "ageMs": 6 * MINUTE,
                  "tool": "exec_command"}]
        action, why, _ = self.decision(row(lastActivity=NOW), calls=calls)
        self.assertIsNone(action)
        self.assertIn("steward diagnosis", why)
        self.assertEqual(
            self.decision(row(phase="archiving"), calls=calls)[0],
            None,
        )

    def test_overlong_nonterminal_tool_never_triggers_unconditional_restart(self):
        calls = [{"workstreamId": "research", "ageMs": 6 * MINUTE,
                  "tool": "apply_patch"}]
        action, why, _ = self.decision(row(lastActivity=NOW), calls=calls)
        self.assertIsNone(action)
        self.assertIn("steward diagnosis", why)
        bridge = FakeBridge([row(lastActivity=NOW)], calls)
        with patch.object(wd, "restart_controller") as restart:
            with self.assertRaises(wd.BridgeError):
                wd.clear_overlong_call(bridge, row(), 5 * MINUTE)
        self.assertEqual(bridge.posts, [])
        restart.assert_not_called()

    def test_mixed_terminal_and_nonterminal_calls_do_not_restart_daemon(self):
        calls = [
            {"workstreamId": "research", "ageMs": 6 * MINUTE,
             "tool": "exec_command"},
            {"workstreamId": "research", "ageMs": MINUTE,
             "tool": "read"},
        ]
        self.assertIsNone(self.decision(calls=calls)[0])
        bridge = FakeBridge([row()], calls)
        with patch.object(wd, "restart_controller") as restart:
            with self.assertRaises(wd.BridgeError):
                wd.clear_overlong_call(bridge, row(), 5 * MINUTE)
        self.assertEqual(bridge.posts, [])
        restart.assert_not_called()

    def test_other_workstreams_calls_do_not_block_recovery(self):
        calls = [{"workstreamId": "other", "ageMs": 45 * MINUTE}]
        self.assertEqual(self.decision(calls=calls)[0], "recover")

    def test_accepted_recovery_without_delivery_evidence_never_automatically_replaces(self):
        state = {"lastAction": {
            "kind": "recover", "at": NOW - 10 * MINUTE,
            "baselineActivity": NOW - 31 * MINUTE,
        }}
        self.assertIsNone(self.decision(state=state)[0])
        state["lastAction"]["at"] = NOW - 31 * MINUTE
        action, why, _ = self.decision(state=state)
        self.assertIsNone(action)
        self.assertIn("delivery/outcome diagnosis", why)

    def test_replacement_failure_needs_controller_delivery_diagnosis(self):
        state = {"lastAction": {
            "kind": "replace", "at": NOW - 90 * MINUTE,
            "baselineActivity": NOW - 31 * MINUTE,
        }}
        self.assertIsNone(self.decision(state=state)[0])

    def test_blocked_is_not_evidence_that_the_original_chat_cannot_resume(self):
        self.assertIsNone(self.decision(row(phase="blocked", lastActivity=NOW))[0])
        action, why, _ = self.decision(row(phase="blocked"))
        self.assertIsNone(action)
        self.assertIn("exact-chat recovery", why)

    def test_opening_and_archiving_trigger_controller_repair_when_stale(self):
        for phase in ("opening", "archiving"):
            with self.subTest(phase=phase):
                self.assertEqual(self.decision(row(phase=phase))[0], "restart-controller")
                self.assertIsNone(
                    self.decision(row(phase=phase, lastActivity=NOW - MINUTE))[0]
                )

    def test_unbound_claimants_are_never_replaced_without_a_failed_resume(self):
        self.assertIsNone(
            self.decision(row(conversationId=None, claimedBy=[]))[0]
        )
        action, why, _ = self.decision(row(
                conversationId=None, claimedBy=["old-chat"],
                retiredConversations=["old-chat"],
            ))
        self.assertIsNone(action)
        self.assertIn("verified original-chat recovery", why)
        self.assertEqual(
            self.decision(row(
                conversationId=None, claimedBy=["current-chat"],
                retiredConversations=["old-chat"],
            ))[0], "recover"
        )

    def test_sage_2026_11_19_missing_binding_does_not_spawn_replacement(self):
        state = {"version": 1, "streams": {}}
        old = row(
            id="sage-indefinite-port", conversationId=None,
            claimedBy=["old-chat", "original-live-chat"],
            retiredConversations=["old-chat", "original-live-chat"],
        )
        bridge = FakeBridge([old])
        result = wd.run_watchdog(
            bridge, state, sessions_dir=self.sessions, now=NOW,
            idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
            cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
        )
        self.assertEqual(result, 1)
        self.assertEqual(bridge.posts, [])

    def test_recorder_polls_cannot_mask_old_nonpoll_activity(self):
        sid = "2026-10-24-aabbccdd"
        folder = self.sessions / sid
        folder.mkdir()
        records = [
            {"kind": "tool_call", "time": NOW - 50 * MINUTE,
             "call": {"tool": "apply_patch", "result": {"text": "ok"}}},
            {"kind": "tool_call", "time": NOW - 1 * MINUTE,
             "call": {"tool": "write_stdin", "result": {"text": "Process still running"}}},
        ]
        (folder / "events.jsonl").write_text(
            "".join(json.dumps(x) + "\n" for x in records), encoding="utf-8"
        )
        state = {}
        action, _, evidence = self.decision(
            row(sessionId=sid, lastActivity=NOW - MINUTE), state=state
        )
        self.assertEqual(action, "recover")
        self.assertEqual(evidence["lastNonpollToolAt"], NOW - 50 * MINUTE)
        self.assertEqual(state["lastNonpollSeenAt"], NOW - 50 * MINUTE)

    def test_poll_only_recorder_does_not_refresh_the_clock_forever(self):
        sid = "2026-10-24-eeffaabb"
        folder = self.sessions / sid
        folder.mkdir()
        (folder / "events.jsonl").write_text(
            json.dumps({"kind": "tool_call", "time": NOW - MINUTE,
                        "call": {"tool": "write_stdin"}}) + "\n"
        )
        state = {}
        first = row(sessionId=sid, lastActivity=NOW - MINUTE)
        self.assertIsNone(self.decision(first, state=state)[0])
        self.assertEqual(
            self.decision(first, state=state, now=NOW + 31 * MINUTE)[0],
            "recover",
        )

    def test_dry_run_does_not_act_and_real_run_records_recovery(self):
        bridge = FakeBridge([row()])
        state = {"version": 1, "streams": {}}
        options = {
            "sessions_dir": self.sessions, "now": NOW,
            "idle_ms": 30 * MINUTE, "call_limit_ms": 5 * MINUTE,
            "cooldown_ms": 30 * MINUTE, "selected": set(),
        }
        self.assertEqual(wd.run_watchdog(bridge, state, **options, dry_run=True), 0)
        self.assertEqual(bridge.posts, [])
        self.assertEqual(wd.run_watchdog(bridge, state, **options, dry_run=False), 0)
        self.assertEqual(len(bridge.posts), 1)
        self.assertEqual(bridge.posts[0][0], "/workstreams/recover")
        self.assertEqual(state["streams"]["research"]["lastAction"]["kind"], "recover")
        refusing = FakeBridge([row()])
        original_post = refusing.post
        def refused_recovery(path, body):
            if path == "/workstreams/recover":
                refusing.posts.append((path, body))
                return {"recovering": False}
            return original_post(path, body)
        refusing.post = refused_recovery
        with patch.object(wd, "restart_controller") as restart:
            self.assertEqual(wd.run_watchdog(
                refusing, {"version": 1, "streams": {}},
                **options, dry_run=False,
            ), 1)
        restart.assert_not_called()
        self.assertEqual(
            [p for p, _ in refusing.posts],
            ["/workstreams/recover"],
        )

    def test_overlong_tool_is_reported_without_unconditional_cancellation(self):
        bridge = FakeBridge([row(lastActivity=NOW)], [
            {"workstreamId": "research", "ageMs": 6 * MINUTE, "tool": "write_stdin"},
        ])
        state = {"version": 1, "streams": {}}
        result = wd.run_watchdog(
            bridge, state, sessions_dir=self.sessions, now=NOW,
            idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
            cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
        )
        self.assertEqual(result, 1)
        self.assertEqual(bridge.posts, [])
        self.assertNotIn("lastAction", state["streams"]["research"])

    def test_unsettled_tool_forces_controller_restart_then_recovery(self):
        bridge = FakeBridge([row(lastActivity=NOW)], [
            {"workstreamId": "research", "ageMs": 8 * MINUTE,
             "tool": "exec_command"},
        ])
        state = {"version": 1, "streams": {}}
        def still_inflight(path, body):
            bridge.posts.append((path, body))
            return {"requested": 0, "unsupported": ["exec_command"], "remaining": 1}
        bridge.post = still_inflight
        with patch.object(wd, "restart_controller", return_value={
            "workstreams": [row(lastActivity=NOW)]
        }) as restart, patch.object(wd.time, "sleep"):
            result = wd.clear_overlong_call(bridge, row(), 5 * MINUTE)
        self.assertEqual(result["id"], "research")
        restart.assert_called_once()

    def test_bridge_outage_is_repaired_not_just_reported(self):
        token = self.sessions / "local-token"
        token.write_text("test-local-credential", encoding="utf-8")
        with patch.object(
            wd.Bridge, "_request",
            side_effect=[wd.BridgeError("connection refused"), {"app": "chat-on-steroids"}],
        ), patch.object(wd, "_restart_daemon") as restart, patch.object(
            wd.subprocess, "run", return_value=wd.subprocess.CompletedProcess(
                args=[], returncode=3, stdout="inactive", stderr=""
            ),
        ):
            bridge = wd.Bridge(token, port=8765)
        self.assertEqual(bridge.base, "http://127.0.0.1:8765")
        restart.assert_called_once_with()
        with patch.object(
            wd.Bridge, "_request",
            side_effect=[wd.BridgeError("still initializing")] * 36
                        + [{"app": "chat-on-steroids"}],
        ), patch.object(wd, "_restart_daemon") as restart, patch.object(
            wd.subprocess, "run", return_value=wd.subprocess.CompletedProcess(
                args=[], returncode=0, stdout="active", stderr=""
            ),
        ), patch.object(wd.time, "sleep") as sleep:
            delayed = wd.Bridge(token, port=8765)
        self.assertEqual(delayed.base, "http://127.0.0.1:8765")
        self.assertEqual(sleep.call_count, 35)
        restart.assert_not_called()
        with patch.dict(wd.os.environ, {}, clear=True), patch.object(
            wd.subprocess, "run", return_value=wd.subprocess.CompletedProcess(
                args=[], returncode=0, stdout="", stderr=""
            ),
        ) as systemctl:
            wd._restart_daemon()
        self.assertEqual(
            systemctl.call_args.kwargs["env"]["XDG_RUNTIME_DIR"],
            f"/run/user/{wd.os.getuid()}",
        )

    def test_stale_archiving_forces_a_fresh_continuation_after_restart(self):
        stuck = row(phase="archiving", context="Preserve the unfinished implementation")
        bridge = FakeBridge([stuck])
        state = {"version": 1, "streams": {}}
        with patch.object(wd, "restart_controller",
                          return_value={"workstreams": [stuck]}) as restart:
            outcome = wd.run_watchdog(
                bridge, state, sessions_dir=self.sessions, now=NOW,
                idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
                cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
            )
        self.assertEqual(outcome, 0)
        restart.assert_called_once()
        self.assertEqual(bridge.posts, [
            ("/workstreams/start", {
                "id": "research",
                "context": "Preserve the unfinished implementation",
                "autoAdvance": True,
            }),
        ])
        self.assertEqual(state["streams"]["research"]["lastAction"]["kind"], "force-open")

    def test_concurrent_worker_resume_does_not_trigger_a_restart(self):
        bridge = FakeBridge([row()])
        state = {"version": 1, "streams": {}}
        def concurrently_resumed(path, body):
            bridge.rows[0] = row(lastActivity=NOW)
            raise wd.BridgeError("HTTP 409: stale expected observation")
        bridge.post = concurrently_resumed
        with patch.object(wd, "restart_controller") as restart:
            outcome = wd.run_watchdog(
                bridge, state, sessions_dir=self.sessions, now=NOW,
                idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
                cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
            )
        self.assertEqual(outcome, 0)
        restart.assert_not_called()

        active = FakeBridge([row()])
        def concurrent_call(path, body):
            active.posts.append((path, body))
            active.calls = [{"workstreamId": "research", "tool": "read", "ageMs": 1}]
            return {"recovering": False}
        active.post = concurrent_call
        with patch.object(wd, "restart_controller") as restart:
            outcome = wd.run_watchdog(
                active, {"version": 1, "streams": {}},
                sessions_dir=self.sessions, now=NOW,
                idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
                cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
            )
        self.assertEqual(outcome, 0)
        self.assertEqual(len(active.posts), 1)
        restart.assert_not_called()

    def test_unavailable_tool_census_fails_closed(self):
        bridge = FakeBridge([row()])
        bridge.calls = None
        with self.assertRaises(wd.BridgeError):
            wd.run_watchdog(
                bridge, {"version": 1, "streams": {}}, sessions_dir=self.sessions,
                now=NOW, idle_ms=30 * MINUTE, call_limit_ms=5 * MINUTE,
                cooldown_ms=30 * MINUTE, selected=set(), dry_run=False,
            )
        self.assertEqual(bridge.posts, [])


if __name__ == "__main__":
    unittest.main()
