#!/bin/bash
# Installs the scan helper as a macOS LaunchAgent: starts at login, restarts if it stops.
# Run from the scan-helper folder:  ./install-mac.sh      Remove with:  ./install-mac.sh --remove
set -e
cd "$(dirname "$0")"
LABEL="au.com.gdaytiger.scanhelper"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/Library/Logs"

if [ "$1" = "--remove" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Scan helper removed."
  exit 0
fi

NODE="$(command -v node || true)"
[ -z "$NODE" ] && { echo "Node not found — install from nodejs.org first."; exit 1; }
[ -f .env ] || { echo "No .env yet — copy .env.example to .env and fill it in."; exit 1; }

npm install --omit=dev --silent

mkdir -p "$HOME/Library/LaunchAgents" "$LOGDIR"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$(pwd)/helper.mjs</string></array>
  <key>WorkingDirectory</key><string>$(pwd)</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOGDIR/gdaytiger-scan-helper.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/gdaytiger-scan-helper.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 3
echo "Scan helper installed and running. Recent log:"
tail -n 5 "$LOGDIR/gdaytiger-scan-helper.log" 2>/dev/null || true
echo
echo "Watch it live:  tail -f ~/Library/Logs/gdaytiger-scan-helper.log"
