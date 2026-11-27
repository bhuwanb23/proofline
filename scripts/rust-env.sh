# Rust toolchain environment for Proofline.
#
# Source this before any `build:wasm`, `cargo test`, or `wasm-pack` command:
#     . ./scripts/rust-env.sh
#
# WHY THIS FILE EXISTS
#
# Arena snapshots everything under /home/user that is not in an exclusion list.
# A rustup toolchain is ~700 MB and a Cargo registry another ~40 MB, which
# together blew the 128 MB workspace budget on their own — the project source is
# only 1.7 MB. So the toolchain lives at /var/tmp/rust-toolchain, on the real
# filesystem, and /home/user/.cargo is a symlink to it.
#
# /tmp is NOT usable for this: it is a 992 MB tmpfs (a RAM disk), and moving the
# toolchain there filled it to 100% mid-copy with ENOSPC.
#
# CONSEQUENCE: /var/tmp does not survive a sandbox restart. If `rustc` reports
# "rustup could not choose a version of cargo", reinstall with:
#     curl -sSf https://sh.rustup.rs -o /var/tmp/rustup-init.sh
#     RUSTUP_HOME=/var/tmp/rust-toolchain/rustup \
#     CARGO_HOME=/var/tmp/rust-toolchain/cargo \
#       sh /var/tmp/rustup-init.sh -y --no-modify-path --profile minimal \
#         --default-toolchain 1.100.0
#     rustup target add wasm32-unknown-unknown
#
# The committed pkg/*.wasm is reproducible from a clean build (verified: 24 bytes
# of metadata difference), so the demo never depends on the toolchain being
# present. Rebuild only when src/lib.rs changes.

export RUSTUP_HOME=/var/tmp/rust-toolchain/rustup
export CARGO_HOME=/var/tmp/rust-toolchain/cargo
export PATH="$CARGO_HOME/bin:$PATH"

# Keep build artifacts off the workspace filesystem — `target/` reaches 354 MB.
export CARGO_TARGET_DIR=/var/tmp/cargo-target

# Verify rather than assume; a sourced script that silently leaves the wrong
# rustc on PATH produces confusing failures much later.
if ! command -v rustc >/dev/null 2>&1; then
  echo "rust-env: rustc not found. See the reinstall commands in this file." >&2
fi
