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
      curl -s -m 5 http://127.0.0.1:9222/json/list | python3 -c "import json,sys; [print(t['id']) for t in json.load(sys.stdin) if t['type'] == 'page' and t['url'].startswith('https://chatgpt.com/')]" |
        while read -r page; do curl -s -m 5 -o /dev/null "http://127.0.0.1:9222/json/close/$page"; done
      systemctl --user restart chat-on-steroids-browser.service
      until curl -s -m 2 -o /dev/null http://127.0.0.1:9222/json/version; do sleep 1; done
    fi
    systemctl --user start chat-on-steroids.service
    started=$(date +%s)
    until [ "$(curl -s -m 4 -o /dev/null -w '%{http_code}' -H "$auth" 'http://127.0.0.1:8765/recurring-tasks/runs?limit=1')" = "200" ]; do
      if [ $(( $(date +%s) - started )) -gt 120 ]; then
        echo "The app is running, but its one-shot work did not start in 120 s, so no one-shot run works. The app's reason:"
        journalctl --user -u chat-on-steroids.service --since "@$started" --no-pager -o cat | grep -A12 'scheduled work did not start' | cut -c1-400 | head -14
        echo "A saved record that the current schema refuses is the usual cause: stop the app, edit the record in ~/.config/chat-on-steroids/state (see --while-stopped), and start it."
        exit 1
      fi
      sleep 2
    done
    echo "The app restarted at $(date -u +%H:%M:%S)$([ "$with_browser" = yes ] && echo ", with the browser,") with no connector call, no send past its send control, and no first reply pending."
    exit "$status"
  fi
  sleep 2
done
echo "The app did not restart: a connector call, a send past its send control, or a pending first reply was there for all of the wait. Run this again later."
exit 1
