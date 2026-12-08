#!/bin/bash
# Builds the web app and wraps it into "Drone Workbench (Chrome).app" (default: on the Desktop): a spare
# launcher that opens the app in Chrome; the main app is the standalone one in /Applications.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$PATH"
DEST="${1:-$HOME/Desktop}/Drone Workbench (Chrome).app"
VERSION="$(node -p "require('./package.json').version")"

npm run build >/dev/null
rm -rf "$DEST"
mkdir -p "$DEST/Contents/MacOS" "$DEST/Contents/Resources"
cp -R dist "$DEST/Contents/Resources/web"
rm -rf "$DEST/Contents/Resources/web/dev-samples"
cp launcher/launch.sh "$DEST/Contents/MacOS/launch"
chmod +x "$DEST/Contents/MacOS/launch"
cp launcher/icon.icns "$DEST/Contents/Resources/icon.icns"
cat > "$DEST/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Drone Workbench (Chrome)</string>
  <key>CFBundleDisplayName</key><string>Drone Workbench (Chrome)</string>
  <key>CFBundleIdentifier</key><string>local.drone-workbench.launcher</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>10.13</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
PLIST
touch "$DEST"
echo "Built $DEST"
