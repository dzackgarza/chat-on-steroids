#!/bin/bash
set -u
attempts=300
with_browser=no
while_stopped=""
while [ $# -gt 0 ]; do
  case "$1" in
    --with-browser) with_browser=yes ;;
    --while-stopped) while_stopped="$2"; shift ;;
    *) attempts="$1" ;;
  esac
  shift
done
token=$(cat "${COS_STATE_DIR:-$HOME/.config/chat-on-steroids/state}/local-token")
auth="Authorization: Bearer $token"
for attempt in $(seq 1 "$attempts"); do
  calls=$(curl -s -m 8 -H "$auth" http://127.0.0.1:8765/workstreams | python3 -c "import json,sys; print(sum(len(r['inFlightCalls']) if isinstance(r.get('inFlightCalls'),list) else int(r.get('inFlightCalls') or 0) for r in json.load(sys.stdin)['workstreams']))")
  sends=$(curl -s -m 8 -H "$auth" 'http://127.0.0.1:8765/recurring-tasks/runs?limit=20' | python3 -c "
import json,sys,time
now=time.time()*1000
print(sum(1 for r in json.load(sys.stdin)['runs'] if r['status'] == 'unresolved' or (r['status'] == 'sending' and r['controlUsedAt'] is not None) or (r['status'] in ('sent','working') and r['firstReplyAt'] is None and now-r['updatedAt']<60000)))")
  second=$((10#$(date -u +%S)))
  if [ "$calls" = "0" ] && [ "$sends" = "0" ] && [ "$second" -gt 5 ] && [ "$second" -lt 40 ]; then
    systemctl --user stop chat-on-steroids.service
    status=0
    if [ -n "$while_stopped" ] && ! bash -c "$while_stopped"; then
      echo "The command for the stopped app failed: $while_stopped. The app starts again with its state as that command left it."
      status=1
    fi
    if [ "$with_browser" = yes ]; then
      systemctl --user restart chat-on-steroids-browser.service
      until curl -s -m 2 -o /dev/null http://127.0.0.1:9222/json/version; do sleep 1; done
    fi
    systemctl --user start chat-on-steroids.service
    until [ "$(curl -s -m 4 -o /dev/null -w '%{http_code}' -H "$auth" http://127.0.0.1:8765/recurring-tasks)" = "200" ]; do sleep 2; done
    echo "The app restarted at $(date -u +%H:%M:%S)$([ "$with_browser" = yes ] && echo ", with the browser,") with no connector call, no send past its send control, and no first reply pending."
    exit "$status"
  fi
  sleep 2
done
echo "The app did not restart: a connector call, a send past its send control, or a pending first reply was there for all of the wait. Run this again later."
exit 1
