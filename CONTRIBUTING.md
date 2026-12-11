# Contributing

Thanks for helping out! Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Please include:

- your macOS version and Claude Code version (`claude --version`);
- what you expected and what you saw (a screenshot helps);
- the relevant lines from `~/.claude/agentwatch/daemon.err`;
- a redacted `curl -s localhost:7777/state` if the problem is wrong data.

Do **not** attach `events.log` as is. It contains your prompts and tool inputs.

## Making changes

1. Fork, then create a branch from `main`.
2. Make your change:
   - **Daemon** (`daemon/agentwatchd.py`): Python 3.9 standard library only, no third-party packages. It runs on the system `python3`.
   - **Hooks** (`hooks/*.sh`): POSIX `sh`. They must never fail or block an agent session: exit 0 always, and use short timeouts.
   - **App** (`app/`): plain HTML/CSS/JS, no bundler. Keep the CSP strict.
3. Test locally:
   ```sh
   python3 -m py_compile daemon/agentwatchd.py scripts/configure_claude.py
   ./scripts/install.sh            # or --no-app for daemon/hook changes
   ```
   Then run a Claude Code or Codex session with a subagent and check that the window shows it correctly.
4. Open a pull request that describes what changed and how you tested it. Add screenshots for UI changes.

## Design principles

- **Never get in an agent's way.** If the daemon is down, hooks must still succeed instantly.
- **Private by default.** Session events stay local and there is no telemetry. Codex quota gauges query the local Codex App Server, which uses the user's existing Codex sign-in.
- **Glanceable.** The window should answer "is anything stuck or waiting on me?" in under a second.
- **Health labels are heuristic.** Missing completion or session-end hooks can leave stale sessions looking stuck; explain the thresholds and avoid presenting a timeout as proof that the agent is hung.
