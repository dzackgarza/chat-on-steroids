ai_review_ci_schema_version := "1"
ai_review_ci_profile := "bun"
ai_review_ci_ref := "main"
ai_review_ci_release_channel := "main"
ai_review_ci_workflow_template_version := "1"
ai_review_ci_local_delegation := "global-justfile"
ai_review_ci_default_branch := "main"

sessions_dir := if os() == "macos" {
    home_directory() / "Library/Application Support/chat-on-steroids/sessions"
} else {
    env_var_or_default("XDG_CONFIG_HOME", home_directory() / ".config") / "chat-on-steroids/sessions"
}

[doc("Show available recipes")]
[private]
default:
    @just --list

[doc("Remove this workspace's Rust build output between work units")]
clean:
    cargo clean --locked --offline --target-dir target

[doc("Submit a private chat send or control as JSON on stdin, or read one operation by UUID")]
[script("bash")]
chat-request action id="":
    set -euo pipefail
    socket_dir="${XDG_RUNTIME_DIR:?}/cos-browser-chat"
    action={{quote(action)}}
    id={{quote(id)}}
    case "$action" in
        send|operation|activity)
            [[ -z "$id" ]]
            request=(-H "Content-Type: application/json" --data-binary @-)
            ;;
        outcome|events|receipt)
            [[ "$id" =~ ^[0-9a-fA-F-]{36}$ ]]
            request=(--no-buffer -G --data-urlencode "id=$id")
            ;;
        *) echo "Use send, operation, activity, receipt, outcome or events." >&2; exit 2 ;;
    esac
    curl --disable --silent --show-error --fail-with-body --noproxy '*' --unix-socket "$socket_dir/http.sock" \
        -H @<(printf 'x-cos-chat: %s\n' "$(<"$socket_dir/key")") "${request[@]}" "http://127.0.0.1:8780/api/$action"

[private]
chat-import-library root:
    @node --import tsx scripts/chat-import-library.ts {{quote(root)}}

[doc("Synchronize the conversation list and up to 100 bodies through the private service; print one result line")]
[private]
chat-sync:
    @test -x target/debug/chat-sync || { echo "target/debug/chat-sync is missing. Build it with: just _prepare-service-test chat_recovery" >&2; exit 1; }
    @target/debug/chat-sync

[doc("List recorded chats, newest first: updated, id, counts, title")]
[script("bash")]
[private]
sessions:
    set -euo pipefail
    shopt -s nullglob
    for meta in "{{sessions_dir}}"/*/meta.json; do
        jq -r '[.updatedAt, (.updatedAt / 1000 | localtime | strftime("%m-%d %H:%M")),
                .id, "\(.userMessages)msg \(.toolCalls)tool", .title] | @tsv' "$meta"
    done | sort -rn | cut -f2-

[doc("Live workstream monitor: meaningful actions above refreshed turn and tool state")]
[script("bash")]
[private]
journal $hours="3" $lines="50" $chat="" $detail="":
    set -euo pipefail
    extra=()
    case "$detail" in
        "") ;;
        verbose) extra+=(--verbose) ;;
        trace) extra+=(--verbose --trace) ;;
        plain) extra+=(--plain) ;;
        *) echo 'Detail must be verbose, trace, plain, or empty' >&2; exit 2 ;;
    esac
    exec python3 -u "{{justfile_directory()}}/scripts/activity-journal.py" \
        --root "{{sessions_dir}}" --hours "$hours" --lines "$lines" --chat "$chat" "${extra[@]}"

[doc("Full-screen searchable lnav view of the journal")]
[script("bash")]
[private]
journal-ui $hours="3" $lines="100" $chat="":
    set -euo pipefail
    if ! command -v lnav >/dev/null 2>&1; then
        echo 'lnav is required (sudo apt install lnav / brew install lnav)' >&2
        exit 127
    fi
    python3 -u "{{justfile_directory()}}/scripts/activity-journal.py" \
        --root "{{sessions_dir}}" --hours "$hours" --lines "$lines" --chat "$chat" \
        | lnav -N -c ':goto 100%'

[doc("Print a chat transcript; ID may be any substring, default is the newest chat")]
[script("python3")]
transcript $id="":
    import json, os, pathlib, sys, time

    root = pathlib.Path("{{sessions_dir}}")
    want = os.environ["id"]

    found = []
    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        try:
            meta = json.loads((entry / "meta.json").read_text())
        except OSError:
            continue
        if want in entry.name or want in (meta.get("id") or "") or want in (meta.get("conversationId") or ""):
            found.append((meta, entry))
    if not found:
        sys.exit(f"No recording matches {want!r} under {root}")
    meta, session = max(found, key=lambda pair: pair[0]["updatedAt"])

    rows = []
    for line in (session / "events.jsonl").read_text().splitlines():
        if line.strip():
            rows.append(json.loads(line))
    rows += [json.loads(shard.read_text()) for shard in (session / "messages").glob("*.json")]
    legacy = session / "messages.json"
    if legacy.exists():
        rows += list(json.loads(legacy.read_text() or "{}").values())
    def position(row):
        origin = row.get("origin")
        return (origin if isinstance(origin, int) else row.get("seq", 0), row.get("seq", 0))

    rows.sort(key=position)

    def text(stored):
        spill = stored.get("assetId")
        if spill and (session / "assets" / spill).exists():
            return (session / "assets" / spill).read_text()
        return stored.get("text", "")

    try:
        print(f"# {meta['title']}  [{meta['id']}]  chat {meta.get('conversationId')}")
        for row in rows:
            kind = row["kind"]
            if kind.endswith("_message"):
                clock = time.strftime("%H:%M:%S", time.localtime(row["time"] / 1000))
                print(f"\n## {kind.removesuffix('_message')}  {clock}\n{text(row['message'])}")
            elif kind == "tool_call":
                call = row["call"]
                summary = call.get("summary") or {}
                parts = (summary.get("title"), summary.get("detail"), summary.get("metric"))
                headline = " · ".join(part for part in parts if part)
                print(f"\n[{call['tool']} {call['outcome']} {call['callId']}] {headline}")
    except BrokenPipeError:
        os._exit(0)

[doc("Find which recorded chats mention a term")]
[script("bash")]
[private]
search $term:
    set -euo pipefail
    grep -rlisF -e "$term" "{{sessions_dir}}" \
        | sed "s|^{{sessions_dir}}/||; s|/.*||" | sort -u \
        | while read -r id; do
            printf '%s\t%s\n' "$id" "$(jq -r .title "{{sessions_dir}}/$id/meta.json")"
        done

state_dir := if os() == "macos" {
    home_directory() / "Library/Application Support/chat-on-steroids/state"
} else {
    env_var_or_default("XDG_CONFIG_HOME", home_directory() / ".config") / "chat-on-steroids/state"
}

[doc("The ACTIVE ChatGPT chats: generating now, or a message in the last `minutes` (default 10)")]
[script("bash")]
[private]
chats minutes="10" match="" candidates="20" archived="false" json="false" offline="false":
    set -euo pipefail
    extra=()
    case "{{json}}" in
        true) extra+=(--json) ;;
        false) ;;
        *) echo 'json must be true or false' >&2; exit 2 ;;
    esac
    case "{{archived}}" in
        true) extra+=(--archived) ;;
        false) ;;
        *) echo 'archived must be true or false' >&2; exit 2 ;;
    esac
    case "{{offline}}" in
        true) extra+=(--offline) ;;
        false) ;;
        *) echo 'offline must be true or false' >&2; exit 2 ;;
    esac
    exec python3 "{{justfile_directory()}}/scripts/chat-list.py" \
        --minutes "{{minutes}}" --match "{{match}}" --candidates "{{candidates}}" "${extra[@]}"

devtools := "http://127.0.0.1:9222"

manage := 'python3 "' + justfile_directory() / "scripts/chat-manage.py" + '"'

[doc("Check an existing management operation without submitting it again")]
[private]
chat-receipt operation:
    @{{manage}} receipt {{quote(operation)}}

[doc("Archive conversations in ChatGPT, whether or not they have a tab open")]
[private]
archive +chats:
    @{{manage}} archive {{chats}}

[doc("Bring archived conversations back into the managed set, so they can be pushed again")]
[private]
unarchive +chats:
    @{{manage}} unarchive {{chats}}

[doc("Delete conversations permanently")]
[private]
delete +chats:
    @{{manage}} delete {{chats}}

[doc("Pin conversations in the sidebar (ChatGPT allows at most 10)")]
[private]
pin +chats:
    @{{manage}} pin {{chats}}

[doc("Unpin conversations")]
[private]
unpin +chats:
    @{{manage}} unpin {{chats}}

[doc("Rename one conversation")]
[private]
rename chat $title:
    @{{manage}} rename {{chat}} "$title"

[doc("Move conversations into a project")]
[private]
move $project +chats:
    @{{manage}} move "$project" {{chats}}

[doc("Take conversations out of their project, back to the chat list")]
[private]
unmove +chats:
    @{{manage}} remove-from-project {{chats}}

[doc("The account's projects: id and name")]
[private]
projects:
    @{{manage}} projects

[doc("Create a project and print its id")]
[private]
project-new $name:
    @{{manage}} project-new "$name"

[doc("Delete a project; it refuses while the project holds chats unless --with-chats is given")]
[private]
project-delete $project *flags:
    @{{manage}} project-delete "$project" {{flags}}

[doc("Every open ChatGPT tab, what its chat last did, and whether the tab is worth keeping")]
[script("python3")]
[private]
tabs quiet="30":
    import json, subprocess, pathlib, sys, time, glob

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

    def dt(path):
        out = subprocess.run(["curl", "-s", "-m", "5", "{{devtools}}" + path],
                             capture_output=True, text=True).stdout
        return json.loads(out) if out.strip().startswith(("[", "{")) else None

    targets = dt("/json")
    if targets is None:
        raise SystemExit("DevTools is not answering on {{devtools}} — start Chromium with --remote-debugging-port=9222")

    sessions = pathlib.Path("{{sessions_dir}}")
    last, titles = {}, {}
    for meta_file in sessions.glob("*/meta.json"):
        meta = json.loads(meta_file.read_text())
        chat = meta.get("conversationId")
        if not chat:
            continue
        titles[chat] = " ".join((meta.get("title") or "").split())[:38]
        rows = load_jsonl(meta_file.parent / "events.jsonl")
        rows += [json.loads(open(f).read()) for f in glob.glob(str(meta_file.parent / "messages/*.json"))]
        if rows:
            last[chat] = max(rows, key=lambda r: (r.get("time", 0), r.get("seq", 0))).get("time", 0) / 1000

    try:
        quiet = float("{{quiet}}") * 60
    except ValueError:
        raise SystemExit(
            'quiet must be a number of minutes, not "{{quiet}}" — '
            'the parameters are positional: `just tidy 30 "id1,id2"`'
        )
    now = time.time()
    seen = set()
    for target in targets:
        if target.get("type") != "page" or "chatgpt.com/c/" not in (target.get("url") or ""):
            continue
        chat = target["url"].split("/c/")[1].split("?")[0].split("#")[0]
        idle = now - last[chat] if chat in last else None
        if chat in seen:
            verdict = "duplicate"
        elif idle is None:
            verdict = "unrecorded"
        elif idle > quiet:
            verdict = "stale"
        else:
            verdict = "live"
        seen.add(chat)
        age = f"{idle/60:5.0f}m" if idle is not None else "    ?"
        print(f"{verdict:<10} {age}  {chat}  {titles.get(chat, '')}")

[doc("Archive the finished chats in ChatGPT and close their tabs, plus any duplicate tabs")]
[script("python3")]
[private]
tidy quiet="30" keep="":
    import json, subprocess, pathlib, sys, time, glob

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

    def dt(path):
        out = subprocess.run(["curl", "-s", "-m", "5", "{{devtools}}" + path],
                             capture_output=True, text=True).stdout
        return json.loads(out) if out.strip().startswith(("[", "{")) else out

    targets = dt("/json")
    if not isinstance(targets, list):
        raise SystemExit("DevTools is not answering on {{devtools}}")

    sessions = pathlib.Path("{{sessions_dir}}")
    last = {}
    for meta_file in sessions.glob("*/meta.json"):
        meta = json.loads(meta_file.read_text())
        chat = meta.get("conversationId")
        if not chat:
            continue
        rows = load_jsonl(meta_file.parent / "events.jsonl")
        rows += [json.loads(open(f).read()) for f in glob.glob(str(meta_file.parent / "messages/*.json"))]
        if rows:
            last[chat] = max(rows, key=lambda r: (r.get("time", 0), r.get("seq", 0))).get("time", 0) / 1000

    scratch = subprocess.run(
        ["curl", "-s", "-m", "10", "-X", "PUT", "{{devtools}}/json/new?https://chatgpt.com/"],
        capture_output=True, text=True).stdout
    healthy = scratch_id = None
    if scratch.strip().startswith("{"):
        opened = json.loads(scratch)
        scratch_id, healthy = opened.get("id"), opened.get("webSocketDebuggerUrl")
        time.sleep(6)
    keep = {c.strip() for c in "{{keep}}".split(",") if c.strip()}

    def archive(chat, ws):
        """Archive through the page's own session, which is the only thing holding the
        credentials. The conversation and the operation are both named explicitly, so this
        cannot land on delete the way driving the chat's menu could."""
        expr = (
            "(async () => {"
            ' const s = await (await fetch("/api/auth/session", {credentials:"include"})).json();'
            ' const r = await fetch("/backend-api/conversation/' + chat + '", {'
            '   method: "PATCH",'
            '   headers: {"Content-Type":"application/json", "Authorization":"Bearer " + s.accessToken},'
            '   credentials: "include",'
            '   body: JSON.stringify({is_archived: true})'
            " });"
            " return r.status;"
            "})()"
        )
        payload = json.dumps({"id": 1, "method": "Runtime.evaluate",
                              "params": {"expression": expr, "awaitPromise": True, "returnByValue": True}})
        got = subprocess.run(["timeout", "15", "websocat", "-n1", "-B", "16777216", ws],
                             input=payload, capture_output=True, text=True).stdout
        try:
            return json.loads(got)["result"]["result"]["value"]
        except Exception:
            return None

    try:
        quiet = float("{{quiet}}") * 60
    except ValueError:
        raise SystemExit(
            'quiet must be a number of minutes, not "{{quiet}}" — '
            'the parameters are positional: `just tidy 30 "id1,id2"`'
        )
    now = time.time()
    seen = set()
    for target in targets:
        if target.get("type") != "page" or "chatgpt.com/c/" not in (target.get("url") or ""):
            continue
        chat = target["url"].split("/c/")[1].split("?")[0].split("#")[0]
        idle = now - last[chat] if chat in last else None

        if chat in seen:
            dt("/json/close/" + target["id"])
            print(f"closed duplicate tab   {chat}")
            continue
        seen.add(chat)

        if idle is None or idle <= quiet or chat in keep:
            why = "under management" if chat in keep else ("unrecorded" if idle is None else f"{idle/60:.0f}m idle")
            print(f"kept                   {chat}  ({why})")
            continue

        if not healthy:
            print(f"no healthy tab to archive through — {chat} left open")
            continue
        status = archive(chat, healthy)
        if status == 200:
            dt("/json/close/" + target["id"])
            print(f"archived and closed    {chat}  ({idle/60:.0f}m idle)")
        else:
            print(f"COULD NOT ARCHIVE      {chat}  (status {status}) — tab left open")

    if scratch_id:
        dt("/json/close/" + scratch_id)

    def bare_ids():
        listing = json.loads(subprocess.run(
            ["curl", "-s", "-m", "5", "{{devtools}}/json"], capture_output=True, text=True).stdout or "[]")
        return {t["id"] for t in listing
                if t.get("type") == "page"
                and (t.get("url") or "").rstrip("/") == "https://chatgpt.com"
                and t.get("id") != scratch_id}

    first = bare_ids()
    if first:
        time.sleep(8)
        orphans = sorted(first & bare_ids())
        for tab in orphans[1:]:
            dt("/json/close/" + tab)
        if len(orphans) > 1:
            print(f"closed {len(orphans) - 1} orphaned command tab(s)")

[doc("What a chat is: driven prime, swarm worker, or nothing the app is still using")]
[script("python3")]
[private]
who chat:
    import json, pathlib, sys, time, glob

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

    home = pathlib.Path.home()
    want = "{{chat}}"
    state = home / ".config/chat-on-steroids/state"
    sessions = pathlib.Path("{{sessions_dir}}")

    def info_of(entry):
        if isinstance(entry, list) and len(entry) == 2:
            entry = entry[1]
        return entry.get("info") if isinstance(entry, dict) else None

    when, title = None, ""
    for meta_file in sessions.glob("*/meta.json"):
        meta = json.loads(meta_file.read_text())
        if meta.get("conversationId") != want:
            continue
        title = " ".join((meta.get("title") or "").split())[:60]
        rows = load_jsonl(meta_file.parent / "events.jsonl")
        rows += [json.loads(open(f).read()) for f in glob.glob(str(meta_file.parent / "messages/*.json"))]
        if rows:
            when = max(rows, key=lambda r: (r.get("time", 0), r.get("seq", 0))).get("time", 0) / 1000

    swarm = json.loads((state / "swarm.json").read_text()) if (state / "swarm.json").exists() else {}
    role = "not part of any run — an ordinary chat"
    if swarm.get("primeConversationId") == want:
        role = "prime of the app's CURRENT run"
    for entry in swarm.get("agents", []):
        got = info_of(entry)
        if got and got.get("conversationId") == want:
            role = f"{got['id']} ({got['state']}) in the CURRENT run — {got.get('label', '')}"
    for run in swarm.get("dormantRuns") or []:
        owner = run[0] if isinstance(run, list) else None
        body = run[1] if isinstance(run, list) and len(run) == 2 else run
        if owner == want:
            role = "prime of a DORMANT run — that run is finished"
        for entry in (body or {}).get("agents", []):
            got = info_of(entry)
            if got and got.get("conversationId") == want:
                role = f"{got['id']} ({got['state']}) of a DORMANT run — that run is finished"

    print(f"chat    {want}")
    print(f"title   {title or '(not recorded)'}")
    print(f"role    {role}")
    if when:
        print(f"active  {time.strftime('%m-%d %H:%M:%S', time.localtime(when))}  ({(time.time()-when)/60:.0f} min ago)")
    else:
        print("active  never recorded by this app")

[doc("Send a message to an open chat, by conversation id (see `just chats`)")]
[private]
say $chat $text:
    @just -f {{justfile()}} _send "$chat" "$text" refuse false

[doc("Start a new chat with this opening message")]
[private]
new $text:
    @just -f {{justfile()}} _send "" "$text" refuse false

[doc("Stop the turn that chat is running, then send this message — for a turn that will not end")]
[private]
interrupt $chat $text:
    @just -f {{justfile()}} _send "$chat" "$text" stop_first false

[doc("Reload that chat's page, then send this message — for a tab that is stuck rather than busy")]
[private]
revive $chat $text:
    @just -f {{justfile()}} _send "$chat" "$text" refuse true

[doc("What that chat's turn is doing right now, from the live recorder rather than from disk")]
[script("bash")]
[private]
state chat:
    set -euo pipefail
    token=$(cat "{{state_dir}}/local-token")
    for port in 8765 8766 8767 8768 8769; do
        if curl -fsS --connect-timeout 2 -m 45 "http://127.0.0.1:$port/hello" 2>/dev/null | grep -q chat-on-steroids; then
            curl -fsS --connect-timeout 5 -m 45 -G "http://127.0.0.1:$port/conversation/status" \
                --data-urlencode "conversationId={{chat}}" \
                -H "authorization: Bearer $token" | jq .
            exit 0
        fi
    done
    echo "Chat On Steroids is not answering on 8765-8769; is the app running?" >&2
    exit 1

[doc("Scheduled tasks: the timer, each task, its next occurrence and its last runs, in plain language")]
[private]
tasks runs="5":
    @node {{justfile_directory()}}/scripts/scheduled-work.mjs tasks {{runs}}

[doc("The runs of one scheduled task, newest first")]
[private]
runs task limit="20":
    @node {{justfile_directory()}}/scripts/scheduled-work.mjs runs {{task}} {{limit}}

[doc("Print the continually driven tasks: state, conversation, last progress, and the newest drives")]
[private]
driven drives="5":
    @node {{justfile_directory()}}/scripts/driven-tasks.mjs report {{drives}}

[doc("Print the drives of one continually driven task")]
[private]
drives task count="20":
    @node {{justfile_directory()}}/scripts/driven-tasks.mjs drives {{task}} {{count}}

[doc("Start one run of a scheduled task now")]
[private]
task-run task:
    @node {{justfile_directory()}}/scripts/scheduled-work.mjs run {{task}}

[doc("Open the real ChatGPT page of a task up to the power setting, print each stage time; sends nothing")]
[private]
task-probe task:
    @node {{justfile_directory()}}/scripts/scheduled-work.mjs probe {{task}}

[doc("Compare the run records of the last hours with ChatGPT's own records. Add --states for the states that runs met")]
[private]
schedule-audit hours="24" *flags:
    @node {{justfile_directory()}}/scripts/scheduled-work.mjs audit {{hours}} {{flags}}

[doc("Read the controller's live workstream phases and schema gate before any managed dispatch")]
[script("bash")]
[private]
workstreams:
    set -euo pipefail
    token=$(cat "{{state_dir}}/local-token")
    for port in 8765 8766 8767 8768 8769; do
        if curl -fsS --connect-timeout 2 -m 45 "http://127.0.0.1:$port/hello" 2>/dev/null | grep -q chat-on-steroids; then
            curl -fsS --connect-timeout 5 -m 45 "http://127.0.0.1:$port/workstreams" \
                -H "authorization: Bearer $token" | jq '{connectorSchema, active: [.workstreams[] | select(.phase != "paused" and .phase != "blocked") | {id, phase, conversationId, lastActivity}], pausedCount: ([.workstreams[] | select(.phase == "paused")] | length)}'
            exit 0
        fi
    done
    echo "Chat On Steroids is not answering on 8765-8769; is the app running?" >&2
    exit 1

[doc("POST one message to the running app's bridge; an empty chat means a new one")]
[script("bash")]
_send $chat $text mode="refuse" reload="false":
    set -euo pipefail
    token=$(cat "{{state_dir}}/local-token")
    body=$(jq -nc --arg c "$chat" --arg t "$text" --arg m "{{mode}}" --argjson r {{reload}} \
        'if $c == "" then { text: $t } else { conversationId: $c, text: $t, ifGenerating: $m, reloadFirst: $r } end')
    for port in 8765 8766 8767 8768 8769; do
        if curl -fsS --connect-timeout 2 -m 45 "http://127.0.0.1:$port/hello" 2>/dev/null | grep -q chat-on-steroids; then
            waited=0
            while :; do
                answer=$(curl -sS --connect-timeout 5 -m 60 -w '\n%{http_code}' "http://127.0.0.1:$port/send" \
                    -H "authorization: Bearer $token" \
                    -H 'content-type: application/json' \
                    --data-binary "$body" || printf '\n000')
                code=$(tail -n1 <<<"$answer")
                accepted=$(sed '$d' <<<"$answer")
                if [[ "$code" == "200" ]]; then break; fi
                if [[ "$code" == "000" ]]; then
                    if (( waited >= 1500 )); then
                        echo "gave up after ${waited}s: the app never answered POST /send inside its deadline." >&2
                        exit 1
                    fi
                    echo "note: the app did not answer POST /send in time; it is stalled rather than gone. Retrying." >&2
                    sleep 10
                    waited=$(( waited + 10 ))
                    continue
                fi
                reason=$(jq -r '.reason // .error // empty' <<<"$accepted" 2>/dev/null || true)
                if [[ "$code" != "409" || ( "$reason" != "sleeping" && "$reason" != "waking" ) ]]; then
                    echo "the app refused this send (HTTP $code): ${reason:-no reason given}" >&2
                    jq -r '.message // empty' <<<"$accepted" 2>/dev/null >&2 || true
                    exit 1
                fi
                if (( waited == 0 )); then
                    echo "note: that chat is $reason — the app discarded its tab after the last verified push and is the only driver allowed to type into it. Waiting." >&2
                fi
                if (( waited >= 1500 )); then
                    echo "gave up after ${waited}s: the chat is still '$reason', which is longer than a healthy sleep lasts." >&2
                    echo "Read GET /sleep/status — if its nextCheckAt keeps moving away while lastCallAt keeps advancing, its session key is bound to another chat's call stream." >&2
                    exit 1
                fi
                hint=$(jq -r '((.nextCheckHintMs // 15000) / 1000) | floor' <<<"$accepted")
                if (( hint > 30 )); then hint=30; fi
                if (( hint < 5 )); then hint=5; fi
                sleep "$hint"
                waited=$(( waited + hint ))
            done
            id=$(jq -r '.command.id' <<<"$accepted")
            pending=$(jq -r '.pendingTools' <<<"$accepted")

            horizon=$(jq -r '.verifyHorizonMs // 90000' <<<"$accepted")
            if [[ "$pending" != "0" && "$pending" != "null" ]]; then
                echo "note: $pending local tool call(s) in flight; the page will not type until they settle." >&2
                jq -r '.inFlightCalls[]? | "      \(.tool) \((.ageMs / 1000) | floor)s \(.attribution) \(.conversationId // "unplaced")"' \
                    <<<"$accepted" >&2 2>/dev/null || true
                if jq -e '.inFlightCalls[]? | select(.tool == "exec_command" and .attribution == "unattributed")' \
                    <<<"$accepted" >/dev/null 2>&1; then
                    echo "queued but NOT delivered: command $id; the connector tool must finish before the browser can type." >&2
                    echo "Verify GET /send/outcome?id=$id from a later call; only sent_verified proves delivery." >&2
                    exit 75
                fi
            fi
            probe=$(curl -sS --connect-timeout 5 -m 45 -o /dev/null -w '%{http_code}' \
                "http://127.0.0.1:$port/send/outcome?id=$id" -H "authorization: Bearer $token" || echo 000)
            if [[ "$probe" == "200" ]]; then
                deadline=$(( $(date +%s) + 90 + horizon / 1000 + 30 ))
                while :; do
                    out=$(curl -fsS --connect-timeout 5 -m 45 "http://127.0.0.1:$port/send/outcome?id=$id" \
                        -H "authorization: Bearer $token" || echo '{}')
                    state=$(jq -r '.state // empty' <<<"$out")
                    case "$state" in
                        sent_verified)
                            conv=$(jq -r '.conversationId' <<<"$out")
                            ts=$(( $(jq -r '.turnStartTs' <<<"$out") / 1000 ))
                            echo "delivered to $conv — turn_start at $(date -d "@$ts" +%H:%M:%S 2>/dev/null || echo "$ts")"
                            exit 0 ;;
                        queued|delivering|typed|"")
                            ;;
                        *)
                            echo "$state: $(jq -r '.reason // .message // empty' <<<"$out")" >&2
                            hint=$(jq -r '.message // empty' <<<"$out")
                            [[ -n "$hint" ]] && echo "$hint" >&2
                            exit 1 ;;
                    esac
                    if (( $(date +%s) >= deadline )); then
                        echo "gave up polling in state '${state:-unknown}'. $(jq -r '.message // empty' <<<"$out")" >&2
                        exit 1
                    fi
                    sleep 1
                done
            fi
            state="{{state_dir}}/bridge-commands.json"
            for _ in $(seq 1 180); do
                landed=$(jq -r --arg id "$id" '(.receipts[]? | select(.id == $id) | .conversationId) // empty' "$state" 2>/dev/null || true)
                if [[ -n "$landed" ]]; then
                    echo "typed into $landed (unverified: this app build cannot confirm turn_start; restart onto the new build for verified sends)"
                    exit 0
                fi
                sleep 1
            done
            echo "queued but never typed. $pending local tool call(s) were running when it was queued;" >&2
            echo "the page refuses to type while any are, and an unattributed call counts against every chat." >&2
            exit 1
        fi
    done
    echo "Chat On Steroids is not answering on 8765-8769; is the app running?" >&2
    exit 1

[doc("Build this tree, install it over the installed app, and restart it; where no launcher is on PATH and the user service chat-on-steroids.service exists, restart that service")]
[linux]
[script("bash")]
[private]
install:
    set -euo pipefail

    launcher=$(command -v chat-on-steroids || true)
    if [[ -z "$launcher" ]]; then
        if [[ $(systemctl --user show -p LoadState --value chat-on-steroids.service) != loaded ]]; then
            echo "No chat-on-steroids on PATH and no user unit chat-on-steroids.service: install a release once, then this recipe upgrades it." >&2
            exit 1
        fi
        started=$(systemctl --user show -p ExecMainStartTimestamp --value --timestamp=unix chat-on-steroids.service)
        if [[ $(systemctl --user show -p ActiveState --value chat-on-steroids.service) == active ]] \
            && [[ -z $(find src extension resources docs/agents package.json bun.lock tsconfig.json -newermt "$started" -print -quit) ]]; then
            echo "chat-on-steroids.service runs this tree: none of its files changed since it started"
            exit 0
        fi
        systemctl --user restart chat-on-steroids.service
        echo "restarted chat-on-steroids.service on $(systemctl --user show -p WorkingDirectory --value chat-on-steroids.service)"
        exit 0
    fi
    target=$(readlink -f "$launcher")

    case "$(uname -m)" in
        x86_64) arch=x64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) echo "Unsupported architecture $(uname -m)." >&2; exit 1 ;;
    esac
    node scripts/package.mjs --platform linux --arch "$arch" --target AppImage
    built="release/Chat-On-Steroids-Linux-$arch.AppImage"

    app=chat-on-steroid
    if pid=$(pgrep -ox "$app"); then
        unit=$(sed -n 's|^0::.*/||p' "/proc/$pid/cgroup")
        if [[ "$unit" == *.service && $(systemctl --user show -p LoadState --value "$unit") == loaded \
            && $(systemctl --user show -p Transient --value "$unit") == no ]]; then
            systemctl --user stop "$unit"
        else
            unit=
            pkill -TERM -x "$app"
        fi
        for _ in $(seq 1 360); do
            pgrep -x "$app" >/dev/null || break
            sleep 0.25
        done
        pgrep -x "$app" >/dev/null && { echo "The app is still running 90s after SIGTERM; quit it and retry." >&2; exit 1; }
        was_running=yes
    else
        was_running=no
    fi

    install -m 755 "$built" "$target.incoming"
    mv "$target.incoming" "$target"
    echo "installed $(basename "$target")"

    while read -r loaded; do
        [[ -n "$loaded" ]] || continue
        command cp -af extension/. "$loaded/"
        echo "extension updated at $loaded — reload it at chrome://extensions"
    done < <(node scripts/extension-load-paths.mjs)

    if [[ "$was_running" == yes ]]; then
        if [[ -n "$unit" ]]; then
            systemctl --user start "$unit"
        else
            systemd-run --user --quiet --collect --property=ExitType=cgroup --unit="chat-on-steroids-app-$EPOCHSECONDS" "$launcher"
        fi
        for _ in $(seq 1 60); do
            for port in 8765 8766 8767 8768 8769; do
                if curl -fsS -m 1 "http://127.0.0.1:$port/hello" 2>/dev/null | grep -q chat-on-steroids; then
                    echo "restarted, bridge listening on $port"
                    exit 0
                fi
            done
            sleep 0.5
        done
        echo "installed, but the bridge did not come back within 30s; start the app yourself." >&2
        exit 1
    fi

[doc("Refresh the read-only steward workstream dashboard from live repository state")]
[private]
steward-dashboard *args:
    python3 scripts/generate-steward-dashboard.py {{args}}

test_python := if os() == "windows" { ".venv/Scripts/python.exe" } else { ".venv/bin/python" }

[doc("Prepare Node and Python test dependencies explicitly.")]
[private]
test-prepare:
    bun install --frozen-lockfile
    bun run rg
    uv venv --allow-existing .venv
    uv pip install --python {{quote(test_python)}} pytest openapi-spec-validator tree-sitter tree-sitter-javascript

[doc("Run one standalone test file or exact case from scripts/test-* with prepared tsx.")]
test-script file case="":
    #!/usr/bin/env bash
    set -eu
    file=$(realpath -e --relative-to=. -- {{quote(file)}})
    if [[ ! $file =~ ^scripts/test-[^/]+\.(ts|mjs)$ ]]; then
        echo "Select one scripts/test-*.ts or scripts/test-*.mjs file." >&2
        exit 2
    fi
    if [[ -n {{quote(case)}} ]]; then
        exec timeout --signal=TERM --kill-after=5s 60s node --import tsx --test --test-force-exit --test-name-pattern {{quote(case)}} "$file"
    fi
    exec ai-test-focus --runner node-script --file "$file" --node-import tsx

[doc("Run one Python test file or exact pytest node suffix serially with retained evidence.")]
test-python file case="":
    @ai-test-focus --runner pytest --python {{quote(test_python)}} --file {{quote(file)}} {{if case == "" { "" } else { "--case " + quote(case) }}}

[doc("Run the complete Python CLI test suite using the prepared environment.")]
[private]
_test-scripts:
    {{quote(test_python)}} -m pytest -q scripts/tests

[doc("Run the complete Python CLI acceptance suite explicitly.")]
[private]
test: _test-scripts

[doc("Run the selected shared QC profile with the application checks")]
[private]
test-ci:
    @if [ "${QC_PROFILE:-bun}" = rust ]; then just -f ~/ai-review-ci/justfiles/rust.just -d . test-ci; else just -f ~/ai-review-ci/justfiles/bun.just -d . test-ci && just _app-ci; fi

[private]
_app-ci: test
    bun run verify:privacy
    bun run typecheck

[private]
ambient:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . ambient

[doc("Run the fast commit check; the commit hook runs this")]
[private]
test-commit:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . test-commit
    node scripts/verify-public-history.mjs --staged
    @if ! git diff --cached --quiet -- service/; then just _service-acceptance; fi
    @if ! git diff --cached --quiet -- service/tests/administration.rs service/src/bin/cos-admin.rs service/src/control.rs service/src/store.rs; then just _prepare-service-test administration && just test-administration; fi
    @if ! git diff --cached --quiet -- service/tests/workspace.rs src/main/mcp/kernel.ts src/main/mcp/tools-core.ts src/main/mcp/terminal-turn.ts; then just test-workspace; fi
    @if ! git diff --cached --quiet -- src/main/agents.ts src/main/scheduled/engine.ts src/main/scheduled/tasks.ts src/main/config.ts scripts/test-one-shot-admission.ts; then just test-one-shot-admission; fi
    @if ! git diff --cached --quiet -- src/main/isolation.ts src/main/config.ts src/shared/types.ts scripts/test-isolated-workspaces.ts; then just test-isolated-workspaces; fi
    @if ! git diff --cached --quiet -- service/tests/watchdog.rs scripts/workstream_watchdog.py scripts/test_workstream_watchdog.py; then just test-watchdog && python3 -B -m unittest discover -s scripts -p test_workstream_watchdog.py; fi
    @if ! git diff --cached --quiet -- 'service/src/chat*' service/tests/account.rs; then just test-account; fi
    @if ! git diff --cached --quiet -- service/tests/chat_graph.rs; then just test-chat-graph; fi
    @if ! git diff --cached --quiet -- service/tests/chat_send.rs; then just test-chat-send; fi
    @if ! git diff --cached --quiet -- service/tests/chat_worker.rs; then just test-chat-worker; fi
    @if ! git diff --cached --quiet -- service/tests/chat_recovery.rs service/src/bin/chat-sync.rs service/src/chat/replica.rs service/src/chat/send/mutation.rs service/src/chat/send/sync.rs scripts/chat-manage.py systemd/; then just test-chat-recovery && just _chat-evidence projects && just _chat-evidence sync_run && just _chat-evidence sync; fi
    @if ! git diff --cached --quiet -- service/tests/chat_installed.rs; then just test-chat-installed; fi
    @if ! git diff --cached --quiet -- continuation/; then just test-deferral; fi
    @if test -f service/tests/continuation.rs && ! git diff --cached --quiet -- continuation/ service/tests/continuation.rs; then just _continuation-acceptance; fi

[private]
[positional-arguments]
_rust-test limit crate suite *args:
    #!/usr/bin/env bash
    set -euo pipefail
    trap 'ai-review-ci rust-sweep --target .' EXIT
    timeout --kill-after=5s "$1" cargo test --locked --offline --manifest-path "$2/Cargo.toml" --test "$3" --jobs 2 -- "${@:4}"

[private]
_prepare-service-test suite:
    @trap 'ai-review-ci rust-sweep --target .' EXIT; cargo test --locked --manifest-path service/Cargo.toml --test {{quote(suite)}} --no-run --jobs 2

[doc("Check deferral evidence against complete assistant replies")]
test-deferral:
    just _rust-test 60s continuation check --exact check

[private]
_continuation-acceptance:
    just -f ~/ai-review-ci/justfiles/rust.just -d . _rust-build --locked --manifest-path continuation/Cargo.toml --features driver --bin cos-continue --jobs 2
    just _prepare-service-test continuation
    just test-continuation

[doc("Check the prepared external driver against an isolated service")]
test-continuation:
    just _rust-test 60s service continuation --exact continuation

[doc("Verify the external driver with two signed-in Temporary Chats")]
live-continuation:
    just _rust-test 900s service continuation --exact --ignored --nocapture live_continuation

[private]
_service-acceptance:
    just _prepare-service-test service
    just test-service
    @if ! git diff --cached --quiet -- 'service/src/recording*' service/recording/ service/tests/recording.rs service/tests/recording/; then just _recording-acceptance; fi

[private]
_recording-acceptance:
    just _prepare-service-test recording
    just test-recording
    just _storage-outage disconnected
    just _storage-outage blocked

[private]
_storage-outage scenario:
    just _rust-test 120s service recording --exact --ignored --nocapture outages::{{scenario}}

[doc("Check the recording pipeline with isolated PostgreSQL, JetStream and Bento")]
test-recording:
    just _rust-test 60s service recording --test-threads=1

[doc("Exercise the native service process with a disposable profile")]
test-service:
    just _rust-test 60s service service --test-threads=1

[doc("Exercise Core in a non-Git scratch directory and a nested checkout")]
test-workspace:
    just _rust-test 60s service workspace --test-threads=1

[doc("Exercise independent execution controls through the Rust service")]
test-execution:
    just _rust-test 60s service service --exact independent_executions

[doc("Check the administrative client, or one exact case, against isolated services")]
test-administration case="":
    just _rust-test 60s service administration {{if case == "" { "" } else { "--exact " + quote(case) }}}

[doc("Check the watchdog's explicit selection against an isolated bridge")]
test-watchdog:
    just _rust-test 60s service watchdog --exact explicit_watchdog

[doc("Read the existing account through the private Rust service")]
test-account:
    just _rust-test 60s service account --exact cached_account

[doc("Check cached conversation branches and attachments")]
test-chat-graph:
    just _rust-test 60s service chat_graph --exact chat_graph

[doc("Check direct conversation delivery and evidence")]
test-chat-send:
    just _rust-test 60s service chat_send --exact chat_send

[doc("Check independent local one-shot admission")]
test-one-shot-admission:
    node --import tsx --test --test-force-exit scripts/test-one-shot-admission.ts

[doc("Check isolated worker workspace core behavior")]
test-isolated-workspaces:
    node --import tsx --test --test-force-exit scripts/test-isolated-workspaces.ts

[doc("Check one-shot caller isolation, receipts and release")]
test-chat-worker:
    just _rust-test 60s service chat_worker --exact chat_worker

[doc("Run the real ChatGPT workspace review through a refreshed Rust connector")]
live-agent-one-shot:
    just _rust-test 900s service chat_worker --exact --ignored --nocapture live_agent_one_shot

[doc("Check conversation recovery and configured continuation")]
test-chat-recovery:
    just _rust-test 60s service chat_recovery --exact chat_recovery

[doc("Check project commands against one disposable ChatGPT project and chat")]
live-chat-projects:
    @just _live-chat projects

[doc("Read 100 conversation bodies of the signed-in account through one scheduled synchronization and retain its records")]
live-chat-sync-run:
    @: > "$(git rev-parse --git-path chat-sync.sha256)"
    @just _live-chat sync_run 2100s

[doc("Audit the retained records of the last complete scheduled synchronization; send nothing to ChatGPT")]
live-chat-sync:
    @just _chat-evidence sync_run
    @just _live-chat sync

[private]
[script("bash")]
_live-chat case limit="900s":
    set -euo pipefail
    umask 077
    evidence=$(git rev-parse --git-path chat-{{case}})
    : > "$evidence.sha256"
    just _chat-inputs {{case}} > "$evidence.inputs"
    just _rust-test {{limit}} service chat_recovery --exact --ignored --nocapture live_chat_{{case}} 2>&1 | tee "$evidence.log"
    grep -Fxq 'test live_chat_{{case}} ... ok' "$evidence.log"
    just _chat-inputs {{case}} | cmp - "$evidence.inputs"
    sha256sum "$evidence.inputs" "$evidence.log" > "$evidence.sha256"

[private]
[script("bash")]
_chat-inputs case mode="working":
    set -euo pipefail
    paths=(systemd service/src service/tests/common service/tests/chat_recovery.rs service/tests/account.rs service/tests/branches.json Cargo.toml Cargo.lock service/Cargo.toml scripts/chat-manage.py scripts/chat-list.py scripts/chat-import-library.ts justfile src/main/browser-chat/challenge.ts src/main/browser-chat/transport.ts package.json bun.lock)
    if [[ {{quote(case)}} == sync_run ]]; then paths=(systemd service/src Cargo.toml Cargo.lock service/Cargo.toml); fi
    case {{quote(mode)}} in
        working) git ls-files -z --cached --others --exclude-standard -- "${paths[@]}" | sort -zu | xargs -0 sha256sum
            sed -n '/^chat-sync:/,/^$/p' justfile ;;
        staged)
            git ls-files -z --cached -- "${paths[@]}" | sort -zu | while IFS= read -r -d '' path; do
                digest=$(git show ":$path" | sha256sum)
                printf '%s  %s\n' "${digest%% *}" "$path"
            done
            git show :justfile | sed -n '/^chat-sync:/,/^$/p' ;;
        *) exit 2 ;;
    esac

[private]
[script("bash")]
_chat-evidence case:
    set -euo pipefail
    evidence=$(git rev-parse --git-path chat-{{case}})
    sha256sum -c --quiet "$evidence.sha256"
    just _chat-inputs {{case}} staged | cmp - "$evidence.inputs"

[doc("Check the installed conversation clients and service")]
test-chat-installed:
    just _rust-test 60s service chat_installed --exact chat_installed

[doc("Run the fast push check; the native delivery workflow owns installation after publication")]
[private]
test-push:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . test-push
    bun run verify:privacy

[doc("Check one model of specs/: a TLA+ .cfg with TLC on its module, or a .dot graph with Graphviz.")]
machine file:
    #!/usr/bin/env bash
    set -euo pipefail
    file=$(realpath -e --relative-to=. -- {{quote(file)}})
    case "$file" in
        specs/*.dot) exec dot -Tsvg "$file" -o /dev/null ;;
        specs/*/machines/*.cfg) ;;
        *) echo "Select one specs/*/machines/*.cfg file or one .dot file under specs/." >&2; exit 2 ;;
    esac
    jar="$HOME/.cache/tla2tools/tla2tools-1.7.4.jar"
    if [ ! -f "$jar" ]; then
        mkdir -p "$(dirname "$jar")"
        curl -sSfL -o "$jar" https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
    fi
    echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $jar" | sha256sum -c --quiet
    module=$(basename "$file" .cfg)
    meta=$(mktemp -d)
    trap 'trash "$meta"' EXIT
    cd "$(dirname "$file")"
    java -Xmx1g -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -fp 0 -seed 0 \
        -metadir "$meta" -config "$module.cfg" "$module.tla"

[doc("The activity log of one chat, one operation or one synchronization run of the browser chat service: `by` is chat, operation or sync")]
chat-log by id:
    @node --import tsx scripts/chat-log.ts {{quote(by)}} {{quote(id)}}

[doc("Screenshot a page of the browser chat in an isolated headless Chromium and print its page errors; the picture holds private chat text")]
chat-shot url file width="1440" seconds="8":
    @node --import tsx scripts/browser-chat-shot.ts {{quote(url)}} {{quote(file)}} {{quote(width)}} {{quote(seconds)}}

[doc("Run a steps file in an isolated signed-in headless ChatGPT page; each send that the page prepares is stopped in the browser, and its header names and body shape are printed")]
chatgpt-page-probe url steps get_path_regex="":
    @node --import tsx scripts/chatgpt-page-probe.ts {{quote(url)}} {{quote(steps)}} {{ if get_path_regex == "" { "" } else { quote(get_path_regex) } }}

[doc("Print every backend request template (method and path) in the scripts that the signed-in ChatGPT page loads")]
chatgpt-request-catalogue:
    @node --import tsx scripts/chatgpt-page-probe.ts https://chatgpt.com/ scripts/chatgpt-page-steps/request-catalogue.steps | jq -r 'select(.step == "catalogue") | .result.requests[]'

[doc("Serve the browser chat at http://127.0.0.1:8780/ from a built interface directory; an empty replica takes its first chats from the export library")]
[script("bash")]
spike $interface=env("COS_SPIKE_INTERFACE") $library=env("COS_SPIKE_LIBRARY"):
    set -euo pipefail
    trap 'jobs -p | xargs -r kill' EXIT
    node --import tsx src/main/browser-chat/server.ts "$interface" "$library" &
    socat TCP-LISTEN:8780,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:"$XDG_RUNTIME_DIR/cos-browser-chat/http.sock" &
    wait -n

[doc("Build the small local export library of the spike checks in an owner-only directory: the chat `chat`, and the newest recent, pinned, archived and project chats of `library`; it holds real chat text")]
spike-library chat $library=env("COS_SPIKE_LIBRARY") target=(cache_directory() / "chat-on-steroids/spike-library"):
    @node --import tsx scripts/spike-library.ts "$library" {{quote(target)}} {{quote(chat)}}
