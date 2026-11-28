import { describe, expect, it } from "vitest";
import {
  ACCURACY_TARGETS,
  checkAccuracyTargets,
  computeExtractionMetrics,
  computeVerdictMetrics,
} from "../src/ai/evaluation/metrics";

/**
 * Phase 2.3.4 — accuracy metrics.
 *
 * The property these tests protect above all others: a metric with no data is
 * `null`, never `0`, and a gate with an unmeasured metric FAILS. Both exist
 * because the failure mode in a scoring system is not a wrong number — it is a
 * confident number computed over nothing.
 */

describe("computeExtractionMetrics", () => {
  it("computes precision, recall and F1 from matched pairs", () => {
    const m = computeExtractionMetrics([
      { truthIndex: 0, extracted: true, predictedType: "completion", expectedType: "completion" },
      { truthIndex: 1, extracted: true, predictedType: "test_result", expectedType: "test_result" },
      { truthIndex: null, extracted: true, predictedType: null, expectedType: null }, // FP
      { truthIndex: 2, extracted: false, predictedType: null, expectedType: null }, // FN
    ]);
    expect(m.truePositives).toBe(2);
    expect(m.falsePositives).toBe(1);
    expect(m.falseNegatives).toBe(1);
    expect(m.precision).toBeCloseTo(2 / 3);
    expect(m.recall).toBeCloseTo(2 / 3);
    expect(m.f1).toBeCloseTo(2 / 3);
  });

  it("scores claimType only on matched claims", () => {
    const m = computeExtractionMetrics([
      { truthIndex: 0, extracted: true, predictedType: "completion", expectedType: "completion" },
      { truthIndex: 1, extracted: true, predictedType: "other", expectedType: "test_result" },
      // A false positive with a "wrong" type must NOT enter the type denominator.
      { truthIndex: null, extracted: true, predictedType: "deployment", expectedType: null },
    ]);
    expect(m.claimTypeCases).toBe(2);
    expect(m.claimTypeAccuracy).toBe(0.5);
  });

  it("returns null precision when nothing was extracted, and F1 0 when recall is 0", () => {
    const m = computeExtractionMetrics([
      { truthIndex: 0, extracted: false, predictedType: null, expectedType: null },
    ]);
    expect(m.precision).toBeNull();
    expect(m.recall).toBe(0);
    // A run that extracted nothing scored zero — reporting null here would let
    // an empty extraction slip past the gate as "unmeasured".
    expect(m.f1).toBe(0);
  });

  it("returns nulls, not zeros, for an empty case list", () => {
    const m = computeExtractionMetrics([]);
    expect(m.precision).toBeNull();
    expect(m.recall).toBeNull();
    expect(m.f1).toBeNull();
    expect(m.claimTypeAccuracy).toBeNull();
  });
});

describe("computeVerdictMetrics", () => {
  it("builds a confusion matrix indexed by expected then predicted", () => {
    const m = computeVerdictMetrics([
      { expected: "SUPPORTED", predicted: "SUPPORTED" },
      { expected: "SUPPORTED", predicted: "CONTRADICTED" },
      { expected: "CONTRADICTED", predicted: "SUPPORTED" },
    ]);
    expect(m.confusionMatrix.SUPPORTED.SUPPORTED).toBe(1);
    expect(m.confusionMatrix.SUPPORTED.CONTRADICTED).toBe(1);
    expect(m.confusionMatrix.CONTRADICTED.SUPPORTED).toBe(1);
    expect(m.overallAccuracy).toBeCloseTo(1 / 3);
  });

  it("separates precision from recall for the verdict that matters", () => {
    /*
     * CONTRADICTED precision is a spec target because a false CONTRADICTED
     * accuses the author of lying. Recall matters too, but a miss is a quieter
     * failure than a false accusation — so they must not be conflated.
     */
    const m = computeVerdictMetrics([
      { expected: "CONTRADICTED", predicted: "CONTRADICTED" }, // hit
      { expected: "SUPPORTED", predicted: "CONTRADICTED" }, // false accusation
      { expected: "CONTRADICTED", predicted: "UNKNOWN" }, // miss
    ]);
    expect(m.precisionByVerdict.CONTRADICTED).toBe(0.5);
    expect(m.recallByVerdict.CONTRADICTED).toBe(0.5);
  });

  it("leaves precision null for a verdict the model never predicted", () => {
    const m = computeVerdictMetrics([{ expected: "CONTRADICTED", predicted: "UNKNOWN" }]);
    // Never said CONTRADICTED → no denominator → null, and the gate treats that
    // as a failure rather than a pass.
    expect(m.precisionByVerdict.CONTRADICTED).toBeNull();
  });

  it("reports overall accuracy over every case", () => {
    const m = computeVerdictMetrics([
      { expected: "STALE", predicted: "STALE" },
      { expected: "STALE", predicted: "UNSUPPORTED" },
      { expected: "UNKNOWN", predicted: "UNKNOWN" },
      { expected: "UNKNOWN", predicted: "UNKNOWN" },
    ]);
    expect(m.overallAccuracy).toBe(0.75);
    expect(m.cases).toBe(4);
  });
});

describe("checkAccuracyTargets", () => {
  const passingExtraction = computeExtractionMetrics([
    { truthIndex: 0, extracted: true, predictedType: "completion", expectedType: "completion" },
    { truthIndex: 1, extracted: true, predictedType: "completion", expectedType: "completion" },
  ]);

  const passingVerdicts = computeVerdictMetrics([
    { expected: "SUPPORTED", predicted: "SUPPORTED" },
    { expected: "SUPPORTED", predicted: "SUPPORTED" },
    { expected: "CONTRADICTED", predicted: "CONTRADICTED" },
    { expected: "CONTRADICTED", predicted: "CONTRADICTED" },
  ]);

  it("passes only when every target is met AND there is enough data", () => {
    /*
     * ── THIS TEST USED TO ASSERT `passed === true` ON FOUR CASES ────────────
     *
     * And that was the bug. A run interrupted after 4 of 9 handoffs printed
     * `GATE: PASS` because those four cleared every threshold. The assertion
     * looked reasonable in isolation because it only asked "are the thresholds
     * met", never "is there enough here to mean anything".
     *
     * A gate that can be satisfied by 4 verdict cases is a gate that reports
     * PASS on a run that never finished.
     */
    const tooSmall = checkAccuracyTargets(passingExtraction, passingVerdicts);
    expect(tooSmall.passed).toBe(false);
    expect(tooSmall.failures.join(" ")).toMatch(/too few verdict cases/);

    // The same metrics with enough data behind them DO pass.
    const bigVerdicts = computeVerdictMetrics(
      Array.from({ length: 24 }, (_, i) =>
        i % 2 === 0
          ? { expected: "SUPPORTED" as const, predicted: "SUPPORTED" as const }
          : { expected: "CONTRADICTED" as const, predicted: "CONTRADICTED" as const }
      )
    );
    const bigExtraction = computeExtractionMetrics(
      Array.from({ length: 12 }, (_, i) => ({
        truthIndex: i,
        extracted: true,
        predictedType: "completion" as const,
        expectedType: "completion" as const,
      }))
    );
    const gate = checkAccuracyTargets(bigExtraction, bigVerdicts, { scored: 1, total: 1 });
    expect(gate.failures.join(" ")).not.toMatch(/too few/);
    expect(gate.passed).toBe(true);
  });

  it("FAILS on an unmeasured metric rather than skipping it", () => {
    // The whole point of the gate: absence of measurement is not evidence of
    // quality. Leaving this as a pass is how an unmeasured release ships.
    const verdicts = computeVerdictMetrics([{ expected: "SUPPORTED", predicted: "SUPPORTED" }]);
    const gate = checkAccuracyTargets(passingExtraction, verdicts);
    expect(gate.passed).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/CONTRADICTED precision: not measured/);
  });

  it("names the metric and both numbers on a miss", () => {
    const verdicts = computeVerdictMetrics([
      { expected: "SUPPORTED", predicted: "SUPPORTED" },
      { expected: "CONTRADICTED", predicted: "SUPPORTED" },
    ]);
    const gate = checkAccuracyTargets(passingExtraction, verdicts);
    expect(gate.failures.join(" ")).toMatch(/SUPPORTED precision: 0\.500 < 0\.85/);
  });

  it("uses the spec's numbers", () => {
    expect(ACCURACY_TARGETS).toEqual({
      extractionF1: 0.8,
      claimType: 0.85,
      overall: 0.75,
      contradictedPrecision: 0.9,
      supportedPrecision: 0.85,
    });
  });
});
