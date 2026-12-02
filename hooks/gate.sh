#!/bin/sh
# Synchronous PreToolUse hook: report the tool call to agentwatchd and print its
# answer (empty normally; a stop decision if you pressed Stop in AgentWatch).
# If the daemon is down, curl fails in ~1ms and the tool call goes ahead.
curl -s -m 1 -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:7777/gate 2>/dev/null
exit 0
