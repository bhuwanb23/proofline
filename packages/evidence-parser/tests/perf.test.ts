import { describe, expect, it } from "vitest";
import { parseEvidence } from "../src-ts/parse";

/**
 * Phase 2.4 — performance baseline and guard rails.
 *
 * Principle 4: measure before optimising. These are not micro-benchmarks with
 * hard timings — a wall-clock assertion fails on a loaded CI box and teaches
 * nothing. They are *budgets*: each one encodes a decision about what the user
 * will tolerate, with roughly an order of magnitude of headroom over the
 * measured baseline, so they fire on an algorithmic regression and not on noise.
 *
 * Baseline measured on the authoring machine (Node 20, x86-64):
 *   demo inputs (1.5 kB)                  ~0.15 ms
 *   100-file diff (250 kB)                ~11 ms
 *   5,000-line diff (125 kB)              ~9 ms
 *   50k-line test log (1.4 MB)            ~34 ms
 *
 * Every one of these runs on the main thread before any model call, and the
 * whole point of the WASM port is to make this cheaper. A parser that takes
 * 300 ms to read a diff is 300 ms the user watches a frozen form.
 */

const BUDGET_DEMO = 5; // ms — the demo path must be imperceptible
const BUDGET_250KB = 120; // ms — a large real diff
const BUDGET_1_4MB = 400; // ms — an enormous test log
const BUDGET_PATHOLOGICAL = 900; // ms — adversarial input must not hang

function makeDiff(files: number, hunksPerFile = 6): string {
  const out: string[] = [];
  for (let f = 0; f < files; f++) {
    out.push(`diff --git a/src/mod${f}/file${f}.ts b/src/mod${f}/file${f}.ts`);
    out.push("index 1111111..2222222 100644");
    out.push(`--- a/src/mod${f}/file${f}.ts`);
    out.push(`+++ b/src/mod${f}/file${f}.ts`);
    for (let h = 0; h < hunksPerFile; h++) {
      out.push(`@@ -${h * 10 + 1},6 +${h * 10 + 1},7 @@`);
      out.push(" context line");
      out.push(`-  const old${h} = true;`);
      out.push(`+  const fresh${h} = validate(user);`);
      out.push("+  audit(user.id);");
      out.push(" context after");
    }
  }
  return out.join("\n");
}

function makeTestLog(lines: number): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    out.push(`  ✓ suite ${i % 40} › should do thing ${i} (${i % 90}ms)`);
  }
  out.push("Tests:       2 failed, 998 passed, 1000 total");
  return out.join("\n");
}

/** Median of n runs, after a warm-up pass. */
function median(fn: () => void, runs = 7): number {
  fn(); // warm-up: JIT, IC, and the regex caches
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)] ?? 0;
}

describe("parse cost is proportional to input, not worse", () => {
  it("parses the demo inputs imperceptibly fast", () => {
    const diff = makeDiff(2, 2);
    const tests = makeTestLog(8);
    const ms = median(() => parseEvidence(diff, tests));
    expect(ms).toBeLessThan(BUDGET_DEMO);
  });

  it("parses a 250 kB / 250-file diff within budget", () => {
    // Sized by measurement, not by guesswork: an earlier version asserted
    // `> 200_000` chars for 100 files and generated 86,619 — the assertion, not
    // the parser, was wrong. A perf test must assert the input it actually built.
    const diff = makeDiff(250);
    expect(diff.length).toBeGreaterThan(200_000);
    const ms = median(() => parseEvidence(diff, "Tests: 1 passed, 1 total"), 5);
    expect(ms).toBeLessThan(BUDGET_250KB);
  });

  it("parses a 1.4 MB test log within budget", () => {
    const log = makeTestLog(35_000);
    expect(log.length).toBeGreaterThan(1_000_000);
    const ms = median(() => parseEvidence("", log), 5);
    expect(ms).toBeLessThan(BUDGET_1_4MB);
  });

  it("scales roughly linearly rather than quadratically", () => {
    /*
     * The regression this catches is a nested scan: for each line, search the
     * whole text. That is correct-looking code with O(n²) behaviour and it is
     * invisible at demo size. Doubling the input must not much more than double
     * the time; 4x is generous headroom over linear and far below quadratic.
     */
    const small = makeDiff(25);
    const large = makeDiff(50);
    const smallMs = median(() => parseEvidence(small, ""), 5);
    const largeMs = median(() => parseEvidence(large, ""), 5);
    // Avoid dividing by a near-zero baseline.
    const ratio = largeMs / Math.max(smallMs, 0.05);
    expect(ratio).toBeLessThan(4);
  });
});

describe("adversarial input cannot hang the parser", () => {
  it("bounds a pathological single line", () => {
    // One enormous line defeats line-oriented heuristics and is a classic way to
    // make a regex backtrack. 2 MB of '+' with no newline must still return.
    const evil = `+${"a".repeat(2_000_000)}`;
    const ms = median(() => parseEvidence(evil, evil), 3);
    expect(ms).toBeLessThan(BUDGET_PATHOLOGICAL);
  });

  it("bounds deeply repeated markers", () => {
    const evil = "@@\n".repeat(200_000);
    const ms = median(() => parseEvidence(evil, "@@ \n".repeat(100_000)), 3);
    expect(ms).toBeLessThan(BUDGET_PATHOLOGICAL);
  });

  it("bounds ANSI-heavy output", () => {
    const evil = "\u001b[31mFAIL\u001b[0m ".repeat(50_000);
    const started = performance.now();
    parseEvidence("", evil);
    expect(performance.now() - started).toBeLessThan(BUDGET_PATHOLOGICAL);
  });

  it("is not quadratic on many failed test names", () => {
    // `collect` de-duplicates with `includes` on every match. At ten names that
    // is free; at ten thousand it is a hang. The cap keeps it honest.
    const log = Array.from({ length: 20_000 }, (_, i) => `  ● test ${i}`).join("\n");
    const ms = median(
      () => parseEvidence("", `${log}\nTests: 0 passed, 20000 failed, 20000 total`),
      3
    );
    expect(ms).toBeLessThan(BUDGET_PATHOLOGICAL);
  });
});

describe("the truncation ceilings behave", () => {
  it("caps the parsed line count and says so", () => {
    const huge = Array.from({ length: 8_000 }, (_, i) => `+line ${i}`).join("\n");
    const result = parseEvidence(`diff --git a/x b/x\n@@ -1 +1,8000 @@\n${huge}`, "");
    expect(result.parseErrors).toContain("diff_truncated_by_parser");
    expect(result.truncated).toBe(true);
  });

  it("reports an absurd input without attempting it", () => {
    const absurd = Array.from({ length: 120_000 }, (_, i) => `+${i}`).join("\n");
    const result = parseEvidence(`diff --git a/x b/x\n@@ -1 +1 @@\n${absurd}`, "");
    expect(result.parseErrors).toContain("diff_absurdly_large");
    // Zero rather than a wrong number: refusing to answer beats answering badly.
    expect(result.diffStats.filesChanged).toBe(0);
  });
});
