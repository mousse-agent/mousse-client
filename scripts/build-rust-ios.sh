#!/usr/bin/env bash
# Build native/mousse-phone-net for iOS 15.0 (device aarch64-apple-ios and
# Apple-silicon simulator aarch64-apple-ios-sim) as an XCFramework, and
# generate its UniFFI Swift bindings. Runs on macOS with Xcode.
#
# Output:
#   ios/App/MousseNet/MoussePhoneNet.xcframework
#   ios/App/MousseNet/Generated/{mousse_phone_net.swift,mousse_phone_netFFI.h,module.modulemap}
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRATE="$ROOT/native/mousse-phone-net"
OUT="${IOS_OUT:-$ROOT/ios/App/MousseNet}"
GEN="$OUT/Generated"
PROFILE="${PROFILE:-release}"
LIB=libmousse_phone_net.a
export IPHONEOS_DEPLOYMENT_TARGET=15.0

[[ "$(uname)" == "Darwin" ]] || { echo "iOS builds need macOS and Xcode" >&2; exit 1; }
command -v cargo >/dev/null || { echo "cargo is not installed" >&2; exit 1; }
# Resolve the same pinned toolchain as cargo below.
cd "$CRATE"
rustup target add aarch64-apple-ios aarch64-apple-ios-sim >/dev/null

profile_flag=()
profile_dir=debug
if [[ "$PROFILE" == "release" ]]; then
  profile_flag=(--release)
  profile_dir=release
fi

node "$ROOT/scripts/prepare-spaces.mjs"
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  cargo build --locked --lib "${profile_flag[@]}" --target "$target"
done

rm -rf "$GEN"
mkdir -p "$GEN"
cargo run --locked --quiet --features bindgen --bin uniffi-bindgen -- \
  generate --library "$CRATE/target/aarch64-apple-ios/$profile_dir/$LIB" \
  --language swift --out-dir "$GEN"

# The XCFramework's headers: the FFI header and a module map named for it.
HEADERS="$(mktemp -d)"
trap 'rm -rf "$HEADERS"' EXIT
cp "$GEN/mousse_phone_netFFI.h" "$HEADERS/"
cp "$GEN/mousse_phone_netFFI.modulemap" "$HEADERS/module.modulemap"

rm -rf "$OUT/MoussePhoneNet.xcframework"
xcodebuild -create-xcframework \
  -library "$CRATE/target/aarch64-apple-ios/$profile_dir/$LIB" -headers "$HEADERS" \
  -library "$CRATE/target/aarch64-apple-ios-sim/$profile_dir/$LIB" -headers "$HEADERS" \
  -output "$OUT/MoussePhoneNet.xcframework"

echo "XCFramework:    $OUT/MoussePhoneNet.xcframework (iOS $IPHONEOS_DEPLOYMENT_TARGET)"
echo "Swift bindings: $GEN/mousse_phone_net.swift"
