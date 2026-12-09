#!/bin/zsh
# Install (or reinstall) the weekly research run as a macOS launchd agent.
# Runs every Wednesday at 10:00 AM (after Monday Night Football and nflverse
# stat publication). Costs 0 Odds API credits and automatically backs up the
# database before grading and updating logs/weekly/. Only fires while the Mac
# is awake (or on next wake if missed).
#
#   zsh scripts/install-weekly-research.sh            install / update
#   zsh scripts/install-weekly-research.sh uninstall  remove
set -e
LABEL="com.propedge.weeklyresearch"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO="${0:A:h:h}"

case "$REPO" in
  "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
    echo "Refusing to install: $REPO is in a folder macOS blocks background jobs from reading."
    echo "Move the repo (e.g. to ~/Code) and run this again."
    exit 1 ;;
esac

if [[ "$1" == "uninstall" ]]; then
  launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed $LABEL."
  exit 0
fi

NODE="$(command -v node)"
NODE_BIN="$(dirname "$NODE")"

mkdir -p "$HOME/Library/LaunchAgents" "$REPO/logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>--conditions=react-server</string>
    <string>--env-file=.env</string>
    <string>--import</string>
    <string>tsx</string>
    <string>src/jobs/research/weekly.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_BIN:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key><integer>3</integer>
    <key>Hour</key><integer>10</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$REPO/logs/weekly-launchd.log</string>
  <key>StandardErrorPath</key><string>$REPO/logs/weekly-launchd.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$PLIST"
echo "Installed $LABEL — runs every Wednesday at 10:00 AM (0 Odds API credits)."
echo "Log: $REPO/logs/weekly-launchd.log"
