# Changelog

## Agent MCR 0.2.0 (2026-11-30)

- The app asks before it installs and starts its two background processes (the runner and the harness service), in a native dialog that says what they do. Until then nothing is installed, and no agent or outside supervisor can start them.
- **Background processes** in Settings → Harnesses (**Manage…**) shows both processes, since when they run and their LaunchAgent files, with **Stop everything** (ends every session and both processes; nothing restarts them until you allow it) and **Remove background items** (also deletes the LaunchAgent files). Session history and settings stay.
- Quit from the menu or with Cmd-Q says how many sessions keep running, and offers **Quit and Stop Them**. Quitting from the Dock does not ask.
- `agent-mcr --stop-background [--uninstall]` does the same from a terminal, without the app.
- Homebrew: `brew install --cask lambda-house/tap/agent-mcr` (Apple silicon, macOS 26 or later), from 0.2.0 on. A tag on main builds the disk image without write access; after the owner approves it in the GitHub environment `release`, it is published as a GitHub pre-release with `SHA256SUMS` and a provenance attestation, and the cask is updated. `brew uninstall --zap` also removes the background items' files, settings and session history.
- The window and its title say Agent MCR.
- The Live list offers the team memory sign-in only when an earlier sign-in has lapsed or is under way, so a fresh install is not offered it. A fresh install's "+" menu offers Claude Code, Codex and Terminal without the agent profiles. Both are previews to be turned on later; an install that already has sessions or profiles, or answered the background question, keeps its profiles in the menu.

## Agent MCR 0.1.1 (2026-11-17)

- A session pointer (copied, or dragged into a terminal) is `mcr:<id> '<name>'`: the name is in single quotes and loses quotes, `$`, backticks, backslashes and control characters, so a name set by an agent cannot run a command when the pointer lands in a shell.
- A session name chosen by the Supervisor and the text of bulletin notes lose control characters.

## Agent MCR 0.1.0 (2026-11-17)

- Agent MCR has its own identity: app name, bundle id `cc.lambdahouse.agent-mcr`, binary `agent-mcr` and config folder `agent-mcr`.
- Opens on Sessions. It doesn't register as the handler for Markdown files and doesn't offer updates. Builds are published as GitHub pre-releases, not signed with a Developer ID and not notarized.
- macOS only.
