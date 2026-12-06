#!/bin/bash
# Updates on the simulator against a real space: pair with the panel authorized, then
#   1. the panel opens with its session;
#   2. the space deploys a new panel build while the app is in the background: back in front, the panel loads it;
#   3. a plain relaunch of the same app keeps the panel files cached (the control for 4);
#   4. a newer app is installed over it: no new pairing, no sign-in, and the panel files are fetched again;
#   5. the space raises the oldest app it accepts: the app asks to be updated.
# Usage: ios/e2e/updates.sh <cora checkout> <out dir>. Writes screenshots, the request log and checks.txt to the out dir.
set -uo pipefail
CORA=$(cd "$1" && pwd); OUT=$(mkdir -p "$2" && cd "$2" && pwd)
APP_ID=space.usecora.ios
LOG="$OUT/space/requests.log"
FAILED=0
note() { echo "$*" | tee -a "$OUT/checks.txt"; }
mark() { echo "MARK step $1" >> "$LOG"; note "== step $1: $2"; }
since() { awk -v m="MARK step $1" 'found { print } index($0, m) { found = 1 }' "$LOG"; }
expect() { if since "$1" | grep -qE "$2"; then note "ok   $3"; else note "FAIL $3"; FAILED=1; fi; }
refuse() { if since "$1" | grep -qE "$2"; then note "FAIL $3"; FAILED=1; else note "ok   $3"; fi; }
shot() { xcrun simctl io "$DEVICE" screenshot "$OUT/$1.png" >/dev/null 2>&1; }

build() {
  xcodebuild build -project ios/CoraiOS.xcodeproj -scheme Cora -configuration Debug -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "build/updates-$1" MARKETING_VERSION="$1" CURRENT_PROJECT_VERSION="$2" \
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= > "$OUT/build-$1.log" 2>&1 \
    || { tail -60 "$OUT/build-$1.log" >&2; exit 1; }
  echo "build/updates-$1/Build/Products/Debug-iphonesimulator/Cora.app"
}
OLD=$(build 0.3.7 1) && NEW=$(build 0.3.8 2) || exit 1

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
devices = json.load(sys.stdin)["devices"]
runtimes = sorted((k for k in devices if "iOS" in k), key=lambda k: [int(x) for x in re.findall(r"\d+", k)], reverse=True)
print(next(d["udid"] for k in runtimes for d in devices[k] if re.match(r"iPhone \d+ Pro$", d["name"])))')
xcrun simctl boot "$DEVICE" 2>/dev/null || true
xcrun simctl bootstatus "$DEVICE" -b >/dev/null
xcrun simctl status_bar "$DEVICE" override --time 9:41 --batteryLevel 100 --cellularBars 4 || true
xcrun simctl uninstall "$DEVICE" "$APP_ID" 2>/dev/null || true

CORA_MIN_APP_VERSION=0.3.7 CORA_RAISED_MIN_APP=0.3.9 node ios/e2e/space.mjs "$CORA" "$OUT/space" > "$OUT/space.out" 2>&1 &
SPACE=$!
trap 'kill -TERM $SPACE 2>/dev/null; git -C "$CORA" checkout -- web/app.js 2>/dev/null' EXIT
for _ in $(seq 1 90); do [ -s "$OUT/space/ready.txt" ] && break; sleep 1; done
[ -s "$OUT/space/ready.txt" ] || { cat "$OUT/space.out"; exit 1; }
build_of() { grep -o "MARK $1.*build [0-9a-f]*" "$LOG" | tail -1 | grep -o '[0-9a-f]*$'; }
FIRST=$(build_of "space ready")
LANG_ARGS=(-AppleLanguages "(it)" -AppleLocale it_IT)
# Nobody answers the notification permission alert here, and while it is up the scene stays inactive (Debug builds only).
export SIMCTL_CHILD_CORA_TEST_NO_NOTIFICATIONS=1

mark 1 "pair, the panel opens with its session"
xcrun simctl install "$DEVICE" "$OLD"
# A first launch on a freshly booted simulator can take minutes: warm the app up before making the two-minute pairing code.
xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" >/dev/null; sleep 5
xcrun simctl terminate "$DEVICE" "$APP_ID"; sleep 1
kill -HUP $SPACE
for _ in $(seq 1 30); do [ -s "$OUT/space/verifier.txt" ] && break; sleep 1; done
[ -s "$OUT/space/verifier.txt" ] || { note "FAIL the space made no pairing link"; cat "$OUT/space.out"; exit 1; }
SIMCTL_CHILD_CORA_TEST_CONNECT="$(cat "$OUT/space/link.txt")" SIMCTL_CHILD_CORA_TEST_PANEL_VERIFIER="$(cat "$OUT/space/verifier.txt")" \
  xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" | tee -a "$OUT/checks.txt"
sleep 20; shot 1-paired-panel
expect 1 "POST /app/v1/session 201" "the app paired"
expect 1 "GET /api/state 200" "the panel reads the space signed in"
expect 1 "GET /assets/v/$FIRST/app.js 200" "the panel loaded build $FIRST"
expect 1 "GET /app/v1/snapshot 200 app 0.3.7" "the app tells its version (0.3.7)"

mark 2 "a deploy while the app is in the background"
xcrun simctl launch "$DEVICE" com.apple.Preferences >/dev/null; sleep 3
kill -USR1 $SPACE
SECOND=""
for _ in $(seq 1 30); do SECOND=$(build_of "new panel build"); [ -n "$SECOND" ] && break; sleep 1; done
note "new panel build $SECOND"
xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" | tee -a "$OUT/checks.txt"
sleep 15; shot 2-new-panel-build
expect 2 "GET /assets/v/$SECOND/app.js 200" "back in front, the panel loaded build $SECOND"
refuse 2 "POST /app/v1/session" "no new pairing"

mark 3 "control: the same app relaunched keeps the panel files cached"
xcrun simctl terminate "$DEVICE" "$APP_ID"; sleep 1
xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" | tee -a "$OUT/checks.txt"
sleep 15; shot 3-relaunch
expect 3 "GET /api/state 200" "the panel reads the space signed in"
if since 3 | grep -q "GET /assets/v/$SECOND/app.js 200"; then note "note the same build fetched app.js again on a plain relaunch"; else note "ok   app.js came from the cache"; fi

mark 4 "the newer app installed over the old one"
xcrun simctl install "$DEVICE" "$NEW"
xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" | tee -a "$OUT/checks.txt"
sleep 20; shot 4-updated-app
refuse 4 "POST /app/v1/session" "no new pairing"
refuse 4 "POST /api/app/pairings" "no new authorization"
expect 4 "GET /api/state 200" "the panel reads the space signed in, without signing in again"
expect 4 "GET /assets/v/$SECOND/app.js 200" "the panel files were fetched again after the update"
expect 4 "GET /app/v1/snapshot 200 app 0.3.8" "the app tells its new version (0.3.8)"

mark 5 "the space raises the oldest app it accepts to 0.3.9"
kill -USR2 $SPACE; sleep 1
xcrun simctl terminate "$DEVICE" "$APP_ID"; sleep 1
xcrun simctl launch "$DEVICE" "$APP_ID" "${LANG_ARGS[@]}" | tee -a "$OUT/checks.txt"
sleep 15; shot 5-update-app-banner
expect 5 "GET /app/v1/snapshot 200 app 0.3.8" "the app read the space again"

xcrun simctl spawn "$DEVICE" log show --last 15m --style compact --predicate 'process == "Cora" AND eventMessage CONTAINS "panel caches"' > "$OUT/app-log.txt" 2>&1 || true
grep "panel caches" "$OUT/app-log.txt" | tee -a "$OUT/checks.txt" || note "no cache log line"
exit $FAILED
