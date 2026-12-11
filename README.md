<p align="center">
  <img src="app/src-tauri/icons/128x128@2x.png" width="128" height="128" alt="AgentWatch icon: an eye with a heartbeat line across the iris">
</p>

<h1 align="center">AgentWatch</h1>

A small always-on-top macOS window that shows running **Claude Code** and **Codex** sessions and subagents: what each one is doing right now, how long it has been at it, and whether it looks stuck. Claude token use, plan limits, and cost are also shown. You can request a stop from the window.

```
┌───────────────────────────────────────────────┐
│ ● 2 running  ◐ 1 needs you        ◑ ⌖ ⌄ ✕   │
│ 5 hr ▓▓▓▓▓▓░░░░ 61%  resets 1h 12m           │
│ Week ▓▓░░░░░░░░ 18%  resets Thu 09:00        │
├───────────────────────────────────────────────┤
│▌ my-project            Opus · ctx ▓▓▓░ 38%   │
│▌  running  Edit  src/api.py         0:42  ■  │
│▌   └ Explore  Search "auth middleware" 0:08  │
│▌ other-repo                        waiting ◐ │
│  spend ▓▓▓▓▓▓▓▓▓▒▒▒░  $1.84  · $0.06/min      │
└───────────────────────────────────────────────┘
```

## Features

- **Live tree** of sessions → subagents (nested), each with its current action ("Editing api.py", "Running pytest"), elapsed time and an activity strip.
- **Health detection.** Each agent is marked *slow*, *stuck*, *looping* (the same action 4× in a row), *failing* (repeated tool errors) or *waiting on you* (a permission prompt). A desktop notification fires once when an agent starts waiting or turns unhealthy.
- **Health labels are signals, not proof.** “Stuck?” means a tool or session has exceeded a quiet-time threshold without a completion event. This can be a genuinely long-running action, or a stale session if Codex/Claude exited before sending its tool completion or `SessionEnd` event. Stale non-idle sessions are removed after 12 hours without events; idle sessions are removed after 3 hours.
- **Stop button** per session or subagent, with a two-step confirm and Undo.
- **Plan usage:** 5-hour and weekly limit gauges with reset countdowns, session cost and context-window fill.
- **Limit forecast:** a faint segment on each gauge shows where your current pace lands by the reset. If you're on course to hit 100% first, the gauge says when (e.g. "out ~14:20"). The 5-hour pace is how fast the limit's % rose over the last hour. The weekly pace is the average since the week began, so one busy afternoon doesn't predict running out.
- **Token spend per agent:** a stacked bar and legend showing which agent used what share, plus a burn-rate sparkline and $/min.
- **Rename** sessions and agents (double-click, or F2).
- **Menu-bar icon** with live counts (◐ needs you · ⚠ stuck · ● running). Its menu lists every agent and your plan limits, and lets you show or hide the window.
- Always on top and on every desktop Space; compact mode, solid/glass background. (It does not appear over other apps' full-screen Spaces.)

## How it works

```
Claude Code ──hooks/status line──┐                       │
                                 ├─HTTP──▶ agentwatchd (127.0.0.1:7777) ◀──poll── AgentWatch.app
Codex ─────────────hooks─────────┘                       │
                                                         └─ reads Claude transcripts for token counts
```

- **Hooks** (`SessionStart`, `PreToolUse`, `PostToolUse`, `SubagentStart/Stop`, …) send events from Claude Code and Codex to a small **daemon** (Python standard library only, run by launchd). The daemon keeps the live state.
- **Stop** works through a synchronous `PreToolUse` hook (`gate.sh`). When you press Stop, the agent's *next tool call* is blocked: a subagent is denied and ends, and a session stops its turn. An agent that is in the middle of a long model response stops at its next tool call.
- **Claude token use** is read from Claude Code's local transcript files (`~/.claude/projects/...`). Codex token use comes from its `PostModelRequest` hook. Both are shown by session and subagent; Claude cost is apportioned by token share.
- **Plan limits:** Claude values come from its status-line input. Codex values come from the supported local Codex App Server `account/rateLimits/read` method. Codex subscription limits are shown as usage percentages and reset times; the CLI does not expose a dollar cost for subscription usage.
- **Context:** Claude shows its context-window fill from status-line data. Codex shows the latest model request's input-token count; a stable context-window size is not exposed by its lifecycle hook, so no percentage is inferred.
- Codex does not currently expose a reliable tool-failure signal to lifecycle hooks, so failed tool calls cannot be classified with the same accuracy as Claude's `PostToolUseFailure` events.
- A Codex session can remain marked *running* after its CLI exits if the final tool-completion or `SessionEnd` hook was not delivered. The health thresholds below then flag the last open tool as *stuck?*; check whether that Codex process is still active before treating the label as a live hang.
- The **app** is a Tauri v2 window (plain HTML/CSS/JS, no framework) that polls the daemon once a second.

## Privacy

Prompts, tools, transcripts, and session state stay on your machine. The daemon listens on `127.0.0.1`; it does not send session data over the network. To show Codex quota bars, it asks the local `codex app-server` for rate limits, and that process uses your existing Codex sign-in. AgentWatch stores its local data in `~/.claude/agentwatch/`:

- `events.log`: raw hook payloads. These **include your prompts and tool inputs**. The file is capped at 5 MB and rotated.
- `state.pickle`: the current state and your custom names (mode 0600).
- `last_statusline.json`: the latest status-line input.

## Requirements

- macOS 12 or later
- Claude Code and/or Codex with hooks support
- `python3` and `curl` (both ship with macOS)
- For the app only: [Rust](https://rustup.rs) and Node.js 18 or later

## Install

```sh
git clone https://github.com/mack-mohan/agentwatch.git
cd agentwatch
./scripts/install.sh
```

The installer:

1. copies the daemon and hook scripts to `~/.claude/agentwatch/`;
2. registers a launchd agent (`com.agentwatch.daemon`) so the daemon starts at login;
3. **merges** Claude hooks into `~/.claude/settings.json`, after writing a timestamped backup next to it;
4. optionally merges Codex hooks into `$CODEX_HOME/hooks.json` (or `~/.codex/hooks.json`) with `--codex`. The daemon reads Codex quota state through the local `codex app-server` CLI;
5. builds the app and installs it to `/Applications/AgentWatch.app`.

Options:

| Flag | Effect |
|---|---|
| `--no-app` | Daemon and hooks only (no Rust/Node needed). Read the state at `http://127.0.0.1:7777/state` or with the SwiftBar plugin in `extras/`. |
| `--statusline` | Replace your existing Claude Code status line (see below). |
| `--codex` | Also configure Codex lifecycle hooks. Review and trust them in Codex using `/hooks`. |

Sessions that are already open pick up the hooks after they restart. To launch the app at login, add it in System Settings → General → Login Items.

### Status line

Plan limits, cost and context fill only reach AgentWatch through Claude Code's status-line command. If you have no status line, the installer sets one up. If you already have your own, it is left alone. To keep yours and still feed AgentWatch, add this line at the top of your status-line script:

```sh
input=$(cat); printf '%s' "$input" | curl -s -m 0.3 -X POST --data-binary @- http://127.0.0.1:7777/statusline >/dev/null 2>&1
```

Then read from `"$input"` instead of stdin.

## Usage

| Action | How |
|---|---|
| Stop an agent | **Stop** on the card → **Stop?** to confirm. **Undo** cancels it until it takes effect. |
| Rename | Double-click a title, or focus a card and press F2. Enter saves; an empty name resets it. |
| Open transcript / terminal | Buttons on an expanded card |
| Compact · glass | Header buttons |
| Hide / show the window | ✕ in the header hides it. Bring it back from the menu-bar icon or the Dock. ⌘Q quits. |
| Move | Drag the header. The position is remembered. |

Health thresholds (in `daemon/agentwatchd.py`):

| | slow | stuck |
|---|---|---|
| Bash / web / MCP tool running | 5 min | 20 min |
| Other tool running | 2 min | 10 min |
| No tool running, no events | 3 min (quiet) | 10 min |

These thresholds are time-based heuristics. A long command can cross them while still working, and a terminated session can also cross them when its final hook was missed.

## Uninstall

```sh
./scripts/uninstall.sh           # removes Claude and Codex hooks; keeps ~/.claude/agentwatch (logs, names)
./scripts/uninstall.sh --purge   # deletes it too
```

This removes only the AgentWatch entries from `settings.json`. Your other hooks are kept.

## Development

```sh
cd app && npm install && npm run dev                     # app with hot reload
python3 daemon/agentwatchd.py                            # daemon in the foreground (stop the launchd one first)
curl -s localhost:7777/state | python3 -m json.tool      # inspect state
```

After you change the daemon or hooks, run `./scripts/install.sh --no-app` to redeploy them.

```
daemon/agentwatchd.py     the daemon: HTTP API, state, health, token scanner
hooks/                    hook.sh (async events), gate.sh (sync stop gate), statusline.sh
app/                      Tauri app: src/ (HTML/CSS/JS), src-tauri/ (Rust shell)
scripts/                  install / uninstall / settings.json merger
extras/swiftbar/          optional menu-bar plugin
```

### Daemon API

| Method | Path | Body |
|---|---|---|
| GET | `/state` | Full tree as JSON |
| GET | `/health` | `ok` |
| POST | `/event` | Hook input JSON |
| POST | `/gate` | `PreToolUse` input. Answers with a stop decision or an empty body. |
| POST | `/statusline` | Status-line input JSON |
| POST | `/stop`, `/unstop` | `{"session_id": "…", "agent_id": "…"?}` |
| POST | `/rename` | `{"session_id": "…", "agent_id": "…"?, "name": "…"}` |

## Limitations

- macOS only: the window code and launchd. The daemon itself is portable.
- Stop takes effect at the agent's next tool call, not instantly.
- The app is ad-hoc signed. The first time you open a build from someone else, macOS may ask you to allow it in System Settings → Privacy & Security.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
