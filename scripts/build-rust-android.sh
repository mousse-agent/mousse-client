#!/usr/bin/env bash
# Build native/mousse-phone-net for Android (arm64-v8a, x86_64) and generate
# its UniFFI Kotlin bindings.
#
# Needs: rustup targets aarch64-linux-android and x86_64-linux-android,
# cargo-ndk (`cargo install cargo-ndk`), and ANDROID_NDK_HOME (or an NDK that
# cargo-ndk can find). minSdk follows android/variables.gradle (24 at least).
#
# Output (matches android/app/build.gradle):
#   android/app/build/rust/jniLibs/<abi>/libmousse_phone_net.so
#   android/app/build/rust/kotlin/uniffi/mousse_phone_net/mousse_phone_net.kt
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRATE="$ROOT/native/mousse-phone-net"
JNI_LIBS="${JNI_LIBS:-$ROOT/android/app/build/rust/jniLibs}"
KOTLIN_OUT="${KOTLIN_OUT:-$ROOT/android/app/build/rust/kotlin}"
PROFILE="${PROFILE:-release}"
API_LEVEL="${ANDROID_API_LEVEL:-24}"
LIB=libmousse_phone_net.so

command -v cargo >/dev/null || { echo "cargo is not installed" >&2; exit 1; }
command -v cargo-ndk >/dev/null || { echo "cargo-ndk is not installed: cargo install cargo-ndk" >&2; exit 1; }
rustup target add aarch64-linux-android x86_64-linux-android >/dev/null

profile_flag=()
profile_dir=debug
if [[ "$PROFILE" == "release" ]]; then
  profile_flag=(--release)
  profile_dir=release
fi

cd "$CRATE"
cargo ndk \
  --platform "$API_LEVEL" \
  -t arm64-v8a -t x86_64 \
  -o "$JNI_LIBS" \
  build --lib "${profile_flag[@]}"

# Bindings come from the built library's metadata.
cargo run --quiet --features bindgen --bin uniffi-bindgen -- \
  generate --library "$CRATE/target/aarch64-linux-android/$profile_dir/$LIB" \
  --language kotlin --no-format --out-dir "$KOTLIN_OUT"

echo "Android libraries: $JNI_LIBS/{arm64-v8a,x86_64}/$LIB"
echo "Kotlin bindings:   $KOTLIN_OUT/uniffi/mousse_phone_net/"
