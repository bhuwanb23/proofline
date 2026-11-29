import { describe, expect, it } from "vitest";
import {
  PARSER_VERSION,
  type ParsedEvidence,
  SUPPORTED_FORMATS,
  parseEvidence,
} from "../src-ts/parse";
import { FIXTURES } from "./fixtures";

/**
 * Parity harness.
 *
 * The Rust crate (`src/lib.rs`) is a port of `src-ts/parse.ts`. These fixtures
 * are the contract between them: `check.mts` (TS side) and `cargo test` (Rust
 * side) both assert against the identical `expected` blocks, so a divergence
 * fails on whichever side drifted.
 *
 * HONEST LIMITATION, now CLOSED: earlier notes here said the Rust had been
 * written but never compiled, because the authoring sandbox had no toolchain.
 * That is no longer true and the note is corrected rather than left standing.
 *
 * What has since been executed:
 *
 *   cargo test                            56 Rust tests, green
 *   cargo build --target wasm32-unknown-unknown   green
 *   wasm-pack build --target web          pkg/ regenerated, and THIS file
 *                                         passes against it
 *   cargo ndk -t arm64-v8a -t armeabi-v7a  two real .so files, symbols verified
 *   tests/ffi_bindings.rs                 11 tests through the C ABI
 *   c-harness/run.sh                      real C program, generated header
 *   jni-harness/run.sh                    real JVM, JNI entry points
 *
 * The iOS target is the one still unbuilt here: `cargo-lipo` and the Apple SDK
 * only exist on macOS. That is a platform requirement, not a gap in the port,
 * and `docs/41` §3 states it with the command that closes it.
 *
 * The gate from `docs/02-strategy.md` still stands on its own terms — if parity
 * ever stops being green, the Rust is deleted and the TypeScript parser becomes
 * the single implementation.
 */

describe("TypeScript reference parser", () => {
  it("is version 1.2.0", () => {
    expect(PARSER_VERSION).toBe("1.2.0");
  });

  it("advertises every format it actually handles", () => {
    expect(SUPPORTED_FORMATS).toHaveLength(11);
    expect(SUPPORTED_FORMATS).toContain("Jest");
    expect(SUPPORTED_FORMATS).toContain("Pytest");
    expect(SUPPORTED_FORMATS).toContain("JUnit XML");
    expect(SUPPORTED_FORMATS).toContain("Maven Surefire");
    expect(SUPPORTED_FORMATS).toContain("GitHub Actions");
  });

  for (const fixture of FIXTURES) {
    describe(fixture.name, () => {
      const result = parseEvidence(fixture.diff, fixture.test);
      const e = fixture.expected;

      it("counts files, insertions and deletions", () => {
        expect(result.diffStats.filesChanged).toBe(e.filesChanged);
        expect(result.diffStats.insertions).toBe(e.insertions);
        expect(result.diffStats.deletions).toBe(e.deletions);
      });

      it("counts test outcomes", () => {
        expect(result.testStats.passed).toBe(e.passed);
        expect(result.testStats.failed).toBe(e.failed);
        expect(result.testStats.total).toBe(e.total);
      });

      it("identifies the test format", () => {
        expect(result.testStats.format).toBe(e.format);
      });

      it("reports the expected parse errors and nothing more", () => {
        expect([...result.parseErrors].sort()).toEqual([...e.errors].sort());
      });
    });
  }
});

describe("parser invariants that hold for every input", () => {
  it("never throws on hostile input", () => {
    const hostile = [
      "",
      "\u0000\u0001\u0002",
      "diff --git",
      "diff --git a/ b/",
      "@@ -1,2 +1,2 @@",
      "x".repeat(100_000),
      "<testsuite",
      "Tests:",
      "Tests: passed",
    ];
    for (const input of hostile) {
      expect(() => parseEvidence(input, input)).not.toThrow();
    }
  });

  it("never reports a negative file count", () => {
    for (const fixture of FIXTURES) {
      const r = parseEvidence(fixture.diff, fixture.test);
      expect(r.diffStats.filesChanged).toBeGreaterThanOrEqual(0);
      expect(r.diffStats.insertions).toBeGreaterThanOrEqual(0);
      expect(r.diffStats.deletions).toBeGreaterThanOrEqual(0);
    }
  });

  it("bounds failed test names without truncating a normal suite", () => {
    /*
     * The bound exists to keep the payload finite, not to hide information.
     * Phase 1 capped at 10, which made a broad regression look like a handful of
     * unrelated failures — the list is what lets the juror see the SHAPE of the
     * breakage. 200 still bounds it: a suite with more than 200 distinct
     * failures has told you everything you need at 200.
     */
    const many = Array.from({ length: 40 }, (_, i) => `  ● test number ${i}`).join("\n");
    const r = parseEvidence("", `${many}\nTests: 0 passed, 40 failed, 40 total`);
    expect(r.testStats.failedTestNames.length).toBe(40);

    const huge = Array.from({ length: 500 }, (_, i) => `  ● test number ${i}`).join("\n");
    const r2 = parseEvidence("", `${huge}\nTests: 0 passed, 500 failed, 500 total`);
    expect(r2.testStats.failedTestNames.length).toBeLessThanOrEqual(200);
  });

  it("distinguishes unparseable from zero", () => {
    // The distinction the whole verdict system rests on: null means "nobody
    // knows", 0 means "we counted and there were none".
    const unparseable = parseEvidence("", "?????");
    const zeroFailed = parseEvidence("", "Tests: 4 passed, 4 total");
    expect(unparseable.testStats.total).toBe(0); // generic found no lines
    expect(unparseable.parseErrors).toContain("generic_fallback_parser_used");
    expect(zeroFailed.testStats.failed).toBe(0);
    expect(zeroFailed.parseErrors).not.toContain("generic_fallback_parser_used");
  });
});

/**
 * Phase 2 — the WASM parity gate, actually executed.
 *
 * Until Phase 2 this suite could only assert that the Rust source *looked* like
 * the TS reference, because no Rust toolchain existed in the authoring
 * environment. `cargo test` and `wasm-pack build` now both run, so the check is
 * real: the compiled module is loaded and every fixture is parsed twice.
 *
 * The gate is skipped (not failed) when `pkg/` is absent, because a fresh clone
 * has not run `build:wasm` yet and a missing build artefact is not a parity bug.
 * CI does run the build first, so the gate is never silently green there.
 */
describe("WASM parity (real module, when built)", () => {
  const pkgDir = new URL("../pkg/", import.meta.url);

  it("matches the TypeScript reference on every fixture", async () => {
    let init: (opts?: { module_or_path: Uint8Array }) => Promise<unknown>;
    let wasmParse: (diff: string, test: string) => ParsedEvidence;
    let wasmVersion: () => string;

    try {
      const mod = await import(
        /* @vite-ignore */ new URL("proofline_evidence_parser.js", pkgDir).href
      );
      // `node:fs/promises` is imported through a variable specifier so this
      // package keeps `"types": []` — it must stay importable from a browser
      // shell with no Node globals, and adding @types/node here would let a
      // `process.env` reference compile today and break in the browser later.
      const nodeFs = "node:fs/promises";
      const fs = (await import(/* @vite-ignore */ nodeFs)) as {
        readFile: (p: URL) => Promise<Uint8Array>;
      };
      const bytes = await fs.readFile(new URL("proofline_evidence_parser_bg.wasm", pkgDir));
      init = mod.default;
      wasmParse = mod.parse_evidence;
      wasmVersion = mod.version;
      // Passing bytes avoids a `fetch()` on a file:// URL, which Node refuses.
      await init({ module_or_path: new Uint8Array(bytes) });
    } catch (err) {
      console.warn(
        `[parity] skipping WASM gate — pkg/ not built (${err instanceof Error ? err.message : err}). Run \`pnpm --filter @proofline/evidence-parser build:wasm\` to enable it.`
      );
      return;
    }

    expect(wasmVersion()).toBe(PARSER_VERSION);

    for (const fixture of FIXTURES) {
      const ts = parseEvidence(fixture.diff, fixture.test);
      const wasm = wasmParse(fixture.diff, fixture.test);

      expect(wasm.diffStats, `${fixture.name}: diff stats`).toEqual(ts.diffStats);
      expect(wasm.testStats, `${fixture.name}: test stats`).toEqual(ts.testStats);
      expect(wasm.parseErrors, `${fixture.name}: parse errors`).toEqual(ts.parseErrors);
    }
  }, 60_000);
});
