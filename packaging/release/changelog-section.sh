#!/usr/bin/env bash
# Prints the CHANGELOG.md section of one version, without its heading, for
# the GitHub release's notes. Fails when the file has no section for it, so
# a release cannot go out without its entry.
#
#   changelog-section.sh <version> [CHANGELOG.md]
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "usage: $0 <version> [CHANGELOG.md]" >&2
  exit 2
fi
version=$1
file=${2:-"$(dirname "$0")/../../CHANGELOG.md"}

section=$(awk -v v="$version" '
  BEGIN { gsub(/\./, "[.]", v) }
  /^## / {
    if (found) exit
    if ($0 ~ "^## Agent MCR " v "( |$)") { found = 1; next }
  }
  found { print }
' "$file")

# Leading and trailing blank lines go
section=$(printf '%s\n' "$section" | sed -e '/./,$!d' | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}')
if [ -z "$section" ]; then
  echo "::error::$file has no section for Agent MCR $version" >&2
  exit 1
fi
printf '%s\n' "$section"
