#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.25", "tree-sitter-javascript>=0.25"]
# ///
"""Generate docs/chatgpt-backend-api.openapi.json, an OpenAPI 3.1 description of the ChatGPT web
backend API, from the chatgpt.com page build.

Mining: the page's JavaScript is parsed with tree-sitter (https://tree-sitter.github.io), and every
call `<client>.safeGet|safePost|safePut|safePatch|safeDelete("/path", {parameters: {query: {...}},
requestBody: {...}})` (and the plain get/post/... spellings) becomes one operation, with the keys
the call site writes in `query` and `requestBody`. The entry chunks are listed in the page HTML;
the webpack runtime maps every lazy chunk id to a hash. Static CDN files only; no account request.

Types come from two committed inputs, never from the bundle:
  * SCHEMAS and OBSERVED below: confirmed by live requests or archived conversation bodies;
  * docs/chatgpt-backend-api-live-schemas.json: response schemas inferred by
    scripts/chatgpt-live-schemas.py from live requests (types only, no values).
Every other operation is `x-evidence: ["bundle"]`: the client calls it, nothing more is known.
`intercepted` marks a request that a real click sent and that a test harness answered with a fake
200, so the server never saw it.

Chunk URLs carry a content hash, so the extracted calls of each chunk are cached by URL in
`--cache`; a rerun downloads only chunks that are new.

Usage:
  chatgpt-openapi.py --cache DIR           regenerate the OpenAPI file
  chatgpt-openapi.py --cache DIR --check   exit 1 if the committed file differs from a regeneration
"""

import argparse
import datetime
import json
import re
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import tree_sitter as ts
import tree_sitter_javascript as tsjs

ORIGIN = "https://chatgpt.com"
DOCS = Path(__file__).resolve().parent.parent / "docs"
OUT = DOCS / "chatgpt-backend-api.openapi.json"
LIVE_SCHEMAS = DOCS / "chatgpt-backend-api-live-schemas.json"
ASSET = re.compile(
    r"(?:/cdn/assets/(?:[A-Za-z0-9_.~-]+/)*)?[A-Za-z0-9_.~-]+\.[0-9a-f]{10}\.js(?![A-Za-z0-9_])"
)
CHUNK_PAIR = re.compile(r'[{,](\d+(?:e\d+)?):"([0-9a-f]{10,})"')
HTTP_VERBS = {"get", "post", "put", "patch", "delete"}
LANGUAGE = ts.Language(tsjs.language())
CALLS = ts.Query(
    LANGUAGE,
    "(call_expression function: (member_expression property: (property_identifier) @via) "
    "arguments: (arguments) @args) @call",
)


def fetch(url, cache, keep):
    """Body of `url`, which the page or its runtime chunk map names. `keep` stores it in the cache.
    A 404 means that the URL was built wrong or the build changed during the run, so it exits."""
    target = cache / "raw" / re.sub(r"[^A-Za-z0-9_.-]", "_", url.removeprefix(ORIGIN))
    if target.exists():
        return target.read_bytes()
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    for _ in range(3):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                sys.exit(
                    f"HTTP 404 for {url}, which the page or its runtime chunk map names; "
                    "the URL form is wrong or the build changed during the run"
                )
        except OSError:
            continue
        else:
            if keep:
                target.write_bytes(body)
            return body
    sys.exit(f"could not download {url}")


RUNTIME_CSS = re.compile(r"([A-Za-z_$][\w$]*)\.miniCssF=")
DIRECT_CHUNK = re.compile(
    r'(?<![\w.])(\d+(?:e\d+)?)===\w\?(?:"assets/"\+\w\+"|`assets/\$\{\w\})\.([0-9a-f]{10})\.js["`]'
)


def chunk_id(literal):
    """A chunk id as the minifier writes it: `253484`, or `253e3` for 253000."""
    mantissa, _, exponent = literal.partition("e")
    return str(int(mantissa) * 10 ** int(exponent or 0))


def public_path(entry_texts):
    """The webpack public path `<runtime>.p="/..."` of the runtime that sets `<runtime>.miniCssF`."""
    runtimes = []
    for text in entry_texts:
        css = RUNTIME_CSS.search(text)
        if css is None:
            continue
        runtimes.append(css.group(1))
        found = re.search(re.escape(css.group(1)) + r'\.p="(/[^"]*)"', text)
        if found:
            return found.group(1)
    sys.exit(
        f'no webpack public path (<runtime>.p="/...") found; runtimes with miniCssF: {runtimes or "none"}; '
        "the page's bundles have a new form, and public_path must read it"
    )


def asset_url(name, base):
    """URL of an asset that the page names by its full path or by its bare file name."""
    return ORIGIN + name if name.startswith("/") else f"{ORIGIN}{base}assets/{name}"


def lazy_chunk_urls(entry_texts):
    """The webpack runtime maps lazy chunk ids to file names in `<runtime>.u=a=>...`, just before
    `<runtime>.miniCssF`: some ids by `id===a?"assets/"+a+".hash.js"` (from 2026-12, the template
    `id===a?`assets/${a}.hash.js``), the rest by an `"assets/async/"` name with a
    `({id:"hash",...})[a]` map. The names are relative to the public path `<runtime>.p` (from
    2026-12, `/cdn/assets/startup-v2/optimized/`). The name of the runtime variable changes
    between builds (`n` until 2026-11, `m` from 2026-11-25)."""
    base = public_path(entry_texts)
    for text in entry_texts:
        css = RUNTIME_CSS.search(text)
        if css is None:
            continue
        start = text.rfind(f"{css.group(1)}.u=", 0, css.start())
        if start < 0:
            continue
        part = text[start : css.start()]
        direct = DIRECT_CHUNK.findall(part)
        pairs = CHUNK_PAIR.findall(part)
        if not direct or not pairs:
            sys.exit(
                f"the runtime chunk map of {css.group(1)}.u= gave {len(direct)} direct chunks and "
                f"{len(pairs)} async chunk entries; lazy_chunk_urls must read its new form"
            )
        return [
            f"{ORIGIN}{base}assets/{chunk_id(chunk)}.{digest}.js"
            for chunk, digest in direct
        ] + [
            f"{ORIGIN}{base}assets/async/{chunk_id(chunk)}.{digest}.js"
            for chunk, digest in pairs
        ]
    sys.exit(
        "no webpack runtime chunk map (<runtime>.u= before <runtime>.miniCssF) found in the entry chunks; "
        "the page's bundles have a new form, and lazy_chunk_urls must read it"
    )


def text_of(node):
    return node.text.decode("utf-8", "replace")


def string_value(node):
    """The value of a plain string or substitution-free template literal, else None."""
    if node.type == "string":
        return text_of(node)[1:-1]
    if node.type == "template_string" and not any(
        c.type == "template_substitution" for c in node.children
    ):
        return text_of(node)[1:-1]
    return None


def object_keys(node):
    """Top-level key names of an object literal; "...spread" for a spread; None if not an object."""
    if node is None or node.type != "object":
        return None
    keys = []
    for child in node.named_children:
        if child.type == "spread_element":
            keys.append("...spread")
        elif child.type == "shorthand_property_identifier":
            keys.append(text_of(child))
        elif child.type in ("pair", "method_definition"):
            name = (
                child.child_by_field_name("key")
                if child.type == "pair"
                else child.child_by_field_name("name")
            )
            if name is not None and name.type in ("property_identifier", "identifier"):
                keys.append(text_of(name))
            elif name is not None and name.type == "string":
                keys.append(text_of(name)[1:-1])
            else:
                keys.append("...computed")
    return keys


def member(obj, name):
    """Value node of key `name` in an object literal, or None."""
    for child in obj.named_children:
        if child.type == "pair":
            key = child.child_by_field_name("key")
            if key is not None and text_of(key).strip("\"'") == name:
                return child.child_by_field_name("value")
        elif child.type == "shorthand_property_identifier" and text_of(child) == name:
            return child
    return None


def calls_in(data):
    """Backend call sites in one JavaScript file: [{via, path, query, body}].

    `query` and `body` are key lists, or None when the call site passes no such object, or a
    value that is not an object literal (then "dynamic" names which)."""
    root = LANGUAGE and ts.Parser(LANGUAGE).parse(data).root_node
    found = []
    for _, captured in ts.QueryCursor(CALLS).matches(root):
        via = text_of(captured["via"][0])
        if via.removeprefix("safe").lower() not in HTTP_VERBS:
            continue
        arguments = captured["args"][0].named_children
        path = string_value(arguments[0]) if arguments else None
        if path is None or not re.match(r"^/[A-Za-z_]", path):
            continue
        options = (
            arguments[1]
            if len(arguments) > 1 and arguments[1].type == "object"
            else None
        )
        parameters = member(options, "parameters") if options else None
        query_node = (
            member(parameters, "query")
            if parameters is not None and parameters.type == "object"
            else None
        )
        body_node = member(options, "requestBody") if options else None
        dynamic = [
            name
            for name, node in (("query", query_node), ("body", body_node))
            if node is not None and node.type != "object"
        ]
        found.append(
            {
                "via": via,
                "path": path,
                "query": object_keys(query_node),
                "body": object_keys(body_node),
                "dynamic": dynamic,
            }
        )
    return found


def chunk_calls(url, cache, keep):
    """Calls of one chunk, cached by its content-hashed URL."""
    target = (
        cache
        / "calls"
        / (re.sub(r"[^A-Za-z0-9_.-]", "_", url.removeprefix(ORIGIN)) + ".json")
    )
    if target.exists():
        return json.loads(target.read_text())
    found = calls_in(fetch(url, cache, keep))
    target.write_text(json.dumps(found))
    return found


def mine(cache):
    for sub in ("raw", "calls"):
        (cache / sub).mkdir(parents=True, exist_ok=True)
    home = fetch(ORIGIN + "/", cache, keep=False).decode("utf-8", "replace")
    home_names = ASSET.findall(home)
    bare = sorted(name for name in home_names if not name.startswith("/"))
    if bare or not home_names:
        sys.exit(
            f"the page HTML names {len(home_names)} scripts, {len(bare)} without a /cdn/assets/ path "
            f"(first: {bare[:3]}); mine() reads only full /cdn/assets/ paths from the HTML"
        )
    entry_urls = sorted(ORIGIN + name for name in set(home_names))
    entry_texts = [
        fetch(url, cache, keep=True).decode("utf-8", "replace") for url in entry_urls
    ]
    base = public_path(entry_texts)
    for text in list(entry_texts):
        for url in sorted(
            {asset_url(name, base) for name in ASSET.findall(text)} - set(entry_urls)
        ):
            entry_urls.append(url)
            entry_texts.append(fetch(url, cache, keep=True).decode("utf-8", "replace"))
    urls = entry_urls + lazy_chunk_urls(entry_texts)
    with ThreadPoolExecutor(6) as pool:
        per_chunk = list(
            pool.map(lambda url: chunk_calls(url, cache, keep=url in entry_urls), urls)
        )
    return [call for calls in per_chunk for call in calls]


def merge_calls(calls):
    """{(METHOD, path): {query, body, dynamic, via}} over every call site of that operation."""
    operations = {}
    for call in calls:
        key = (call["via"].removeprefix("safe").upper(), call["path"])
        entry = operations.setdefault(
            key, {"query": set(), "body": set(), "dynamic": set(), "via": set()}
        )
        entry["query"] |= set(call["query"] or [])
        entry["body"] |= set(call["body"] or [])
        entry["dynamic"] |= set(call["dynamic"])
        entry["via"].add(call["via"])
    return operations


ISO = {"type": "string", "format": "date-time"}
NULLABLE_STRING = {"type": ["string", "null"]}
SCHEMAS = {
    "ConversationMeta": {
        "description": "Chat metadata without message bodies (list item and batch item). Times are ISO-8601 strings.",
        "type": "object",
        "required": ["id", "title", "create_time", "update_time"],
        "properties": {
            "id": {"type": "string"},
            "title": NULLABLE_STRING,
            "create_time": ISO,
            "update_time": ISO,
            "latest_assistant_turn_created_at": {"oneOf": [ISO, {"type": "null"}]},
            "is_archived": {"type": "boolean"},
            "is_starred": {"type": ["boolean", "null"]},
            "is_temporary_chat": {"type": "boolean"},
            "is_do_not_remember": {"type": ["boolean", "null"]},
            "memory_scope": {"type": "string"},
            "async_status": {"type": ["integer", "null"]},
            "gizmo_id": NULLABLE_STRING,
            "conversation_origin": NULLABLE_STRING,
            "conversation_template_id": NULLABLE_STRING,
            "pinned_time": {"oneOf": [ISO, {"type": "null"}]},
            "context_scopes_v2": {"type": "object"},
            "safe_urls": {"type": "array", "items": {"type": "string"}},
            "blocked_urls": {"type": "array", "items": {"type": "string"}},
            "sugar_item_visible": {"type": "boolean"},
        },
        "additionalProperties": True,
    },
    "ConversationList": {
        "type": "object",
        "required": ["items", "total", "limit", "offset"],
        "properties": {
            "items": {
                "type": "array",
                "items": {"$ref": "#/components/schemas/ConversationMeta"},
            },
            "total": {"type": "integer"},
            "limit": {"type": "integer"},
            "offset": {"type": "integer"},
        },
    },
    "StreamStatus": {
        "type": "object",
        "required": ["status"],
        "properties": {
            "status": {
                "type": "string",
                "description": "COMPLETE when no turn runs (also for ids that do not exist); IS_STREAMING while a turn runs. IS_STREAMING was also seen on chats whose newest update was 28 h to 24 d old, so it does not prove a live turn. Other values are not observed.",
                "examples": ["COMPLETE", "IS_STREAMING"],
            }
        },
    },
    "Message": {
        "type": "object",
        "properties": {
            "id": {"type": "string"},
            "author": {
                "type": "object",
                "properties": {
                    "role": {"enum": ["user", "assistant", "tool", "system"]},
                    "name": NULLABLE_STRING,
                    "metadata": {"type": "object"},
                },
            },
            "create_time": {
                "type": ["number", "null"],
                "description": "Epoch seconds.",
            },
            "update_time": {"type": ["number", "null"]},
            "content": {
                "type": "object",
                "required": ["content_type"],
                "description": "Discriminated by content_type: code, thoughts, text, execution_output, multimodal_text, reasoning_recap, model_editable_context, user_editable_context, system_error, computer_output, tether_browsing_display, tether_quote.",
                "properties": {"content_type": {"type": "string"}},
                "additionalProperties": True,
            },
            "status": {
                "type": "string",
                "examples": [
                    "finished_successfully",
                    "in_progress",
                    "finished_partial_completion",
                ],
            },
            "end_turn": {"type": ["boolean", "null"]},
            "weight": {"type": "integer"},
            "recipient": {"type": "string"},
            "channel": NULLABLE_STRING,
            "metadata": {"type": "object", "additionalProperties": True},
        },
    },
    "ConversationNode": {
        "type": "object",
        "required": ["id", "children"],
        "properties": {
            "id": {"type": "string"},
            "parent": NULLABLE_STRING,
            "children": {"type": "array", "items": {"type": "string"}},
            "message": {
                "oneOf": [{"$ref": "#/components/schemas/Message"}, {"type": "null"}]
            },
        },
    },
    "Conversation": {
        "description": "Full conversation body. Shape from archived bodies; times are epoch seconds here.",
        "type": "object",
        "required": ["conversation_id", "current_node", "mapping"],
        "properties": {
            "conversation_id": {"type": "string"},
            "title": NULLABLE_STRING,
            "create_time": {"type": "number"},
            "update_time": {"type": "number"},
            "current_node": {
                "type": "string",
                "description": "Newest node on the current branch; follow `parent` links to the root.",
            },
            "mapping": {
                "type": "object",
                "additionalProperties": {
                    "$ref": "#/components/schemas/ConversationNode"
                },
            },
            "default_model_slug": NULLABLE_STRING,
            "is_archived": {"type": "boolean"},
            "is_temporary_chat": {"type": "boolean"},
            "memory_scope": {"type": "string"},
            "async_status": {"type": ["integer", "null"]},
        },
        "additionalProperties": True,
    },
    "Error": {
        "type": "object",
        "properties": {"detail": {}},
        "additionalProperties": True,
    },
}


def json_response(description, schema):
    return {
        "description": description,
        "content": {"application/json": {"schema": schema}},
    }


RATE_LIMITED = {
    "description": 'History-detail budget spent. Body {"detail":"Too many requests"}. Honour Retry-After; do not retry in a loop.',
    "headers": {
        "Retry-After": {
            "schema": {"type": "integer"},
            "description": "Seconds; 50 or 51 observed on 2026-11-22, 7 to 42 on 2026-11-25, 4 to 44 on 2026-12-24.",
        },
        "X-OAI-History-Initial-Retry-After": {
            "schema": {"type": "integer"},
            "description": "Seconds; the same number as Retry-After on 2026-11-25.",
        },
        "X-OAI-History-Detail-Rate-Limited": {
            "schema": {"type": "string"},
            "description": "1",
        },
    },
    "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Error"}}},
}
ERROR_REF = {"$ref": "#/components/schemas/Error"}


def answer(description, *names):
    return json_response(
        description,
        {"type": "object", "properties": {name: {} for name in names}},
    )


SUCCESS = answer("Observed live 2026-12-24.", "success")
SCRIPT_ONLY = "Read from the page's scripts 2026-12-24; not sent."

OBSERVED = {
    ("GET", "/conversations"): {
        "summary": "Sidebar list of chats (ids, titles, times).",
        "evidence": ["live", "repo"],
        "query": {
            "order": {
                "type": "string",
                "enum": ["updated"],
                "description": "order=created returns HTTP 500.",
            },
            "is_archived": {"type": "boolean"},
            "offset": {"type": "integer", "minimum": 0},
            "limit": {
                "type": "integer",
                "maximum": 100,
                "description": "Above 100 returns HTTP 422.",
            },
        },
        "responses": {
            "200": json_response(
                "Pinned chats first; otherwise not strictly newest first. update_time freezes while a long turn runs.",
                {"$ref": "#/components/schemas/ConversationList"},
            ),
            "422": json_response("limit above 100.", ERROR_REF),
            "500": json_response("order=created.", ERROR_REF),
        },
    },
    ("POST", "/conversations/batch"): {
        "summary": "Chat metadata for up to 10 ids, no message bodies. Not under the history-detail budget.",
        "evidence": ["live", "page"],
        "body": {
            "conversation_ids": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": 10,
            },
            "include_full_history": {"type": "boolean"},
        },
        "body_required": ["conversation_ids"],
        "responses": {
            "200": json_response(
                "update_time follows a running turn.",
                {
                    "type": "array",
                    "items": {"$ref": "#/components/schemas/ConversationMeta"},
                },
            ),
            "422": json_response("More than 10 ids.", ERROR_REF),
        },
    },
    ("GET", "/conversation/{conversation_id}/stream_status"): {
        "summary": "Whether a turn is generating. Cheap (21 bytes); not under the history-detail budget.",
        "evidence": ["live", "page"],
        "responses": {
            "200": json_response(
                "Also returned for ids that do not exist.",
                {"$ref": "#/components/schemas/StreamStatus"},
            ),
            "404": {"description": "The page maps this to UNAVAILABLE."},
        },
    },
    ("GET", "/conversation/{conversation_id}/messages/{message_id}/existence"): {
        "summary": "Whether the server has a message in a conversation. Not under the history-detail budget; it has a limit of its own.",
        "evidence": ["live"],
        "responses": {
            "200": json_response(
                "status is present or absent.",
                {
                    "type": "object",
                    "properties": {
                        "conversation_id": {"type": "string"},
                        "message_id": {"type": "string"},
                        "status": {"type": "string", "enum": ["present", "absent"]},
                    },
                    "required": ["status"],
                },
            ),
            "429": RATE_LIMITED,
        },
    },
    ("GET", "/conversation/{conversation_id}"): {
        "summary": "Full conversation body. Under the history-detail budget.",
        "evidence": ["live", "archive"],
        "responses": {
            "200": json_response(
                "Whole tree including edited-away branches.",
                {"$ref": "#/components/schemas/Conversation"},
            ),
            "413": json_response(
                "detail.code conversation_length_exceeds_limit.", ERROR_REF
            ),
            "429": RATE_LIMITED,
        },
    },
    ("GET", "/conversations/{conversation_id}"): {
        "summary": "The page's own conversation load. Under the history-detail budget. Body shape not observed.",
        "evidence": ["live"],
        "query": {
            "num_turns": {"type": "integer"},
            "include_has_versions": {"type": "boolean"},
        },
        "responses": {
            "429": RATE_LIMITED,
            "423": {"description": "The page expects this status."},
        },
    },
    ("PATCH", "/conversation/{conversation_id}"): {
        "summary": 'Update a chat: is_archived archives, is_starred pins (true) or unpins (false), gizmo_id moves to a project ("" removes). current_node_id selects a response. At most 10 pinned chats (2026-12-02).',
        "evidence": ["live", "repo", "bundle"],
        "body": {
            "is_archived": {"type": "boolean"},
            "is_starred": {
                "type": "boolean",
                "description": "Unpin (false) seen intercepted; a no-op false answered 200 live.",
            },
            "gizmo_id": {
                "type": "string",
                "description": "Project id; an empty string removes the chat from its project. Changes update_time (2026-12-24).",
            },
            "current_node_id": {
                "type": "string",
                "description": "Newest node below the chosen response (2026-12-04).",
            },
        },
        "responses": {
            "200": json_response(
                "Observed for is_starred false, and on 2026-12-24 for is_archived and gizmo_id.",
                {
                    "type": "object",
                    "properties": {"success": {"type": "boolean"}},
                    "required": ["success"],
                },
            ),
            "429": json_response(
                "is_starred true with 10 chats pinned: detail says that no more than 10 conversations can be pinned.",
                ERROR_REF,
            ),
        },
    },
    ("GET", "/pins"): {
        "summary": "Pinned items of one type, with pinned_at. The page reads each type on load.",
        "evidence": ["live"],
        "query": {
            "item_type": {
                "type": "string",
                "enum": ["conversation", "project", "gizmo", "feature"],
            }
        },
        "responses": {
            "200": json_response(
                "A bare array.",
                {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "item_type": {"type": "string"},
                            "item": {},
                            "pinned_at": {},
                            "is_goal_conversation": {"type": "boolean"},
                            "shows_goal_icon": {"type": "boolean"},
                        },
                    },
                },
            ),
        },
    },
    ("PATCH", "/projects/{project_id}"): {
        "summary": "Change a project. name, emoji, instructions and theme are required together; a rename leaves memory_scope out (2026-12-24).",
        "evidence": ["live", "bundle"],
        "body": {
            "name": {"type": "string"},
            "instructions": {"type": "string"},
            "emoji": {},
            "theme": {},
            "memory_scope": {
                "type": "string",
                "description": "project_v2 observed 2026-12-24.",
            },
        },
        "body_required": ["name", "emoji", "instructions", "theme"],
        "responses": {
            "422": json_response(
                "One of the four required fields is missing.", ERROR_REF
            ),
            "200": json_response(
                "The page reports a failure when error is not null.",
                {
                    "type": "object",
                    "properties": {
                        "resource": {"type": "object"},
                        "error": {},
                        "sharing_targets": {"type": "array"},
                    },
                },
            ),
        },
    },
    ("POST", "/f/conversation"): {
        "summary": "Send a message. action next sends; action variant with regeneration_source error_retry is the Retry of a failed send. Nothing is resent by itself.",
        "evidence": ["live", "bundle"],
        "body": {
            "action": {"type": "string", "enum": ["next", "variant"]},
            "parent_message_id": {
                "type": "string",
                "description": "Absent when edit is present (2026-12-24).",
            },
            "gizmo_id": {
                "type": "string",
                "description": "Project of a first send (stopped send, 2026-12-24).",
            },
            "conversation_mode": {
                "type": "object",
                "description": "kind gizmo_interaction with gizmo_id for a project (stopped send, 2026-12-24).",
            },
            "edit": {
                "type": "object",
                "description": "mode, prompt_id and history_revision of the page's Edit control (live, 2026-12-24).",
            },
            "regeneration_source": {"type": "string"},
            "variant_purpose": {"type": "string"},
            "history_and_training_disabled": {
                "type": "boolean",
                "description": "True for a temporary chat (2026-12-05).",
            },
            "temporary_chat_requests_personalization": {
                "type": "boolean",
                "description": "The Personalized choice of a temporary chat.",
            },
        },
        "responses": {
            "200": {
                "description": "The reply as an event stream.",
                "content": {"text/event-stream": {}},
            },
            "default": json_response(
                "The page shows detail or error word for word, with Retry.", ERROR_REF
            ),
        },
    },
    ("POST", "/f/conversation/resume"): {
        "summary": "Continue a stream that ended early from an event offset. Tried 12 times from 300 ms, factor 1.5, at most 5 s.",
        "evidence": ["live", "bundle"],
        "body": {
            "conversation_id": {"type": "string"},
            "offset": {
                "type": "integer",
                "minimum": 0,
                "description": "Events already received.",
            },
        },
        "responses": {
            "200": {
                "description": "The rest of the reply as an event stream.",
                "content": {"text/event-stream": {}},
            },
            "404": json_response(
                "tokenless_resume_unavailable or conduit_miss; the page then polls.",
                ERROR_REF,
            ),
        },
    },
    ("GET", "/memories"): {
        "summary": "Saved memories of the account (Settings, Personalization).",
        "evidence": ["live", "bundle"],
        "query": {"include_memory_entries": {"type": "boolean"}},
        "responses": {"200": {"description": "JSON."}},
    },
    ("GET", "/shared_conversations"): {
        "summary": "Shared links list (Settings, Data controls, Shared links).",
        "evidence": ["live", "bundle"],
        "query": {"order": {"type": "string"}},
        "responses": {"200": {"description": "JSON."}},
    },
    ("GET", "/automations"): {
        "summary": "Scheduled tasks of one section of the Tasks view.",
        "evidence": ["live", "bundle"],
        "query": {"filter": {"type": "string"}, "limit": {"type": "integer"}},
        "responses": {"200": {"description": "JSON."}},
    },
    ("POST", "/files/library"): {
        "summary": "File library of the Space view; also sent when Home opens.",
        "evidence": ["live", "bundle"],
        "responses": {"200": {"description": "JSON."}},
    },
    ("GET", "/my/recent/image_gen"): {
        "summary": "Generated images of the account (Images, My images).",
        "evidence": ["live", "bundle"],
        "query": {"limit": {"type": "integer"}},
        "responses": {"200": {"description": "JSON."}},
    },
    ("POST", "/conversation/{conversation_id}/save"): {
        "summary": "Save a temporary chat. The response names the new ordinary conversation.",
        "evidence": ["live", "bundle"],
        "body": {
            "selected_leaf_id": {
                "type": "string",
                "description": "Stored current leaf of the temporary chat.",
            }
        },
        "body_required": ["selected_leaf_id"],
        "responses": {
            "200": json_response(
                "The newly saved conversation id.",
                {
                    "type": "object",
                    "properties": {"conversation_id": {"type": "string"}},
                    "required": ["conversation_id"],
                },
            )
        },
    },
    ("POST", "/f/conversation/prepare"): {
        "summary": "Sent while typing and when Edit opens; answers status ok and a conduit_token. A temporary chat carries its flag and personalization choice here too (2026-12-05).",
        "evidence": ["live", "bundle"],
        "body": {
            "history_and_training_disabled": {
                "type": "boolean",
                "description": "True for a temporary chat.",
            },
            "temporary_chat_requests_personalization": {
                "type": "boolean",
                "description": "The Personalized choice of a temporary chat.",
            },
        },
        "responses": {"200": {"description": "JSON."}},
    },
    ("GET", "/websites"): {
        "summary": "Sites of the account (Sites tab).",
        "evidence": ["live", "bundle"],
        "query": {
            "limit": {"type": "integer"},
            "include_editable": {"type": "boolean"},
        },
        "responses": {"200": {"description": "JSON."}},
    },
    ("POST", "/global/search/open"): {
        "summary": "Sent when the search dialog opens. No body in the answer.",
        "evidence": ["live", "bundle"],
        "responses": {"204": {"description": "No content."}},
    },
    ("GET", "/conversations/{conversation_id}/versions"): {
        "summary": "The other versions of a user message (See versions). Switching versions in the dialog sends no request and does not change current_node.",
        "evidence": ["live", "bundle"],
        "query": {
            "message_id": {
                "type": "string",
                "description": "A user message on the current branch.",
            }
        },
        "responses": {
            "200": json_response(
                "Array of the versions that are not current; each is an array of message objects (user, assistant).",
                {
                    "type": "array",
                    "items": {"type": "array", "items": {"type": "object"}},
                },
            ),
        },
    },
    ("POST", "/conversation/new_branch"): {
        "summary": "Branch in new chat. The answer is a copy of the chat that is not stored; the first send stores it (2026-12-04).",
        "evidence": ["live", "intercepted", "bundle"],
        "body": {
            "conversation_id": {"type": "string"},
            "message_id": {
                "type": "string",
                "description": "Leaf assistant message of the chosen version.",
            },
        },
        "body_required": ["conversation_id", "message_id"],
        "responses": {"200": answer("Observed live 2026-12-04.", "conversation")},
    },
    ("GET", "/synthesize"): {
        "summary": "Read aloud of a stored reply (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {
            "conversation_id": {"type": "string"},
            "message_id": {"type": "string"},
            "format": {"type": "string", "description": "aac observed."},
        },
        "responses": {
            "200": {"description": "The sound.", "content": {"audio/aac": {}}}
        },
    },
    ("GET", "/conversation/{conversation_id}/messages/{message_id}/edit-revision"): {
        "summary": "Read by the page's Edit control before its send (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {
            "expected_current_node": {"type": "string"},
            "mode": {
                "type": "string",
                "description": "replace_latest observed; branch_before_prompt read from the scripts.",
            },
        },
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.", "history_revision", "parent_message_id"
            ),
            "409": json_response(
                "detail invalid_edit_target observed live 2026-12-24 for the only user message of a chat; ambiguous_edit_target, edit_target_continued and stale_prompt_edit read from the scripts.",
                ERROR_REF,
            ),
        },
    },
    ("POST", "/conversation/id/{conversation_id}/rename"): {
        "summary": "Rename a chat. Changes update_time (2026-12-24).",
        "evidence": ["live", "page"],
        "body": {"title": {"type": "string"}},
        "body_required": ["title"],
        "responses": {"200": SUCCESS},
    },
    ("DELETE", "/conversation/id/{conversation_id}"): {
        "summary": "Delete a chat. The two query parameters are the Delete files option (2026-12-24).",
        "evidence": ["live", "page"],
        "query": {
            "delete_generated_artifacts": {"type": "boolean"},
            "delete_uploaded_artifacts": {"type": "boolean"},
        },
        "responses": {"200": SUCCESS},
    },
    ("DELETE", "/gizmos/{gizmo_id_or_short_url}"): {
        "summary": "Delete a project and every chat in it (2026-12-24).",
        "evidence": ["live", "page"],
        "responses": {"200": answer("Observed live 2026-12-24.", "deleted")},
    },
    ("POST", "/projects"): {
        "summary": "New project (2026-12-24).",
        "evidence": ["live", "page"],
        "body": {
            "name": {"type": "string"},
            "instructions": {"type": "string"},
            "emoji": {},
            "theme": {},
            "memory_scope": {
                "type": "string",
                "description": "unset observed; the project then has global.",
            },
        },
        "responses": {"200": answer("Observed live 2026-12-24.", "resource")},
    },
    ("POST", "/projects/{project_id}/files"): {
        "summary": "Add uploaded files to a project (2026-12-24).",
        "evidence": ["live", "bundle"],
        "body": {
            "files": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "file_id": {"type": "string"},
                        "last_modified": {},
                        "location": {"type": "string", "description": "fs observed."},
                        "name": {"type": "string"},
                        "size": {"type": "integer"},
                        "type": {"type": "string"},
                    },
                },
            }
        },
        "responses": {"200": answer("Observed live 2026-12-24.", "resource")},
    },
    ("DELETE", "/projects/{project_id}/files/{file_id}"): {
        "summary": "Remove a file from a project (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {"200": answer("Observed live 2026-12-24.", "resource")},
    },
    ("GET", "/gizmos/{gizmo_id}/conversations"): {
        "summary": "Chats of a project; items carry gizmo_id and owner (2026-12-24).",
        "evidence": ["live", "repo"],
        "query": {
            "cursor": {"type": "string"},
            "limit": {"type": "integer"},
            "owned_only": {"type": "boolean"},
            "include_local_thread_placeholders": {"type": "boolean"},
        },
        "responses": {"200": answer("Observed live 2026-12-24.", "items", "cursor")},
    },
    ("GET", "/gizmos/{gizmo_id}/migrate/plugin"): {
        "summary": "Read when a GPT that became a plugin opens (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.", "deleted_plugin_id", "gizmo_config_id"
            )
        },
    },
    ("GET", "/live/conversations/{conversation_id}/session-sharing"): {
        "summary": "Read when the menu of an open chat opens (2026-12-24). Answer not recorded.",
        "evidence": ["live", "bundle"],
    },
    ("GET", "/locked_chats/status"): {
        "summary": "State of the PIN for locked chats (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.",
                "has_pin",
                "project_id",
                "pin_lockout_retry_after_seconds",
                "pin_reset_status",
                "pin_reset_id",
            )
        },
    },
    ("POST", "/locked_chats/unlock"): {
        "summary": "Gives the PIN before a chat is locked. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {"pin": {}, "pin_confirmation": {}},
    },
    ("POST", "/conversation/{conversation_id}/lock"): {
        "summary": "Lock a chat; an empty object with the project id in the header chatgpt-project-id. "
        + SCRIPT_ONLY,
        "evidence": ["bundle"],
    },
    ("GET", "/share/posts/mine"): {
        "summary": "Shared posts of the account (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {"limit": {"type": "integer"}},
        "responses": {"200": answer("Observed live 2026-12-24.", "items", "cursor")},
    },
    ("GET", "/shared_textdocs"): {
        "summary": "Shared canvases; empty for the observed account (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {"200": answer("Observed live 2026-12-24.", "shared_textdocs")},
    },
    ("POST", "/share/post"): {
        "summary": "Share prompt. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {"attachments_to_create": {"type": "array"}},
    },
    ("POST", "/projects/share"): {
        "summary": "Share project. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {"project_id": {}, "add_or_replace": {}, "remove": {}},
    },
    ("GET", "/spaces/v2"): {
        "summary": "Spaces of the Space view (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {
            "limit": {"type": "integer"},
            "include_edit_hint": {"type": "boolean"},
        },
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.",
                "items",
                "next_cursor",
                "next_page_source",
                "archive_retention_days",
            )
        },
    },
    ("GET", "/files/library/storage/usage"): {
        "summary": "Storage of the file library (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.",
                "plan_type",
                "limit_tier",
                "used_bytes",
                "allowed_bytes",
                "remaining_bytes",
                "is_over_limit",
                "breakdown_by_file_type",
                "breakdown_by_source",
            )
        },
    },
    ("GET", "/files/library/favorites"): {
        "summary": "Favorites of the file library (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.", "items", "cursor", "metadata_refresh_keys"
            )
        },
    },
    ("POST", "/files/library/favorites/status"): {
        "summary": "Favorite state of files (2026-12-24).",
        "evidence": ["live", "bundle"],
        "body": {"target_refs": {"type": "array"}},
        "responses": {"200": answer("Observed live 2026-12-24.", "items")},
    },
    ("GET", "/files/library/directories/path"): {
        "summary": "Path of a directory of the file library (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {"directory_id": {"type": "string"}},
        "responses": {"200": answer("Observed live 2026-12-24.", "items")},
    },
    ("GET", "/ps/plugins/installed"): {
        "summary": "Installed plugins of the Plugins view (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {
            "limit": {"type": "integer"},
            "includeExtensions": {"type": "boolean"},
        },
        "responses": {
            "200": answer("Observed live 2026-12-24.", "plugins", "pagination")
        },
    },
    ("GET", "/ps/plugins/home"): {
        "summary": "Sections of the Plugins view (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {"200": answer("Observed live 2026-12-24.", "sections")},
    },
    ("GET", "/websites/pinned"): {
        "summary": "Pinned sites; sent by the page itself (2026-12-24). Answer not recorded.",
        "evidence": ["live", "bundle"],
        "query": {"limit": {"type": "integer"}},
    },
    ("GET", "/messaging/rooms/{room_id}/messages"): {
        "summary": "Messages of the Dot thread (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {"limit": {"type": "integer"}},
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.", "items", "prev_cursor", "next_cursor"
            )
        },
    },
    ("GET", "/messaging/rooms/{room_id}/messages/{message_id}/elicitation"): {
        "summary": "Question of the Dot agent that waits for an answer (2026-12-24).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24.",
                "aeon_id",
                "elicitation",
                "request_fingerprint",
                "can_respond",
                "runtime_status",
            )
        },
    },
    ("POST", "/messaging/rooms/{room_id}/aeon/prepare"): {
        "summary": "Sent by the page when Dot opens (2026-12-24).",
        "evidence": ["live"],
        "responses": {"202": {"description": "Accepted."}},
    },
    ("POST", "/automations/save"): {
        "summary": "New or changed scheduled task. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {
            "jawbone_id": {},
            "title": {},
            "is_enabled": {},
            "prompt": {},
            "schedule": {},
            "default_timezone": {},
            "notifications_enabled": {},
            "email_enabled": {},
        },
    },
    ("POST", "/automations/set_status"): {
        "summary": "Pause or continue a scheduled task. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {"jawbone_id": {}, "is_enabled": {}},
    },
    ("POST", "/automations/remove"): {
        "summary": "Delete a scheduled task. " + SCRIPT_ONLY,
        "evidence": ["bundle"],
        "body": {"automation_id": {}},
    },
    ("GET", "/me"): {"summary": "User profile.", "evidence": ["live"]},
    ("GET", "/models"): {
        "summary": "Models available to the account.",
        "evidence": ["live"],
    },
    ("GET", "/settings/user"): {"summary": "Account settings.", "evidence": ["live"]},
    ("GET", "/accounts/check/v4-2023-04-27"): {
        "summary": "Accounts, plan and entitlements.",
        "evidence": ["live"],
    },
    ("GET", "/wham/usage"): {
        "summary": "Usage limits and credits.",
        "evidence": ["live"],
    },
    ("GET", "/celsius/ws/user"): {
        "summary": "Returns {websocket_url} for the realtime socket.",
        "evidence": ["live"],
    },
    ("POST", "/conversation/init"): {
        "summary": "Defaults, send block (blocked_features) and limits_progress. Response shape not recorded. A temporary chat carries its flag and personalization choice here too (2026-12-05).",
        "evidence": ["live", "repo"],
        "body": {
            "history_and_training_disabled": {
                "type": "boolean",
                "description": "True for a temporary chat.",
            },
            "temporary_chat_requests_personalization": {
                "type": "boolean",
                "description": "The Personalized choice of a temporary chat.",
            },
        },
    },
    ("GET", "/gizmos/snorlax/sidebar"): {
        "summary": "Projects (folders) for the sidebar. Answered 200 on 2026-11-22.",
        "evidence": ["live"],
    },
    ("GET", "/pins/content"): {
        "summary": "Pinned items. Answered 200 on 2026-11-22; the page reads it again after a refused pin (2026-12-02).",
        "evidence": ["live"],
        "query": {
            "include_checkpoint_cdn": {"type": "boolean"},
            "prefer_lite_checkpoint": {"type": "boolean"},
        },
    },
    ("GET", "/gizmos/{gizmo_id_or_short_url}"): {
        "summary": "A project or GPT with its tools and files. The page reads it before a project rename (2026-12-02).",
        "evidence": ["live", "bundle"],
        "responses": {
            "200": answer(
                "Observed live 2026-12-24. The settings of a project are gizmo.instructions, gizmo.memory_scope and gizmo.display (name, emoji, theme). An item of files has id, file_id, name, type, size, created_at, last_modified, location, metadata, library_file_id, file_size_tokens and file_response_type.",
                "gizmo",
                "tools",
                "files",
                "product_features",
            )
        },
    },
    ("GET", "/profiles/me/stats/streak"): {
        "summary": "Returns {current_streak_days}. Read when the profile menu opens (2026-12-02).",
        "evidence": ["live", "bundle"],
    },
    ("GET", "/pageConfigs/usage_limits"): {
        "summary": "Boolean flags for the usage menu. Read when the profile menu opens (2026-12-02).",
        "evidence": ["live", "bundle"],
    },
    ("GET", "/wham/accounts/check"): {
        "summary": "Accounts with plan_type and role. Read when the profile menu opens (2026-12-02).",
        "evidence": ["live", "bundle"],
    },
    ("GET", "/user_segments"): {
        "summary": "Returns {segments} of booleans. Read when the profile menu opens (2026-12-02).",
        "evidence": ["live", "bundle"],
    },
    ("POST", "/amphora/clear_settings_cache"): {
        "summary": "Sent when a chat opens (2026-12-02). Response not recorded.",
        "evidence": ["live", "bundle"],
    },
    ("POST", "/aip/connectors/links/list_accessible"): {
        "summary": "Connector links; sent when the search dialog opens (2026-12-02).",
        "evidence": ["live", "bundle"],
    },
    ("GET", "/tbo"): {
        "summary": 'Agent ("tbo") list. Answered 200 on 2026-11-22.',
        "evidence": ["live"],
    },
    ("GET", "/pets"): {
        "summary": "Companion list. Answered 200 on 2026-11-22.",
        "evidence": ["live"],
    },
    ("GET", "/memory/status"): {
        "summary": "GET answers 404: no such route for GET.",
        "evidence": ["live"],
        "responses": {"404": json_response("No such route for GET.", ERROR_REF)},
    },
    ("GET", "/codex/notification/subscriptions"): {
        "summary": "GET answers 405; the page calls this path with another method.",
        "evidence": ["live"],
        "responses": {"405": {"description": "GET is not allowed."}},
    },
    ("POST", "/files"): {
        "summary": "First request of an upload: the file entry (2026-12-04; for a project 2026-12-24).",
        "evidence": ["live", "page"],
        "body": {
            "file_name": {"type": "string"},
            "file_size": {"type": "integer"},
            "mime_type": {"type": "string"},
            "use_case": {
                "type": "string",
                "description": "my_files for a chat, gizmo for a project.",
            },
            "gizmo_id": {"type": "string", "description": "The project."},
            "entry_surface": {"type": "string"},
            "store_in_library": {"type": "boolean"},
            "library_persistence_mode": {"type": "string"},
        },
        "responses": {
            "200": answer(
                "status is success, or error with error_code.",
                "status",
                "file_id",
                "upload_url",
                "error_code",
            )
        },
    },
    ("POST", "/files/process_upload_stream"): {
        "summary": "Last request of an upload; one JSON object for each line of the answer (2026-12-04).",
        "evidence": ["live", "page"],
        "body": {
            "file_id": {"type": "string"},
            "file_name": {"type": "string"},
            "gizmo_id": {"type": "string"},
            "mime_type": {"type": "string"},
            "use_case": {"type": "string"},
            "index_for_retrieval": {"type": "boolean"},
            "entry_surface": {"type": "string"},
            "metadata": {"type": "object"},
        },
        "responses": {
            "200": {
                "description": "The events of the processing.",
                "content": {"text/event-stream": {}},
            }
        },
    },
    ("GET", "/files/download/{file_id}"): {
        "summary": "A signed address of a file (2026-12-24).",
        "evidence": ["live", "page"],
        "query": {
            "conversation_id": {"type": "string"},
            "inline": {"type": "boolean"},
            "download_intent": {"type": "boolean"},
        },
        "responses": {
            "200": answer(
                "Each field after download_url can be null.",
                "status",
                "download_url",
                "file_name",
                "file_size_bytes",
                "mime_type",
                "metadata",
            ),
            "404": json_response(
                "detail.code conversation_not_found for a chat that is gone.",
                ERROR_REF,
            ),
        },
    },
    ("GET", "/conversation/{conversation_id}/interpreter/download"): {
        "summary": "A signed address of a file that a reply names with a sandbox link (2026-12-24).",
        "evidence": ["live", "bundle"],
        "query": {
            "message_id": {"type": "string"},
            "sandbox_path": {"type": "string"},
        },
        "responses": {
            "200": answer("The form of files/download.", "status", "download_url")
        },
    },
    ("POST", "/stop_conversation"): {
        "summary": "Stop a turn. A 200 is not evidence that the turn stopped (2026-12-23).",
        "evidence": ["live", "bundle"],
        "body": {
            "conversation_id": {"type": "string"},
            "exclude_async_types": {"type": "array"},
            "turn_exchange_id": {
                "type": "string",
                "description": "Only with a best-of-n turn identity; 409 observed without one.",
            },
        },
        "body_required": ["conversation_id"],
        "responses": {
            "200": {"description": "Accepted."},
            "409": {"description": "Observed with the id of the user message."},
        },
    },
    ("POST", "/pins/{item_type}/{item_id}"): {
        "summary": "Pin an item. Only the refusal at 10 pinned items was observed (2026-12-04).",
        "evidence": ["live", "bundle"],
        "responses": {"429": json_response("10 items are pinned.", ERROR_REF)},
    },
    ("DELETE", "/pins/{item_type}/{item_id}"): {
        "summary": "Unpin an item (2026-12-04).",
        "evidence": ["live", "bundle"],
        "responses": {"200": answer("Observed live 2026-12-04.", "success")},
    },
    **{
        key: {
            "summary": f"Sent when the {view} opened (2026-12-24). Answer not recorded.",
            "evidence": ["live", "bundle"],
        }
        for view, keys in {
            "Space view": [
                ("GET", "/files/library/mounted/capabilities"),
                ("GET", "/pages/{page_id}"),
                ("GET", "/pages/sharing-badges"),
                ("GET", "/pages/child-hints"),
                ("POST", "/ps/apps/batch"),
                ("POST", "/aip/connectors/batch"),
            ],
            "Plugins view": [
                ("GET", "/ps/plugins/list"),
                ("GET", "/ps/plugins/canonical-app/{app_id}"),
                ("GET", "/ps/plugins/{plugin_id}"),
                ("GET", "/plugins/{plugin_id}/instances"),
            ],
            "Dot view": [
                ("GET", "/messaging/rooms/{room_id}"),
                ("GET", "/tbo/{tbo_id}"),
                ("GET", "/tbo/by-thread/{thread_id}"),
                ("GET", "/tbo/{tbo_id}/activity/header"),
                ("GET", "/tbo/{tbo_id}/activity/topics"),
                ("GET", "/tbo/{tbo_id}/activity/topics/{topic_id}/items"),
                ("GET", "/tbo/{tbo_id}/threads"),
                ("GET", "/tbo/{tbo_id}/channels/slack"),
                ("GET", "/tbo/{tbo_id}/channels/email"),
            ],
        }.items()
        for key in keys
    },
}


def operation_id(method, path):
    words = (
        re.sub(r"[{}]", "", path)
        .strip("/")
        .replace("-", "_")
        .replace(".", "_")
        .split("/")
    )
    return method.lower() + "_" + "_".join(words)


def live_overlay():
    """{(METHOD, path): {status, schema, body}} from the committed live-schema file."""
    document = json.loads(LIVE_SCHEMAS.read_text())
    return {
        tuple(key.split(" ", 1)): value for key, value in document["operations"].items()
    }


def build(operations, live, snapshot):
    found = dict(operations)
    for key in list(OBSERVED) + list(live):
        found.setdefault(
            key, {"query": set(), "body": set(), "dynamic": set(), "via": set()}
        )
    paths, canonical = {}, {}
    for (method, path), mined in sorted(
        found.items(), key=lambda item: (item[0][1], item[0][0])
    ):
        shape = re.sub(r"\{[^}]*\}", "{}", path)
        path = canonical.setdefault(shape, path)
        observed = OBSERVED.get((method, path), {})
        live_entry = live.get((method, path))
        responses = observed.get("responses")
        evidence = list(observed.get("evidence", ["bundle"]))
        if live_entry:
            responses = {
                str(live_entry["status"]): json_response(
                    "Observed live; types only.", live_entry["schema"]
                )
            }
            evidence = ["live"] + [e for e in evidence if e != "live" and e != "bundle"]
            if mined["via"]:
                evidence.append("bundle")
        operation = {
            "operationId": operation_id(method, path),
            "tags": [path.strip("/").split("/")[0]],
            "x-evidence": evidence,
            "responses": responses
            or {"default": {"description": "Response schema not extracted."}},
        }
        if observed.get("summary"):
            operation["summary"] = observed["summary"]
        parameters = [
            {"name": name, "in": "path", "required": True, "schema": {"type": "string"}}
            for name in re.findall(r"\{([^}]+)\}", path)
        ]
        query_types = observed.get("query", {})
        spread = {"...spread", "...computed"}
        for name in sorted(set(query_types) | (mined["query"] - spread)):
            parameters.append(
                {"name": name, "in": "query", "schema": query_types.get(name, {})}
            )
        if mined["query"] & spread or "query" in mined["dynamic"]:
            operation["x-query-dynamic"] = True
        if parameters:
            operation["parameters"] = parameters
        body_types = observed.get("body", {})
        body_keys = set(body_types) | (mined["body"] - spread)
        if body_keys or "body" in mined["dynamic"] or mined["body"] & spread:
            schema = {
                "type": "object",
                "properties": {k: body_types.get(k, {}) for k in sorted(body_keys)},
            }
            if observed.get("body_required"):
                schema["required"] = observed["body_required"]
            if mined["body"] & spread or "body" in mined["dynamic"]:
                schema["additionalProperties"] = True
            operation["requestBody"] = {
                "content": {"application/json": {"schema": schema}}
            }
        paths.setdefault(path, {})[method.lower()] = operation
    return {
        "openapi": "3.1.0",
        "info": {
            "title": "ChatGPT web backend API (as observed)",
            "version": snapshot,
            "description": "Unofficial. OpenAI publishes no specification. Operations come from the call sites in the chatgpt.com page build; x-evidence says what else confirms each one (live request, archived bodies, this repository's code). Types are filled in only where confirmed; an empty schema means unknown. A query or body key is listed when a call site names it; x-query-dynamic and additionalProperties mark call sites that also pass keys the parser cannot read. Re-verify before relying on a field. Prose, rate limits and caveats: docs/chatgpt-backend-api.md.",
        },
        "servers": [{"url": ORIGIN + "/backend-api"}],
        "security": [{"bearer": []}],
        "paths": paths,
        "components": {
            "securitySchemes": {
                "bearer": {
                    "type": "http",
                    "scheme": "bearer",
                    "description": "accessToken from GET /api/auth/session (cookies only), sent from a page on the chatgpt.com origin with credentials included.",
                }
            },
            "schemas": SCHEMAS,
        },
    }


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Compare with the committed file instead of writing.",
    )
    args = parser.parse_args()
    committed = json.loads(args.out.read_text()) if args.out.exists() else None
    snapshot = (
        committed["info"]["version"]
        if args.check and committed
        else datetime.date.today().isoformat()
    )
    document = build(merge_calls(mine(args.cache)), live_overlay(), snapshot)
    operations = sum(len(item) for item in document["paths"].values())
    if args.check:
        if document != committed:
            sys.exit(
                f"{args.out} is out of date: regenerate with chatgpt-openapi.py --cache {args.cache}"
            )
        print(f"{args.out} is current ({operations} operations)")
        return
    args.out.write_text(json.dumps(document, indent=1) + "\n")
    print(f"{len(document['paths'])} paths, {operations} operations -> {args.out}")


if __name__ == "__main__":
    main()
