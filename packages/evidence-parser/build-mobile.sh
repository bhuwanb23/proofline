#!/usr/bin/env bash
#
# 4.5.2 / 4.5.3 — build the parser for the mobile compilation targets.
#
#   ./build-mobile.sh android   → libproofline_evidence_parser.so  (arm64-v8a, armeabi-v7a)
#   ./build-mobile.sh ios       → libproofline_evidence_parser.a   (device + simulator)
#   ./build-mobile.sh all
#
# ── WHY THIS SCRIPT EXISTS ────────────────────────────────────────────────
#
# The four-target claim in 4.5 is only true if the same source compiles for all
# four, and only IF IT IS ACTUALLY BUILT. A Cargo.toml comment cannot fail; a
# build script can.
#
# ── WHAT IT VERIFIES BEFORE IT BUILDS ─────────────────────────────────────
#
# Every prerequisite is checked by NAME and by PATH, because the failure modes
# here are unhelpful. `cargo ndk` with no NDK installed resolves to the host
# linker and fails with "file in wrong format", which reads as a broken crate
# rather than a missing toolchain. This script says which tool is missing.
#
# ── WHAT IT VERIFIES AFTER ────────────────────────────────────────────────
#
# The produced library's ELF header — architecture, and that it is a shared
# object — plus that the three FFI symbols are exported. A build that produced
# a library for the wrong ABI "succeeds" and then crashes at dlopen time on a
# device, so the check is not ceremony.
#
set -euo pipefail

cd "$(dirname "$0")"

LIB_NAME="proofline_evidence_parser"
OUT="${OUT_DIR:-mobile-out}"

info()  { printf '  %s\n' "$*"; }
fail()  { printf '\n  ERROR: %s\n\n' "$*" >&2; exit 1; }
have()  { command -v "$1" >/dev/null 2>&1; }

check_rust() {
  have cargo || fail "cargo not found. Install Rust: https://rustup.rs"
  info "cargo $(cargo --version | cut -d' ' -f2)"
}

# 4.5.2 — Android needs cargo-ndk AND a real NDK.
# cargo-ndk alone is not enough: it shells out to the NDK's clang wrapper for
# the link step, and the resulting error if the NDK is absent is
# "file in wrong format" from the HOST linker — which looks like a crate bug.
check_android() {
  have cargo-ndk || fail "cargo-ndk not installed. Run: cargo install cargo-ndk"
  : "${ANDROID_NDK_HOME:=${ANDROID_NDK_ROOT:-}}"
  if [ -z "$ANDROID_NDK_HOME" ]; then
    for candidate in "$HOME/Library/Android/sdk/ndk" /usr/local/lib/android/sdk/ndk \
                     "${ANDROID_HOME:-/nonexistent}/ndk"; do
      if [ -d "$candidate" ]; then
        ANDROID_NDK_HOME="$(ls -d "$candidate"/* 2>/dev/null | sort -V | tail -1)"
        break
      fi
    done
  fi
  [ -n "$ANDROID_NDK_HOME" ] && [ -d "$ANDROID_NDK_HOME" ] \
    || fail "Android NDK not found. Set ANDROID_NDK_HOME to an NDK directory.
    The NDK supplies libc/libunwind for the target; without it the build
    compiles every object and fails at link."
  export ANDROID_NDK_HOME
  info "NDK $ANDROID_NDK_HOME"
}

# 4.5.3 — iOS needs an Apple toolchain, which only exists on macOS.
check_ios() {
  [ "$(uname -s)" = "Darwin" ] \
    || fail "iOS builds require macOS (cargo-lipo and the Apple SDK). This is not a
    limitation of the crate — nothing here is Apple-specific — it is how Apple
    requires the toolchain to be provisioned."
  have cargo-lipo || fail "cargo-lipo not installed. Run: cargo install cargo-lipo"
  have xcodebuild || fail "Xcode not installed."
  info "cargo-lipo present, Xcode present"
}

verify_elf() {
  local file="$1" want_arch="$2"
  [ -f "$file" ] || fail "expected output missing: $file"
  python3 - "$file" "$want_arch" <<'PY'
import struct, sys
path, want = sys.argv[1], sys.argv[2]
with open(path, "rb") as f:
    d = f.read(64)
if d[:4] != b"\x7fELF":
    sys.exit(f"  {path}: not an ELF file")
# e_ident[EI_CLASS]: 1 = 32-bit, 2 = 64-bit. armeabi-v7a is 32-bit and
# arm64-v8a is 64-bit, so the class is part of the ABI, not an afterthought:
# a 64-bit library in the armeabi-v7a directory is silently never loaded.
elf_class = {1: 32, 2: 64}.get(d[4])
if elf_class is None:
    sys.exit(f"  {path}: unknown ELF class {d[4]}")
machine = struct.unpack("<H", d[18:20])[0]
etype = struct.unpack("<H", d[16:18])[0]
names = {0xB7: "aarch64", 0x3E: "x86_64", 0x28: "arm"}
got = names.get(machine, f"machine {machine}")
if got != want:
    sys.exit(f"  {path}: architecture is {got}, expected {want}")
want_bits = 64 if want in ("aarch64", "x86_64") else 32
if elf_class != want_bits:
    sys.exit(f"  {path}: {elf_class}-bit ELF in a directory that loads {want_bits}-bit")
if etype != 3:
    sys.exit(f"  {path}: not a shared object (e_type={etype})")
print(f"    {path}: {got} {elf_class}-bit shared object, header ok")
PY
}

verify_symbols() {
  local file="$1"
  for sym in proofline_parse_evidence proofline_free proofline_version; do
    if ! grep -qa "$sym" "$file"; then
      fail "$file does not export $sym — the Android/iOS binding would fail at dlopen"
    fi
  done
  info "FFI symbols present: proofline_parse_evidence, proofline_free, proofline_version"
}

build_android() {
  check_rust; check_android
  mkdir -p "$OUT/android/arm64-v8a" "$OUT/android/armeabi-v7a"
  info "building arm64-v8a and armeabi-v7a (release)"
  # `--features jni-bridge` is REQUIRED here.
  #
  # The `jni` crate is an optional dependency so the web and iOS builds do not
  # link it. Android needs both the JNI entry points AND the C ABI, so the
  # feature is on for this target. Without it the build fails with
  # "cannot find crate `jni`" three times, which reads like a broken manifest.
  cargo ndk -t arm64-v8a -t armeabi-v7a -o "$OUT/android" build --release --features jni-bridge
  verify_elf "$OUT/android/arm64-v8a/lib${LIB_NAME}.so" aarch64
  verify_elf "$OUT/android/armeabi-v7a/lib${LIB_NAME}.so" arm
  verify_symbols "$OUT/android/arm64-v8a/lib${LIB_NAME}.so"
  info "done — copy $OUT/android/* into app/src/main/jniLibs/"
}

build_ios() {
  check_rust; check_ios
  mkdir -p "$OUT/ios"
  info "building device + simulator universal static library"
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
  cargo lipo --release --targets aarch64-apple-ios,aarch64-apple-ios-sim,x86_64-apple-ios
  cp "target/universal/release/lib${LIB_NAME}.a" "$OUT/ios/"
  # A static library is an archive, not an ELF, so verify with nm instead.
  for sym in _proofline_parse_evidence _proofline_free _proofline_version; do
    nm -gU "$OUT/ios/lib${LIB_NAME}.a" 2>/dev/null | grep -q " $sym$" \
      || fail "$OUT/ios/lib${LIB_NAME}.a does not export $sym"
  done
  info "done — add $OUT/ios/lib${LIB_NAME}.a to the Xcode target"
}

case "${1:-all}" in
  android) build_android ;;
  ios)     build_ios ;;
  all)     build_android; build_ios ;;
  *)       fail "usage: $0 [android|ios|all]" ;;
esac

printf '\n  parser version: %s\n' "$(grep -m1 'PARSER_VERSION: &str' src/lib.rs | cut -d'"' -f2)"
