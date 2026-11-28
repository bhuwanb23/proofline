import type { ClaimType, Verdict } from "@proofline/shared-types";

/**
 * Accuracy metrics for prompt evaluation (Phase 2.3.4).
 *
 * These are pure functions over already-labelled data. Nothing here runs a
 * model. The split matters: measurement must be deterministic so that a change
 * in the score means a change in the PROMPT, not a change in the scoring code.
 * The harness that produces the labels is a script; these functions are the
 * part that has to be correct, and they are the part that gets tested.
 *
 * All ratios are 0..1 and carry an explicit denominator. A metric with no cases
 * is `null`, never 0 — "we measured nothing" and "we measured zero" are
 * different claims and only one of them is a regression.
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

/** One claim the extractor produced, matched (or not) to a ground-truth claim. */
export interface ExtractionCase {
  /** Index of the ground-truth claim, or null when this is a false positive. */
  truthIndex: number | null;
  /** True when the extractor produced this claim at all. */
  extracted: boolean;
  /** claimType the extractor assigned, when extracted. */
  predictedType: ClaimType | null;
  /** claimType the human annotator assigned. */
  expectedType: ClaimType | null;
}

/** One judged claim. */
export interface VerdictCase {
  expected: Verdict;
  predicted: Verdict;
}

export interface ExtractionMetrics {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  /** Share of correctly-typed claims among claims both sides agree exist. */
  claimTypeAccuracy: number | null;
  claimTypeCases: number;
}

type VerdictTable<T> = Record<Verdict, T>;

export interface VerdictMetrics {
  /** Accuracy over all cases, every verdict weighted equally per case. */
  overallAccuracy: number | null;
  /** Per-verdict accuracy, keyed by the EXPECTED verdict. */
  perVerdict: VerdictTable<{ correct: number; total: number; accuracy: number | null }>;
  /** Precision per verdict: of the claims we LABELLED X, what share truly were X. */
  precisionByVerdict: VerdictTable<number | null>;
  /** Recall per verdict: of the claims that truly were X, what share did we find. */
  recallByVerdict: VerdictTable<number | null>;
  /** Expected verdict (row) × predicted verdict (column). */
  confusionMatrix: VerdictTable<VerdictTable<number>>;
  cases: number;
}

/** Spec targets to hit before Phase 3. */
export const ACCURACY_TARGETS = {
  extractionF1: 0.8,
  claimType: 0.85,
  overall: 0.75,
  contradictedPrecision: 0.9,
  supportedPrecision: 0.85,
} as const;

/* ------------------------------------------------------------------ */
/* Extraction                                                         */
/* ------------------------------------------------------------------ */

function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return numerator / denominator;
}

export function computeExtractionMetrics(cases: ExtractionCase[]): ExtractionMetrics {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let typeCorrect = 0;
  let typeCases = 0;

  for (const c of cases) {
    if (!c.extracted) {
      /*
       * A missed truth claim — a false negative.
       *
       * It also takes a slot in the claimType denominator (it can never score
       * there, since no type was predicted). Without that, an extractor that
       * drops exactly the claims it would mis-type keeps its type accuracy high
       * by omission — the same "improve by extracting less" bias that the
       * missing-FN bug caused for recall.
       */
      if (c.truthIndex !== null) fn += 1;
      if (c.expectedType !== null) typeCases += 1;
      continue;
    }

    if (c.truthIndex !== null) {
      tp += 1;
      /*
       * claimType accuracy is scored ONLY on claims both sides agree exist.
       * Scoring it over false positives would double-punish them: they already
       * count against precision, and a wrong type on an invented claim tells
       * you nothing about type assignment.
       */
      if (c.predictedType !== null && c.expectedType !== null) {
        typeCases += 1;
        if (c.predictedType === c.expectedType) typeCorrect += 1;
      }
    } else {
      fp += 1;
    }
  }

  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);

  /*
   * F1 needs both components. When precision is null (nothing extracted) but
   * recall is a real 0, the run scored zero and F1 = 0 is the honest report;
   * computing 2·0·0/(0+0) would NaN.
   */
  let f1: number | null;
  if (precision === null) {
    f1 = recall === 0 ? 0 : null;
  } else if (recall === null) {
    f1 = null;
  } else if (precision + recall === 0) {
    f1 = 0;
  } else {
    f1 = (2 * precision * recall) / (precision + recall);
  }

  return {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision,
    recall,
    f1,
    claimTypeAccuracy: ratio(typeCorrect, typeCases),
    claimTypeCases: typeCases,
  };
}

/* ------------------------------------------------------------------ */
/* Verdicts                                                           */
/* ------------------------------------------------------------------ */

const ALL_VERDICTS: Verdict[] = ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"];

function verdictKeys<T>(init: () => T): Record<Verdict, T> {
  const out = {} as Record<Verdict, T>;
  for (const v of ALL_VERDICTS) out[v] = init();
  return out;
}

export function computeVerdictMetrics(cases: VerdictCase[]): VerdictMetrics {
  const confusionMatrix = verdictKeys(() => verdictKeys(() => 0));
  const correct = verdictKeys(() => 0);
  const total = verdictKeys(() => 0);
  const predictedCount = verdictKeys(() => 0);
  const predictedHits = verdictKeys(() => 0);

  let overallCorrect = 0;

  for (const c of cases) {
    confusionMatrix[c.expected][c.predicted] += 1;
    total[c.expected] += 1;
    predictedCount[c.predicted] += 1;
    if (c.expected === c.predicted) {
      correct[c.expected] += 1;
      predictedHits[c.predicted] += 1;
      overallCorrect += 1;
    }
  }

  const perVerdict = verdictKeys(() => ({ correct: 0, total: 0, accuracy: null as number | null }));
  const precisionByVerdict = verdictKeys<number | null>(() => null);
  const recallByVerdict = verdictKeys<number | null>(() => null);

  for (const v of ALL_VERDICTS) {
    perVerdict[v] = {
      correct: correct[v],
      total: total[v],
      accuracy: ratio(correct[v], total[v]),
    };
    precisionByVerdict[v] = ratio(predictedHits[v], predictedCount[v]);
    recallByVerdict[v] = ratio(correct[v], total[v]);
  }

  return {
    overallAccuracy: ratio(overallCorrect, cases.length),
    perVerdict,
    precisionByVerdict,
    recallByVerdict,
    confusionMatrix,
    cases: cases.length,
  };
}

/* ------------------------------------------------------------------ */
/* Gate                                                               */
/* ------------------------------------------------------------------ */

export interface GateResult {
  passed: boolean;
  /** Human-readable lines, one per unmet target. Empty when passing. */
  failures: string[];
}

/**
 * Checks a run against the Phase 2 exit targets.
 *
 * A null metric FAILS the gate. That is the conservative reading and the right
 * one: "we did not measure CONTRADICTED precision" is not evidence that it hits
 * 0.90, and the spec's whole point is not to proceed on unmeasured confidence.
 */
/**
 * The smallest run that can pass.
 *
 * ── WHY THIS EXISTS, AND THE BUG THAT FORCED IT ──────────────────────────
 *
 * `checkAccuracyTargets` was a pure threshold check with no idea how much data
 * it had seen. A run interrupted after 4 of 9 handoffs (free-tier quota) printed
 * `GATE: PASS` because those four happened to clear every threshold.
 *
 * That is the worst possible failure mode for a gate: the truncated run reports
 * PASS, and the only signal that it was truncated is a coverage line a reader
 * has to notice and interpret. A gate must not be satisfiable by a subset that
 * is too small to mean anything.
 *
 * These are deliberately LOW bars — they exist to stop a partial run from
 * claiming PASS, not to set a research standard. The dataset-coverage question
 * (20 handoffs, ≤50% synthetic) is separate and tracked by `reportDiversity`,
 * because a complete run of a thin dataset should still be able to score.
 */
export const MIN_GATE_CASES = { verdicts: 20, extractionTruePositives: 10 } as const;

export function checkAccuracyTargets(
  extraction: ExtractionMetrics,
  verdicts: VerdictMetrics,
  /**
   * Optional coverage, supplied by anything that scored a subset.
   *
   * Omitted by existing callers (including the unit tests) to keep this
   * function's contract unchanged; the live script always supplies it.
   */
  coverage?: { scored: number; total: number }
): GateResult {
  const failures: string[] = [];

  /*
   * Coverage first. If the run was not the whole dataset, nothing else it says
   * is a gate result — so the gate fails before any threshold is even looked at,
   * and the message leads with the reason.
   */
  if (coverage !== undefined && coverage.scored < coverage.total) {
    failures.push(
      `incomplete run: ${coverage.scored}/${coverage.total} handoffs scored — a subset cannot pass the gate`
    );
  }
  if (verdicts.cases < MIN_GATE_CASES.verdicts) {
    failures.push(
      `too few verdict cases: ${verdicts.cases} < ${MIN_GATE_CASES.verdicts} — not enough data to pass`
    );
  }
  if (extraction.truePositives < MIN_GATE_CASES.extractionTruePositives) {
    failures.push(
      `too few extraction matches: ${extraction.truePositives} < ${MIN_GATE_CASES.extractionTruePositives}`
    );
  }

  const check = (label: string, value: number | null, target: number) => {
    if (value === null) {
      failures.push(`${label}: not measured (target ${target.toFixed(2)})`);
      return;
    }
    if (value < target) {
      failures.push(`${label}: ${value.toFixed(3)} < ${target.toFixed(2)}`);
    }
  };

  check("extraction F1", extraction.f1, ACCURACY_TARGETS.extractionF1);
  check("claimType accuracy", extraction.claimTypeAccuracy, ACCURACY_TARGETS.claimType);
  check("overall verdict accuracy", verdicts.overallAccuracy, ACCURACY_TARGETS.overall);
  check(
    "CONTRADICTED precision",
    verdicts.precisionByVerdict.CONTRADICTED,
    ACCURACY_TARGETS.contradictedPrecision
  );
  check(
    "SUPPORTED precision",
    verdicts.precisionByVerdict.SUPPORTED,
    ACCURACY_TARGETS.supportedPrecision
  );

  return { passed: failures.length === 0, failures };
}
