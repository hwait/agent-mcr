#!/usr/bin/env bash
# Sets the app's version everywhere it is written, for a release (MCR-251):
# src-tauri/tauri.conf.json (the bundle's version), src-tauri/Cargo.toml and
# Cargo.lock (the binary's, which the runner and the service report),
# package.json and package-lock.json.
#
#   scripts/release-version.sh <MAJOR.MINOR.PATCH>
#   scripts/release-version.sh --check <MAJOR.MINOR.PATCH>   # all five say it? (the release workflow)
#
# It changes files only. Committing, the CHANGELOG entry and the tag
# (`git tag v<version>`, then pushing it) are the owner's: the tag starts the
# release workflow, which builds, publishes a pre-release and updates the cask.
set -euo pipefail

check=false
if [ "${1:-}" = "--check" ]; then
  check=true
  shift
fi
if [ $# -ne 1 ] || ! [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 [--check] <MAJOR.MINOR.PATCH>" >&2
  exit 2
fi
version=$1
# Itself by its full path, before the cd: run as ../scripts/release-version.sh
# from another folder, "$0" would name nothing afterwards (review 17714 P3-5)
self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$self")/.."

# The version each file says now, read the way the build reads it
found() {
  node -e 'console.log("tauri.conf.json", require("./src-tauri/tauri.conf.json").version)'
  node -e 'console.log("package.json", require("./package.json").version)'
  node -e 'const l = require("./package-lock.json"); console.log("package-lock.json", l.version, l.packages[""].version)'
  awk '/^\[package\]/ { p = 1; next } /^\[/ { p = 0 } p && /^version = / { gsub(/"/, "", $3); print "Cargo.toml " $3; exit }' src-tauri/Cargo.toml
  awk 'prev == "name = \"agent-mcr\"" && /^version = / { gsub(/"/, "", $3); print "Cargo.lock " $3 } { prev = $0 }' src-tauri/Cargo.lock
}

if $check; then
  wrong=$(found | awk -v v="$version" '{ for (i = 2; i <= NF; i++) if ($i != v) { print; next } }')
  if [ -n "$wrong" ]; then
    echo "release-version.sh: these do not say $version:" >&2
    echo "$wrong" >&2
    exit 1
  fi
  echo "All five files say $version."
  exit 0
fi

node - "$version" <<'EOF'
const fs = require('fs');
const version = process.argv[2];
// Every file's new text first, and only then any write: a version this script
// cannot find in one file leaves all five as they were (review 17714 P3-5)
const once = (text, pattern, replacement, file) => {
  if (!pattern.test(text)) throw new Error(`no version found in ${file}; nothing was changed`);
  return text.replace(pattern, replacement);
};
const edits = {
  'src-tauri/tauri.conf.json': t => once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'tauri.conf.json'),
  'package.json': t => once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'package.json'),
  'package-lock.json': t => once(
    once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'package-lock.json'),
    /^(    "": \{\n      "name": "agent-mcr",\n      "version": )"[^"]*"/m, `$1"${version}"`, 'package-lock.json (root package)'),
  'src-tauri/Cargo.toml': t => once(t, /^(\[package\]\nname = "agent-mcr"\nversion = )"[^"]*"/m, `$1"${version}"`, 'Cargo.toml'),
  'src-tauri/Cargo.lock': t => once(t, /^(name = "agent-mcr"\nversion = )"[^"]*"/m, `$1"${version}"`, 'Cargo.lock'),
};
const texts = Object.entries(edits).map(([file, edit]) => [file, edit(fs.readFileSync(file, 'utf8'))]);
for (const [file, text] of texts) fs.writeFileSync(file, text);
EOF
"$self" --check "$version"
cat <<EOF
Next, for the owner: add a CHANGELOG entry for $version and commit it to main
through a pull request. The owner then tags main with v$version and pushes the
tag. The tag starts .github/workflows/release.yml, which builds and then waits
for the owner's approval in the GitHub environment "release" before it
publishes anything (README, "Releases").
EOF
