#!/bin/sh
# Forward Codex lifecycle hook input to AgentWatch without changing Codex behavior.
curl -s -m 0.5 -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:7777/codex_event >/dev/null 2>&1
exit 0
