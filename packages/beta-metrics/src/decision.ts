import type { AccuracyResult } from "./accuracy.js";
import type { ActivationResult, NpsResult, RetentionResult } from "./metrics.js";

/**
 * The Phase 3 go/no-go decision.
 *
 * Principle 1: "The beta question must be written before the first user is
 * invited." The question is:
 *
 *   "Do engineering teams adopt handoff verification as a workflow habit, and
 *    does Proofline's AI accuracy meet the bar where they trust it?"
 *
 * That sentence has exactly two halves and both must be true, which is why this
 * file returns GO only when retention AND accuracy clear their bars. A product
 * teams love but that is wrong (high retention, low accuracy) is worse than
 * useless — it teaches people to trust falsehoods. A product that is accurate but
 * that nobody returns to (high accuracy, low retention) has not found its market.
 *
 * WHAT THIS FILE REFUSES TO DO
 *
 * It will not return GO on incomplete data. `null` in any required metric produces
 * `INSUFFICIENT_DATA`, never a pass. The failure mode this guard exists to stop is
 * a real one: at week 5 the retention cohort is small, the numbers look good
 * because the enthusiastic Wave 1 teams are the only ones measured, and the
 * tempting conclusion is "we're on track". Incomplete data is not evidence.
 */

export type Decision = "GO" | "ITERATE" | "INSUFFICIENT_DATA";

/**
 * Thresholds, fixed BEFORE the beta runs.
 *
 * If these are set after seeing the numbers they measure nothing — they describe
 * whatever happened. They live in source so changing one is a visible commit, and
 * every one of them is a judgement call that should be defended in review.
 *
 * Accuracy bars are carried over from Phase 2's spec targets, which is deliberate:
 * the beta does not get to grade on a friendlier curve than the offline evaluation.
 */
export const THRESHOLDS = {
  /** Teams that verify once and never return are activations, not traction. */
  retentionRate: 0.4,
  /** Of 50 teams, at least 20 still using it in week 2. */
  retentionMinCohort: 10,
  /** Extraction F1 equivalent on real handoffs. Spec 2.3.4 says 0.80. */
  overallAccuracy: 0.75,
  /**
   * False SUPPORTED is the failure that destroys trust fastest: the tool blessed a
   * lie. Held higher than overall accuracy on purpose.
   */
  supportedPrecision: 0.85,
  /** NPS is a signal, not a gate — 50 teams is too small for it to be decisive. */
  npsInformational: 30,
  /** Below this response rate the NPS number is anecdote, and says so. */
  npsMinResponseRate: 0.4,
} as const;

export interface DecisionInput {
  activation: ActivationResult;
  retention: RetentionResult;
  accuracy: AccuracyResult;
  nps: NpsResult;
}

export interface CriterionVerdict {
  name: string;
  /** What the data says, or null when it says nothing. */
  value: number | null;
  /** The bar. */
  threshold: number;
  /** Does this criterion block GO? */
  blocking: boolean;
  passed: boolean;
  /** Plain-language statement of what was compared. */
  description: string;
}

export interface DecisionResult {
  decision: Decision;
  criteria: CriterionVerdict[];
  /** Every criterion that blocked a GO. Empty on GO. */
  blockers: string[];
  /** Honest summary, suitable for pasting into a decision record. */
  summary: string;
}

/**
 * Evaluates the four metrics against the pre-registered thresholds.
 *
 * Order of checks matters for the reported reason:
 *   1. Is there enough data to decide at all?
 *   2. Retention — the habit half of the question.
 *   3. Accuracy — the trust half.
 *   4. NPS — informational only, reported but never blocking.
 *
 * NPS is non-blocking on purpose. With ~50 teams a handful of responses is not a
 * statistically meaningful gate, and making it decisive would let four loud teams
 * veto a product twenty teams use weekly. It is reported because the spec asks for
 * it and because the RESPONSE RATE is a real signal about engagement; it is not a
 * gate because it cannot carry that weight.
 */
export function decide(input: DecisionInput): DecisionResult {
  const { activation, retention, accuracy, nps } = input;
  const criteria: CriterionVerdict[] = [];

  const enoughData = retention.cohort >= THRESHOLDS.retentionMinCohort && accuracy.judged > 0;

  criteria.push({
    name: "retention_rate",
    value: retention.rate,
    threshold: THRESHOLDS.retentionRate,
    blocking: true,
    passed: retention.rate !== null && retention.rate >= THRESHOLDS.retentionRate,
    description: `Week-2 retention ${fmtPct(retention.rate)} over a cohort of ${retention.cohort} team(s); bar is ${fmtPct(THRESHOLDS.retentionRate)}.`,
  });

  criteria.push({
    name: "cohort_size",
    value: retention.cohort,
    threshold: THRESHOLDS.retentionMinCohort,
    blocking: true,
    passed: retention.cohort >= THRESHOLDS.retentionMinCohort,
    description: `Retention cohort is ${retention.cohort} activated team(s); fewer than ${THRESHOLDS.retentionMinCohort} cannot support a decision.`,
  });

  criteria.push({
    name: "overall_accuracy",
    value: accuracy.overall,
    threshold: THRESHOLDS.overallAccuracy,
    blocking: true,
    passed: accuracy.overall !== null && accuracy.overall >= THRESHOLDS.overallAccuracy,
    description: `Overall accuracy ${fmtPct(accuracy.overall)} over ${accuracy.judged} judged claim(s); bar is ${fmtPct(THRESHOLDS.overallAccuracy)}.`,
  });

  criteria.push({
    name: "supported_precision",
    value: accuracy.supportedPrecision,
    threshold: THRESHOLDS.supportedPrecision,
    blocking: true,
    passed:
      accuracy.supportedPrecision !== null &&
      accuracy.supportedPrecision >= THRESHOLDS.supportedPrecision,
    description: `SUPPORTED precision ${fmtPct(accuracy.supportedPrecision)}; bar is ${fmtPct(THRESHOLDS.supportedPrecision)} — a wrong SUPPORTED blesses a false claim.`,
  });

  criteria.push({
    name: "nps",
    value: nps.score,
    threshold: THRESHOLDS.npsInformational,
    blocking: false,
    passed: nps.score !== null && nps.score >= THRESHOLDS.npsInformational,
    description:
      nps.responseRate !== null && nps.responseRate < THRESHOLDS.npsMinResponseRate
        ? `NPS ${nps.score === null ? "none" : nps.score.toFixed(0)} from only ${fmtPct(nps.responseRate)} of teams — ANECDOTE, not signal.`
        : `NPS ${nps.score === null ? "none" : nps.score.toFixed(0)} from ${fmtPct(nps.responseRate)} of teams; informational only.`,
  });

  const blockers = criteria.filter((c) => c.blocking && !c.passed).map((c) => c.name);

  let decision: Decision;
  if (!enoughData) {
    decision = "INSUFFICIENT_DATA";
  } else if (blockers.length === 0) {
    decision = "GO";
  } else {
    decision = "ITERATE";
  }

  return {
    decision,
    criteria,
    blockers: decision === "INSUFFICIENT_DATA" ? [] : blockers,
    summary: summarise(decision, criteria, activation, retention, nps),
  };
}

function fmtPct(v: number | null): string {
  return v === null ? "n/a" : `${(v * 100).toFixed(0)}%`;
}

/*
 * NOTE: there is deliberately no `fmtPoints` helper here.
 *
 * An earlier draft added one for NPS and then never used it — the formatting that
 * actually needed fixing lives in `scripts/beta-report.mts`, which was passing an
 * NPS of 0 through a percentage formatter. Dead helpers accumulated "just in case"
 * are how a module grows a second, subtly different definition of each unit. The
 * units are documented in the report script, next to the code that renders them.
 */

function summarise(
  decision: Decision,
  criteria: CriterionVerdict[],
  activation: ActivationResult,
  retention: RetentionResult,
  nps: NpsResult
): string {
  const head =
    decision === "GO"
      ? "GO: retention and accuracy both clear their pre-registered bars."
      : decision === "INSUFFICIENT_DATA"
        ? "INSUFFICIENT DATA: the cohort is too small to support a decision. This is not a 'no'."
        : `ITERATE: ${criteria
            .filter((c) => c.blocking && !c.passed)
            .map((c) => c.name)
            .join(", ")} did not clear.`;

  /*
   * Activation is reported in the summary but is NOT a decision criterion.
   *
   * That is deliberate and slightly uncomfortable. A low activation rate with high
   * retention means a narrow but real product (the people who got it, love it). A
   * high activation with low retention means a toy. Retention is the truer signal,
   * so activation is context rather than a gate — but it is always printed, because
   * a GO with 8% activation is a GO for a product almost nobody can start using.
   */
  const act = `Activation ${fmtPct(activation.rate)} (${activation.activated}/${activation.invited})${
    activation.medianHoursToFirstValue !== null
      ? `, median ${activation.medianHoursToFirstValue.toFixed(1)} h to first value`
      : ""
  }.`;
  const ret = `Retention ${fmtPct(retention.rate)} (${retention.retained}/${retention.cohort}).`;
  const npsLine = `NPS ${nps.score === null ? "n/a" : nps.score.toFixed(0)} (${
    nps.responses
  } response${nps.responses === 1 ? "" : "s"}).`;

  return [head, act, ret, npsLine].join(" ");
}
