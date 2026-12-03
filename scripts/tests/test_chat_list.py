"""`just chats` decides which ChatGPT chats are active from ChatGPT's own replies.

The inputs below have the shape of real replies captured on 2026-11-22 from
POST /backend-api/conversations/batch (ISO `update_time`) and
GET /backend-api/conversation/<id>/stream_status (`COMPLETE` or `IS_STREAMING`).
The ids are placeholders.
"""

from datetime import datetime, timezone
import importlib.util
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "chat_list", Path(__file__).resolve().parent.parent / "chat-list.py"
)
chat_list = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(chat_list)

NOW = datetime(2026, 11, 22, 14, 0, tzinfo=timezone.utc).timestamp()
WINDOW = 10
RUNNING, QUIET, OLD = "id-running", "id-quiet", "id-old"
TITLES = {RUNNING: "Roadmap", QUIET: "Notes", OLD: "Archive talk"}


def rows(activity, tabs=None, states=None, minutes=WINDOW):
    return {
        row["id"]: row
        for row in chat_list.activity_rows(
            sorted(activity), {c: TITLES.get(c, c) for c in activity},
            tabs or {}, states or {}, activity, NOW, minutes,
        )
    }


def test_a_turn_running_now_is_busy_even_though_the_sidebar_time_is_old():
    activity = {RUNNING: {"update_time": "2026-11-22T13:58:00.000000Z", "stream": "IS_STREAMING"}}
    assert rows(activity)[RUNNING]["state"] == "busy"


def test_a_stale_streaming_flag_is_not_invented_into_a_page_error_or_a_busy_turn():
    activity = {OLD: {"update_time": "2026-11-21T10:00:00.000000Z", "stream": "IS_STREAMING"}}
    assert OLD not in rows(activity)
    row = rows(activity, minutes=0)[OLD]
    assert row["state"] == "unverified"
    assert row["action"] == "IS_STREAMING without recent activity"


def test_a_finished_chat_outside_the_window_is_not_listed():
    activity = {
        QUIET: {"update_time": "2026-11-22T08:36:11.000000Z", "stream": "COMPLETE"},
        RUNNING: {"update_time": "2026-11-22T13:55:00.000000Z", "stream": "COMPLETE"},
    }
    assert set(rows(activity)) == {RUNNING}


def test_window_zero_lists_every_chat_read():
    activity = {QUIET: {"update_time": "2026-11-22T08:36:11.000000Z", "stream": "COMPLETE"}}
    assert set(rows(activity, minutes=0)) == {QUIET}


def test_a_chat_whose_metadata_read_failed_stays_listed_with_its_status():
    activity = {QUIET: {"batch_status": 429}}
    assert rows(activity)[QUIET]["status"] == 429


def test_a_chat_missing_from_the_batch_reply_stays_listed():
    assert rows({QUIET: {}})[QUIET]["status"] is None


def test_recorder_busy_becomes_idle_when_chatgpt_says_the_stream_is_over():
    activity = {QUIET: {"update_time": "2026-11-22T13:59:00.000000Z", "stream": "COMPLETE"}}
    states = {QUIET: (NOW * 1000, "busy", "send")}
    assert rows(activity, states=states)[QUIET]["state"] == "idle"


def test_backend_complete_is_not_overridden_by_stale_page_in_progress():
    activity = {QUIET: {"update_time": "2026-11-22T13:59:00.000000Z", "stream": "COMPLETE"}}
    row = rows(activity, tabs={QUIET: "in_progress"})[QUIET]
    assert (row["state"], row["action"]) == (
        "page_stale", "Backend COMPLETE; page still shows in_progress"
    )


def test_recorded_stalled_turn_and_finished_stream_is_stalled_not_generating():
    activity = {QUIET: {"update_time": "2026-11-22T13:59:00.000000Z", "stream": "COMPLETE"}}
    states = {QUIET: (NOW * 1000, "stalled", "turn_end stalled")}
    row = rows(activity, tabs={QUIET: "in_progress"}, states=states)[QUIET]
    assert (row["state"], row["action"]) == (
        "stalled", "Last recorded turn: stalled; backend stream COMPLETE"
    )


def test_old_streaming_flag_and_in_progress_marker_do_not_certify_activity():
    activity = {OLD: {"update_time": "2026-11-21T10:00:00Z", "stream": "IS_STREAMING"}}
    row = rows(activity, tabs={OLD: "in_progress"})[OLD]
    assert row["state"] == "unverified"


def test_unobserved_metadata_error_is_reported_even_when_page_marks_in_progress():
    activity = {QUIET: {"batch_status": 429, "stream": "IS_STREAMING"}}
    row = rows(activity, tabs={QUIET: "in_progress"})[QUIET]
    assert (row["state"], row["action"]) == ("error", "Batch metadata unavailable: 429")


def test_rows_are_newest_first():
    activity = {
        QUIET: {"update_time": "2026-11-22T13:50:00.000000Z", "stream": "COMPLETE"},
        RUNNING: {"update_time": "2026-11-22T13:59:00.000000Z", "stream": "IS_STREAMING"},
    }
    ordered = chat_list.activity_rows(
        sorted(activity), TITLES, {}, {}, activity, NOW, WINDOW
    )
    assert [row["id"] for row in ordered] == [RUNNING, QUIET]


def test_a_failed_full_read_prints_its_http_status_in_the_model_column():
    activity = {RUNNING: {"update_time": "2026-11-22T13:58:00.000000Z", "stream": "IS_STREAMING"}}
    row = rows(activity)[RUNNING]
    row.update({"status": 429})
    line = chat_list.render([row], NOW).splitlines()[1]
    assert "!429" in line and "busy" in line and "2m" in line


def test_the_model_column_shows_the_latest_model_and_how_many_others_were_used():
    activity = {RUNNING: {"update_time": "2026-11-22T13:58:00.000000Z", "stream": "IS_STREAMING"}}
    row = rows(activity)[RUNNING]
    row.update({"model": "gpt-6-pro", "models": {"gpt-6-pro": 3, "gpt-6": 1},
                "user": 2, "assistant": 2, "tool": 1, "tokens": 12500})
    line = chat_list.render([row], NOW).splitlines()[1]
    assert "gpt-6-pro+1" in line and "12.5k" in line


def test_a_tab_showing_the_delivery_timeout_banner_is_listed_as_an_alert_with_its_text():
    activity = {RUNNING: {"update_time": "2026-11-22T10:00:00.000000Z", "stream": "COMPLETE"}}
    tabs = {RUNNING: "alert:Message delivery timed out. Please try again."}
    row = rows(activity, tabs=tabs)[RUNNING]
    assert (row["state"], row["action"]) == ("alert", "Message delivery timed out. Please try again.")


def test_the_summary_counts_the_current_branch_and_not_an_edited_away_message():
    def node(parent, role, text, at, model=None):
        metadata = {"model_slug": model} if model else {}
        return {"parent": parent, "message": {"author": {"role": role}, "create_time": at, "metadata": metadata,
                                              "content": {"content_type": "text", "parts": [text]}}}

    detail = {
        "current_node": "a2", "update_time": 500.0,
        "mapping": {
            "root": {"parent": None, "message": None},
            "u1": node("root", "user", "x" * 40, 100.0),
            "a1": node("u1", "assistant", "y" * 400, 110.0, "old-model"),
            "u2": node("root", "user", "x" * 8, 200.0),
            "t2": node("u2", "tool", "z" * 4, 205.0),
            "a2": node("t2", "assistant", "y" * 9, 210.0, "new-model"),
        },
    }
    assert chat_list.summarize(detail) == {
        "last_at": 210.0, "update_time": 500.0, "model": "new-model", "models": {"new-model": 1},
        "user": 1, "assistant": 1, "tool": 1, "tokens": 6,
    }
