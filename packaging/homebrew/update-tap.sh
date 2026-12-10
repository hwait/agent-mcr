#!/usr/bin/env bash
# Writes Casks/agent-mcr.rb into a checkout of lambda-house/homebrew-tap for
# <version>, unless the tap already installs a newer one (MCR-251, review
# 17714 P3-3: a re-run of an older tag must not take the tap back), and the
# tag's CHANGELOG.md as Notes/agent-mcr.md: the app reads it from the tap's
# local checkout after `brew update`, to say what a newer version brings
# before it is installed (update.rs `read_notes`; no request of its own).
#
#   update-tap.sh <version> <sha256 of the universal dmg> <tap checkout>
#
# It changes the file only; the release workflow commits and pushes it.
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <version> <sha256> <tap checkout>" >&2
  exit 2
fi
version=$1 sha=$2 tap=$3
cask="$tap/Casks/agent-mcr.rb"

if [ -f "$cask" ]; then
  current=$(sed -n 's/^  version "\([0-9][0-9.]*\)"$/\1/p' "$cask")
  if [ -z "$current" ]; then
    echo "::error::$cask names no version this script can read; it was left as it is"
    exit 1
  fi
  if [ "$current" != "$version" ] && [ "$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -n 1)" = "$current" ]; then
    echo "::error::The tap installs $current, newer than $version; it was left as it is"
    exit 1
  fi
fi

mkdir -p "$tap/Casks"
"$(dirname "$0")/cask.sh" "$version" "$sha" > "$cask.new"
mv "$cask.new" "$cask"
echo "Casks/agent-mcr.rb says $version."

changelog="$(dirname "$0")/../../CHANGELOG.md"
if [ -f "$changelog" ]; then
  mkdir -p "$tap/Notes"
  cp "$changelog" "$tap/Notes/agent-mcr.md.new"
  mv "$tap/Notes/agent-mcr.md.new" "$tap/Notes/agent-mcr.md"
  echo "Notes/agent-mcr.md is the changelog of $version."
else
  echo "::warning::$changelog is missing: the tap's notes were left as they were"
fi
