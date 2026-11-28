# @proofline/evidence-parser

Deterministic diff and test-output parser. **No network, no AI, no DOM, no
Firebase.** That module boundary is what lets Proofline say "evidence is minted
by code, never by a model" and have it be literally true.

## Two implementations

| Path | What it is | Status |
|---|---|---|
| `src-ts/parse.ts` | The reference implementation. **This is the spec.** | Tested, 70 tests |
| `src/lib.rs` | Rust port, compiled to WASM | **Never compiled** — see below |

The TypeScript came first on purpose. Writing Rust first and calling the
TypeScript a "reference" afterwards would mean the parity suite only proves
Rust equals Rust.

Both are driven by the same `tests/fixtures.ts`. Any divergence fails on
whichever side drifted.

## The Rust caveat

The environment that authored this had no Rust toolchain — `cargo` and
`wasm-pack` were both absent and could not be installed without root. The Rust
has been written to match the reference line by line, but **it has never been
compiled**.

Prove it with:

```bash
cd packages/evidence-parser
cargo test                 # native unit tests
cargo install wasm-pack    # if not present
pnpm build:wasm            # produces pkg/
```

Then run the parity suite. **The gate stands:** if that is not green by the
Day-3 morning checkpoint, delete `src/lib.rs` and ship the TypeScript parser
alone. The product does not depend on the WASM story; the WASM story depends on
the port being true.

## Why Vite aliases the TypeScript version

`apps/web/vite.config.ts` aliases `@proofline/evidence-parser` to
`src-ts/parse.ts`, not to the generated `pkg/` directory. `pkg/` only exists
after `build:wasm`, which needs Rust — so aliasing it would mean a fresh clone
cannot run `vite dev` until the toolchain is installed. The interface is
identical, so swapping in the WASM build later is a one-line change guarded by
the parity suite.

## Supported formats

Jest, Vitest, Pytest, Go test, Mocha, JUnit XML, and a generic PASS/FAIL
fallback. Format detection is priority-ordered by structure: a Vitest run also
contains the word "failed", so a generic counter consulted first would produce a
plausible but wrong answer.

## Two invariants worth knowing

**`null` is not `0`.** `testStats.failed === null` means "the output could not be
parsed"; `0` means "we counted and none failed". The whole verdict system
depends on the difference — a handoff claiming "all tests pass" against
unparseable output must resolve to UNKNOWN, never to a confident SUPPORTED.

**A truncated diff can prove presence, never absence.** Anything omitted might
contain what you are looking for, so absence-dependent verdicts soften to
UNKNOWN rather than becoming accusations.
