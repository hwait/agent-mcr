#!/usr/bin/env bash
# Checks the app the release build made and puts what is published in <out>
# (MCR-251): Agent-MCR_<version>_aarch64.dmg and SHA256SUMS.
#
#   check-bundle.sh <tauri bundle folder> <version> <out folder>
#
# The app must be ad-hoc signed, arm64 only and declare macOS 26 as its
# minimum (bundle.macOS.minimumSystemVersion, the cask's depends_on); the
# bundle folder must hold exactly one disk image.
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <bundle folder> <version> <out folder>" >&2
  exit 2
fi
bundle=$1 version=$2 out=$3
app="$bundle/macos/Agent MCR.app"
fail() {
  echo "::error::$1"
  exit 1
}

codesign --verify --deep --strict "$app"
# The whole answer first: `codesign -dv … | grep -q` stops reading at the
# match, codesign dies of SIGPIPE on its next line, and pipefail fails the
# step (review 17714 P3-1: 14 failures in 300 runs)
signature=$(codesign -dv "$app" 2>&1)
grep -qx 'Signature=adhoc' <<<"$signature" || fail "The app is not ad-hoc signed"

archs=$(lipo -archs "$app/Contents/MacOS/agent-mcr")
[ "$archs" = arm64 ] || fail "The binary is built for '$archs', not arm64 only"

minimum=$(plutil -extract LSMinimumSystemVersion raw -o - "$app/Contents/Info.plist")
[ "$minimum" = 26.0 ] || fail "The app declares macOS $minimum as its minimum, not 26.0"

shopt -s nullglob
dmgs=("$bundle"/dmg/*.dmg)
[ ${#dmgs[@]} -eq 1 ] || fail "Expected one disk image, found ${#dmgs[@]}"

mkdir -p "$out"
cp "${dmgs[0]}" "$out/Agent-MCR_${version}_aarch64.dmg"
(cd "$out" && shasum -a 256 -- "Agent-MCR_${version}_aarch64.dmg" > SHA256SUMS && cat SHA256SUMS)
