#!/usr/bin/env python3
"""Show current ChatGPT activity with sizes from the local account replica."""

import gzip
import os
import re
import sqlite3
from contextlib import closing
import argparse
from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys
import time

def epoch(value):
    """The list's update_time is ISO; everything else here is UTC epoch seconds."""
    if isinstance(value, (int, float)):
        return float(value)
    if not isinstance(value, str):
        return 0.0
    text = value.strip().replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return 0.0


def age_text(seconds):
    minutes = int(max(seconds, 0) // 60)
    if minutes < 1:
        return f"{int(max(seconds, 0))}s"
    if minutes < 60:
        return f"{minutes}m"
    if minutes < 48 * 60:
        return f"{minutes // 60}h{minutes % 60:02d}"
    return f"{minutes // 1440}d"


def content_chars(content):
    if not isinstance(content, dict) or content.get("content_type") not in (
        "text", "code", "execution_output", "multimodal_text"
    ):
        return 0
    parts = content.get("parts")
    count = sum(len(part) for part in parts if isinstance(part, str)) if isinstance(parts, list) else 0
    return count + (len(content["text"]) if isinstance(content.get("text"), str) else 0)


def summarize(detail):
    """Counts on the current branch: the parent chain of `current_node`."""
    mapping = detail.get("mapping") or {}
    chain, seen, current = [], set(), detail.get("current_node")
    while current and current in mapping and current not in seen:
        seen.add(current)
        chain.append(current)
        current = mapping[current].get("parent")
    roles, models, chars, latest, latest_at, last_at = {}, {}, 0, None, -1, 0
    for node in chain or list(mapping):
        message = mapping[node].get("message")
        if not isinstance(message, dict):
            continue
        role = (message.get("author") or {}).get("role") or "unknown"
        roles[role] = roles.get(role, 0) + 1
        at = message.get("create_time") or 0
        slug = (message.get("metadata") or {}).get("model_slug")
        if role == "assistant" and isinstance(slug, str):
            models[slug] = models.get(slug, 0) + 1
            if at >= latest_at:
                latest_at, latest = at, slug
        chars += content_chars(message.get("content"))
        last_at = max(last_at, at)
    return {"last_at": last_at, "update_time": detail.get("update_time") or 0,
            "model": latest or detail.get("default_model_slug"), "models": models,
            "user": roles.get("user", 0), "assistant": roles.get("assistant", 0),
            "tool": roles.get("tool", 0), "tokens": -(-chars // 4)}



def open_account():
    config = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    session = config / "chat-on-steroids/chatgpt-session.json"
    account = json.loads(session.read_text())["accountId"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", account):
        sys.exit("Invalid account ID")
    data = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
    path = data / "chat-on-steroids/browser-chat" / f"{account}.sqlite"
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    if db.execute("pragma user_version").fetchone() != (6,):
        sys.exit("Unsupported replica version")
    if db.execute("select value from meta where key='account'").fetchone() != (account,):
        sys.exit("ChatGPT account and local replica differ")
    db.row_factory = sqlite3.Row
    return account, db


def fetch_activity(account, ids):
    activity = {}
    for start in range(0, len(ids), 10):
        result = subprocess.run(
            ["just", "chat-request", "activity"],
            input=json.dumps({"account": account, "chats": ids[start:start + 10]}),
            cwd=Path(__file__).resolve().parents[1], text=True, stdout=subprocess.PIPE,
        )
        if result.returncode:
            sys.exit(result.stdout.strip() or "The private chat service did not answer")
        activity.update(json.loads(result.stdout)["items"])
    return activity


def activity_rows(candidates, titles, tabs, states, activity, now, minutes):
    """One row per chat worth listing, newest first, from the cheap pass (no message bodies).

    `activity` is fetch_activity's {id: {update_time, stream}} or {id: {batch_status}} when the
    metadata call failed. A chat is listed when a turn runs (ChatGPT's stream_status, an open tab
    marked in progress AND corroborated by recent activity, or the recorder), when its newest
    message is within `minutes`, or when its metadata could not be read. Never infer a
    page error from an old backend streaming flag."""
    rows = []
    for chat in candidates:
        seen = activity.get(chat, {})
        when, recorded, action = states.get(chat, (0, "-", ""))
        stream = seen.get("stream")
        state = recorded
        last_at = max(epoch(seen.get("update_time")), when / 1000)
        fresh = minutes <= 0 or now - last_at <= minutes * 60
        recent = last_at > 0 and now - last_at <= 10 * 60
        if tabs.get(chat, "").startswith("alert:"):
            state, action = "alert", tabs[chat].removeprefix("alert:")
        elif stream == "COMPLETE":
            if recorded in ("failed", "stalled", "interrupted", "observer_lost", "wedged"):
                state = recorded
                action = f"Last recorded turn: {recorded}; backend stream COMPLETE"
            elif tabs.get(chat) == "in_progress":
                state, action = "page_stale", "Backend COMPLETE; page still shows in_progress"
            else:
                state = "idle"
        elif stream == "IS_STREAMING":
            if recent:
                state = "busy"
            else:
                state = "stalled" if recorded == "stalled" else "unverified"
                action = "IS_STREAMING without recent activity"
        elif state == "busy":
            state, action = "unverified", "Recorder turn open; backend stream state unavailable"
        elif tabs.get(chat) == "in_progress":
            state, action = "unverified", "Page in_progress; backend stream state unavailable"
        failed = "batch_status" in seen or not seen
        if failed and state != "alert":
            state, action = "error", f"Batch metadata unavailable: {seen.get('batch_status')}"
        if not failed and not fresh and state not in ("busy", "alert") and not (
            chat in tabs and state in ("page_stale", "unverified", "stalled")
        ):
            continue
        row = {"id": chat, "title": titles[chat], "state": state, "action": action,
               "last_at": last_at}
        if failed:
            row["status"] = seen.get("batch_status")
        rows.append(row)
    rows.sort(key=lambda row: row["last_at"], reverse=True)
    return rows


def render(rows, now):
    lines = [
        f"{'last msg':>8} {'state':<8} {'id':<38} {'model':<18} {'msgs':>5} {'tools':>5} "
        f"{'~tok':>7}  title | last action"
    ]
    for row in rows:
        model = row.get("model") or (f"!{row['status']}" if "status" in row else "?")
        if len(row.get("models") or {}) > 1:
            model += f"+{len(row['models']) - 1}"
        messages = (row.get("user") or 0) + (row.get("assistant") or 0)
        tokens = row.get("tokens") or 0
        size = f"{tokens / 1000:.1f}k" if tokens >= 1000 else str(tokens)
        last = age_text(now - row["last_at"]) if row["last_at"] else "?"
        title = " ".join(row["title"].split())[:60]
        lines.append(
            f"{last:>8} {row['state']:<8} {row['id']:<38} {model:<18} {messages:>5} "
            f"{row.get('tool') or 0:>5} {size:>7}  {title}"
            + (f" | {row['action']}" if row["action"] else "")
        )
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--minutes",
        type=float,
        default=10,
        help="A chat is active if its newest message is within this many minutes "
        "(default 10), or if a turn is generating. 0 lists every candidate read.",
    )
    parser.add_argument(
        "--candidates",
        type=int,
        default=20,
        help="Check this many recent conversations. Use 0 for all.",
    )
    parser.add_argument(
        "--match", default="", help="Only chats whose title contains this text."
    )
    parser.add_argument(
        "--archived",
        action="store_true",
        help="Read archived conversations instead of active ones.",
    )
    parser.add_argument("--offline", action="store_true", help="Read the local replica without checking live activity.")
    parser.add_argument("--json", action="store_true", help="Machine-readable output.")
    args = parser.parse_args()

    account, connection = open_account()
    with closing(connection) as db:
        candidates = db.execute(
            """select id,title,state,max(update_time,coalesce(list_time,0)) as updated
               from chat where temporary=0 and state!='confirmedRemoved' and archived=?
               and instr(lower(title),lower(?))>0 order by updated desc,id limit ?""",
            (args.archived, args.match, args.candidates or -1),
        ).fetchall()
        titles = {item["id"]: item["title"] for item in candidates}
        now = time.time()
        if args.offline:
            rows = [{"id":item["id"],"title":item["title"],"state":item["state"],
                     "last_at":item["updated"],"action":""} for item in candidates
                    if args.minutes <= 0 or now - item["updated"] <= args.minutes * 60]
        else:
            activity = fetch_activity(account, list(titles))
            rows = activity_rows(titles, titles, {}, {}, activity, now, args.minutes)
        for row in rows:
            chat = db.execute("select body,state from chat where id=? and temporary=0 and state!='confirmedRemoved'",
                              (row["id"],)).fetchone()
            if chat and chat["body"]:
                detail = json.loads(gzip.decompress(chat["body"]))
                if detail["conversation_id"] != row["id"]:
                    sys.exit("Unexpected conversation ID in the replica")
                summary = summarize(detail)
                row.update({key: summary[key] for key in ("model","models","user","assistant","tool","tokens")})
            if not chat or chat["state"] != "verified":
                row["action"] = " ".join(filter(None, (row["action"], chat["state"] if chat else "missing")))

    if args.json:
        keys = ("id", "title", "state", "last_at", "model", "models", "user", "assistant",
                "tool", "tokens", "action", "status")
        print(json.dumps([{key: row.get(key) for key in keys} for row in rows], indent=1))
        return

    print(render(rows, now))
    if any("status" in row for row in rows):
        sys.exit("Could not verify activity for all conversations")

if __name__ == "__main__":
    main()
