#!/usr/bin/env bash
# Copied from mousse-client ci/groups-report 621f4a60 (scripts/groups-report/emulator.sh), unchanged but for this line.
# Starts the report's emulator and waits until it has booted: `emulator.sh <avd> <log> [pin] [logcat file]`.
# With a PIN, a screen lock that is already set (a restart after the emulator was lost) is unlocked with it.
# How the emulator ends is written to the log, so a lost emulator says why. From boot on, the device's log is
# streamed into the logcat file on the runner, so it outlives the emulator.
set -u
avd=$1 log=$2 pin=${3:-} logcat=${4:-}
adb="$ANDROID_HOME/platform-tools/adb"
pkill -f qemu-system-x86_64 2>/dev/null || true
timeout 20 "$adb" kill-server > /dev/null 2>&1 || true
(
  "$ANDROID_HOME/emulator/emulator" -avd "$avd" -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu swiftshader_indirect -memory 4096 -cores 3
  echo "EMULATOR EXITED with status $? at $(date -u +%H:%M:%S)"
) >> "$log" 2>&1 &
timeout 300 "$adb" wait-for-device || { echo "no emulator came up"; tail -n 40 "$log"; exit 1; }
booted=''
for _ in $(seq 1 150); do
  booted=$(timeout 10 "$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$booted" = 1 ] && break
  sleep 2
done
[ "$booted" = 1 ] || { echo "the emulator did not boot"; tail -n 40 "$log"; exit 1; }
timeout 20 "$adb" shell svc power stayon true
timeout 20 "$adb" shell settings put system screen_off_timeout 2147483647
timeout 20 "$adb" shell input keyevent 82
# The launcher takes no part in the check (the app is started by its package), yet on these runners it froze at boot
# and its "isn't responding" dialog covered the app's screen in three runs in a row (52667449317 twice, 52682609148).
# Disabled, it cannot; the app's own "isn't responding" still fails the check as a hang.
timeout 20 "$adb" shell pm disable-user --user 0 com.google.android.apps.nexuslauncher > /dev/null 2>&1 || true
if [ -n "$pin" ] && timeout 20 "$adb" shell locksettings get-disabled 2>/dev/null | grep -q false; then
  # Locked after the restart: unlocked with the PIN, as a person would.
  timeout 20 "$adb" shell input swipe 540 1800 540 600 300
  sleep 1
  timeout 20 "$adb" shell input text "$pin"
  timeout 20 "$adb" shell input keyevent 66
  sleep 2
fi
if [ -n "$logcat" ]; then
  mkdir -p "$(dirname "$logcat")"
  nohup "$adb" logcat -v threadtime >> "$logcat" 2>&1 &
fi
echo "the emulator booted"
