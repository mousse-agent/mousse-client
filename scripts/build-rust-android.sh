#!/usr/bin/env bash
# Build native/mousse-phone-net for Android (arm64-v8a, x86_64) using the NDK
# directly (no cargo-ndk needed) and generate its UniFFI Kotlin bindings.
#
# Output (matches android/app/build.gradle):
#   android/app/build/rust/jniLibs/<abi>/libmousse_phone_net.so
#   android/app/build/rust/kotlin/uniffi/mousse_phone_net/mousse_phone_net.kt
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRATE="$ROOT/native/mousse-phone-net"
OUT="${RUST_ANDROID_OUT:-$ROOT/android/app/build/rust}"
JNI_LIBS="${JNI_LIBS:-$OUT/jniLibs}"
KOTLIN_OUT="${KOTLIN_OUT:-$OUT/kotlin}"
PROFILE="${PROFILE:-debug}"
API_LEVEL="${ANDROID_API_LEVEL:-24}"
LIB=libmousse_phone_net.so

case "$(uname -s)" in
  Darwin) ndk_host=darwin-x86_64 ;;
  Linux) ndk_host=linux-x86_64 ;;
  *) echo "Unsupported Android NDK host: $(uname -s)" >&2; exit 1 ;;
esac

if [[ -z "${ANDROID_NDK_HOME:-}" ]]; then
  if [[ -n "${ANDROID_NDK_LATEST_HOME:-}" ]]; then
    ANDROID_NDK_HOME="$ANDROID_NDK_LATEST_HOME"
  elif [[ -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/ndk" ]]; then
    ANDROID_NDK_HOME="$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -n 1)"
  fi
fi
if [[ -z "${ANDROID_NDK_HOME:-}" || ! -d "$ANDROID_NDK_HOME" ]]; then
  echo "ANDROID_NDK_HOME is not set or does not exist" >&2
  exit 1
fi

toolchain="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$ndk_host/bin"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$CRATE/target}"

cargo_profile=dev
rust_profile=debug
# A debug build keeps this crate's debug checks but optimizes its dependencies: unoptimized TLS and crypto made every
# connection to a Groups server take about a second on the emulator, long enough for reads to run out of time.
profile_config=(--config 'profile.dev.package."*".opt-level=3')
if [[ "$PROFILE" == "release" ]]; then
  cargo_profile=release
  rust_profile=release
  profile_config=()
fi

node "$ROOT/scripts/prepare-spaces.mjs"
cd "$CRATE"
cargo build --locked --release --features bindgen --bin uniffi-bindgen

export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$toolchain/aarch64-linux-android${API_LEVEL}-clang"
export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$toolchain/x86_64-linux-android${API_LEVEL}-clang"
export CC_aarch64_linux_android="$CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER"
export CC_x86_64_linux_android="$CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER"
export AR_aarch64_linux_android="$toolchain/llvm-ar"
export AR_x86_64_linux_android="$toolchain/llvm-ar"

rm -rf "$KOTLIN_OUT" "$JNI_LIBS"

build_abi() {
  local target=$1 abi=$2
  cargo build --locked --profile "$cargo_profile" ${profile_config[@]+"${profile_config[@]}"} --lib --target "$target"
  mkdir -p "$JNI_LIBS/$abi"
  cp "$CARGO_TARGET_DIR/$target/$rust_profile/$LIB" "$JNI_LIBS/$abi/"
}

# ABIS="arm64-v8a" skips the emulator ABI for phone-only (preview/release) builds.
ABIS="${ABIS:-arm64-v8a x86_64}"
for abi in $ABIS; do
  case "$abi" in
    arm64-v8a) build_abi aarch64-linux-android arm64-v8a ;;
    x86_64) build_abi x86_64-linux-android x86_64 ;;
    *) echo "unsupported ABI: $abi" >&2; exit 1 ;;
  esac
done
first_abi=${ABIS%% *}

# Generate Kotlin bindings BEFORE stripping, since llvm-strip removes UniFFI metadata symbols.
"$CARGO_TARGET_DIR/release/uniffi-bindgen" generate \
  --library "$JNI_LIBS/$first_abi/$LIB" \
  --language kotlin --no-format --out-dir "$KOTLIN_OUT"

if [[ "$PROFILE" == "release" ]]; then
  for abi in $ABIS; do
    "$toolchain/llvm-strip" --strip-unneeded "$JNI_LIBS/$abi/$LIB"
  done
fi

echo "Android libraries ($ABIS): $JNI_LIBS/<abi>/$LIB"
echo "Kotlin bindings:   $KOTLIN_OUT/uniffi/mousse_phone_net/"
