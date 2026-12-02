#!/bin/sh
# Forward the Claude Code hook input (stdin JSON) to agentwatchd. Never fails.
curl -s -m 0.5 -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:7777/event >/dev/null 2>&1
exit 0
