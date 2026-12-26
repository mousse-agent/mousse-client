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

def server(group):
    return dict(address="127.0.0.1:443", caDer="AA==", spkiSha256=base64.b64encode(bytes([1])*32).decode(),
                serverPublicKey=public_key(),
                enrollments=[dict(groupId=group*16, devicePublicKey=public_key(), keyAlias="test-" + group)])

# Two private servers. No network or signing needed to open the database.
with open(sys.argv[1], "x") as file:
    json.dump(dict(profileId="02"*16, **server("01"), servers=[server("03")]), file)
PY
log="$RUNNER_TEMP/groups.log"
xcrun simctl launch --console-pty "$udid" "$app" > "$log" 2>&1 &
launch=$!
trap 'xcrun simctl terminate "$udid" "$app" || true' EXIT

fail() {
  echo "$1" >&2
  echo "--- app log, last 200 lines ---" >&2
  tail -n 200 "$log" >&2
  exit 1
}

# The app reports once, right after it tries to open Groups. Stop early on a real fault; allow for a slow CI machine.
limit=300
start=$SECONDS
while true; do
  running=true
  kill -0 "$launch" 2>/dev/null || running=false
  case "$(cat "$log")" in
    *"MousseGroups channelsV1=true"*)
      echo "MousseGroups channelsV1=true after $((SECONDS - start)) s"
      exit 0 ;;
    *"MousseGroups channelsV1=false"*) fail "The app could not open Groups on the simulator" ;;
  esac
  $running || fail "The app closed before it reported on Groups"
  ((SECONDS - start < limit)) || fail "The app did not report on Groups within $limit s"
  sleep 1
done
