# Changelog

## Agent MCR 0.2.0 (2026-11-30)

### Install and background

- Homebrew: `brew install --cask lambda-house/tap/agent-mcr` (Apple silicon, macOS 26 or later), from 0.2.0 on. A tag on main builds the disk image without write access; after the owner approves it in the GitHub environment `release`, it is published as a GitHub pre-release with `SHA256SUMS` and a provenance attestation, and the cask is updated. `brew uninstall --zap` also removes the background items' files, the settings and Agent MCR's session index and state; the agents' own transcripts stay.
- The app asks before it installs and starts its two background processes (the runner and the harness service), in a native dialog that says what they do. Until then nothing is installed, and no agent or outside supervisor can start them.
- **Background processes** in Settings → Harnesses (**Manage…**) shows both processes, since when they run and their LaunchAgent files, with **Stop everything** (ends every session and both processes; nothing restarts them until you allow it) and **Remove background items** (also deletes the LaunchAgent files); session history and settings stay. `agent-mcr --stop-background [--uninstall]` does the same from a terminal. Quit from the menu or with Cmd-Q says how many sessions keep running and offers **Quit and Stop Them**; quitting from the Dock does not ask.

### Sessions and Live

- One top bar, which is the title bar on macOS, switches between the views Live, Past and Integrations. Live is a layout of panes: split, swap and close them, or pick one pane, two columns or a 2×2 grid; each pane shows a session or a panel, and the panes come back at the next launch. A terminal no pane shows stops parsing its output and catches up when it is shown again.
- The command panel (Shift-Cmd-P) finds sessions by folder, with a preview, and the views. Back and Forward (Cmd-[ and Cmd-]) step through the sessions you looked at.
- The Live list: hide a folder; removed and temporary folders go to Hidden folders by themselves (Settings → Harnesses); ended sessions leave the list, and Settings → Harnesses forgets them; an executor working in a folder below its lead's is listed under its lead.
- In a terminal, `mcr:<id>` is an underlined link to that session, and an http(s) address opens in your browser, after a question when it may not go where it looks. **Copy as task** (right click or Shift-Cmd-C on a selection) puts the passage and your instruction on the clipboard.
- A folder's "+" menu also starts a plain Terminal, and Settings → Harnesses → **Supervisor** chooses the harness of the next Supervisor (Claude Code by default).
- Nothing is typed into a session (a task, a peer's notice) while you have an unsent line in its input box, and its row says what waits for it.
- Settings → Harnesses offers Antigravity, OpenCode and Pi as optional terminals without state tracking, and **Use Codex hooks**, which reports a Codex session's state from Codex's own hooks; all are off by default. A Codex session at an approval prompt shows as waiting, and tells you when another Codex conversation is opened in its terminal.
- An optional `auto-mode.json` in the config folder (`{"roots": ["~/work"]}`) starts Claude sessions below those folders in auto mode; on macOS, Codex sessions there may also use Unix sockets, build caches and, with the macOS firewall on, local ports, once a launch check passes.

### Past and documents

- Search is now **Past** (the journal): it draws a found session like a Live row and opens its details beside the list (Cmd-click for another one). Its User memories are in Settings → Memories, and Agent access in Settings → Session access.
- **Changes** beside a session's terminal: **Git** reads its work tree (branch, commits ahead, uncommitted files, diffs; lines shaped like credentials are hidden) and changes nothing; **Documents** shows the CLAUDE.md, AGENTS.md, rules, memory, plans and skills of its folder and the agents' own, read only, once you allow it.
- The main window has no Documents surface any more: the list of every folder's agent documents, document tabs, the table of contents, find and editing (Edit Document, Save, Export) are gone. Read a session's documents in Changes → Documents, read only.

### Supervision

- A **Cockpit** panel over the Supervisor's terminal lists what waits for you (prompts, unsent lines, reports, questions a session asks with choices) and the tracks sessions publish. A click places an answer in a session's input box unsent, copies a command or opens a checked link; it never sends or runs anything.
- Sessions can start executors, also in a Git worktree that the harness makes and removes when it is clean, give them tasks, register waits and post status reports, which the Reports panel shows. **New executor** in a row's menu is a preview. The Board view is gone: Reports and the Bulletin board are panels that open in a Live pane.
- A folder's "+" menu starts sessions from agent profiles (role, model, permission mode, tool limits), on a fresh install too; `{"supervision": false}` in `previews.json` in the config folder hides them. `lead@claude-opus` pushes to origin (main included) and merges pull requests without asking, as its tooltip says; `lead@codex` asks first.

### Memory and Slack (previews)

- **Memory for agents** (Settings, Preview, off until you sign in): signs in to the team's memory service at `mcp.memory.teob.cc`, an address fixed in this version. Every Claude and Codex session gets the MCP server `mcr-memory`, which says memory is not connected until you sign in. The Live list offers the sign-in only when an earlier one has lapsed or is under way.
- **Integrations** (Preview) connects a Slack app: messages from senders you allow reach a session's inbox as data, and a post goes out only once it is approved, by you or by a channel's policy.

## Agent MCR 0.1.1 (2026-11-17)

- A session pointer (copied, or dragged into a terminal) is `mcr:<id> '<name>'`: the name is in single quotes and loses quotes, `$`, backticks, backslashes and control characters, so a name set by an agent cannot run a command when the pointer lands in a shell.
- A session name chosen by the Supervisor and the text of bulletin notes lose control characters.

## Agent MCR 0.1.0 (2026-11-17)

- Agent MCR has its own identity: app name, bundle id `cc.lambdahouse.agent-mcr`, binary `agent-mcr` and config folder `agent-mcr`.
- Opens on Sessions. It doesn't register as the handler for Markdown files and doesn't offer updates. Builds are published as GitHub pre-releases, not signed with a Developer ID and not notarized.
- macOS only.
