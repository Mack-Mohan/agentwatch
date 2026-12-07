#!/bin/sh
# Generate Naruto-mode voice lines with macOS's built-in Japanese text-to-speech.
# These are synthesized (not the show's audio). Your own clips always win:
# a file you add (e.g. wait.mp3, or a wait.aiff you copied in) is never overwritten.
# To mute an event for good, list it in sounds/.disabled (one event per line).
set -e
DIR="${1:-$HOME/.claude/agentwatch/themes/naruto/sounds}"
mkdir -p "$DIR"
MARK="$DIR/.generated"
touch "$MARK"

VOICE=""
for v in "Eddy (Japanese (Japan))" "Reed (Japanese (Japan))" "Kyoko"; do
  if say -v '?' | grep -q "^$v "; then VOICE="$v"; break; fi
done
[ -n "$VOICE" ] || { echo "  no Japanese voice installed; keeping placeholder sounds"; exit 0; }

line() {   # event, rate, text
  f="$DIR/$1.aiff"
  if [ -f "$DIR/.disabled" ] && grep -qx "$1" "$DIR/.disabled"; then return; fi   # muted by the user
  if [ -e "$f" ] && [ ! -L "$f" ] && ! grep -qx "$1" "$MARK"; then return; fi   # user's own file
  say -v "$VOICE" -r "$2" -o "$f.tmp.aiff" "$3" && mv -f "$f.tmp.aiff" "$f"
  grep -qx "$1" "$MARK" || echo "$1" >> "$MARK"
}
line hello    210 "だってばよ！"
line spawn    230 "影分身の術！"
line wait     220 "火影様！出番だってばよ！"
line stuck    220 "やべぇ、幻術だってばよ！"
line complete 210 "任務完了だってばよ！"
line stop     200 "解！"
echo "  voice lines ready ($VOICE)"
