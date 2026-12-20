#!/usr/bin/env bash
# Run on a fresh CI simulator. Seed a local profile like the Rust open test.
set -euo pipefail
app=com.ryspa.mousse.client
udid=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
print(next(d["udid"] for runtime in sorted(devices, reverse=True) if ".iOS-" in runtime
           for d in devices[runtime] if d["name"].startswith("iPhone")))')
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" ios/App/build/Build/Products/Debug-iphonesimulator/App.app
root="$(xcrun simctl get_app_container "$udid" "$app" data)/Library/Application Support/mousse-groups"
mkdir -p "$root"
python3 - "$root/profile.json" <<'PY'
import base64, json, subprocess, sys

def public_key():
    key = subprocess.check_output(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout"])
    der = subprocess.check_output(["openssl", "ec", "-pubout", "-outform", "DER"], input=key)
    return base64.b64encode(der[-65:]).decode()

# No network or signing needed to open the database.
with open(sys.argv[1], "x") as file:
    json.dump(dict(profileId="02"*16, address="127.0.0.1:443", caDer="AA==",
                   spkiSha256=base64.b64encode(bytes([1])*32).decode(), serverPublicKey=public_key(),
                   enrollments=[dict(groupId="01"*16, devicePublicKey=public_key(), keyAlias="test")]), file)
PY
log="$RUNNER_TEMP/groups.log"
xcrun simctl launch --console-pty "$udid" "$app" > "$log" 2>&1 &
trap 'xcrun simctl terminate "$udid" "$app" || true' EXIT
for attempt in {1..60}; do
  if awk '/MousseGroups channelsV1=true/ { found=1 } END { exit !found }' "$log"; then
    echo "MousseGroups channelsV1=true"
    exit 0
  fi
  sleep 1
done
echo "Groups unavailable on the simulator" >&2
exit 1
