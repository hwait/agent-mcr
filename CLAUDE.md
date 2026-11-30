# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Agent MCR hosts coding-agent sessions (Claude Code, Codex) on the owner's Mac: a Tauri 2 app (React 19, TypeScript, Rust) built on MDViewer (`upstream` is `lambda-house/mdviewer-mj`). How each module works, its invariants and their Jira and review history: `docs/ARCHITECTURE.md` (read its index, then the section for the code you touch). Harness design and signed decisions (D1…): `docs/AGENT_HARNESS_DESIGN.md`; read the part you change first.

**Keep this file short: a test fails above 8,192 bytes.** No design detail, edge case or review history here; it goes into the module's section of `docs/ARCHITECTURE.md`, in the same PR as the code.

## Build and gate

```bash
npm install              # Install dependencies
npm run dev              # Start Vite dev server (port 1420)
npm run tauri dev        # Run full Tauri desktop app in dev mode
npm run build            # TypeScript check (app, then packages/) + Vite build
npm test                 # Frontend unit tests (Vitest)
npm run build:app        # Build Agent MCR.app (release, ad-hoc signed)
npm run build:win        # Build a per-user Windows NSIS installer
scripts/rebuild.sh       # macOS: pull main, build the app, restart the harness service, relaunch the window
scripts/release-version.sh 0.2.0  # set the version in all five files before a release tag
```

- Full gate: `npm run build`, `npm test`, and in `src-tauri` `cargo clippy --all-targets -- -D warnings` and `cargo test`. A frontend-only or Rust-only change runs its own checks; a merge runs all. CI runs Linux and Windows; cross-compiling runs no Windows tests.
- Windows compile gate (in `src-tauri`): `PATH="/opt/homebrew/opt/llvm/bin:$PATH" cargo xwin clippy --target x86_64-pc-windows-msvc --all-targets -- -D warnings`.

## Owner-only steps

- Building the app, `scripts/rebuild.sh`, restarting the runner or the service, and a release tag are the owner's to start. Only `--runner` restarts the runner, which ends every session; never from a terminal the app hosts (MCR-252).
- The `release` environment's approval stops a release from a pushed tag and nothing more; do not describe it as more (MCR-251, MCR-254). Release jobs never use a larger, billed runner.
- Only the operator edits `auto-mode.json`, approves operator profile files and answers permission prompts.

## Never (incident or owner decision behind each; details in docs/ARCHITECTURE.md)

- Never weaken `runner::may_manage` or reach `launchctl` around it: on 17 Nov a test rewrote the live runner's LaunchAgent and ended every session.
- Never start a unit around `runner::consent`, or set the consent from the page or an agent's request.
- Never trust an id or path a caller sends: socket identity comes from the kernel (`peer.rs`); paths are granted only from Rust on a user action. These checks are no wall between same-user programs; don't describe them as one.
- Change the runner `PROTOCOL` only additively: the app speaks N−1.
- Never hold the store's lock in an `if let` or `match` scrutinee around `update`: the mutex is not re-entrant and the service hangs.
- Never write the state file over what was not read (MCR-99): add each new store part to `read_store`; raise `STORE_SCHEMA` when an earlier build would misread.
- Never type into an input box while the operator has an unsent line (MCR-85): go through `pump` or ask `held`, and add no time limit that types anyway. A cockpit click never adds Enter.
- What the harness types into an agent passes `plain_prompt`; note, message and Slack text is never typed into a terminal.
- Never put a blocking service call into `terminal_input`.
- D6: `task_assign`, `terminal_write` and `session_interrupt` stay refused at a `permission` prompt. `--harness-hook` prints nothing, always succeeds and never decides a request.
- Never pass `--dangerously-bypass-hook-trust`. Keep `terminal_write` and any tool that can run a command out of the Supervisor's pre-approved tools (MCR-76).
- Text that may hold a command line (an `unsaved` mark) never goes into a store, message, report or log (owner, 18 Nov).
- Tokens live in the vault only: never in a state file, status, tool result, log, or a session's config or environment. The app may unlock the vault but never reads a secret; the service never unlocks.
- No updater, and no network request but images the user allowed; no network client for ticket keys (MCR-24).
- Never grant general document reads for transcripts; never show status inferred from files as verified liveness.
- Ask `adapter(profile)`, never compare profile names; load a profile by id only, an operator file only when approved.
- Never loosen a cockpit click rule (MCR-97) or `banner::gate` (MCR-180) without a security review; keep what may leave in the gate, not in page guards.
- Slack and memory belong to the harness service, never to the runner or the app.
- Never bring back the removed MDViewer features: file tree, cross-folder search, history, saved workspaces, Open File/Folder, drag and drop, "Open with".
- Mount a `TerminalPane` only for a session a visible pane shows (MCR-139); never keep terminals as serialized text (review 17086).
- markdown-it runs with `html: false`; every custom renderer rule escapes with `escapeHtml`.

## Tests

- Vitest files sit next to the code; a DOM test starts with `// @vitest-environment happy-dom`. No linter.
- No test listens on or connects over TCP or UDP (MCR-171): use `memory::tests::net`. Every test Unix socket goes below `ipc::test_socket_dir`.
- No test reaches the Keychain or the live service: `Memory::open` takes an in-memory vault under `cfg(test)`; no test calls the `memory_connect` op.
- `apply_hook`, `apply_look` and `cockpit.rs` are pure: test state changes there.
- A separate run (`scripts/cockpit-demo`) keeps its home's `Library/LaunchAgents` a regular file and `background.state` `stopped`.

## Map

- `src-tauri/src/`: `main.rs` (commands, access allowlist), `runner.rs` (PTYs, outlives the app), `harness.rs` (service: state, tasks, MCP), `agents.rs` (adapters), `profiles.rs`, `cockpit.rs`, `memory.rs`, `slack.rs`, `banner.rs`, `git.rs`, `sessions.rs` (Journal index).
- `src/`: `App.tsx`, `components/` (`SessionWorkspace`, `LiveWorkspace`, `TerminalPane`), `utils/harness.ts` (IPC), `utils/commands.ts` (every command and shortcut; `run` safe when `enabled` is false).
- `packages/`: a squashed `git subtree` of `lambda-house/mdviewer-mj`: change it there first (`packages/README.md`). Shared code imports nothing from the app; harness features stay in `src/`; app CSS never targets `ui-*` classes.
- Zustand stores persist to localStorage; actions that can fail return `{ success, error? }`. Colours and sizes are `@lambda-house/tokens` variables.
