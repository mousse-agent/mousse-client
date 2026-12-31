#!/usr/bin/env bash
# TEST ONLY (ci/waiting-sound-check): copied from ci/chat-scroll-check scripts/groups-fresh-live/emulator.sh; audio is on (EMULATOR_AUDIO).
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
  "$ANDROID_HOME/emulator/emulator" -avd "$avd" -no-window ${EMULATOR_AUDIO--no-audio} -no-boot-anim -no-snapshot \
    -gpu swangle_indirect -memory 4096 -cores 3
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
# System error dialogs hidden: the launcher froze at boot and its dialog covered the app in several runs. Hangs are
# still read from the log by phone.mjs (noOtherHangs): the app's own or an unknown app's fails the check.
timeout 20 "$adb" shell settings put global hide_error_dialogs 1 > /dev/null 2>&1 || true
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
