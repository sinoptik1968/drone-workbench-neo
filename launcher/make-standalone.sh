#!/bin/bash
# Builds the standalone Electron app (universal: Apple Silicon + Intel), ad-hoc signs it and
# copies it plus a zip for other Macs to $1 (default: ../08-mac-app).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$PATH"
OUT="${1:-$(cd .. && pwd)/08-mac-app}"
VERSION="$(node -p "require('./package.json').version")"
CSC_IDENTITY_AUTO_DISCOVERY=false npm run app:mac >/dev/null
# Sign outside synced folders: Finder/iCloud attributes there break code signatures.
WORK="$(mktemp -d)"
ditto --noextattr --norsrc "release/mac-universal/Drone Workbench.app" "$WORK/Drone Workbench.app"
xattr -cr "$WORK/Drone Workbench.app"
codesign --force --deep -s - "$WORK/Drone Workbench.app"
codesign --verify --deep --strict "$WORK/Drone Workbench.app"
mkdir -p "$OUT"
rm -rf "$OUT/Drone Workbench.app"
ditto "$WORK/Drone Workbench.app" "$OUT/Drone Workbench.app"
# The main copy lives in /Applications (outside iCloud); NO_INSTALL=1 skips it.
if [ -z "${NO_INSTALL:-}" ]; then
  rm -rf "/Applications/Drone Workbench.app"
  ditto "$WORK/Drone Workbench.app" "/Applications/Drone Workbench.app"
fi
(cd "$WORK" && ditto -c -k --keepParent "Drone Workbench.app" "$OUT/Drone-Workbench-$VERSION-mac.zip")
rm -rf "$WORK"
echo "Built $OUT/Drone Workbench.app and Drone-Workbench-$VERSION-mac.zip"
