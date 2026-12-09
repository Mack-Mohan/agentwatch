#!/usr/bin/python3
# <xbar.title>AgentWatch</xbar.title>
# <xbar.desc>Live view of running Claude Code sessions and subagents</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideLastUpdated>true</swiftbar.hideLastUpdated>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
import json
import os
import urllib.request

URL = "http://127.0.0.1:7777/state"
PLIST = os.path.expanduser("~/Library/LaunchAgents/com.agentwatch.daemon.plist")
MONO = "font=Menlo size=12"
ICON = {"running": "●", "waiting": "◐", "stalled": "◌", "error": "✗", "idle": "○", "done": "✓"}
COLOR = {"running": "#30D158", "waiting": "#FF9F0A", "stalled": "#8E8E93", "error": "#FF453A",
         "idle": "#8E8E93", "done": "#8E8E93"}


def clean(s):
    return str(s or "").replace("|", "¦").replace("\n", " ")


def dur(sec):
    sec = int(sec)
    if sec < 3600:
        return "%d:%02d" % (sec // 60, sec % 60)
    return "%dh%02d" % (sec // 3600, (sec % 3600) // 60)


def line(text, status=None, extra=""):
    c = " color=%s" % COLOR[status] if status in COLOR else ""
    print("%s | %s%s %s" % (clean(text), MONO, c, extra))


try:
    state = json.load(urllib.request.urlopen(URL, timeout=1))
except Exception:
    print("◌ AW | color=#8E8E93")
    print("---")
    print("AgentWatch daemon not reachable")
    print("Start daemon | bash=/bin/launchctl param1=load param2=%s terminal=false refresh=true" % PLIST)
    raise SystemExit

r, w = state["running"], state["waiting"]
if w:
    print("◐ %d · ● %d | color=#FF9F0A" % (w, r))
elif r:
    print("● %d | color=#30D158" % r)
else:
    print("○ | color=#8E8E93")
print("---")

sessions = state["sessions"]
if not sessions:
    line("No Claude Code sessions", "idle")
for s in sessions:
    st = s["status"]
    line("%s %-22s %s" % (ICON.get(st, "?"), (s.get("alias") or s.get("name") or s["project"])[:22], dur(s["elapsed"])), st,
         "bash=/usr/bin/open param1=-a param2=Terminal param3=%s terminal=false" % s["cwd"])
    if s["prompt"]:
        line('   "%s"' % s["prompt"][:60])
    if s["waiting"]:
        line("   ⚠ %s" % s["waiting"], "waiting")
    elif s["action"] and st != "idle":
        line("   ↳ %s" % s["action"], "error" if s["recent_error"] else None)
    for x in s["recent"][::-1]:
        line("--%3ds ago  %s" % (x[0], x[1]))
    if s["transcript"]:
        line("--Open transcript", None, "bash=/usr/bin/open param1=-t param2=%s terminal=false" % s["transcript"])
    agents = s["agents"]
    for i, a in enumerate(agents):
        branch = "└" if i == len(agents) - 1 else "├"
        pipe = " " if i == len(agents) - 1 else "│"
        ast = a["status"]
        tail = "done " + dur(a["elapsed"]) if ast == "done" else dur(a["elapsed"])
        line("   %s %s %-12s %s  %s" % (branch, ICON.get(ast, "?"), a["type"][:12],
                                       ('"%s"' % a["description"][:28]) if a["description"] else "", tail), ast)
        if ast != "done" and a["action"]:
            line("   %s   ↳ %s · %d tools" % (pipe, a["action"][:52], a["tools"]),
                 "error" if a["recent_error"] else None)
        for x in a["recent"][::-1]:
            line("--%3ds ago  %s" % (x[0], x[1]))
    print("---")

line("● running  ◐ needs you  ◌ stalled  ✓ done", "idle", "size=10")
print("Raw state | href=%s" % URL)
print("Restart daemon | bash=/bin/launchctl param1=kickstart param2=-k param3=gui/%d/com.agentwatch.daemon terminal=false refresh=true" % os.getuid())
