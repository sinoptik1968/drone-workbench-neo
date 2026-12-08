#!/bin/bash
# Drone Workbench launcher: serves the bundled web app on localhost and opens it as a Chrome app window.
PORT=47821
URL="http://127.0.0.1:$PORT/"
WEB="$(cd "$(dirname "$0")/../Resources/web" && pwd)"
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:$PATH"

if ! curl -s --max-time 1 "$URL" | grep -q "Drone Workbench"; then
  # Something else on the port? Stop only our own previous server.
  pkill -f "http.server $PORT --bind 127.0.0.1 --directory" 2>/dev/null
  nohup python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$WEB" >/tmp/drone-workbench-server.log 2>&1 &
  for _ in $(seq 1 40); do
    curl -s --max-time 1 "$URL" | grep -q "Drone Workbench" && break
    sleep 0.15
  done
fi

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EDGE="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
# A script app may be started under Rosetta on Apple Silicon and the browser would inherit it;
# the Intel browser under Rosetta crashed while talking to the drone, so force the native one.
NATIVE=()
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = "1" ] && NATIVE=(arch -arm64)
if [ -x "$CHROME" ]; then
  "${NATIVE[@]}" "$CHROME" --app="$URL" >/dev/null 2>&1 &
elif [ -x "$EDGE" ]; then
  "${NATIVE[@]}" "$EDGE" --app="$URL" >/dev/null 2>&1 &
else
  osascript -e 'display alert "Drone Workbench" message "Нужен Google Chrome або Microsoft Edge (USB-підключення до дрона працює лише в них). / Нужен Google Chrome или Microsoft Edge."'
  open "$URL"
fi
