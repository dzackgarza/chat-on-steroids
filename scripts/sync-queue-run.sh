set -eu
E=$(git rev-parse --absolute-git-dir)/chat-sync-queue
R=$XDG_RUNTIME_DIR/cos-sync-queue
DB=$(echo "$E"/data/chat-on-steroids/browser-chat/*.sqlite)
XDG_RUNTIME_DIR=$R "$(git rev-parse --show-toplevel)"/target/debug/chat-sync | tee -a "$E/runs.jsonl"
printf 'x-cos-chat: %s' "$(cat "$R/cos-browser-chat/key")" > "$R/header"
curl -sf --unix-socket "$R/cos-browser-chat/http.sock" -H @"$R/header" http://127.0.0.1:8780/api/account > "$E/account.json"
sqlite3 -readonly "$DB" ".backup '$E/replica.sqlite'"
test -e "$E/core.sqlite" || ln -s profile/state/core.sqlite "$E/core.sqlite"
jq -c '{lastSync, upstream, completeListAt, chats}' "$E/account.json"
