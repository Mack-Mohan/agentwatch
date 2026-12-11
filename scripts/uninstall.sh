#!/bin/sh
# Remove AgentWatch: hooks and status line from Claude Code settings, the daemon, and the app.
#   ./scripts/uninstall.sh          keeps ~/.claude/agentwatch (logs, renamed agents)
#   ./scripts/uninstall.sh --purge  deletes it too
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/.claude/agentwatch"
PLIST="$HOME/Library/LaunchAgents/com.agentwatch.daemon.plist"

python3 "$REPO/scripts/configure_claude.py" uninstall
python3 "$REPO/scripts/configure_codex.py" uninstall
launchctl unload "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
pkill -f "AgentWatch.app/Contents/MacOS/agentwatch" 2>/dev/null || true
osascript -e 'tell application "System Events" to delete login item "AgentWatch"' >/dev/null 2>&1 || true
rm -rf /Applications/AgentWatch.app
if [ "$1" = "--purge" ]; then
  rm -rf "$DEST"
  echo "Removed $DEST"
fi
echo "AgentWatch uninstalled."
