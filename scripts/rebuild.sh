#!/bin/bash
# Rebuild Agent MCR from main and put the new build to work (macOS, MCR-252).
#
#   scripts/rebuild.sh              pull main, build, restart the harness service, relaunch the window
#   scripts/rebuild.sh --runner     the same, and restart the runner too: THIS ENDS EVERY HOSTED SESSION
#   scripts/rebuild.sh --no-pull    build the checkout as it is
#   scripts/rebuild.sh --no-window  leave the window as it is (build and service only)
#   scripts/rebuild.sh --dry-run    fetch, then say what would be done and do nothing else
#
# For a checkout whose build tree the app runs from: the LaunchAgents of the runner and the
# service point into its bundle. The checkout is the one this script lies in, or MCR_CLONE.
# A build replaces the bundle; the processes that run keep the old program until they are
# restarted here. Hosted sessions live in the runner, so they survive everything but --runner.
#
# The whole script is one function, called on its last line: the pull may replace this file
# while it runs, and the shell must have read all of it before.

set -euo pipefail

main() {
  local here clone bundle exe bundle_id domain service runner stamp runner_files
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  clone="${MCR_CLONE:-$(git -C "$here" rev-parse --show-toplevel)}"
  bundle="$clone/src-tauri/target/release/bundle/macos/Agent MCR.app"
  exe="$bundle/Contents/MacOS/agent-mcr"
  bundle_id="cc.lambdahouse.agent-mcr"
  domain="gui/$(id -u)"
  service="$domain/cc.lambdahouse.agent-mcr.harness"
  runner="$domain/cc.lambdahouse.agent-mcr.runner"
  stamp="$clone/src-tauri/target/.rebuild-commit"
  # What the runner is built from: a change here is live only after a runner restart
  runner_files="src-tauri/src/runner.rs src-tauri/src/program.rs src-tauri/src/ipc.rs src-tauri/src/peer.rs"

  local pull=1 window=1 with_runner=0 dry=0 arg
  for arg in "$@"; do
    case "$arg" in
      --runner) with_runner=1 ;;
      --no-pull) pull=0 ;;
      --no-window) window=0 ;;
      --dry-run) dry=1 ;;
      -h|--help) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; return 0 ;;
      *) echo "Unknown option: $arg (see --help)" >&2; return 2 ;;
    esac
  done

  say() { printf '\n== %s\n' "$*"; }
  run() { if [ "$dry" = 1 ]; then printf '   would run: %s\n' "$*"; else "$@"; fi; }
  pid_of() { launchctl print "$1" 2>/dev/null | awk '/^[[:space:]]*pid = /{print $3; exit}'; }
  # The program a background unit is registered with, from its LaunchAgent
  unit_exe() { /usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$HOME/Library/LaunchAgents/$1.plist" 2>/dev/null || true; }
  # The window's process: the bundle's program with no argument
  window_pid() { ps -axo pid=,command= | awk -v exe="$exe" '{ pid=$1; $1=""; sub(/^ /,""); if ($0 == exe) print pid }' | head -1; }
  sessions() { ps -axo ppid=,command= | awk -v p="$(pid_of "$runner")" 'p != "" && $1 == p' | wc -l | tr -d ' '; }
  shown() { ps -o pid=,lstart= -p "$1" 2>/dev/null | sed "s/\$/  $2/; s/^/   /"; }

  [ "$(uname)" = "Darwin" ] || { echo "This script is for macOS." >&2; return 1; }
  [ -e "$clone/.git" ] || { echo "No checkout at $clone (set MCR_CLONE)" >&2; return 1; }
  cd "$clone"

  # The units belong to the user account, not to a folder: never restart another copy's
  local registered u
  for u in cc.lambdahouse.agent-mcr.harness cc.lambdahouse.agent-mcr.runner; do
    registered="$(unit_exe "$u")"
    if [ -n "$registered" ] && [ "$registered" != "$exe" ]; then
      echo "The background unit $u runs another copy of Agent MCR:" >&2
      echo "   $registered" >&2
      echo "This checkout builds $exe" >&2
      echo "Run the script of that copy, or set MCR_CLONE to its checkout." >&2
      return 1
    fi
  done

  say "Checkout  $clone"
  local branch before built target known=1
  branch="$(git branch --show-current)"
  if [ "$branch" != "main" ]; then
    echo "The checkout is on '${branch:-a detached commit}', not main. Switch it first, or build it with --no-pull." >&2
    [ "$pull" = 0 ] || return 1
  fi
  if [ -n "$(git status --porcelain)" ]; then
    echo "The checkout has local changes:" >&2; git status --short | head -10 >&2
    [ "$pull" = 0 ] || { echo "Commit or drop them, or use --no-pull to build them as they are." >&2; return 1; }
  fi
  before="$(git rev-parse HEAD)"
  built="$(cat "$stamp" 2>/dev/null || true)"
  # No record of the last build (the first run of this script): compare with the checkout as it was
  [ -n "$built" ] && git cat-file -e "$built^{commit}" 2>/dev/null || { built="$before"; known=0; }
  if [ "$pull" = 1 ]; then
    # The fetch is real in a dry run too: it changes no file, and the preview is then of today's main
    git fetch --quiet origin
    target="$(git rev-parse refs/remotes/origin/main)"
    run git merge --ff-only --quiet refs/remotes/origin/main
  else
    target="$before"
  fi
  [ "$dry" = 1 ] || target="$(git rev-parse HEAD)"
  echo "   last build: ${built:0:7}$([ "$known" = 1 ] || echo ' (not recorded: the checkout as it was)')   to build: ${target:0:7}   ($(git rev-list --count "$built..$target" 2>/dev/null || echo '?') commits)"

  # Does the runner have to restart for this build to be whole?
  local runner_changed
  # shellcheck disable=SC2086
  runner_changed="$(git diff --name-only "$built" "$target" -- $runner_files 2>/dev/null || true)"
  if [ -n "$runner_changed" ] && [ "$with_runner" = 0 ]; then
    say "Note: the runner's code changed since the last build"
    echo "$runner_changed" | sed 's/^/   /'
    echo "   Without --runner the old runner keeps running: sessions survive, and these changes are not live."
  fi

  if [ "$with_runner" = 1 ]; then
    say "--runner ends every hosted session ($(sessions) running now)"
    if [ -n "${AGENT_MCR_HARNESS:-}${AGENT_MCR_SESSION:-}" ]; then
      echo "   This terminal is hosted by Agent MCR: the restart would end it half-way. Run it from Terminal or iTerm." >&2
      [ "$dry" = 1 ] || return 1
    fi
    if [ "$dry" = 0 ]; then
      local answer
      printf '   Type "end sessions" to go on: '; read -r answer
      [ "$answer" = "end sessions" ] || { echo "   Stopped. Nothing was changed."; return 1; }
    fi
  fi

  say "Build"
  if [ ! -d node_modules ] || [ "$known" = 0 ] || ! git diff --quiet "$built" "$target" -- package-lock.json 2>/dev/null; then
    run npm ci
  fi
  run npm run build:app
  if [ "$dry" = 0 ]; then
    [ -x "$exe" ] || { echo "The build left no program at $exe" >&2; return 1; }
    mkdir -p "$(dirname "$stamp")"; echo "$target" > "$stamp"
  fi

  if [ "$with_runner" = 1 ] && [ -n "$(unit_exe cc.lambdahouse.agent-mcr.runner)" ]; then
    say "Runner (ends the sessions)"
    run launchctl kickstart -k "$runner"
  fi

  say "Harness service"
  if [ -z "$(unit_exe cc.lambdahouse.agent-mcr.harness)" ]; then
    echo "   Not installed for this account yet: the app starts it, after it asked about background processes."
  else
    local old_service new_service=""
    old_service="$(pid_of "$service")"
    run launchctl kickstart -k "$service"
    if [ "$dry" = 0 ]; then
      for _ in $(seq 1 50); do
        new_service="$(pid_of "$service")"
        [ -n "$new_service" ] && [ "$new_service" != "$old_service" ] && break
        sleep 0.2
      done
      [ -n "$new_service" ] && [ "$new_service" != "$old_service" ] || echo "   The service did not come back with a new pid: look at it in the app." >&2
    fi
  fi

  if [ "$window" = 1 ]; then
    say "Window"
    local old_window
    old_window="$(window_pid)"
    if [ -n "$old_window" ]; then
      run osascript -e "tell application id \"$bundle_id\" to quit"
      if [ "$dry" = 0 ]; then
        # It may ask about unsaved edits: wait for the answer, never kill it
        for _ in $(seq 1 150); do kill -0 "$old_window" 2>/dev/null || break; sleep 0.2; done
        if kill -0 "$old_window" 2>/dev/null; then
          echo "   The window is still open (a question about unsaved edits?). Close it, then: open \"$bundle\"" >&2
          return 1
        fi
      fi
    fi
    run open "$bundle"
  fi

  say "Now running"
  [ "$dry" = 0 ] || { echo "   (dry run: nothing was built or restarted)"; return 0; }
  sleep 1
  echo "   build:    ${target:0:7}  $(git log -1 --format=%s "$target" | cut -c1-70)"
  local p
  p="$(pid_of "$runner")";  if [ -n "$p" ]; then shown "$p" "runner"; else echo "   runner: not running (it starts with the first session)"; fi
  p="$(pid_of "$service")"; if [ -n "$p" ]; then shown "$p" "harness service"; else echo "   harness service: not running"; fi
  p="$(window_pid)";        if [ -n "$p" ]; then shown "$p" "window"; else echo "   window: not open"; fi
  echo "   sessions: $(sessions)"
  [ "$with_runner" = 1 ] || [ -z "$runner_changed" ] || echo "   The runner still runs its old code (see the note above)."
}

main "$@"
