#!/bin/sh
# Synchronous Codex PreToolUse gate for AgentWatch stop requests.
curl -s -m 1 -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:7777/codex_gate 2>/dev/null
exit 0
