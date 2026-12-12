#!/usr/bin/env python3
"""AgentWatch daemon: receives Claude Code hook + status-line events, keeps a
live tree of sessions -> subagents with health, token use and plan limits.

  POST /event       hook input JSON (async hooks, hook.sh)
  POST /gate        PreToolUse hook input (sync, gate.sh) -> may answer with a stop decision
  POST /statusline  status-line JSON (statusline.sh): cost, context, plan limits
  POST /stop        {"session_id": ..., "agent_id": optional} -> request a stop
  POST /unstop      same body -> cancel a pending stop request
  GET  /state       current tree as JSON
  GET  /health      "ok"

Standard library only (macOS system python3.9). Listens on 127.0.0.1 only.
"""
import json
import os
import pickle
import queue
import re
import shutil
import subprocess
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST, PORT = "127.0.0.1", int(os.environ.get("AGENTWATCH_PORT", "7777"))
BASE = os.path.expanduser("~/.claude/agentwatch")
LOG = os.path.join(BASE, "events.log")
LOG_MAX = 5 * 1024 * 1024

DONE_TTL = 15 * 60            # finished subagents stay listed (collapsed) this long
IDLE_SESSION_TTL = 3 * 3600
ANY_SESSION_TTL = 12 * 3600
BEAT_WINDOW = 120             # seconds of activity history kept for the strip
STOP_TTL = 15 * 60

AGENT_TOOLS = {"Agent", "Task"}
lock = threading.Lock()
sessions = {}
limits = {}                   # five_hour / seven_day from the status line
limit_hist = {}               # five_hour / seven_day -> deque of (t, pct) within the current reset window
aliases = {}                  # id (session or agent) -> user-chosen display name
token_files = {}              # path -> {"off", "ids", "in", "cw", "cr", "out", "ctx", "model"}


def now():
    return time.time()


def trunc(s, n=80):
    s = " ".join(str(s or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def short_path(p, cwd):
    if not p:
        return ""
    cwd = (cwd or "").rstrip("/")
    if cwd and p.startswith(cwd + "/"):
        return p[len(cwd) + 1:]
    return p.replace(os.path.expanduser("~"), "~")


# ── tool classification ───────────────────────────────────────────────────

KIND_VERB = {"read": "Reading", "edit": "Editing", "run": "Running", "search": "Searching",
             "web": "Browsing", "agent": "Delegating", "mcp": "Calling", "plan": "Planning",
             "ask": "Asking you", "other": "Using"}


def tool_kind(tool):
    if tool in ("Read", "NotebookRead"):
        return "read"
    if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"):
        return "edit"
    if tool in ("Bash", "PowerShell", "Monitor"):
        return "run"
    if tool in ("Grep", "Glob", "ToolSearch", "LS"):
        return "search"
    if tool in ("WebFetch", "WebSearch") or "chrome" in tool or "playwright" in tool:
        return "web"
    if tool in AGENT_TOOLS or tool in ("SendMessage",):
        return "agent"
    if tool in ("TodoWrite", "TaskCreate", "TaskUpdate", "EnterPlanMode", "ExitPlanMode"):
        return "plan"
    if tool in ("AskUserQuestion",):
        return "ask"
    if tool.startswith("mcp__"):
        return "mcp"
    return "other"


def tool_target(tool, inp, cwd):
    inp = inp if isinstance(inp, dict) else {}
    if tool == "Bash":
        arg = inp.get("description") or inp.get("command")
    elif tool in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
        arg = short_path(inp.get("file_path") or inp.get("notebook_path"), cwd)
    elif tool in ("Grep", "Glob"):
        arg = inp.get("pattern")
    elif tool == "WebFetch":
        arg = inp.get("url")
    elif tool == "WebSearch":
        arg = inp.get("query")
    elif tool in AGENT_TOOLS:
        arg = "%s: %s" % (inp.get("subagent_type") or "agent", inp.get("description") or "")
    elif tool == "apply_patch":
        patch = next((v for v in inp.values() if isinstance(v, str)), "")
        match = re.search(r"\*\*\* (?:Update|Add|Delete) File: (.+)", patch)
        arg = short_path(match.group(1).strip(), cwd) if match else patch
    else:
        arg = next((v for v in inp.values() if isinstance(v, str)), "")
    return trunc(arg, 70)


def tool_label(tool):
    return tool.split("__")[-1] if tool.startswith("mcp__") else tool


# ── model objects ─────────────────────────────────────────────────────────

def new_target(**kw):
    t = now()
    d = {"status": "idle", "tool": "", "kind": "", "target": "", "tools": 0, "errors": 0,
         "started": t, "last": t, "ended": None, "recent": [], "results": deque(maxlen=6),
         "beats": deque(), "open": {}, "stop": None, "waiting": "", "transcript": "",
         "usage": {"in": 0, "cw": 0, "cr": 0, "out": 0, "total": 0, "ctx": 0, "calls": 0}}
    d.update(kw)
    return d


def new_agent(aid, atype, desc="", transcript="", provider="claude"):
    return new_target(id=aid, type=atype or "agent", description=trunc(desc, 60), status="running",
                      parent=None, depth=1, model="", background=False, transcript=transcript,
                      provider=provider)


SLOTS = 7                     # categorical colours for subagents (slot 1 = main agent)


def add_agent(s, aid, atype, desc=""):
    used = {a.get("slot") for a in s["agents"].values()}
    slot = next((i for i in range(2, SLOTS + 2) if i not in used), 0)   # 0 = "Other"
    a = s["agents"][aid] = new_agent(aid, atype, desc, agent_transcript(s, aid), s.get("provider", "claude"))
    a["slot"] = slot
    return a


def finish_agent(a, transcript=None):
    """Mark a subagent finished (idempotent)."""
    if a["status"] != "done":
        a.update(status="done", ended=now(), tool="", kind="", target="", stop=None, waiting="")
        a["open"].clear()
    if transcript:
        a["transcript"] = transcript


# Tools a subagent calls to hand its result back and end its turn. Newer Claude Code
# versions end some subagents this way and send no SubagentStop for them.
HANDBACK_TOOLS = {"SubagentHandback"}


def agent_transcript(s, aid):
    base = s.get("transcript") or ""
    if not base.endswith(".jsonl"):
        return ""
    return os.path.join(base[:-6], "subagents", "agent-%s.jsonl" % aid)


def provider_id(provider, sid):
    """Keep session ids from different agent runtimes in separate namespaces."""
    return sid if provider == "claude" else "%s_%s" % (provider, sid)


def get_session(sid, cwd="", transcript="", provider="claude"):
    s = sessions.get(sid)
    if s is None:
        s = new_target(id=sid, provider=provider, project=os.path.basename(cwd.rstrip("/")) or "?", cwd=cwd,
                       prompt="", turn_started=None, agents={}, pending=[],
                       name="", model="", cost=None, ctx=None,
                       earlier={"weighted": 0, "total": 0, "n": 0}, hist=deque(maxlen=61))
        sessions[sid] = s
    if cwd and not s["cwd"]:
        s["cwd"], s["project"] = cwd, os.path.basename(cwd.rstrip("/"))
    if transcript:
        s["transcript"] = transcript
    return s


def touch(t):
    t["last"] = now()


def beat(t, kind):
    t["beats"].append((now(), kind))
    cutoff = now() - BEAT_WINDOW
    while t["beats"] and t["beats"][0][0] < cutoff:
        t["beats"].popleft()


def target_for(s, ev, create=True):
    aid = ev.get("agent_id")
    if not aid:
        return s
    a = s["agents"].get(aid)
    if a is None and create:
        a = add_agent(s, aid, ev.get("agent_type"))
    if a is not None:
        touch(a)
    return a


# ── event handling ────────────────────────────────────────────────────────

def handle(ev, provider="claude"):
    name = ev.get("hook_event_name") or ""
    sid = ev.get("session_id")
    if not sid:
        return
    transcript = ev.get("transcript_path") or ""
    # Some Codex hook installations deliver through the generic endpoint.
    # The transcript location is authoritative and prevents a second Claude
    # record for the same Codex session.
    if "/.codex/sessions/" in transcript:
        provider = "codex"
    sid = provider_id(provider, sid)
    if provider == "codex":
        for old_id, old in list(sessions.items()):
            if old_id != sid and old.get("transcript") == transcript:
                sessions.pop(old_id, None)
    if name == "SessionEnd":
        sessions.pop(sid, None)
        return
    s = get_session(sid, ev.get("cwd") or "", transcript, provider)
    if provider == "codex" and ev.get("model"):
        s["model"] = ev["model"]
    touch(s)
    cwd = s["cwd"]

    if name == "SessionStart":
        s["status"] = "idle"
    elif name == "UserPromptSubmit":
        s.update(status="running", prompt=trunc(ev.get("prompt"), 90), tool="", kind="", target="",
                 waiting="", turn_started=now(), stop=None)
        s["open"].clear()
    elif name == "PreToolUse":
        t = target_for(s, ev)
        tool, inp = ev.get("tool_name") or "?", ev.get("tool_input") or {}
        if tool in AGENT_TOOLS and isinstance(inp, dict):
            s["pending"].append({"type": inp.get("subagent_type") or "general-purpose",
                                 "desc": inp.get("description") or "", "t": now(),
                                 "bg": bool(inp.get("run_in_background"))})
        kind = tool_kind(tool)
        t.update(tool=tool_label(tool), kind=kind, target=tool_target(tool, inp, cwd),
                 status="running", waiting="")
        t["open"][ev.get("tool_use_id") or "?"] = (now(), tool, kind)
        if t is not s:
            s["waiting"] = "" if s["waiting"].startswith("permission") else s["waiting"]
        else:
            s["status"] = "running"
        beat(t, kind)
        t["recent"] = (t["recent"] + [[now(), "%s %s" % (t["tool"], t["target"])]])[-6:]
    elif name in ("PostToolUse", "PostToolUseFailure"):
        t = target_for(s, ev)
        t["open"].pop(ev.get("tool_use_id") or "?", None)
        t["tools"] += 1
        ok = name == "PostToolUse"
        t["results"].append(ok)
        t["waiting"] = ""
        if t is not s:
            s["waiting"] = "" if s["waiting"].startswith("permission") else s["waiting"]
        else:
            s["waiting"] = ""
        if not ok:
            t["errors"] += 1
            t["last_error"] = now()
            beat(t, "error")
        tool = ev.get("tool_name") or ""
        if t is not s and tool in HANDBACK_TOOLS:
            finish_agent(t)
        elif t is s and tool in AGENT_TOOLS:
            # A foreground subagent is over once its Agent call returns to the parent.
            for a in s["agents"].values():
                if a.get("tool_use_id") == ev.get("tool_use_id") and not a["background"]:
                    finish_agent(a)
    elif name == "PostModelRequest" and provider == "codex":
        t = target_for(s, ev)
        if ev.get("model"):
            t["model"] = ev["model"]
            if t is s:
                s["model"] = ev["model"]
        usage = ev.get("token_usage")
        if isinstance(usage, dict):
            u = t["usage"]
            inp = int(usage.get("input_tokens") or 0)
            cached = int(usage.get("cached_input_tokens") or 0)
            write = int(usage.get("cache_write_input_tokens") or 0)
            out = int(usage.get("output_tokens") or 0)
            total = int(usage.get("total_tokens") or inp + out)
            u["in"] += inp
            u["cr"] += cached
            u["cw"] += write
            u["out"] += out
            u["total"] += total
            u["ctx"] = inp
            u["calls"] += 1
        if ev.get("status") == "failed":
            t["errors"] += 1
            t["last_error"] = now()
            t["results"].append(False)
            beat(t, "error")
        elif ev.get("status") == "completed":
            t["results"].append(True)
    elif name == "PermissionRequest":
        t = target_for(s, ev)
        msg = "permission: %s %s" % (tool_label(ev.get("tool_name") or "?"),
                                     tool_target(ev.get("tool_name") or "", ev.get("tool_input"), cwd))
        t["waiting"] = trunc(msg, 80)
        if t is not s:
            s["waiting"] = trunc(msg + " (in %s)" % t["type"], 80)
    elif name == "Notification":
        msg = ev.get("message") or ev.get("notification_type") or "needs attention"
        if "permission" in msg.lower() or "waiting" in msg.lower():
            s["waiting"] = trunc(msg, 80)
    elif name == "SubagentStart":
        aid = ev.get("agent_id") or "sub-%d" % int(now() * 1000)
        atype = ev.get("agent_type") or ""
        desc, bg = "", False
        for i, p in enumerate(s["pending"]):
            if not atype or p["type"] == atype:
                desc, bg = p["desc"], p["bg"]
                atype = atype or p["type"]
                s["pending"].pop(i)
                break
        a = s["agents"].get(aid)
        if a is None:
            a = add_agent(s, aid, atype, desc)
        elif desc:
            a["description"] = trunc(desc, 60)
        a["background"] = bg
    elif name == "SubagentStop":
        aid = ev.get("agent_id")
        a = s["agents"].get(aid) if aid else None
        if a:
            finish_agent(a, ev.get("agent_transcript_path"))
    elif name == "Stop":
        s.update(status="idle", tool="", kind="", target="", waiting="", stop=None)
        s["open"].clear()
    elif name == "StopFailure":
        s.update(status="error", target=trunc(ev.get("error") or "stopped with error", 70), tool="", kind="")
    elif name == "PreCompact":
        s.update(tool="", kind="plan", target="compacting context…")
    elif name in ("Interrupt", "PostCompact"):
        if name == "Interrupt":
            s.update(status="idle", tool="", kind="", target="", waiting="", stop=None)
            s["open"].clear()


def gate_decision(ev, provider="claude"):
    """Answer for a synchronous PreToolUse: stop the agent if a stop was requested."""
    sid = ev.get("session_id")
    s = sessions.get(provider_id(provider, sid)) if sid else None
    if not s:
        return {}
    aid = ev.get("agent_id")
    a = s["agents"].get(aid) if aid else None
    if a is not None and a.get("stop"):
        return {"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": (
                "STOPPED BY USER (AgentWatch). The user has stopped this subagent. Do not call any "
                "more tools. Reply now with a short summary of what you finished and what is left.")}}
    if s.get("stop"):
        if a is not None:
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": "STOPPED BY USER (AgentWatch). Stop now; do not call more tools."}}
        if provider == "claude":
            return {"continue": False, "stopReason": "Stopped from AgentWatch"}   # ends the turn
        return {"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": "Stopped from AgentWatch"}}
    return {}


def handle_statusline(d):
    sid = d.get("session_id")
    if not sid:
        return
    ws = d.get("workspace") or {}
    s = get_session(sid, d.get("cwd") or ws.get("current_dir") or "", d.get("transcript_path") or "", "claude")
    s["name"] = trunc(d.get("session_name") or "", 40)
    s["model"] = (d.get("model") or {}).get("display_name") or s["model"]
    cost = (d.get("cost") or {}).get("total_cost_usd")
    if isinstance(cost, (int, float)):
        s["cost"] = round(cost, 2)
    cw = d.get("context_window") or {}
    if cw.get("context_window_size"):
        cu = cw.get("current_usage") or {}
        used = sum(cu.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        s["ctx"] = {"pct": cw.get("used_percentage"), "used": used, "size": cw["context_window_size"]}
    # rate_limits come from API replies, so a session's reading is only as new as its last
    # API call (its transcript's mtime). Idle sessions keep re-sending old readings.
    try:
        fresh = os.path.getmtime(d.get("transcript_path") or "")
    except OSError:
        fresh = 0
    for k, v in (d.get("rate_limits") or {}).items():
        if isinstance(v, dict) and "used_percentage" in v:
            set_limit(k, v.get("used_percentage"), v.get("resets_at"), LIMIT_WINDOW.get(k),
                      "5 hr" if k == "five_hour" else "Week", fresh)


# ── plan-limit forecast ───────────────────────────────────────────────────
# The status line gives each limit's used % (all usage, not only what AgentWatch
# sees). We keep how it moved within the current reset window and project ahead.

LIMIT_WINDOW = {"five_hour": 5 * 3600, "seven_day": 7 * 86400}
LIMIT_LOOKBACK = {"five_hour": 3600}   # "recent pace" span. The weekly limit uses only the
                                       # window average: a few busy hours projected over days
                                       # would wrongly predict running out.
LIMIT_V = 2                   # bump to discard saved limit history
HIST_EVERY = 300              # also record an unchanged % this often


def same_window(a, b):
    """Reset times within 5 minutes are the same window (tolerates recomputed timestamps)."""
    return isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) < 300


def record_limit(key, pct, resets_at, t):
    if not isinstance(pct, (int, float)):
        return
    h = limit_hist.get(key)
    if h is None or not same_window(h["resets_at"], resets_at):   # new reset window: start over
        h = limit_hist[key] = {"resets_at": resets_at, "pts": deque(maxlen=2400)}
    pts = h["pts"]
    if not pts or pts[-1][1] != pct or t - pts[-1][0] >= HIST_EVERY:
        pts.append((t, pct))


def set_limit(key, pct, resets_at, window, label, fresh=None):
    """fresh: when the reading was produced (None = just now). Every open Claude Code
    session reports limits and idle ones repeat stale values, so an older reading never
    replaces a newer one. A newer one always wins, even if lower (account switch, reset)."""
    t = now()
    fresh = t if fresh is None else fresh
    cur = limits.get(key)
    if cur and fresh < (cur.get("fresh") or 0):
        return
    limits[key] = {"pct": pct, "resets_at": resets_at, "seen": t, "fresh": fresh,
                   "window": window, "label": label}
    record_limit(key, pct, resets_at, t)


def forecast(key, lim, t):
    """Pace of a limit and where it lands: {"rate_h", "basis", "eta", "hits", "at_reset"}.

    rate_h is % per hour. "recent" pace (5-hour only) = change over the last hour, once
    15 minutes of history exist; otherwise the average since the window began, once a
    tenth of the window has passed (None before that). Projections start from when the
    % was last seen, so a stale reading does not slide forward with the clock.
    eta is when 100% is reached at that pace (None if not climbing); hits says whether
    that happens before the reset; at_reset is the projected % at the reset.
    """
    pct, resets_at, window = lim.get("pct"), lim.get("resets_at"), lim.get("window") or LIMIT_WINDOW.get(key)
    if not isinstance(pct, (int, float)) or not isinstance(resets_at, (int, float)) or not window:
        return None
    if resets_at <= t:
        return None
    t = min(t, lim.get("seen") or t)                       # project from the last reading
    left = resets_at - t
    rate, basis = None, None
    h = limit_hist.get(key)
    lb = LIMIT_LOOKBACK.get(key)
    if lb and h and same_window(h["resets_at"], resets_at) and h["pts"]:
        last_t, last_p = h["pts"][-1]
        old = next((p for p in h["pts"] if last_t - p[0] <= lb), None)
        if old and last_t - old[0] >= lb / 4:
            rate, basis = max(0.0, (last_p - old[1]) / (last_t - old[0])), "recent"
    if rate is None:
        elapsed = t - (resets_at - window)
        if elapsed < window / 10:                          # too early in the window to judge
            return None
        rate, basis = pct / elapsed, "window"
    eta = None
    if pct >= 100:
        eta = t
    elif rate > 0:
        eta = t + (100 - pct) / rate
    return {"rate_h": round(rate * 3600, 2), "basis": basis, "eta": int(eta) if eta else None,
            "hits": eta is not None and eta < resets_at, "at_reset": round(min(999, pct + rate * left))}


def codex_app_server_request(method, request_id, timeout=12):
    """Make one read-only JSON-RPC request through Codex's supported local app-server."""
    executable = os.environ.get("CODEX_BIN") or shutil.which("codex")
    if not executable:
        return None
    proc = subprocess.Popen([executable, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, universal_newlines=True, bufsize=1)
    messages = queue.Queue()

    def read_lines():
        try:
            for line in proc.stdout:
                messages.put(line)
        finally:
            messages.put(None)

    threading.Thread(target=read_lines, daemon=True).start()

    def send(payload):
        proc.stdin.write(json.dumps(payload) + "\n")
        proc.stdin.flush()

    def wait_response(expected):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                line = messages.get(timeout=max(0.05, deadline - time.time()))
            except queue.Empty:
                break
            if line is None:
                return None
            try:
                response = json.loads(line)
            except ValueError:
                continue
            if response.get("id") == expected:
                return response.get("result") if not response.get("error") else None
        return None

    try:
        send({"method": "initialize", "id": 0,
              "params": {"clientInfo": {"name": "agentwatch", "title": "AgentWatch", "version": "0.1.0"}}})
        if wait_response(0) is None:
            return None
        send({"method": "initialized", "params": {}})
        send({"method": method, "id": request_id, "params": {}})
        return wait_response(request_id)
    except (OSError, ValueError, BrokenPipeError):
        return None
    finally:
        try:
            proc.stdin.close()
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=1)
            except Exception:
                proc.kill()


def poll_codex_limits():
    result = codex_app_server_request("account/rateLimits/read", 1)
    if not isinstance(result, dict):
        return
    buckets = result.get("rateLimitsByLimitId") or {}
    if not buckets and isinstance(result.get("rateLimits"), dict):
        buckets = {result["rateLimits"].get("limitId") or "codex": result["rateLimits"]}
    with lock:
        for bucket, data in buckets.items():
            if not isinstance(data, dict):
                continue
            for slot in ("primary", "secondary"):
                item = data.get(slot)
                if not isinstance(item, dict) or item.get("usedPercent") is None:
                    continue
                mins = item.get("windowDurationMins")
                seconds = int(mins * 60) if isinstance(mins, (int, float)) else None
                if seconds and 4 * 3600 <= seconds <= 6 * 3600:
                    key, label = "codex_five_hour", "Codex 5 hr"
                elif seconds and 6 * 86400 <= seconds <= 8 * 86400:
                    key, label = "codex_seven_day", "Codex Week"
                else:
                    key = "codex_%s_%s" % (bucket, slot)
                    label = "Codex %s · %s" % (bucket, slot)
                    if mins:
                        label += " (%sm)" % mins
                set_limit(key, item.get("usedPercent"), item.get("resetsAt"), seconds, label)


# ── transcript token scanning ─────────────────────────────────────────────

def scan_file(path):
    st = token_files.get(path)
    if st is None:
        st = token_files[path] = {"off": 0, "ids": set(), "in": 0, "cw": 0, "cr": 0, "out": 0,
                                  "ctx": 0, "model": "", "calls": 0}
    try:
        size = os.path.getsize(path)
    except OSError:
        return st
    if size < st["off"]:
        st.update(off=0, ids=set(), **{"in": 0, "cw": 0, "cr": 0, "out": 0, "calls": 0})
    if size == st["off"]:
        return st
    with open(path, "rb") as f:
        f.seek(st["off"])
        data = f.read()
    end = data.rfind(b"\n")
    if end < 0:
        return st
    st["off"] += end + 1
    for line in data[:end].split(b"\n"):
        if b'"usage"' not in line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message")
        if not isinstance(m, dict) or not isinstance(m.get("usage"), dict):
            continue
        mid = m.get("id") or e.get("uuid")
        if mid in st["ids"]:
            continue
        st["ids"].add(mid)
        u = m["usage"]
        i, cw, cr, o = (u.get("input_tokens") or 0, u.get("cache_creation_input_tokens") or 0,
                        u.get("cache_read_input_tokens") or 0, u.get("output_tokens") or 0)
        st["in"] += i; st["cw"] += cw; st["cr"] += cr; st["out"] += o; st["calls"] += 1
        st["ctx"] = i + cw + cr
        if m.get("model"):
            st["model"] = m["model"]
    if len(st["ids"]) > 20000:
        st["ids"] = set(list(st["ids"])[-5000:])
    return st


def read_meta(path):
    try:
        with open(path[:-6] + ".meta.json") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def scanner():
    while True:
        time.sleep(3)
        with lock:
            jobs = []
            for s in sessions.values():
                if s["transcript"] and s.get("provider", "claude") == "claude":
                    jobs.append(s["transcript"])
                if s.get("provider", "claude") == "claude":
                    for a in s["agents"].values():
                        if a["transcript"] and (a["status"] != "done" or a["transcript"] not in token_files
                                                or now() - (a["ended"] or 0) < 10):
                            jobs.append(a["transcript"])
            needs_meta = [(a, a["transcript"]) for s in sessions.values()
                          if s.get("provider", "claude") == "claude" for a in s["agents"].values()
                          if a["transcript"] and (not a.get("meta_done") or a["status"] != "done")]
        for p in jobs:
            try:
                scan_file(p)
            except Exception:
                pass
        for a, p in needs_meta:
            m = read_meta(p)
            if m:
                with lock:
                    if m.get("finished"):
                        finish_agent(a)
                    if a.get("meta_done"):
                        continue
                    a["meta_done"] = True
                    a["tool_use_id"] = m.get("toolUseId")
                    if m.get("description") and not a["description"]:
                        a["description"] = trunc(m["description"], 60)
                    if m.get("agentType") and a["type"] in ("agent", ""):
                        a["type"] = m["agentType"]
                    a["parent"] = m.get("parentAgentId")
                    a["depth"] = m.get("spawnDepth") or 1
                    a["model"] = m.get("model") or ""
                    a["background"] = a["background"] or m.get("requestShape") == "background"
        known = {s["transcript"] for s in sessions.values()} | {
            a["transcript"] for s in sessions.values() for a in s["agents"].values()}
        for p in list(token_files):
            if p not in known:
                token_files.pop(p, None)


# ── health / snapshot ─────────────────────────────────────────────────────

def fmt_secs(s):
    s = int(s)
    return "%ds" % s if s < 60 else ("%dm" % (s // 60) if s < 3600 else "%dh%02dm" % (s // 3600, (s % 3600) // 60))


def health(x, t):
    """ok | warn | bad with a short reason, for a running target."""
    if x["status"] != "running":
        return {"level": "ok", "label": ""}
    if x["open"]:
        started, tool, kind = min(x["open"].values())
        age = t - started
        if kind == "agent":
            pass  # waiting on a subagent: judged on the subagent itself
        else:
            slow, stuck = (300, 1200) if kind in ("run", "web", "mcp") else (120, 600)
            if age > stuck:
                return {"level": "bad", "label": "stuck?", "why": "%s running %s" % (tool_label(tool), fmt_secs(age))}
            if age > slow:
                return {"level": "warn", "label": "slow", "why": "%s running %s" % (tool_label(tool), fmt_secs(age))}
    else:
        quiet = t - x["last"]
        if quiet > 600:
            return {"level": "bad", "label": "stuck?", "why": "silent for %s" % fmt_secs(quiet)}
        if quiet > 180:
            return {"level": "warn", "label": "quiet", "why": "thinking for %s" % fmt_secs(quiet)}
    rec = [r[1] for r in x["recent"][-4:]]
    if len(rec) == 4 and len(set(rec)) == 1:
        return {"level": "warn", "label": "looping?", "why": "same action 4× in a row"}
    res = list(x["results"])
    if len(res) >= 4 and res.count(False) >= 3:
        return {"level": "bad", "label": "failing", "why": "%d of last %d tools failed" % (res.count(False), len(res))}
    return {"level": "ok", "label": ""}


def weighted(tok):
    """Cost-weighted tokens, in units of one uncached input token (Anthropic price ratios)."""
    if not tok:
        return 0
    return tok["in"] + 1.25 * tok["cache_write"] + 0.1 * tok["cache_read"] + 5 * tok["out"]


def tokens_of(path):
    st = token_files.get(path)
    if not st:
        return None
    return {"in": st["in"], "cache_write": st["cw"], "cache_read": st["cr"], "out": st["out"],
            "total": st["in"] + st["cw"] + st["cr"] + st["out"], "ctx": st["ctx"], "calls": st["calls"],
            "model": st["model"]}


def tokens_of_target(x, provider=None):
    provider = provider or x.get("provider", "claude")
    if provider == "codex":
        u = x.get("usage") or {}
        if not u.get("calls"):
            return None
        return {"in": u["in"], "cache_write": u["cw"], "cache_read": u["cr"], "out": u["out"],
                "total": u["total"], "ctx": u["ctx"], "calls": u["calls"], "model": x.get("model", "")}
    return tokens_of(x["transcript"]) if x.get("transcript") else None


def weighted_for(tok, provider):
    return (tok or {}).get("total", 0) if provider == "codex" else weighted(tok)


def view(x, t, is_main):
    st = x["status"]
    if x.get("waiting"):
        st = "waiting"
    if x.get("stop") and st not in ("done", "idle"):
        st = "stopping"
    start = (x.get("turn_started") or x["started"]) if is_main else x["started"]
    end = x.get("ended") or (t if st in ("running", "waiting", "stopping") else x["last"])
    open_age = int(t - min(v[0] for v in x["open"].values())) if x["open"] else None
    return {"status": st, "tool": x["tool"], "kind": x["kind"], "target": x["target"],
            "verb": KIND_VERB.get(x["kind"], "") if st in ("running", "waiting", "stopping") else "",
            "tool_age": open_age, "tools": x["tools"], "errors": x["errors"],
            "elapsed": int(max(0, end - start)), "quiet": int(t - x["last"]),
            "recent_error": t - x.get("last_error", 0) < 10,
            "health": health(x, t), "waiting": x.get("waiting", ""),
            "beats": [[round(t - ts, 1), k] for ts, k in x["beats"] if t - ts <= BEAT_WINDOW],
            "recent": [[int(t - ts), txt] for ts, txt in x["recent"]],
            "tokens": tokens_of_target(x)}


def snapshot():
    t = now()
    out = []
    with lock:
        for s in sessions.values():
            agents = sorted(s["agents"].values(), key=lambda a: a["started"])
            sv = view(s, t, True)
            sv.update(id=s["id"], provider=s.get("provider", "claude"), alias=aliases.get(s["id"], ""), project=s["project"], cwd=s["cwd"], prompt=s["prompt"],
                      transcript=s["transcript"], name=s["name"], model=s["model"],
                      cost=s["cost"], ctx=s["ctx"],
                      agents=[dict(view(a, t, False), id=a["id"], alias=aliases.get(a["id"], ""), type=a["type"], description=a["description"],
                                   parent=a["parent"], depth=a["depth"], background=a["background"],
                                   model=a["model"]) for a in agents])
            provider = s.get("provider", "claude")
            segs = [{"id": s["id"], "label": aliases.get(s["id"]) or "main", "slot": 1, "weighted": round(weighted_for(sv["tokens"], provider)),
                     "total": (sv["tokens"] or {}).get("total", 0), "status": sv["status"]}]
            other = {"id": "other", "label": "other", "slot": 0, "weighted": s["earlier"]["weighted"],
                     "total": s["earlier"]["total"], "n": s["earlier"]["n"], "status": "done"}
            for a, av in zip(agents, sv["agents"]):
                w = round(weighted_for(av["tokens"], provider))
                av["slot"] = a.get("slot", 0)
                if av["slot"]:
                    segs.append({"id": a["id"], "label": aliases.get(a["id"]) or a["type"], "desc": a["description"], "slot": av["slot"],
                                 "weighted": w, "total": (av["tokens"] or {}).get("total", 0), "status": av["status"]})
                else:
                    other["weighted"] += w; other["total"] += (av["tokens"] or {}).get("total", 0); other["n"] += 1
            if other["weighted"]:
                other["weighted"] = round(other["weighted"])
                segs.append(other)
            wt = sum(x["weighted"] for x in segs) or 1
            for x in segs:
                x["share"] = round(x["weighted"] / wt, 4)
                x["cost"] = round(s["cost"] * x["share"], 2) if s["cost"] is not None else None
            b = burn(s["hist"])
            usd_per_w = (s["cost"] / wt) if s["cost"] else None
            sv["spend"] = {"segments": segs, "weighted": round(wt), "burn": b["series"], "rate": b["rate"],
                           "usd_rate": round(b["rate"] * usd_per_w, 3) if usd_per_w else None}
            if sv["ctx"] is None and sv["tokens"] and sv["tokens"]["ctx"]:
                size = 1_000_000 if sv["tokens"]["ctx"] > 200_000 else 200_000
                sv["ctx"] = {"pct": round(100 * sv["tokens"]["ctx"] / size), "used": sv["tokens"]["ctx"],
                             "size": size, "estimated": True}
            out.append(sv)
        lim = {k: dict(v, age=int(t - v["seen"]), forecast=forecast(k, v, t)) for k, v in limits.items()}
        gb = burn(global_hist)
    order = {"waiting": 0, "stopping": 1, "running": 2, "error": 3, "idle": 4}
    out.sort(key=lambda s: (order.get(s["status"], 5), s["quiet"]))
    running = [x for s in out for x in [s] + s["agents"] if x["status"] in ("running", "stopping")]
    return {
        "generated": int(t),
        "running": len(running),
        "waiting": sum(1 for s in out if s["status"] == "waiting") + sum(
            1 for s in out for a in s["agents"] if a["status"] == "waiting"),
        "unhealthy": sum(1 for x in running if x["health"]["level"] != "ok"),
        "cost": round(sum(s["cost"] or 0 for s in out), 2),
        "tokens": sum((x["tokens"] or {}).get("total", 0) for s in out for x in [s] + s["agents"]),
        "limits": lim,
        "burn": gb["series"],
        "usd_rate": round(sum(x["spend"]["usd_rate"] or 0 for x in out), 3),
        "sessions": out,
    }


def prune():
    t = now()
    with lock:
        for sid in list(sessions):
            s = sessions[sid]
            age = t - s["last"]
            if age > ANY_SESSION_TTL or (s["status"] == "idle" and age > IDLE_SESSION_TTL):
                del sessions[sid]
                continue
            if s.get("stop") and t - s["stop"] > STOP_TTL:
                s["stop"] = None
            for aid in list(s["agents"]):
                a = s["agents"][aid]
                if a["status"] == "done" and t - (a["ended"] or t) > DONE_TTL:
                    tk = tokens_of_target(a, s.get("provider", "claude"))
                    s["earlier"]["weighted"] += weighted_for(tk, s.get("provider", "claude"))
                    s["earlier"]["total"] += (tk or {}).get("total", 0)
                    s["earlier"]["n"] += 1
                    del s["agents"][aid]
                elif a["status"] == "running" and t - a["last"] > 2 * 3600:
                    a.update(status="done", ended=a["last"])   # lost its stop event
                elif a.get("stop") and t - a["stop"] > STOP_TTL:
                    a["stop"] = None
            s["pending"] = [p for p in s["pending"] if t - p["t"] < 600]


def session_weighted(s):
    provider = s.get("provider", "claude")
    w = weighted_for(tokens_of_target(s, provider), provider)
    w += sum(weighted_for(tokens_of_target(a, provider), provider) for a in s["agents"].values())
    return w + s["earlier"]["weighted"]


SAMPLE_EVERY = 30
global_hist = deque(maxlen=61)


STATE_FILE = os.path.join(BASE, "state.pickle")


def save_state():
    with lock:
        data = pickle.dumps({"sessions": sessions, "limits": limits, "global_hist": global_hist, "aliases": aliases,
                             "limit_hist": limit_hist, "limit_v": LIMIT_V})
    tmp = STATE_FILE + ".tmp"
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
        f.write(data)
    os.replace(tmp, STATE_FILE)


def load_state():
    try:
        with open(STATE_FILE, "rb") as f:
            d = pickle.load(f)
        loaded = d.get("sessions") or {}
        # Migrate early Codex integration IDs and collapse duplicate records
        # created before IDs were namespaced. The transcript path is the
        # durable provider signal for these older records.
        migrated = {}
        for sid, session in list(loaded.items()):
            transcript = session.get("transcript", "")
            is_codex = sid.startswith("codex:") or "/.codex/sessions/" in transcript
            migrated_id = ("codex_" + sid.split(":", 1)[-1] if sid.startswith("codex:")
                           else "codex_" + sid if is_codex and not sid.startswith("codex_") else sid)
            if is_codex:
                session["id"] = migrated_id
                session["provider"] = "codex"
            for target in [session, *session.get("agents", {}).values()]:
                target.setdefault("usage", {"in": 0, "cw": 0, "cr": 0, "out": 0,
                                              "total": 0, "ctx": 0, "calls": 0})
            prior = migrated.get(migrated_id)
            if prior:
                prior_calls = prior.get("usage", {}).get("calls", 0)
                this_calls = session.get("usage", {}).get("calls", 0)
                if this_calls > prior_calls:
                    migrated[migrated_id] = session
            else:
                migrated[migrated_id] = session
        loaded = migrated
        sessions.update(loaded)
        limits.update(d.get("limits") or {})
        global_hist.extend(d.get("global_hist") or [])
        aliases.update(d.get("aliases") or {})
        if d.get("limit_v") == LIMIT_V:   # history from before stale readings were filtered is mixed
            limit_hist.update(d.get("limit_hist") or {})
    except Exception:
        pass


def sample():
    with lock:
        t = now()
        tot = 0
        for s in sessions.values():
            w = session_weighted(s)
            s["hist"].append((t, w))
            tot += w
        global_hist.append((t, tot))
    save_state()


def burn(hist):
    """Per-sample deltas (weighted tokens / min) and the latest rate."""
    h = list(hist)
    series = [max(0, (b[1] - a[1]) * 60 / max(1, b[0] - a[0])) for a, b in zip(h, h[1:])]
    recent = series[-4:]
    return {"series": [round(x) for x in series], "rate": round(sum(recent) / len(recent)) if recent else 0}


def set_stop(body, value):
    s = sessions.get(body.get("session_id"))
    if not s:
        return False
    aid = body.get("agent_id")
    target = s["agents"].get(aid) if aid else s
    if target is None:
        return False
    target["stop"] = value
    return True


# ── HTTP ──────────────────────────────────────────────────────────────────

def log_event(raw):
    try:
        if os.path.exists(LOG) and os.path.getsize(LOG) > LOG_MAX:
            os.replace(LOG, LOG + ".1")
        with open(LOG, "a") as f:
            f.write(raw[:4000].replace("\n", " ") + "\n")
    except OSError:
        pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(min(n, 4_000_000)).decode("utf-8", "replace")
        try:
            body = json.loads(raw) if raw.strip() else {}
        except ValueError as e:
            return self._send(400, json.dumps({"error": str(e)}))
        try:
            if self.path in ("/event", "/gate", "/codex_event", "/codex_gate"):
                if os.environ.get("AGENTWATCH_LOG", "1") == "1":
                    log_event(raw)
                with lock:
                    provider = "codex" if self.path.startswith("/codex_") else "claude"
                    handle(body, provider)
                    answer = gate_decision(body, provider) if self.path in ("/gate", "/codex_gate") else {}
                return self._send(200, json.dumps(answer) if answer else "")
            if self.path == "/statusline":
                with lock:
                    handle_statusline(body)
                return self._send(200, "{}")
            if self.path == "/rename":
                key = body.get("agent_id") or body.get("session_id")
                name = trunc(body.get("name") or "", 60)
                if not isinstance(key, str) or not key:
                    return self._send(400, json.dumps({"ok": False}))
                with lock:
                    if name:
                        aliases[key] = name
                    else:
                        aliases.pop(key, None)
                save_state()
                return self._send(200, json.dumps({"ok": True}))
            if self.path in ("/stop", "/unstop"):
                with lock:
                    ok = set_stop(body, now() if self.path == "/stop" else None)
                return self._send(200 if ok else 404, json.dumps({"ok": ok}))
        except Exception as e:  # never let a bad event kill the daemon
            return self._send(500, json.dumps({"error": str(e)}))
        self._send(404, "{}")

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, "ok", "text/plain")
        if self.path == "/state":
            return self._send(200, json.dumps(snapshot()))
        self._send(404, "{}")


def loop(fn, every):
    while True:
        time.sleep(every)
        try:
            fn()
        except Exception:
            pass


if __name__ == "__main__":
    os.makedirs(BASE, exist_ok=True)
    load_state()
    threading.Thread(target=loop, args=(prune, 15), daemon=True).start()
    threading.Thread(target=scanner, daemon=True).start()
    threading.Thread(target=loop, args=(sample, SAMPLE_EVERY), daemon=True).start()
    def codex_limits_loop():
        while True:
            try:
                poll_codex_limits()
            except Exception:
                pass
            time.sleep(60)
    threading.Thread(target=codex_limits_loop, daemon=True).start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
