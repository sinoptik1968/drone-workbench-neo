#!/bin/bash
# The app icon with the version drawn on it (needs Pillow: the project's .venv). Without Pillow the plain icon is used.
cd "$(dirname "$0")/.." || exit 1
PY="../.venv/bin/python"; [ -x "$PY" ] || PY=python3
mkdir -p build-icons
if ! "$PY" -I launcher/make-icon.py; then
  echo "no Pillow: using the icon without the version"
  cp launcher/icon.icns build-icons/icon.icns; cp launcher/icon-1024.png build-icons/icon.png
fi
