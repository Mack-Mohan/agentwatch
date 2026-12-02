#!/usr/bin/env python3
"""Add or remove AgentWatch's hooks and status line in ~/.claude/settings.json.

    configure_claude.py install [--statusline]
    configure_claude.py uninstall

Existing settings are merged, never replaced, and a backup is written first.
Only entries whose command points into ~/.claude/agentwatch/ are touched.
"""
import json
import os
import shutil
import sys
import time

SETTINGS = os.path.expanduser("~/.claude/settings.json")
DIR = "~/.claude/agentwatch"
MARK = "/.claude/agentwatch/"

ASYNC_EVENTS = [
    "SessionStart", "SessionEnd", "UserPromptSubmit", "PostToolUse",
    "PostToolUseFailure", "PermissionRequest", "Notification", "SubagentStart",
    "SubagentStop", "Stop", "StopFailure", "PreCompact",
]
TOOL_EVENTS = {"PostToolUse", "PostToolUseFailure", "PermissionRequest"}


def ours(hook):
    return MARK in str(hook.get("command", ""))


def wanted():
    out = {}
    for ev in ASYNC_EVENTS:
        group = {"hooks": [{"type": "command", "command": f"{DIR}/hook.sh", "timeout": 2, "async": True}]}
        if ev in TOOL_EVENTS:
            group = {"matcher": "*", **group}
        out[ev] = group
    # Synchronous: this is what lets the Stop button in the app halt an agent.
    out["PreToolUse"] = {"matcher": "*", "hooks": [{"type": "command", "command": f"{DIR}/gate.sh", "timeout": 2}]}
    return out


def strip(settings):
    hooks = settings.get("hooks") or {}
    for ev in list(hooks):
        groups = []
        for g in hooks[ev]:
            g = dict(g)
            g["hooks"] = [h for h in g.get("hooks", []) if not ours(h)]
            if g["hooks"]:
                groups.append(g)
        if groups:
            hooks[ev] = groups
        else:
            del hooks[ev]
    if not hooks:
        settings.pop("hooks", None)
    if MARK in str((settings.get("statusLine") or {}).get("command", "")):
        del settings["statusLine"]


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in ("install", "uninstall"):
        sys.exit(__doc__)
    action = sys.argv[1]

    settings = {}
    if os.path.exists(SETTINGS):
        with open(SETTINGS) as f:
            settings = json.load(f)  # fail loudly on invalid JSON rather than clobber it
        backup = f"{SETTINGS}.bak-agentwatch-{time.strftime('%Y%m%d-%H%M%S')}"
        shutil.copy2(SETTINGS, backup)
        print(f"  backed up settings to {backup}")

    strip(settings)  # idempotent: drop any previous AgentWatch entries first

    if action == "install":
        hooks = settings.setdefault("hooks", {})
        for ev, group in wanted().items():
            hooks.setdefault(ev, []).append(group)
        current = settings.get("statusLine")
        if not current or "--statusline" in sys.argv:
            settings["statusLine"] = {"type": "command", "command": f"{DIR}/statusline.sh", "refreshInterval": 30}
            print("  status line: AgentWatch (feeds plan limits, cost and context to the app)")
        else:
            print("  status line: kept your existing one. Plan limits / cost will not show in the app.")
            print("               Re-run with --statusline to replace it, or see README > Status line.")

    os.makedirs(os.path.dirname(SETTINGS), exist_ok=True)
    tmp = SETTINGS + ".tmp"
    with open(tmp, "w") as f:
        json.dump(settings, f, indent=2)
        f.write("\n")
    os.replace(tmp, SETTINGS)
    print(f"  {'added' if action == 'install' else 'removed'} AgentWatch hooks in {SETTINGS}")


if __name__ == "__main__":
    main()
