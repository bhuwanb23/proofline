import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type GoldenSet,
  OVERRIDE_ACCEPTANCE_THRESHOLD,
  REQUIRED_COMPOSITION,
  REQUIRED_SIZE,
  evaluateGoldenSet,
  evaluateRevision,
  regressionGate,
  validateGoldenSet,
} from "../src/golden-set.js";

const here = dirname(fileURLToPath(import.meta.url));
const setPath = resolve(here, "../../../golden-set/v1.json");
const raw = JSON.parse(readFileSync(setPath, "utf8")) as unknown;
const loaded = validateGoldenSet(raw);
const set = loaded.set as GoldenSet;

describe("golden-set/v1.json on disk", () => {
  it("validates, with no problems at all", () => {
    // Every problem is reported with the pair's id, so a bad file says which
    // pair to fix rather than that something somewhere is wrong.
    expect(loaded.problems).toEqual([]);
    expect(loaded.ok).toBe(true);
  });

  it("has exactly 50 pairs", () => {
    expect(set.pairs).toHaveLength(REQUIRED_SIZE);
    expect(REQUIRED_SIZE).toBe(50);
  });

  it("has 4.4.4's composition: 15/15/5/10/5", () => {
    const counts: Record<string, number> = {};
    for (const p of set.pairs) counts[p.correctVerdict] = (counts[p.correctVerdict] ?? 0) + 1;
    expect(counts).toEqual({ ...REQUIRED_COMPOSITION });
  });

  it("has unique ids", () => {
    expect(new Set(set.pairs.map((p) => p.id)).size).toBe(set.pairs.length);
  });

  it("uses only the five claim types", () => {
    const allowed = new Set(["completion", "test_result", "review_status", "deployment", "other"]);
    for (const p of set.pairs) expect(allowed.has(p.claimType), p.id).toBe(true);
  });

  it("gives every pair a reasoning a human could argue with", () => {
    // A label with no reasoning cannot be audited when someone disputes it,
    // and a disputed label invalidates every comparison that used it.
    for (const p of set.pairs) {
      expect(p.correctReasoning.trim().length, p.id).toBeGreaterThan(20);
    }
  });

  it("gives every pair a deterministicEvidence object, even when it is empty", () => {
    for (const p of set.pairs) {
      expect(typeof p.deterministicEvidence, p.id).toBe("object");
      expect(p.deterministicEvidence, p.id).not.toBeNull();
    }
  });

  it("spreads across claim types rather than concentrating in `other`", () => {
    // A set that is mostly `other` would never exercise the type-specific
    // judgement rules, which is where F4 and much of F6 live.
    const types = new Set(set.pairs.map((p) => p.claimType));
    expect(types.size).toBeGreaterThanOrEqual(4);
  });

  it("covers all six failure modes the taxonomy defines", () => {
    // The set's job is to catch regressions the override data would not see.
    const tagged = new Set(set.pairs.map((p) => p.failureModeIfWrong).filter(Boolean));
    for (const mode of ["F1", "F2", "F3", "F4", "F5", "F6"]) {
      expect(tagged.has(mode), `no pair is tagged ${mode}`).toBe(true);
    }
  });

  it("is honest about where it came from", () => {
    // These pairs are authored, not harvested from real overrides. Saying so in
    // the file is what stops a later reader from treating the accuracy number
    // as a measurement of real-world performance.
    expect(String((raw as Record<string, unknown>).provenance)).toMatch(/NOT harvested/);
  });
});

describe("validateGoldenSet rejects what would corrupt a score", () => {
  const makeSet = (pairs: unknown[]) =>
    ({ version: "t", createdAt: "2026-01-01", pairs }) as unknown;

  const good = set.pairs[0]!;

  it("rejects a duplicate id", () => {
    const r = validateGoldenSet(makeSet([good, good]));
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.problem === "duplicate id")).toBe(true);
  });

  it("rejects an empty reasoning", () => {
    const r = validateGoldenSet(makeSet([{ ...good, correctReasoning: "  " }]));
    expect(r.ok).toBe(false);
    expect(r.problems[0]?.pairId).toBe(good.id);
  });

  it("rejects a verdict outside the five", () => {
    const r = validateGoldenSet(makeSet([{ ...good, correctVerdict: "MAYBE" }]));
    expect(r.ok).toBe(false);
    expect(r.problems[0]?.problem).toMatch(/correctVerdict/);
  });

  it("rejects an unknown claim type", () => {
    const r = validateGoldenSet(makeSet([{ ...good, claimType: "bugfix" }]));
    expect(r.ok).toBe(false);
  });

  it("rejects a non-object deterministicEvidence", () => {
    const r = validateGoldenSet(makeSet([{ ...good, deterministicEvidence: null }]));
    expect(r.ok).toBe(false);
  });

  it("reports a composition mismatch when a whole verdict class is missing", () => {
    const r = validateGoldenSet(makeSet(set.pairs.filter((p) => p.correctVerdict !== "STALE")));
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => /expected 5 STALE, found 0/.test(p.problem))).toBe(true);
  });

  it("rejects a non-object and a missing pairs array", () => {
    expect(validateGoldenSet(null).ok).toBe(false);
    expect(validateGoldenSet({}).ok).toBe(false);
    expect(validateGoldenSet({ pairs: "nope" }).ok).toBe(false);
  });
});

describe("evaluateGoldenSet", () => {
  const verdicts = (v: string) => new Map(set.pairs.map((p) => [p.id, v as never]));

  it("scores a perfect run at 1.0", () => {
    const r = evaluateGoldenSet(set, verdicts("SUPPORTED"));
    // Not perfect: only the SUPPORTED pairs match.
    expect(r.accuracy).toBeCloseTo(15 / 50);
  });

  it("scores a perfect run correctly", () => {
    const perfect = new Map(set.pairs.map((p) => [p.id, p.correctVerdict]));
    const r = evaluateGoldenSet(set, perfect);
    expect(r.accuracy).toBe(1);
    expect(r.matches).toBe(50);
  });

  it("counts a MISSING verdict as a miss, not as skipped", () => {
    /*
     * The tempting alternative — skip what the system did not answer — lets a
     * version that only handles the easy half report a perfect score. A crash
     * is a failure of the system, not an absence of data.
     */
    const perfect = new Map(set.pairs.map((p) => [p.id, p.correctVerdict]));
    perfect.delete(set.pairs[0]!.id);
    const r = evaluateGoldenSet(set, perfect);
    expect(r.matches).toBe(49);
    expect(r.accuracy).toBeCloseTo(49 / 50);
    expect(r.outcomes[0]?.actual).toBeNull();
    expect(r.outcomes[0]?.match).toBe(false);
  });

  it("handles an empty set without dividing by zero", () => {
    const r = evaluateGoldenSet({ version: "x", createdAt: "y", pairs: [] }, new Map());
    expect(r.accuracy).toBe(0);
    expect(r.total).toBe(0);
  });

  it("reports per-pair outcomes so a failure can be read, not just counted", () => {
    const perfect = new Map(set.pairs.map((p) => [p.id, p.correctVerdict]));
    perfect.set(set.pairs[0]!.id, "UNKNOWN");
    const r = evaluateGoldenSet(set, perfect);
    const failed = r.outcomes.filter((o) => !o.match);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.expected).toBe(set.pairs[0]?.correctVerdict);
    expect(failed[0]?.actual).toBe("UNKNOWN");
  });
});

describe("regressionGate", () => {
  it("allows the FIRST measured version, since nothing precedes it", () => {
    const d = regressionGate({ version: "v1.1", accuracy: 0.72 }, null);
    expect(d.allowed).toBe(true);
    expect(d.reason).toMatch(/no baseline/);
  });

  it("BLOCKS any drop, however small", () => {
    // 4.4.4 says "below the previous version". One pair is enough to block.
    const d = regressionGate(
      { version: "v1.2", accuracy: 0.9 },
      { version: "v1.1", accuracy: 0.92 }
    );
    expect(d.allowed).toBe(false);
    expect(d.delta).toBeCloseTo(-0.02);
    expect(d.reason).toMatch(/BLOCKED/);
  });

  it("ALLOWS an unchanged score", () => {
    /*
     * A narrow prompt fix is expected to hold accuracy flat while removing one
     * failure mode. Requiring an improvement would block every honest revision
     * and push people toward tuning to the golden set.
     */
    const d = regressionGate(
      { version: "v1.2", accuracy: 0.86 },
      { version: "v1.1", accuracy: 0.86 }
    );
    expect(d.allowed).toBe(true);
    expect(d.delta).toBe(0);
  });

  it("allows and reports an improvement", () => {
    const d = regressionGate(
      { version: "v1.2", accuracy: 0.9 },
      { version: "v1.1", accuracy: 0.8 }
    );
    expect(d.allowed).toBe(true);
    expect(d.reason).toMatch(/\+10\.0 pts/);
  });
});

describe("evaluateRevision — 4.4.3 step 5, both halves", () => {
  const base = {
    version: "v1.1",
    previousGolden: { version: "v1.0", accuracy: 0.84 },
  };

  it("accepts when the override bar is cleared AND the golden set holds", () => {
    const r = evaluateRevision({ ...base, overrideAccuracy: 0.85, goldenAccuracy: 0.84 });
    expect(r.accepted).toBe(true);
  });

  it("REJECTS an overfit revision that clears the override bar but regresses", () => {
    /*
     * The case the second condition exists for: 100% on the twelve overrides
     * that prompted the fix, worse everywhere else.
     */
    const r = evaluateRevision({ ...base, overrideAccuracy: 1.0, goldenAccuracy: 0.8 });
    expect(r.accepted).toBe(false);
    expect(r.reason).toMatch(/golden set regressed/);
  });

  it("rejects a revision that holds the golden set but misses the override bar", () => {
    const r = evaluateRevision({ ...base, overrideAccuracy: 0.791, goldenAccuracy: 0.84 });
    expect(r.accepted).toBe(false);
    expect(r.reason).toMatch(/below the/);
  });

  it("treats exactly 80% as passing the override bar", () => {
    // The spec says ">= 80%", so the boundary is inclusive here — the opposite
    // of the escalation threshold's strictness, and worth pinning.
    const r = evaluateRevision({
      ...base,
      overrideAccuracy: OVERRIDE_ACCEPTANCE_THRESHOLD,
      goldenAccuracy: 0.84,
    });
    expect(r.accepted).toBe(true);
  });

  it("accepts a first revision with no previous golden baseline if the bar is cleared", () => {
    const r = evaluateRevision({
      overrideAccuracy: 0.9,
      goldenAccuracy: 0.7,
      previousGolden: null,
      version: "v1.0",
    });
    expect(r.accepted).toBe(true);
    expect(r.goldenGate.reason).toMatch(/no baseline/);
  });

  it("reports both numbers in every decision, accepted or not", () => {
    for (const [o, g] of [
      [0.9, 0.9],
      [0.5, 0.9],
      [0.9, 0.5],
    ] as const) {
      const r = evaluateRevision({ ...base, overrideAccuracy: o, goldenAccuracy: g });
      expect(r.overrideAccuracy).toBe(o);
      expect(r.goldenGate.delta).toBeDefined();
    }
  });
});
