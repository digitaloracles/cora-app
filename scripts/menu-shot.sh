#!/bin/zsh
# Opens build/Cora.app in Italian with no space (the first-launch window), then records the menu bar it shows:
# the names of its menus and screenshots of the whole screen and of the open Edit menu, in <out dir>.
set -u
OUT="${1:?out dir}"
mkdir -p "$OUT"
APP="${0:A:h:h}/build/Cora.app"
"$APP/Contents/MacOS/Cora" -AppleLanguages '(it)' -AppleLocale it_IT &
PID=$!
sleep 10
PROC="first process whose unix id is $PID"
osascript -e "tell application \"System Events\" to set frontmost of ($PROC) to true" || true
sleep 2
screencapture -x "$OUT/menu-bar.png"
osascript -e "tell application \"System Events\" to tell ($PROC) to get name of every menu bar item of menu bar 1" | tee "$OUT/menu-bar.txt" || true
osascript -e "tell application \"System Events\" to tell ($PROC) to click menu bar item 3 of menu bar 1" || true
sleep 1
screencapture -x "$OUT/menu-edit.png"
osascript -e "tell application \"System Events\" to key code 53" || true
kill $PID 2>/dev/null
wait $PID 2>/dev/null
exit 0
