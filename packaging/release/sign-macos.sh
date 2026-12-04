#!/usr/bin/env bash
# Signs the app the release build made with the Developer ID certificate and
# the hardened runtime, has Apple notarize it, and makes the disk image that
# is published (MCR-9): <out>/Agent-MCR_<version>_aarch64.dmg and SHA256SUMS.
#
#   sign-macos.sh <Agent MCR.app> <version> <out folder>
#
#   SIGN_IDENTITY   the identity "Developer ID Application: <name> (<team>)"
#   SIGN_KEYCHAIN   the keychain that holds it (optional: the search list)
# and what notarytool signs in with, either
#   NOTARY_PROFILE  a profile `xcrun notarytool store-credentials` stored
# or an App Store Connect API key:
#   NOTARY_KEY      the path of its .p8 file
#   NOTARY_KEY_ID   its key ID
#   NOTARY_ISSUER   the issuer ID
#
# The release workflow's publish job runs it; with the certificate in the
# login keychain and a stored profile it runs on the owner's Mac the same way.
# The app it is given is not changed: it works on a copy.
#
# No entitlements: the app is one binary, and the ad-hoc builds 0.2.0 to 0.2.2
# already ran under the hardened runtime without any (`flags=0x10002(adhoc,runtime)`).
#
# The app is notarized and stapled first, then put in the disk image, which is
# signed, notarized and stapled too: so both open on a Mac that is offline.
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <Agent MCR.app> <version> <out folder>" >&2
  exit 2
fi
app=$1 version=$2 out=$3
fail() {
  echo "::error::$1"
  exit 1
}

[ -n "${SIGN_IDENTITY:-}" ] || fail "SIGN_IDENTITY is not set"
[[ $SIGN_IDENTITY == "Developer ID Application: "* ]] || fail "SIGN_IDENTITY is not a Developer ID Application identity"
if [ -n "${NOTARY_PROFILE:-}" ]; then
  notary=(--keychain-profile "$NOTARY_PROFILE")
elif [ -n "${NOTARY_KEY:-}" ] && [ -n "${NOTARY_KEY_ID:-}" ] && [ -n "${NOTARY_ISSUER:-}" ]; then
  [ -f "$NOTARY_KEY" ] || fail "NOTARY_KEY names no file"
  notary=(--key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER")
else
  fail "Set NOTARY_PROFILE, or NOTARY_KEY, NOTARY_KEY_ID and NOTARY_ISSUER"
fi
# Expanded as ${keychain[@]+…}: macOS's bash 3.2 calls an empty array unset
keychain=()
if [ -n "${SIGN_KEYCHAIN:-}" ]; then
  keychain=(--keychain "$SIGN_KEYCHAIN")
fi

[ -d "$app" ] || fail "$app is not an app"
said=$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")
[ "$said" = "$version" ] || fail "The app says version $said, not $version"
# One codesign call signs the bundle and its one binary. Other code in the
# bundle (a helper, a framework) would need its own signature first.
[ "$(find "$app/Contents/MacOS" -mindepth 1 | wc -l | tr -d ' ')" = 1 ] || fail "Contents/MacOS holds more than the one binary this script signs"
for nested in Frameworks PlugIns Helpers XPCServices Library; do
  [ ! -e "$app/Contents/$nested" ] || fail "Contents/$nested holds code this script does not sign"
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/stage"
staged="$work/stage/Agent MCR.app"
ditto "$app" "$staged"
xattr -cr "$staged"

# Waits for Apple's answer. notarytool exits 0 for a refusal too, so the
# status decides; a refusal's log says which file and why.
notarize() {
  local file=$1 answer id status
  answer=$(xcrun notarytool submit "$file" "${notary[@]}" --wait --timeout 30m --output-format json) || true
  id=$(plutil -extract id raw -o - - <<<"$answer" 2>/dev/null) || id=
  status=$(plutil -extract status raw -o - - <<<"$answer" 2>/dev/null) || status=
  echo "notarytool: $(basename "$file"): ${status:-no answer} ${id:+($id)}"
  if [ "$status" != Accepted ]; then
    if [ -n "$id" ]; then
      xcrun notarytool log "$id" "${notary[@]}" >&2 || true
    fi
    fail "Apple did not notarize $(basename "$file"): ${status:-no answer}"
  fi
}

# Gatekeeper's own answer, as a Mac that downloaded the file gives it
gatekeeper() {
  local answer
  answer=$(spctl --assess -vv "$@" 2>&1) || true
  echo "$answer"
  grep -qx 'source=Notarized Developer ID' <<<"$answer" || fail "Gatekeeper does not accept ${*: -1} as notarized"
}

codesign --force --options runtime --timestamp --sign "$SIGN_IDENTITY" ${keychain[@]+"${keychain[@]}"} "$staged"
codesign --verify --deep --strict "$staged"
# The whole answer first, as in check-bundle.sh (review 17714 P3-1)
signature=$(codesign -dvv "$staged" 2>&1)
grep -q '^Authority=Developer ID Application: ' <<<"$signature" || fail "The app is not signed with a Developer ID Application certificate"
grep -q '^CodeDirectory .*flags=0x[0-9a-f]*(.*runtime' <<<"$signature" || fail "The app is not signed with the hardened runtime"
grep -q '^Timestamp=' <<<"$signature" || fail "The app's signature has no secure timestamp"
grep '^Authority=Developer ID Application: \|^TeamIdentifier=' <<<"$signature"

ditto -c -k --keepParent "$staged" "$work/app.zip"
notarize "$work/app.zip"
xcrun stapler staple "$staged"
xcrun stapler validate "$staged"
gatekeeper --type execute "$staged"

mkdir -p "$out"
dmg="$out/Agent-MCR_${version}_aarch64.dmg"
ln -s /Applications "$work/stage/Applications"
hdiutil create -quiet -volname "Agent MCR" -srcfolder "$work/stage" -fs HFS+ -format UDZO -ov "$dmg"
codesign --force --timestamp --sign "$SIGN_IDENTITY" ${keychain[@]+"${keychain[@]}"} "$dmg"
notarize "$dmg"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
gatekeeper --type open --context context:primary-signature "$dmg"

(cd "$out" && shasum -a 256 -- "Agent-MCR_${version}_aarch64.dmg" > SHA256SUMS && cat SHA256SUMS)
