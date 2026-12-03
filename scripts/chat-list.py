#!/usr/bin/env python3
"""List the ChatGPT chats that are active now, with model and length.

A chat is active when a turn is generating, or when its newest message is recent. Both come
from ChatGPT's per-chat calls, not from the sidebar list:

  * generating — `/backend-api/conversation/<id>/stream_status` says IS_STREAMING, the chat's
    open tab marks its newest turn `in_progress` (`data-talvt-turn-state`, the attribute
    extension/chatgpt-dom.js reads), or this app's recorder says a turn is running;
  * last activity — `update_time` from `POST /backend-api/conversations/batch`, which follows a
    running turn.

The sidebar list (`/backend-api/conversations`) only enumerates chat ids and titles. Its
`update_time` stays frozen while a long turn runs (measured: 20:04 in the list against 20:38 in
the conversation), so it never decides whether a chat is active.

Pass one checks the `--candidates` newest chats by list time, every chat with an open tab and
every chat the recorder says is busy, with those two cheap calls (neither is under ChatGPT's
history-detail rate limit). Pass two reads the whole conversation (`metadata.model_slug`, size)
only for the chats that passed the activity window. The endpoints are specified in
docs/chatgpt-backend-api.md.

`~tok` is characters of user, assistant and tool text on the current branch divided by
four. It excludes hidden reasoning (`thoughts`, `reasoning_recap`), which is not carried
forward, and system prompts and tool schemas, which are invisible from here. It is a sizing
estimate, not ChatGPT's context counter.
"""

import argparse
from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys
import time

DEVTOOLS = "http://127.0.0.1:9222"


def cdp_targets(endpoint):
    raw = subprocess.run(
        ["curl", "-s", "-m", "5", f"{endpoint}/json"],
        capture_output=True,
        text=True,
    ).stdout
    try:
        return json.loads(raw or "[]")
    except json.JSONDecodeError:
        return []


def evaluate(websocket, expression, timeout="60"):
    payload = json.dumps(
        {
            "id": 1,
            "method": "Runtime.evaluate",
            "params": {
                "expression": expression,
                "awaitPromise": True,
                "returnByValue": True,
            },
        }
    )
    raw = subprocess.run(
        ["timeout", timeout, "websocat", "-n1", "-B", "33554432", websocket],
        input=payload,
        capture_output=True,
        text=True,
    ).stdout
    try:
        return json.loads(raw)["result"]["result"].get("value")
    except (json.JSONDecodeError, KeyError, TypeError):
        return None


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


def load_jsonl(path):
    rows = []
    for lineno, line in enumerate(path.read_text(errors="replace").splitlines(), 1):
        if not line.strip():
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as exc:
            print(f"warning: skipping malformed recorder row {path}:{lineno}: {exc}", file=sys.stderr)
    return rows


def describe(row):
    """One line for the newest thing this chat did. `busy` alone says nothing about
    whether work is happening — a chat mid-tool-call and a chat wedged ten minutes ago
    both read the same — so the row carries the action and its clock instead."""
    kind = row.get("kind", "?")
    if kind == "tool_call":
        call = row.get("call", {})
        summary = (call.get("summary") or {}).get("title") or ""
        return " ".join(x for x in (call.get("tool"), call.get("outcome"), summary) if x)
    if kind.endswith("_message"):
        text = (row.get("message") or {}).get("text") or ""
        return f"{kind.removesuffix('_message')}: {' '.join(text.split())[:60]}"
    if kind == "turn_end":
        return f"turn_end {row.get('outcome', '')}".strip()
    if kind == "chat_error":
        return f"error: {' '.join(((row.get('message') or {}).get('text') or '').split())[:60]}"
    return kind


def recorded_states(root):
    """Turn state of every chat this app recorded: {conversation id: (ms, state, action)}.

    Only chats that bridged through the app appear here."""
    states = {}
    for meta_file in root.glob("*/meta.json"):
        meta = json.loads(meta_file.read_text())
        chat = meta.get("conversationId")
        if not chat:
            continue
        session = meta_file.parent
        events = load_jsonl(session / "events.jsonl")
        messages = [json.loads(shard.read_text()) for shard in (session / "messages").glob("*.json")]
        order = lambda row: (row.get("time", 0), row.get("seq", 0))
        newest = max(events + messages, key=order, default=None)

        marks = [row for row in events if row.get("kind") in ("turn_start", "turn_end", "chat_error")]
        last = max(marks, key=order, default=None)
        if last is None:
            state = "idle"
        elif last["kind"] == "turn_end":
            outcome = last.get("outcome")
            state = outcome if outcome in ("failed", "stalled", "interrupted", "observer_lost") else "idle"
        else:
            state = "busy"
            if last["kind"] == "chat_error" and not any(order(row) > order(last) for row in events):
                state = "wedged"
        when = newest.get("time", 0) if newest else meta["updatedAt"]

        if state == "busy" and time.time() - when / 1000 > 90:
            state = "stalled"

        entry = (when, state, describe(newest) if newest else "-")
        if chat not in states or entry[0] > states[chat][0]:
            states[chat] = entry
    return states


TAB_STATE_JS = """(() => {
  // A failed send ("Message delivery timed out") never reaches the server, so only the page
  // knows: it shows an alert banner while the server keeps answering COMPLETE.
  const alert = document.querySelector('aside[role=alert]');
  const els = [...document.querySelectorAll('[data-talvt-turn-state]')];
  return { href: location.href, title: document.title,
    state: alert && alert.innerText.trim() ? 'alert:' + alert.innerText.trim()
      : els.length ? els[els.length - 1].getAttribute('data-talvt-turn-state') : null };
})()"""


def tab_turn_states(endpoint):
    """Turn state and browser title of each open ChatGPT conversation tab.

    ChatGPT's own page marks the newest turn `in_progress` while the model works, then
    `complete` or `cancelled`; a tab showing an error banner reports `alert:<banner text>`.
    A chat with no open tab has no entry. Check the page identity independently of the
    CDP target: the browser can navigate while the evaluation is in flight."""
    states = {}
    titles = {}
    for target in cdp_targets(endpoint):
        url = target.get("url") or ""
        if target.get("type") != "page" or "chatgpt.com/" not in url or "/c/" not in url:
            continue
        chat = url.split("/c/", 1)[1].split("?")[0].split("/")[0].split("#")[0]
        result = evaluate(target["webSocketDebuggerUrl"], TAB_STATE_JS, timeout="10")
        if not isinstance(result, dict):
            continue
        actual = (result.get("href") or "").split("/c/", 1)
        actual_id = actual[1].split("?")[0].split("/")[0].split("#")[0] if len(actual) == 2 else None
        if actual_id != chat:
            continue
        if result.get("state"):
            states[chat] = result["state"]
        title = result.get("title")
        if isinstance(title, str) and title.strip() not in ("", "ChatGPT", "New chat"):
            titles[chat] = title.strip()
    return states, titles


def age_text(seconds):
    minutes = int(max(seconds, 0) // 60)
    if minutes < 1:
        return f"{int(max(seconds, 0))}s"
    if minutes < 60:
        return f"{minutes}m"
    if minutes < 48 * 60:
        return f"{minutes // 60}h{minutes % 60:02d}"
    return f"{minutes // 1440}d"


BACKEND = Path(__file__).resolve().parent / "chat-backend.ts"


def backend(requests, parallel=1, stop_at_429=False):
    """Send requests through the transport of the browser chat service; one answer for each."""
    if not requests:
        return []
    done = subprocess.run(
        ["node", "--import", "tsx", str(BACKEND)],
        input=json.dumps({"trigger": "active chat list", "parallel": parallel,
                          "stopAt429": stop_at_429, "requests": requests}),
        capture_output=True, text=True, cwd=BACKEND.parent.parent, check=False,
    )
    if done.returncode != 0:
        sys.exit(done.stderr.strip().splitlines()[-1] if done.stderr.strip() else "the backend transport failed")
    return json.loads(done.stdout)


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


def fetch_index(archived, max_items):
    """The sidebar list (ids, titles, list times), at least `max_items` long (0 = all).
    Its paging order is not strictly by time, so callers sort what they get."""
    out, offset = [], 0
    while max_items == 0 or len(out) < max_items:
        answer = backend([{"method": "GET", "path": "/backend-api/conversations?order=updated"
                           f"&is_archived={archived}&offset={offset}&limit=100"}])[0]
        if answer["status"] != 200:
            return {"error": answer["status"], "items": out}
        items = answer["body"].get("items") or []
        if not items:
            break
        out.extend({"id": item["id"], "update_time": item.get("update_time"),
                    "title": item.get("title"), "archived": bool(item.get("is_archived"))}
                   for item in items)
        offset += len(items)
    return {"items": out}


def fetch_activity(ids):
    """Cheap per-chat activity: {id: {update_time, latest_assistant, stream}} (ISO times).
    The batch call takes 10 ids and is outside the history-detail budget; its update_time
    follows a running turn. stream_status answers COMPLETE or IS_STREAMING."""
    out = {chat: {} for chat in ids}
    chunks = [ids[at:at + 10] for at in range(0, len(ids), 10)]
    batches = backend([{"method": "POST", "path": "/backend-api/conversations/batch",
                        "body": {"conversation_ids": chunk, "include_full_history": False}}
                       for chunk in chunks])
    for chunk, answer in zip(chunks, batches):
        if answer["status"] != 200:
            for chat in chunk:
                out[chat] = {"batch_status": answer["status"]}
            continue
        for item in answer["body"]:
            out[item["id"]] = {"update_time": item.get("update_time"),
                               "latest_assistant": item.get("latest_assistant_turn_created_at")}
    streams = backend([{"method": "GET", "path": f"/backend-api/conversation/{chat}/stream_status"}
                       for chat in ids], parallel=16)
    for chat, answer in zip(ids, streams):
        out[chat]["stream"] = (answer["body"].get("status") if answer["status"] == 200
                               else "ERROR" if answer["status"] is None else f"HTTP_{answer['status']}")
    return out


def fetch_summaries(ids):
    """Read each conversation, one at a time; the first 429 ends the full reads."""
    answers = backend([{"method": "GET", "path": f"/backend-api/conversation/{chat}"} for chat in ids],
                      stop_at_429=True)
    limited = any(answer["status"] == 429 for answer in answers)
    return {chat: summarize(answer["body"]) if answer["status"] == 200
            else {"status": 429 if limited and answer["status"] is None else answer["status"]}
            for chat, answer in zip(ids, answers)}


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
        help="How many chats, newest by sidebar-list time, to check for activity (default 20; "
        "0 = every chat), "
        "in addition to every open tab and every recorder-busy chat.",
    )
    parser.add_argument(
        "--match", default="", help="Only chats whose title contains this text."
    )
    parser.add_argument(
        "--archived",
        action="store_true",
        help="Read archived conversations instead of active ones.",
    )
    parser.add_argument("--devtools", default=DEVTOOLS)
    parser.add_argument(
        "--sessions",
        required=True,
        help="This app's recorder directory (the justfile's sessions_dir).",
    )
    parser.add_argument("--json", action="store_true", help="Machine-readable output.")
    args = parser.parse_args()

    list_size = 0 if args.match or args.candidates == 0 else 100 * (1 + args.candidates // 100)
    body = fetch_index("true" if args.archived else "false", list_size)
    if not body.get("items"):
        sys.exit(
            "ChatGPT did not answer the conversation list"
            + (f" (status {body['error']})" if body.get("error") else "")
        )
    titles = {item["id"]: item.get("title") or "" for item in body["items"]}
    tabs, tab_titles = tab_turn_states(args.devtools)
    titles.update({chat: title for chat, title in tab_titles.items() if chat in titles})
    states = recorded_states(Path(args.sessions).expanduser())
    generating = {
        chat
        for chat in titles
        if tabs.get(chat) == "in_progress" or states.get(chat, (0, "-", ""))[1] == "busy"
    }

    newest = sorted(
        body["items"], key=lambda item: epoch(item.get("update_time")), reverse=True
    )
    candidates = {item["id"] for item in newest[: args.candidates or None]}
    candidates |= generating | {chat for chat in tabs if chat in titles}
    candidates = {
        chat
        for chat in candidates
        if not args.match or args.match.lower() in titles[chat].lower()
    }

    activity = fetch_activity(sorted(candidates))
    if candidates and not any("update_time" in seen for seen in activity.values()):
        sys.exit(
            "ChatGPT answered none of the per-chat metadata calls "
            "(POST /backend-api/conversations/batch); try again, or lower --candidates"
        )

    now = time.time()
    rows = activity_rows(candidates, titles, tabs, states, activity, now, args.minutes)

    summaries = fetch_summaries([row["id"] for row in rows if "status" not in row])
    for row in rows:
        if "status" not in row:
            row.update(summaries.get(row["id"]) or {"status": None})

    if args.json:
        keys = ("id", "title", "state", "last_at", "model", "models", "user", "assistant",
                "tool", "tokens", "action", "status")
        print(json.dumps([{key: row.get(key) for key in keys} for row in rows], indent=1))
        return

    print(render(rows, now))
    if any("status" in row for row in rows):
        print(
            "\n!n is the HTTP status of a read that failed (!None: no reply); run again.",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
