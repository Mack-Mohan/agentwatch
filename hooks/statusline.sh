#!/bin/sh
# Claude Code status line: forwards the status JSON to agentwatchd, prints a short line.
input=$(cat)
printf '%s' "$input" > ~/.claude/agentwatch/last_statusline.json
printf '%s' "$input" | curl -s -m 0.3 -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:7777/statusline >/dev/null 2>&1
printf '%s' "$input" | /usr/bin/python3 -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: sys.exit()
m=(d.get("model") or {}).get("display_name","")
print(m)' 2>/dev/null
exit 0
