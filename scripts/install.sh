#!/bin/sh
# Install AgentWatch: daemon + Claude Code hooks, and (unless --no-app) the macOS app.
#
#   ./scripts/install.sh               everything
#   ./scripts/install.sh --no-app      daemon + hooks only (no Rust/Node needed)
#   ./scripts/install.sh --statusline  also replace an existing Claude Code status line
set -e

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/.claude/agentwatch"
PLIST="$HOME/Library/LaunchAgents/com.agentwatch.daemon.plist"
APP=1
STATUSLINE=""
for a in "$@"; do
  case "$a" in
    --no-app) APP=0 ;;
    --statusline) STATUSLINE="--statusline" ;;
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

echo "==> Theme folders"
TD="$DEST/themes/naruto"
mkdir -p "$TD/sounds"
# Placeholder sounds: links to macOS system sounds. Drop your own <event>.mp3 (or .m4a/.wav)
# next to them; an .mp3 wins over the .aiff placeholder.
for pair in wait:Ping stuck:Basso dispel:Pop complete:Hero stop:Tink; do
  ev="${pair%%:*}"; sys="/System/Library/Sounds/${pair#*:}.aiff"
  [ -e "$TD/sounds/$ev.aiff" ] || [ ! -f "$sys" ] || ln -s "$sys" "$TD/sounds/$ev.aiff"
done
sh "$REPO/scripts/make_voices.sh" "$TD/sounds" || true
mkdir -p "$TD/images"
[ -f "$TD/images/README.txt" ] || cat > "$TD/images/README.txt" <<'TXT'
Character cameos for Naruto mode: your own images (never committed to the AgentWatch repo).
Name a file after the slot: <slot>.png / .gif (animated works) / .webp / .jpg, max 3 MB.
A transparent PNG or GIF of a character looks best.

  hello     slides in when Naruto mode switches on
  spawn     a shadow clone (subagent) appears
  wait      an agent is awaiting your orders
  stuck     an agent is caught in a genjutsu (stuck / looping)   e.g. itachi.png -> stuck.png
  dispel    a clone finishes
  complete  a session finishes its mission
  stop      you press Kai!
  mascot    always sits in the bottom-right corner, bobbing
  arena-left   fighter on the left of the battle strip (should face right), transparent GIF/PNG
  arena-right  fighter on the right (should face left)
  idle      replaces the ramen bowl when the village is at peace

Toggle Naruto mode off and on (headband button) to reload images.
TXT
[ -f "$TD/README.txt" ] || cat > "$TD/README.txt" <<'TXT'
Naruto mode: local theme files (never committed to the AgentWatch repo).

sounds/<event>.<mp3|m4a|wav|aiff|caf>, one file per event:
  hello     Naruto mode switched on
  spawn     a shadow clone (subagent) appears                       e.g. "Kage Bunshin no Jutsu!"
  wait      an agent is awaiting your orders (permission prompt)   e.g. "Dattebayo!"
  stuck     an agent looks caught in a genjutsu (stuck / failing)
  dispel    a shadow clone (subagent) finished                      e.g. a poof
  complete  a session finished its mission (turn ended)
  stop      you pressed Kai! (stop)
Voice lines (.aiff) are generated with macOS Japanese text-to-speech; dispel is a system sound.
Add your own <event>.mp3 to override any of them (an .mp3 wins over the .aiff).

theme.json (optional): override any wording, e.g.
  { "chip": { "run": "clones out" }, "notify": { "wait": "{who}: Believe it! Orders needed" } }
Restart AgentWatch or toggle the theme to reload it.
TXT

echo "==> Starting daemon (launchd: $PLIST)"
PY="$(command -v python3)"
[ -x /usr/bin/python3 ] && PY=/usr/bin/python3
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
