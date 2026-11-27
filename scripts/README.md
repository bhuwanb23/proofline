# scripts/

Operational helpers. Nothing here is imported by the application.

| File | Purpose |
|---|---|
| `rust-env.sh` | Exports `RUSTUP_HOME`/`CARGO_HOME`/`CARGO_TARGET_DIR` and puts the Rust toolchain on `PATH`. Source it before `pnpm build:wasm` or `cargo test`. |

## Why the Rust toolchain is not in the repo

It is not small. `~/.rustup` is ~700 MB and a populated Cargo registry ~40 MB,
against ~1.7 MB for the entire Proofline source tree. Keeping them inside a
snapshotted directory is how you exceed a workspace quota while shipping a tiny
repository. In this sandbox they live under `/var/tmp/rust-toolchain`; on your
machine, the normal `rustup` install in `~/.rustup` is correct and needs no
adjustment.

The build output (`packages/evidence-parser/pkg/`) **is** committed, so cloning
the repo and running `pnpm dev` works with no Rust toolchain installed at all.
