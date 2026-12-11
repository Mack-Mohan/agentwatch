#!/bin/sh
# Install AgentWatch: daemon + agent hooks, and (unless --no-app) the macOS app.
#
#   ./scripts/install.sh               everything
#   ./scripts/install.sh --no-app      daemon + hooks only (no Rust/Node needed)
#   ./scripts/install.sh --statusline  also replace an existing Claude Code status line
#   ./scripts/install.sh --codex      also install Codex hooks
set -e

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/.claude/agentwatch"
PLIST="$HOME/Library/LaunchAgents/com.agentwatch.daemon.plist"
APP=1
STATUSLINE=""
CODEX=0
for a in "$@"; do
  case "$a" in
    --no-app) APP=0 ;;
    --statusline) STATUSLINE="--statusline" ;;
    --codex) CODEX=1 ;;
    *) echo "unknown option: $a"; exit 1 ;;
  esac
done

[ "$(uname)" = "Darwin" ] || { echo "AgentWatch currently supports macOS only."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required."; exit 1; }
command -v curl >/dev/null || { echo "curl is required."; exit 1; }
if [ "$APP" = 1 ]; then
  export PATH="$HOME/.cargo/bin:$PATH"
  command -v cargo >/dev/null || { echo "Rust is required for the app (https://rustup.rs), or use --no-app."; exit 1; }
  command -v npm >/dev/null || { echo "Node.js/npm is required for the app, or use --no-app."; exit 1; }
fi

echo "==> Installing daemon and hooks to $DEST"
mkdir -p "$DEST"
cp "$REPO/daemon/agentwatchd.py" "$REPO"/hooks/*.sh "$DEST/"
chmod +x "$DEST"/*.sh "$DEST/agentwatchd.py"

echo "==> Starting daemon (launchd: $PLIST)"
PY="$(command -v python3)"
[ -x /usr/bin/python3 ] && PY=/usr/bin/python3
CODEX_BIN="$(command -v codex 2>/dev/null || true)"
CODEX_CONFIG_DIR="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.agentwatch.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY</string>
    <string>$DEST/agentwatchd.py</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$DEST/daemon.err</string>
  <key>EnvironmentVariables</key><dict><key>CODEX_BIN</key><string>$CODEX_BIN</string><key>CODEX_HOME</key><string>$CODEX_CONFIG_DIR</string></dict>
</dict>
</plist>
EOF
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
sleep 1
curl -s -m 2 http://127.0.0.1:7777/health >/dev/null && echo "  daemon is up on 127.0.0.1:7777" \
  || echo "  daemon did not answer yet; check $DEST/daemon.err"

echo "==> Configuring Claude Code hooks"
"$PY" "$REPO/scripts/configure_claude.py" install $STATUSLINE
if [ "$CODEX" = 1 ]; then
  echo "==> Configuring Codex hooks"
  "$PY" "$REPO/scripts/configure_codex.py" install
fi

if [ "$APP" = 1 ]; then
  echo "==> Building the app (first build takes a few minutes)"
  cd "$REPO/app"
  npm ci --silent
  npm run build
  pkill -f "AgentWatch.app/Contents/MacOS/agentwatch" 2>/dev/null || true
  sleep 0.5
  rm -rf /Applications/AgentWatch.app
  ditto src-tauri/target/release/bundle/macos/AgentWatch.app /Applications/AgentWatch.app
  open /Applications/AgentWatch.app
  echo "  installed /Applications/AgentWatch.app"
fi

echo
echo "Done. Sessions already open pick up the hooks on their next restart."
