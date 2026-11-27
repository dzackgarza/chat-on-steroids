import importlib.util
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "activity_journal", Path(__file__).resolve().parent.parent / "activity-journal.py"
)
journal = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(journal)

NOW = 2_000_000
CONTACT = NOW - 1_000
STORED = NOW - 668_732
TURN_STARTED = NOW - 674_555


def projection(stored=STORED, contact=CONTACT):
    row = {"id": "lean-cas-dsl", "phase": "active", "lastActivity": contact}
    controller = journal.Controller.__new__(journal.Controller)
    controller.rows = [row]
    controller.calls = []
    controller.error = None
    controller.chats = {
        "lean-cas-dsl": {
            "known": True,
            "generating": True,
            "turnStartedAt": TURN_STARTED,
            "lastStoredAt": stored,
            "lastContactAt": contact,
            "lastTurnEnd": {
                "at": STORED,
                "turnId": "turn-before-current",
                "outcome": "stalled",
                "detail": "no visible output and no progress for five minutes",
            },
            "lastChatError": {
                "at": STORED + 1_000,
                "text": "The observation transport failed",
            },
        }
    }
    return journal.current_state(row, controller, None, NOW)[1:3]


def test_a_current_observer_heartbeat_does_not_hide_stale_durable_progress():
    state, detail = projection()
    assert state == "NO SIGNAL", detail
    assert "durable observation 11m08s ago" in detail
    assert "observer contact 1s ago" in detail
    assert "page observation" not in detail


def test_fresh_durable_progress_is_an_open_recorded_turn_not_a_generation_verdict():
    state, detail = projection(stored=NOW - 1_000, contact=NOW - 668_732)
    assert state == "OPEN TURN", detail
    assert "durable observation 1s ago" in detail
    assert "observer contact 11m08s ago" in detail


def test_the_current_projection_displays_recorded_turn_and_transport_faults():
    _, detail = projection()
    assert (
        "last turn stalled: no visible output and no progress for five minutes"
        in detail
    )
    assert "chat error: The observation transport failed" in detail
