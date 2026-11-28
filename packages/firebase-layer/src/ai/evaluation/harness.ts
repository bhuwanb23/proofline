import type { ClaimType, Verdict } from "@proofline/shared-types";
import type { AnnotationDataset, AnnotationEntry } from "./dataset";
import { matchClaims } from "./match";
import type { ExtractionCase, ExtractionMetrics, VerdictCase, VerdictMetrics } from "./metrics";
import { computeExtractionMetrics, computeVerdictMetrics } from "./metrics";

/**
 * Evaluation harness (Phase 2.3.2 / 2.3.4).
 *
 * Turns annotated handoffs plus the model's raw output into the metrics the gate
 * checks. Deliberately transport-free: it takes PREDICTIONS as plain data and
 * never calls a model. That is what makes it runnable in a test with fabricated
 * output — a harness that needs an API key to run is a harness that is never
 * tested, and an untested scorer silently reports whatever the bug computes.
 *
 * The model-running half lives in `scripts/eval-prompt.ts`, dev-only, and
 * refuses to run without a key.
 */

/** What one entry produced, as captured from a real (or replayed) run. */
export interface EntryPrediction {
  entryId: string;
  /** Claim texts the extractor produced, in order. */
  extractedClaims: { text: string; claimType: string }[];
  /** Verdict per extracted claim, in the same order. */
  verdicts: string[];
}

/** The scoring inputs for one entry, before any arithmetic. */
export interface EntryCases {
  extractionCases: ExtractionCase[];
  verdictCases: VerdictCase[];
  falsePositiveTexts: string[];
  missedTexts: string[];
  typeMismatches: { text: string; expected: ClaimType; predicted: string }[];
  verdictMismatches: { text: string; expected: Verdict; predicted: string }[];
}

/**
 * Builds the scoring cases for one entry.
 *
 * Matching runs over ALL extracted claims against ALL truth claims. Verdicts are
 * then scored only over the MATCHED pairs: a verdict attached to an invented
 * claim is an extraction failure (E1), and charging it again as a verdict error
 * would bill one mistake twice — after which neither metric can be read on its
 * own.
 */
export function buildEntryCases(
  entry: AnnotationEntry,
  prediction: EntryPrediction | undefined
): EntryCases {
  const predictions = prediction?.extractedClaims ?? [];
  const match = matchClaims(
    predictions.map((p) => p.text),
    entry.expectedClaims
  );

  const extractionCases: ExtractionCase[] = [];
  const verdictCases: VerdictCase[] = [];
  const falsePositiveTexts: string[] = [];
  const missedTexts: string[] = [];
  const typeMismatches: EntryCases["typeMismatches"] = [];
  const verdictMismatches: EntryCases["verdictMismatches"] = [];

  for (const [i, pred] of predictions.entries()) {
    const truthIndex = match.predictionToTruth[i];

    if (truthIndex === null || truthIndex === undefined) {
      extractionCases.push({
        truthIndex: null,
        extracted: true,
        predictedType: null,
        expectedType: null,
      });
      falsePositiveTexts.push(pred.text);
      continue;
    }

    const truth = entry.expectedClaims[truthIndex];
    if (!truth) continue;

    extractionCases.push({
      truthIndex,
      extracted: true,
      predictedType: pred.claimType as ClaimType,
      expectedType: truth.claimType,
    });

    if (truth.claimType !== pred.claimType) {
      typeMismatches.push({
        text: pred.text,
        expected: truth.claimType,
        predicted: pred.claimType,
      });
    }

    /*
     * A claim that matched but has no recorded verdict is NOT scored as a
     * verdict case. Counting a missing verdict as wrong would make the verdict
     * metric a measure of harness completeness rather than of the model.
     */
    const predictedVerdict = prediction?.verdicts[i];
    if (predictedVerdict === undefined) continue;

    verdictCases.push({
      expected: truth.expectedVerdict,
      predicted: predictedVerdict as Verdict,
    });
    if (truth.expectedVerdict !== predictedVerdict) {
      verdictMismatches.push({
        text: pred.text,
        expected: truth.expectedVerdict,
        predicted: predictedVerdict,
      });
    }
  }

  /*
   * Missed truth claims are FALSE NEGATIVES — they must reach the metric, not
   * only the report.
   *
   * The first version pushed them to `missedTexts` alone, so the extraction
   * metrics never saw them. The effect was the worst possible bias: an extractor
   * that output ONE claim scored recall 1.0, and the score IMPROVED as the model
   * extracted less. A scorer with that bug would have rated v1.1's
   * over-extraction fix as a huge regression-to-success purely because it
   * dropped claims.
   *
   * `truthIndex` points at the unmatched truth claim; `expectedType` is left null
   * because a claim the extractor never produced has no predicted type to compare
   * against, so it must not enter the claimType denominator either.
   */
  for (const [t, predIndex] of match.truthToPrediction.entries()) {
    if (predIndex !== null) continue;
    const truth = entry.expectedClaims[t];
    if (!truth) continue;
    missedTexts.push(truth.text);
    extractionCases.push({
      truthIndex: t,
      extracted: false,
      predictedType: null,
      expectedType: null,
    });
  }

  return {
    extractionCases,
    verdictCases,
    falsePositiveTexts,
    missedTexts,
    typeMismatches,
    verdictMismatches,
  };
}

export interface EntryScore extends EntryCases {
  entryId: string;
  extraction: ExtractionMetrics;
  verdicts: VerdictMetrics;
}

export function scoreEntry(
  entry: AnnotationEntry,
  prediction: EntryPrediction | undefined
): EntryScore {
  const cases = buildEntryCases(entry, prediction);
  return {
    entryId: entry.id,
    ...cases,
    extraction: computeExtractionMetrics(cases.extractionCases),
    verdicts: computeVerdictMetrics(cases.verdictCases),
  };
}

export interface DatasetScore {
  datasetVersion: string;
  promptVersion: string;
  entries: EntryScore[];
  /** Entries scored vs entries in the dataset — a partial run must say so. */
  coverage: { scored: number; total: number };
  extraction: ExtractionMetrics;
  verdicts: VerdictMetrics;
}

/**
 * Scores a whole dataset.
 *
 * POOLED, not averaged per entry. Averaging entry-level ratios would give a
 * one-claim handoff the same weight as an eight-claim one, letting a single easy
 * file drag the number up — and the spec's targets describe the corpus, not the
 * median file. Pooling also keeps the confusion matrix meaningful, which an
 * average of matrices does not.
 */
export function scoreDataset(
  dataset: AnnotationDataset,
  predictions: EntryPrediction[],
  /**
   * Score ONLY entries that were actually run.
   *
   * ── THE BUG THIS FIXES, FOUND ON THE FIRST LIVE RUN ──────────────────────
   *
   * This function used to map over `dataset.entries`, scoring every entry
   * whether or not the model had been asked about it. `scoreEntry` treats a
   * missing prediction as "the model produced zero claims", so every unrun
   * entry contributes pure false negatives.
   *
   * A `--limit 2` smoke test therefore reported:
   *
   *     Extraction  P 66.7%  R 18.2%  F1 28.6%   TP 6  FP 3  FN 27
   *
   * against a dataset whose nine entries hold 33 claims in total. Twenty-seven
   * false negatives is exactly 33 minus the 6 it actually matched — i.e. the
   * score was mostly a measurement of how many entries had NOT been run. A
   * genuine model collapse and a truncated run were indistinguishable.
   *
   * That is the single most dangerous kind of metric bug: it produces a
   * plausible, pessimistic, ACTIONABLE-looking number. The obvious reaction to
   * "F1 28.6%" is to rewrite the prompt.
   *
   * Default preserves the old behaviour (score everything) so every existing
   * caller and test is unaffected; a partial run opts in with
   * `onlyPredicted: true` and the report then states the coverage it covered.
   */
  options: { onlyPredicted?: boolean } = {}
): DatasetScore {
  const byId = new Map(predictions.map((p) => [p.entryId, p]));
  const scored = options.onlyPredicted
    ? dataset.entries.filter((e) => byId.has(e.id))
    : dataset.entries;
  const entries = scored.map((e) => scoreEntry(e, byId.get(e.id)));

  const allExtractionCases = entries.flatMap((e) => e.extractionCases);
  const allVerdictCases = entries.flatMap((e) => e.verdictCases);

  return {
    datasetVersion: dataset.datasetVersion,
    promptVersion: dataset.labelledAgainstPrompt,
    entries,
    /**
     * How much of the dataset this score covers.
     *
     * Carried on the result rather than left to the caller to remember, because
     * a partial score that does not say it is partial is a lie with a
     * percentage sign on it.
     */
    coverage: { scored: entries.length, total: dataset.entries.length },
    extraction: computeExtractionMetrics(allExtractionCases),
    verdicts: computeVerdictMetrics(allVerdictCases),
  };
}

/** Renders a scorecard for the terminal and for the CHANGELOG. */
export function formatScorecard(score: DatasetScore): string {
  const pct = (v: number | null) => (v === null ? " n/a" : `${(v * 100).toFixed(1)}%`);
  const verdictOrder = ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"] as const;

  const lines: string[] = [
    `Prompt ${score.promptVersion} · dataset ${score.datasetVersion}`,
    /*
     * Coverage goes on line 2, above every number, and says PARTIAL in capitals
     * when it is. A reader who sees only "Extraction F1 28.6%" has no way to
     * know it described two of nine handoffs.
     */
    score.coverage.scored === score.coverage.total
      ? `Coverage ${score.coverage.scored}/${score.coverage.total} handoffs (full dataset)`
      : `Coverage ${score.coverage.scored}/${score.coverage.total} handoffs — **PARTIAL RUN, NOT A DATASET SCORE**`,
    "",
    `Extraction  P ${pct(score.extraction.precision)}  R ${pct(score.extraction.recall)}  F1 ${pct(score.extraction.f1)}`,
    `            TP ${score.extraction.truePositives}  FP ${score.extraction.falsePositives}  FN ${score.extraction.falseNegatives}`,
    `claimType   ${pct(score.extraction.claimTypeAccuracy)} over ${score.extraction.claimTypeCases} matched claims`,
    `Verdicts    overall ${pct(score.verdicts.overallAccuracy)} over ${score.verdicts.cases} claims`,
    "",
    "Per verdict            acc     prec    rec     n",
  ];

  for (const v of verdictOrder) {
    const row = score.verdicts.perVerdict[v];
    lines.push(
      `${v.padEnd(18)} ${pct(row.accuracy)}   ${pct(score.verdicts.precisionByVerdict[v])}   ${pct(score.verdicts.recallByVerdict[v])}   ${row.total}`
    );
  }

  return lines.join("\n");
}
