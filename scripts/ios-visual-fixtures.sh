#!/usr/bin/env bash
# GitHub-hosted CI only. No personal host, account, secrets, UI input, or TestFlight.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'CI-only: do not run on a personal Mac'; exit 1; }
out=/tmp/fleetlink-visual
mkdir -p "$out/screenshots"
cd ios
xcodegen generate
xcodebuild -project FleetLink.xcodeproj -scheme FleetLink -destination 'generic/platform=iOS Simulator' -derivedDataPath "$out/build" -configuration Debug CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY=- 'OTHER_SWIFT_FLAGS=$(inherited) -DFLEETLINK_VISUAL_FIXTURE' build > "$out/build.log" 2>&1 || { tail -100 "$out/build.log"; exit 1; }
# Pair the newest available iOS runtime with a device type it actually
# supports: prefer iPhone 16, else any iPhone the newest runtime supports.
# Selecting a runtime and a device type independently breaks simctl create
# when the newest runtime drops an older device family.
pair=$(xcrun simctl list -j | python3 -c '
import json,sys
d=json.load(sys.stdin)
rts=[r for r in d["runtimes"] if r.get("isAvailable") and r.get("name","").startswith("iOS")]
def ver(r):
    try: return tuple(int(p) for p in r.get("version","0").split("."))
    except ValueError: return (0,)
rts.sort(key=ver, reverse=True)
for prefer_exact in (True, False):
    for r in rts:
        for t in r.get("supportedDeviceTypes", []):
            n = t.get("name","")
            if (prefer_exact and n == "iPhone 16") or (not prefer_exact and n.startswith("iPhone")):
                print(r["identifier"])
                print(t["identifier"])
                sys.exit(0)
')
runtime=$(printf '%s\n' "$pair" | sed -n '1p')
device=$(printf '%s\n' "$pair" | sed -n '2p')
[[ -n "$runtime" && -n "$device" ]] || { echo "No available iOS runtime pairs with an iPhone device type. Available inventory:"; xcrun simctl list; exit 1; }
udid=$(xcrun simctl create FleetLink-Visual "$device" "$runtime")
trap 'xcrun simctl shutdown "$udid" || true; xcrun simctl delete "$udid" || true' EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$out/build/Build/Products/Debug-iphonesimulator/FleetLink.app"
for fixture in redirect files uploading error create-redirect create-note create-files create-success; do
  SIMCTL_CHILD_FLEETLINK_FIXTURE="$fixture" xcrun simctl launch "$udid" online.fleetlink.ios
  # Assert the fixture app is actually running before the screenshot, polling
  # within the old fixed 5 second settle (now a timeout) instead of trusting
  # the sleep alone.  A crashed fixture otherwise screenshots SpringBoard.
  running=""
  for attempt in 1 2 3 4 5; do
    if xcrun simctl spawn "$udid" launchctl list | grep -q "online.fleetlink.ios"; then
      running=1
      break
    fi
    sleep 1
  done
  [[ -n "$running" ]] || { echo "Fixture $fixture: app is not running after launch."; exit 1; }
  xcrun simctl io "$udid" screenshot "$out/screenshots/$fixture.png"
  [[ -s "$out/screenshots/$fixture.png" ]] || { echo "Fixture $fixture: screenshot is missing or empty."; exit 1; }
  xcrun simctl terminate "$udid" online.fleetlink.ios
done
