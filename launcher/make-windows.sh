#!/bin/bash
# Builds the Windows installer (64-bit, unsigned) on this Mac and copies it to $1 (default: ../09-windows-app).
# Windows shows «Windows protected your PC» for unsigned apps: «More info» → «Run anyway».
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$PATH"
OUT="${1:-$(cd .. && pwd)/09-windows-app}"
VERSION="$(node -p "require('./package.json').version")"
CSC_IDENTITY_AUTO_DISCOVERY=false npm run app:win >/dev/null
mkdir -p "$OUT"
rm -f "$OUT"/Drone-Workbench-*-windows-setup.exe
cp "release/Drone-Workbench-$VERSION-windows-setup.exe" "$OUT/"
echo "Built $OUT/Drone-Workbench-$VERSION-windows-setup.exe"
