import { describe, expect, it } from "vitest";
import { PARSER_VERSION, SUPPORTED_FORMATS, parseEvidence } from "../src-ts/parse";
import { FIXTURES } from "./fixtures";

/**
 * Parity harness.
 *
 * The Rust crate (`src/lib.rs`) is a port of `src-ts/parse.ts`. These fixtures
 * are the contract between them: `check.mts` (TS side) and `cargo test` (Rust
 * side) both assert against the identical `expected` blocks, so a divergence
 * fails on whichever side drifted.
 *
 * HONEST LIMITATION, stated rather than hidden: the sandbox that authored this
 * has no Rust toolchain (`cargo` and `wasm-pack` are both absent and cannot be
 * installed without root). The Rust has therefore been *written* to match but
 * *never compiled*. `docs/06-phase0-runbook.md` step 4 covers the one command
 * that proves it on a real machine, and the gate in `docs/02-strategy.md`
 * stands: if parity is not green by the Day-3 morning checkpoint, delete the
 * Rust and ship the TypeScript parser as the single implementation. The
 * product does not depend on the WASM story; the WASM story depends on the
 * port being true.
 */

describe("TypeScript reference parser", () => {
  it("is version 1.0.0", () => {
    expect(PARSER_VERSION).toBe("1.0.0");
  });

  it("advertises every format it actually handles", () => {
    expect(SUPPORTED_FORMATS).toHaveLength(7);
    expect(SUPPORTED_FORMATS).toContain("Jest");
    expect(SUPPORTED_FORMATS).toContain("Pytest");
    expect(SUPPORTED_FORMATS).toContain("JUnit XML");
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

  it("bounds failed test names at ten", () => {
    const many = Array.from({ length: 40 }, (_, i) => `  ● test number ${i}`).join("\n");
    const r = parseEvidence("", `${many}\nTests: 0 passed, 40 failed, 40 total`);
    expect(r.testStats.failedTestNames.length).toBeLessThanOrEqual(10);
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
