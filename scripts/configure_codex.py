#!/usr/bin/env python3
"""Merge or remove AgentWatch lifecycle hooks in $CODEX_HOME/hooks.json."""
import json
import os
import shlex
import shutil
import sys
import time

CODEX_HOME = os.environ.get("CODEX_HOME", os.path.expanduser("~/.codex"))
SETTINGS = os.path.join(CODEX_HOME, "hooks.json")
DIR = os.path.join(os.path.expanduser("~/.claude/agentwatch"))
MARK = "/.claude/agentwatch/codex-"
EVENTS = ("SessionStart", "SessionEnd", "UserPromptSubmit", "PostToolUse",
          "PermissionRequest", "SubagentStart", "SubagentStop", "Stop",
          "Interrupt", "PreCompact", "PostCompact", "PostModelRequest")


def ours(hook):
    return MARK in str(hook.get("command", ""))


def wanted():
    out = {}
    event_command = shlex.quote(DIR + "/codex-hook.sh")
    gate_command = shlex.quote(DIR + "/codex-gate.sh")
    for event in EVENTS:
        handler = {"type": "command", "command": event_command, "timeout": 2, "async": True}
        group = {"hooks": [handler]}
        if event in ("PostToolUse", "PermissionRequest"):
            group["matcher"] = "*"
        out[event] = [group]
    out["PreToolUse"] = [{"matcher": "*", "hooks": [
        {"type": "command", "command": gate_command, "timeout": 2}
    ]}]
    return out


def strip(settings):
    hooks = settings.get("hooks") or {}
    for event in list(hooks):
        groups = []
        for group in hooks[event]:
            group = dict(group)
            group["hooks"] = [hook for hook in group.get("hooks", []) if not ours(hook)]
            if group["hooks"]:
                groups.append(group)
        if groups:
            hooks[event] = groups
        else:
            del hooks[event]
    if not hooks:
        settings.pop("hooks", None)


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ("install", "uninstall"):
        sys.exit(__doc__)
    action = sys.argv[1]
    if action == "uninstall" and not os.path.exists(SETTINGS):
        print("  no Codex hooks file found at %s" % SETTINGS)
        return
    settings = {}
    if os.path.exists(SETTINGS):
        with open(SETTINGS) as f:
            settings = json.load(f)
        backup = "%s.bak-agentwatch-%s" % (SETTINGS, time.strftime("%Y%m%d-%H%M%S"))
        shutil.copy2(SETTINGS, backup)
        print("  backed up hooks to %s" % backup)
    strip(settings)
    if action == "install":
        hooks = settings.setdefault("hooks", {})
        for event, groups in wanted().items():
            hooks.setdefault(event, []).extend(groups)
    os.makedirs(CODEX_HOME, exist_ok=True)
    tmp = SETTINGS + ".tmp"
    with open(tmp, "w") as f:
        json.dump(settings, f, indent=2)
        f.write("\n")
    os.replace(tmp, SETTINGS)
    print("  %s AgentWatch hooks in %s" % ("added" if action == "install" else "removed", SETTINGS))
    if action == "install":
        print("  review and trust the hooks in Codex with /hooks before use")


if __name__ == "__main__":
    main()
