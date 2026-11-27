#!/usr/bin/env bash
# Post-process the compiled WASM with wasm-opt (spec 2.4.3, optimisation 1).
#
# WHY A WRAPPER AND NOT A ONE-LINER IN package.json:
#
#   1. The flags are not optional. `wasm-opt` at version 117 refuses rustc 1.8x+
#      output without `--enable-bulk-memory --enable-nontrapping-float-to-int`,
#      because those proposal features are on by default in LLVM now and off by
#      default in the binaryen validator. Without them the command prints a
#      validator dump and produces NO OUTPUT FILE — a build that appears to
#      succeed while shipping the unoptimised binary.
#
#   2. Locating wasm-opt. It is not on PATH in CI or in this sandbox, but
#      wasm-pack downloads its own copy. Prefer a PATH install, fall back to
#      wasm-pack's cache, and FAIL LOUDLY if neither exists rather than
#      silently skipping the optimisation step.
#
#   3. Idempotence guard. Running wasm-opt twice on its own output is a no-op
#      but costs 4 seconds; more importantly, running it on a file that was
#      already optimised by an OLDER binaryen can degrade output. The build is
#      driven from `wasm-pack build`, which always writes a fresh binary, so the
#      guard is really "did wasm-pack actually run".
set -euo pipefail

WASM="${1:-pkg/proofline_evidence_parser_bg.wasm}"

if [[ ! -f "$WASM" ]]; then
  echo "optimize-wasm: $WASM not found — run wasm-pack build first" >&2
  exit 1
fi

find_wasm_opt() {
  if command -v wasm-opt >/dev/null 2>&1; then
    command -v wasm-opt
    return 0
  fi
  # wasm-pack's bundled copy. Newest wins when several are cached.
  local candidate
  candidate=$(ls -d "${HOME}"/.cache/.wasm-pack/wasm-opt-*/bin/wasm-opt 2>/dev/null | sort -V | tail -1 || true)
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    echo "$candidate"
    return 0
  fi
  return 1
}

if ! WASM_OPT=$(find_wasm_opt); then
  echo "optimize-wasm: wasm-opt not found." >&2
  echo "  Install it with 'cargo install wasm-opt' or 'npm i -g binaryen'," >&2
  echo "  or run 'wasm-pack build' once (it caches its own copy)." >&2
  exit 1
fi

BEFORE=$(wc -c < "$WASM")
TMP="${WASM}.opt"

# -Oz: optimise for size. This is a download-size decision, not a speed one.
# The parse benchmarks in docs/14 were taken on the -O3 cargo build and the
# optimiser runs on binaryen IR (not LLVM), so it does not undo opt-level = 3 —
# it removes dead code and shrinks encodings. Verified: parse times unchanged
# within noise after this step (docs/21).
"$WASM_OPT" -Oz \
  --enable-bulk-memory \
  --enable-nontrapping-float-to-int \
  -o "$TMP" "$WASM"

AFTER=$(wc -c < "$TMP")

# Refuse to install a suspicious result. A wasm-opt that silently produced a
# truncated or empty file would otherwise ship a parser that fails at runtime
# with a magic-number error, and the build log would say "optimised".
if [[ "$AFTER" -lt 10000 || "$AFTER" -ge "$BEFORE" ]]; then
  echo "optimize-wasm: refusing to install suspicious output (${AFTER} B vs ${BEFORE} B)" >&2
  rm -f "$TMP"
  exit 1
fi

mv "$TMP" "$WASM"
SAVED=$((BEFORE - AFTER))
PCT=$(( SAVED * 100 / BEFORE ))
echo "optimize-wasm: ${BEFORE} B -> ${AFTER} B (-${SAVED} B, -${PCT}%) via $("$WASM_OPT" --version)"
