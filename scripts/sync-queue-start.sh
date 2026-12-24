set -eu
E=$(git rev-parse --absolute-git-dir)/chat-sync-queue
R=$XDG_RUNTIME_DIR/cos-sync-queue
C=$E/data/chat-on-steroids/browser-chat
umask 077
mkdir -p "$E" "$E/profile" "$E/root" "$R" "$C"
DB=$(echo ~/.local/share/chat-on-steroids/browser-chat/*.sqlite)
N=$(basename "$DB")
test -e "$C/$N" || sqlite3 -readonly "$DB" ".backup '$C/$N'"
exec env -u COS_NATS_URL -u COS_RECORDING_NAMESPACE XDG_RUNTIME_DIR="$R" XDG_DATA_HOME="$E/data" COS_DATA_DIR="$E/profile" COS_ROOT="$E/root" COS_EXTERNAL_URL=http://127.0.0.1:9 "$(git rev-parse --show-toplevel)"/target/debug/cos-service
