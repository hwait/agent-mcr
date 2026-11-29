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
cd "$(dirname "$0")/.."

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
// Rewrites only the version fields, keeping each file's layout
const set = (file, edit) => fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
const once = (text, pattern, replacement, file) => {
  if (!pattern.test(text)) throw new Error(`no version found in ${file}`);
  return text.replace(pattern, replacement);
};
set('src-tauri/tauri.conf.json', t => once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'tauri.conf.json'));
set('package.json', t => once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'package.json'));
set('package-lock.json', t => once(
  once(t, /^(  "version": )"[^"]*"/m, `$1"${version}"`, 'package-lock.json'),
  /^(    "": \{\n      "name": "agent-mcr",\n      "version": )"[^"]*"/m, `$1"${version}"`, 'package-lock.json (root package)'));
set('src-tauri/Cargo.toml', t => once(t, /^(\[package\]\nname = "agent-mcr"\nversion = )"[^"]*"/m, `$1"${version}"`, 'Cargo.toml'));
set('src-tauri/Cargo.lock', t => once(t, /^(name = "agent-mcr"\nversion = )"[^"]*"/m, `$1"${version}"`, 'Cargo.lock'));
EOF

"$0" --check "$version"
cat <<EOF
Next, for the owner: add a CHANGELOG entry for $version, commit, then
  git tag v$version && git push origin v$version
The tag starts .github/workflows/release.yml.
EOF
