<p align="center">
  <img src="app/src-tauri/icons/128x128@2x.png" width="128" height="128" alt="AgentWatch icon: an eye with a heartbeat line across the iris">
</p>

<h1 align="center">AgentWatch</h1>

A small always-on-top macOS window that shows every running **Claude Code** session and subagent: what each one is doing right now, how long it has been at it, whether it looks stuck, and how many tokens it is using. You can also stop an agent from the window.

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
- **Stop button** per session or subagent, with a two-step confirm and Undo.
- **Plan usage:** 5-hour and weekly limit gauges with reset countdowns, session cost and context-window fill.
- **Token spend per agent:** a stacked bar and legend showing which agent used what share, plus a burn-rate sparkline and $/min.
- **Rename** sessions and agents (double-click, or F2).
- **Menu-bar icon** with live counts (◐ needs you · ⚠ stuck · ● running). Its menu lists every agent and your plan limits, and lets you show or hide the window.
- Shows on every Space/desktop and over full-screen apps; pin on top, compact mode, solid/glass background.
- **Naruto mode** 🍥: a fan theme. Subagents become shadow clones, permission prompts become orders from the Hokage, and context becomes chakra. Bring your own sound clips (see below).

## How it works

```
Claude Code ──hooks──▶ hook.sh / gate.sh ──HTTP──▶ agentwatchd (127.0.0.1:7777) ◀──poll── AgentWatch.app
            ──status line──▶ statusline.sh ──┘          │
                                                         └─ reads local transcripts for token counts
```

- **Hooks** (`SessionStart`, `PreToolUse`, `PostToolUse`, `SubagentStart/Stop`, `Notification`, …) send events to a small **daemon** (Python standard library only, run by launchd). The daemon keeps the live state.
- **Stop** works through a synchronous `PreToolUse` hook (`gate.sh`). When you press Stop, the agent's *next tool call* is blocked: a subagent is denied and ends, and a session stops its turn. An agent that is in the middle of a long model response stops at its next tool call.
- **Token use** is read from Claude Code's local transcript files (`~/.claude/projects/...`). Cost is apportioned by a cost-weighted token share.
- **Plan limits and cost** come from the Claude Code status-line input.
- The **app** is a Tauri v2 window (plain HTML/CSS/JS, no framework) that polls the daemon once a second.

## Privacy

Everything stays on your machine. The daemon listens on `127.0.0.1` only and makes no network requests. It writes to `~/.claude/agentwatch/`:

- `events.log`: raw hook payloads. These **include your prompts and tool inputs**. The file is capped at 5 MB and rotated.
- `state.pickle`: the current state and your custom names (mode 0600).
- `last_statusline.json`: the latest status-line input.

## Requirements

- macOS 12 or later
- Claude Code with hooks support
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
3. **merges** the hooks into `~/.claude/settings.json`, after writing a timestamped backup next to it;
4. builds the app and installs it to `/Applications/AgentWatch.app`.

Options:

| Flag | Effect |
|---|---|
| `--no-app` | Daemon and hooks only (no Rust/Node needed). Read the state at `http://127.0.0.1:7777/state` or with the SwiftBar plugin in `extras/`. |
| `--statusline` | Replace your existing Claude Code status line (see below). |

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
| Pin on top · compact · glass | Header buttons |
| Hide / show the window | ✕ in the header hides it. Bring it back from the menu-bar icon or the Dock. ⌘Q quits. |
| Move | Drag the header. The position is remembered. |

Health thresholds (in `daemon/agentwatchd.py`):

| | slow | stuck |
|---|---|---|
| Bash / web / MCP tool running | 5 min | 20 min |
| Other tool running | 2 min | 10 min |
| No tool running, no events | 3 min (quiet) | 10 min |

## Naruto mode

Click the swirl button in the header to switch it on. Everything maps to the Naruto world:

| AgentWatch | Naruto mode |
|---|---|
| Subagent | Shadow clone. When it finishes it **dispels** (💨) and returns its knowledge. |
| Needs you (permission prompt) | Awaiting orders, Hokage! |
| Stuck? · quiet · looping? · failing | Genjutsu? · meditating · tsukuyomi? · taking damage |
| Stop | Kai! (release) |
| Context window · plan limits | Chakra · chakra reserves ("restores in…") |
| Cost | Ryō spent, plus a **mission rank** per session: D < $0.50 ≤ C < $2 ≤ B < $5 ≤ A < $20 ≤ S |
| Menu bar | 📜 orders waiting · 🌀 in genjutsu · 🍥 on duty |

**Animations.** All the artwork is original SVG drawn for AgentWatch:

- **Always on:** leaves drift down the window, a slow swirl watermark turns, and chakra flows through the bars.
  - **Running agents:** a flickering flame edge.
  - **Shadow clones:** an after-image and a 影分身 tag.
  - **Stuck agents:** red genjutsu ripples.
  - **Waiting agents:** a nudge and a "We need you, Hokage!" bubble.
  - **All idle:** a steaming ramen bowl.
- **Big moments:**
  - **Clone appears:** smoke puff and 「影分身の術!」.
  - **Clone finishes:** **POOF!** with scattering leaves.
  - **Orders needed:** a scroll unrolls 「火影様!」.
  - **Stop:** a flash with a 解 seal.
  - **Session done:** a 任務完了 stamp.
  - **Mode switched on:** a giant spinning swirl.
- Everything stays still if macOS *Reduce motion* is on.

**Voices.** The installer generates Japanese voice lines with macOS's built-in text-to-speech: 「だってばよ!」, 「影分身の術!」, 「火影様!出番だってばよ!」, 「任務完了だってばよ!」, 「解!」. They're synthesized, not the show's actors.

**Sounds.** Everything lives in `~/.claude/agentwatch/themes/naruto/sounds/`. To use real clips, drop files named after the event there (your files are never overwritten):

| File | Plays when |
|---|---|
| `hello.mp3` | Naruto mode switches on |
| `spawn.mp3` | a shadow clone appears (e.g. "Kage Bunshin no Jutsu!") |
| `wait.mp3` | an agent is awaiting your orders (e.g. a "Dattebayo!" clip) |
| `stuck.mp3` | an agent looks stuck |
| `dispel.mp3` | a shadow clone finishes |
| `complete.mp3` | a session finishes its turn |
| `stop.mp3` | you press Kai! |

`.m4a`, `.wav`, `.aiff` and `.caf` work too. Voice clips and artwork from the show are copyrighted, so they stay on your machine and never belong in this repo.

**Character cameos.** Put your own character images in `~/.claude/agentwatch/themes/naruto/images/`, named after a slot: `.png`, `.gif` (animated works), `.webp` or `.jpg`, up to 3 MB. A character then slides in with a caption when its event happens:

| Slot | When |
|---|---|
| `hello` | Naruto mode switches on |
| `spawn` | a shadow clone appears |
| `wait` | an agent awaits your orders |
| `stuck` | genjutsu (stuck or looping) |
| `dispel` | a clone finishes |
| `complete` | a session finishes |
| `stop` | Kai! |
| `mascot` | always in the corner |
| `idle` | replaces the ramen bowl |

**Arena (battle strip).** Choose **Show Arena** in the menu-bar menu. A transparent, click-through strip appears along the bottom edge of your screen, on every desktop:

- **Agents working:** two fighters dash in and clash with sparks.
- **Waiting on you:** they freeze with a "!".
- **Agent stuck:** the arena glows red.
- **Clone finished:** a smoke puff.
- **All idle:** they rest.

The stand-ins are simple original ninjas. Add your own transparent GIFs or PNGs as `arena-left.*`, facing right, and `arena-right.*`, facing left.

**Arena playlist.** Put fight GIFs (transparent backgrounds look best) in `themes/naruto/images/arena/`. While agents work they crossfade every 16 s in shuffled order, and `arena-idle.*` shows when nothing runs.

**Duels.** A sub-folder with `left.*` and `right.*` becomes a duel: the two fighters face each other, lunge in and clash with sparks. An optional `duel.json` such as `{"zoomLeft": 1.4, "zoomRight": 0.85}` matches their pixel scales.

AgentWatch ships no character art. Images stay on your machine.

**Wording.** Any label can be overridden with `~/.claude/agentwatch/themes/naruto/theme.json`. The keys are the ones in `app/src/themes.js`:

```json
{ "chip": { "run": "clones out" }, "notify": { "wait": "{who}: Believe it! Orders needed" } }
```

## Uninstall

```sh
./scripts/uninstall.sh           # keeps ~/.claude/agentwatch (logs, names)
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
