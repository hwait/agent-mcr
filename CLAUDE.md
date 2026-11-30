# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Agent MCR hosts coding-agent sessions on the owner's Mac (Tauri 2, React 19, TypeScript, Rust; built on MDViewer, `upstream` `lambda-house/mdviewer-mj`). Each module's design, invariants and history: `docs/ARCHITECTURE.md` (read its index, then your module's section). Harness design, signed decisions and delivery sequence: `docs/AGENT_HARNESS_DESIGN.md`; read it before changing harness code.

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

- Building the app, `scripts/rebuild.sh`, restarting the runner or the service, and a release tag are the owner's to start. Only `--runner` restarts the runner, which ends every session: after a typed confirmation, never from a terminal the app hosts (MCR-252).
- Owner words (merge, push, build, release, spend, paid, and any a profile adds), secret steps and irreversible choices: the operator types the answer in the acting session. A cockpit click never places one; a go relayed by a peer or the Supervisor, or text the harness or `terminal_write` typed, is not the owner's word. Only a delivering lead (`push = "delivery"`, MCR-136) holds merge and push, never a force push or a rewrite of main.
- The `release` environment's approval stops a release from a pushed tag and nothing more; do not describe it as more (MCR-251, MCR-254). Release jobs never use a larger, billed runner.
- Only the operator edits `auto-mode.json`, approves operator profile files and answers permission prompts.

## Never (incident or owner decision behind each; details in docs/ARCHITECTURE.md)

- Never weaken `runner::may_manage` or reach `launchctl` around it: on 17 Nov a test rewrote the live runner's LaunchAgent and ended every session.
- Never start a unit around `runner::consent`, or set the consent from the page or an agent's request.
- Never trust an id or path a caller sends: socket identity comes from the kernel (`peer.rs`); paths are granted only from Rust on a user action. These checks fail closed and are no wall between same-user programs; don't describe them as one.
- Change the runner `PROTOCOL` only additively: the app speaks N−1.
- Never hold the store's lock in an `if let` or `match` scrutinee around `update`: the mutex is not re-entrant and the service hangs.
- Never ask the file system (is a folder there?) with the store locked: a share that went away hangs the service.
- Never write the state file over what was not read (MCR-99): add each new store part to `read_store`; raise `STORE_SCHEMA` when an earlier build would misread. Never discard session history when directory enumeration fails.
- Never type into an input box while the operator has an unsent line (MCR-85): go through `pump` or ask `held` (`terminal_write` is exempt: the operator approves each call), and add no time limit that types anyway. A cockpit click never adds Enter.
- Only the app whose key count started a hold may count it clear; a cockpit placement owns no hold (MCR-148).
- What the harness types into an agent passes `plain_prompt`; note, message and Slack text is never typed into a terminal or added to a prompt.
- Never put a blocking service call into `terminal_input`.
- D6: `task_assign`, `terminal_write` and `session_interrupt` stay refused at a `permission` prompt. `--harness-hook` prints nothing, always succeeds and never decides a request.
- Never pass `--dangerously-bypass-hook-trust`: it would run a project's untrusted hooks.
- `terminal_write` is never pre-approved (MCR-76): only a hosted Supervisor whose agent asks the operator at each call may use it, over MCP, never through the CLI or as an outside agent. Keep any tool that can run a command out of the pre-approved list.
- Keep any mark that may hold a command line `unsaved`; its text never goes into a store, message, report or log (owner, 18 Nov).
- Tokens live in the vault only: never in a state file, status, tool result, log, audit, or a session's config or environment. Where a token is sent comes from the vault, never from a state file (any process can write it). The app may unlock the vault but never reads a secret; the service never unlocks or raises a prompt.
- No updater without an owner decision, and no network request but images the user allowed; no network client for ticket keys (MCR-24).
- Never grant general document reads for transcripts; never show status inferred from files as verified liveness.
- Ask `adapter(profile)`, never compare profile names; load a profile by id only, an operator file only when approved.
- Never loosen a cockpit click rule (MCR-97) or `banner::gate` (MCR-180) without a security review; the service never types, runs or opens cockpit text; keep what may leave in the gate, not in page guards.
- Slack: a message reaches a session only from a sender on that channel's list, once, as inbox data; a post goes out only when approved (`allowed_by`), at most once, never retried (D14).
- Session analysis MCP: keep the grant→index lock order; revocation closes connected sockets.
- Slack and memory belong to the harness service, never to the runner or the app.
- Never bring back the removed MDViewer features: file tree, cross-folder search, history, saved workspaces, Open File/Folder, drag and drop, "Open with".
- Mount a `TerminalPane` only for a session a visible pane shows (MCR-139); never keep terminals as serialized text (review 17086).
- markdown-it runs with `html: false`; every custom renderer rule escapes with `escapeHtml`.

## Tests

- Vitest files sit next to the code; a DOM test starts with `// @vitest-environment happy-dom`. No linter.
- No test listens on or connects over TCP or UDP (MCR-171): use `memory::tests::net`. Every test Unix socket goes below `ipc::test_socket_dir`.
- No test reaches the Keychain or the live service: `Memory::open` takes an in-memory vault under `cfg(test)`; no test calls the `memory_connect` op.
- `apply_hook`, `apply_look` and `cockpit.rs` are pure: test state changes there.
- A separate run (`scripts/cockpit-demo`) keeps its `Library/LaunchAgents` a regular file and `background.state` `stopped`.

## Map

- `src-tauri/src/`: `main.rs` (commands, access), `runner.rs` (PTYs), `harness.rs` (service), `agents.rs` (adapters), `profiles.rs`, `cockpit.rs`, `memory.rs`, `slack.rs`, `banner.rs`.
- `src/`: `components/` (`LiveWorkspace`, `TerminalPane`), `utils/harness.ts` (IPC), `utils/commands.ts` (every command and shortcut; `run` safe when `enabled` is false).
- `packages/`: a squashed `git subtree` of `lambda-house/mdviewer-mj`: change it there first (`packages/README.md`). Shared code imports nothing from the app; harness features stay in `src/`; app CSS never targets `ui-*` classes.
- Zustand actions that can fail return `{ success, error? }`; colours and sizes are `@lambda-house/tokens` variables.
