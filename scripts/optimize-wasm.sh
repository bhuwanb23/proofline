#!/usr/bin/env bash
# Post-processes the wasm-bindgen output with binaryen's wasm-opt.
#
# WHY THIS SCRIPT EXISTS
#
# `wasm-pack` bundles an old binaryen (116 in 0.13.1) that refuses to validate
# modules emitted by rustc 1.82+, so `wasm-opt` is disabled in Cargo.toml and the
# optimiser is run out-of-band instead. `binaryen` from npm ships a current
# build (132.x) that handles reference-types and bulk-memory fine — it just needs
# the two feature flags passed explicitly, or it rejects the module with a
# validation error that looks like a corrupt binary.
#
# MEASURED (Phase 2.6):
#   wasm-bindgen -O3 output   147,180 B
#   after wasm-opt -Oz        134,083 B   (-8.9%)
#
# -Oz and -O3 produce nearly identical sizes here (134,083 vs 137,635 in the
# Phase 2.4 measurement of the -O3 path), so -Oz is used to match the number the
# project has been quoting.
#
# THE 80 KB TARGET IS NOT MET AND WILL NOT BE MET BY OPTIMISATION. 134 KB is the
# floor for this code today; reaching 80 KB needs structural work (removing
# `serde` from the wasm path, hand-rolling the serializer), which is a Phase 3
# question. `docs/23` records this rather than this script pretending otherwise.
set -euo pipefail

WASM="pkg/proofline_evidence_parser_bg.wasm"
OPT="$(cd "$(dirname "$0")/.." && pwd)/node_modules/.bin/wasm-opt"

if [ ! -f "$WASM" ]; then
  echo "optimize-wasm: $WASM not found. Run 'wasm-pack build --target web --out-dir pkg --release' first." >&2
  exit 1
fi
if [ ! -x "$OPT" ]; then
  echo "optimize-wasm: wasm-opt not found at $OPT. Run 'pnpm add -D -w binaryen'." >&2
  exit 1
fi

before=$(wc -c < "$WASM")
"$OPT" "$WASM" -Oz \
  --enable-bulk-memory \
  --enable-nontrapping-float-to-int \
  -o "$WASM.tmp"
mv "$WASM.tmp" "$WASM"
after=$(wc -c < "$WASM")

printf 'wasm-opt: %s B -> %s B (%s)\n' "$before" "$after" \
  "$(awk -v b="$before" -v a="$after" 'BEGIN{printf "%.1f%%", (a-b)*100/b}')"
