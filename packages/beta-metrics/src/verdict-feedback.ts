/**
 * Per-verdict feedback: the 👎 path, and what a thumbs-down is allowed to mean.
 *
 * ── THE CENTRAL DISTINCTION, AND WHY IT IS ENFORCED IN CODE ────────────────
 *
 * A 👎 is NOT a correctness label. This is the single most tempting mistake in
 * the whole feedback design, and getting it wrong corrupts the accuracy number
 * that Phase 3's go/no-go decision rests on.
 *
 * `computeAccuracy` in `accuracy.ts` takes `JudgedClaim[]` — claims a human
 * looked at and assigned a verdict to. That is ground truth. A 👎 is a
 * *satisfaction signal*: "this result annoyed me". The reasons people press it
 * include:
 *
 *   - the verdict was wrong                      → accuracy signal
 *   - the evidence shown did not convince them   → a UI/evidence problem
 *   - the claim was extracted badly              → an extraction problem
 *   - they disagreed with a correct verdict      → not an accuracy signal at all
 *   - they clicked the wrong thing               → noise
 *
 * Feeding 👎 counts into an accuracy denominator would produce a number that
 * falls when the product gets better at disagreeing with people. That number
 * looks like "accuracy" and is not, and once it is in a decision record nobody
 * will remember the difference.
 *
 * So: `isAccuracySignal()` returns true ONLY for the two reasons that are claims
 * about the model's reading of the evidence. `computeVerdictFeedback` reports
 * thumbs-down RATES per verdict / source / claim type — which is a real and
 * useful signal for "where should we look" — and never reports them as accuracy.
 *
 * ── WHY THE `claim_extraction` REASON IS NOT AN ACCURACY SIGNAL ────────────
 *
 * It feels like one, and it is a quality problem. But it is a quality problem in
 * a DIFFERENT STAGE: extraction has its own F1 and claim-type accuracy
 * (`docs/26`), measured against a labelled dataset. Mixing "the claim was
 * extracted wrong" into verdict accuracy would charge the classifier for the
 * extractor's mistake, and the two have different fixes.
 */

import type { Verdict } from "./accuracy.js";

/*
 * `Verdict` and `ClaimType` come from `accuracy.ts`, not from
 * `@proofline/shared-types`.
 *
 * Deliberate: this package has NO dependencies and that is a property worth
 * keeping. Every metric here is a pure function of plain arrays, so the decision
 * record in `beta/` can be recomputed from JSON by anything — a script, a
 * spreadsheet export, a future maintainer with no build. Importing the types
 * package would make `@proofline/beta-metrics` depend on a workspace package for
 * two string unions.
 *
 * The cost is that `ClaimType` has to be redeclared here. It is pinned by a test
 * asserting these values equal `@proofline/shared-types`', so the two cannot
 * drift without a failure.
 */
export const CLAIM_TYPES = [
  "completion",
  "test_result",
  "review_status",
  "deployment",
  "other",
] as const;

export type ClaimType = (typeof CLAIM_TYPES)[number];

/**
 * The four reasons the spec offers, as a closed set.
 *
 * `verdict_incorrect` and `evidence_insufficient` are about the model's reading
 * of the evidence. `claim_extraction` is about stage 1. `other` is everything
 * the design failed to anticipate, and its free-text is the most valuable field
 * in the whole schema.
 */
export const NEGATIVE_REASONS = [
  "verdict_incorrect",
  "evidence_insufficient",
  "claim_extraction",
  "other",
] as const;
export type NegativeReason = (typeof NEGATIVE_REASONS)[number];

/** Reasons that are legitimate claims about the verdict itself. */
const ACCURACY_REASONS: ReadonlySet<NegativeReason> = new Set([
  "verdict_incorrect",
  "evidence_insufficient",
]);

export function isAccuracySignal(reason: NegativeReason): boolean {
  return ACCURACY_REASONS.has(reason);
}

export const USER_FEEDBACK = ["positive", "negative"] as const;
export type UserFeedbackSentiment = (typeof USER_FEEDBACK)[number];

/** The free-text cap. Long enough for a paragraph, short enough to read in a triage pass. */
export const MAX_FEEDBACK_DETAIL_CHARS = 1_000;

export interface VerdictFeedback {
  sentiment: UserFeedbackSentiment;
  /** Present only on negative feedback. */
  reason: NegativeReason | null;
  /** Optional one-liner. Present only on negative feedback. */
  detail: string | null;
  at: string;
}

/** What the UI sends. Mirrors the Firestore shape so there is one definition. */
export interface VerdictFeedbackInput {
  sentiment: UserFeedbackSentiment;
  reason?: NegativeReason | null;
  detail?: string | null;
}

/**
 * Validates and normalises feedback before it is written.
 *
 * Returns a discriminated result rather than throwing: a feedback widget is a
 * convenience, and a malformed click must not take down a screen showing real
 * verification results.
 *
 * The `detail` is NOT stored for positive feedback even if supplied — the spec
 * is right that positive feedback should be frictionless, and accepting text
 * for it invites a field nobody will read.
 */
export function normalizeVerdictFeedback(
  input: VerdictFeedbackInput,
  at: string
):
  | { ok: true; value: VerdictFeedback }
  | { ok: false; error: "unknown_sentiment" | "reason_required" | "unknown_reason" } {
  if (input.sentiment === "positive") {
    return { ok: true, value: { sentiment: "positive", reason: null, detail: null, at } };
  }
  if (input.sentiment !== "negative") {
    return { ok: false, error: "unknown_sentiment" };
  }
  if (!input.reason) {
    // A 👎 with no reason is a number with no diagnosis. The spec's flow shows
    // the follow-up immediately for exactly this reason; refusing to store a
    // bare 👎 keeps the failure-mode analysis possible.
    return { ok: false, error: "reason_required" };
  }
  if (!NEGATIVE_REASONS.includes(input.reason)) {
    return { ok: false, error: "unknown_reason" };
  }
  const trimmed = (input.detail ?? "").trim();
  return {
    ok: true,
    value: {
      sentiment: "negative",
      reason: input.reason,
      detail: trimmed.length === 0 ? null : trimmed.slice(0, MAX_FEEDBACK_DETAIL_CHARS),
      at,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Aggregation                                                        */
/* ------------------------------------------------------------------ */

export interface FeedbackRow {
  verdict: Verdict;
  claimType: ClaimType;
  inferenceSource: "on_device" | "in_cloud";
  sentiment: UserFeedbackSentiment;
  reason: NegativeReason | null;
  /** Optional free-text from the negative follow-up. */
  detail?: string | null;
}

export interface RateCell {
  positive: number;
  negative: number;
  total: number;
  /**
   * Negative / total, or `null` when nothing was rated.
   *
   * `null` rather than 0 for the same reason `computeActivation` returns null:
   * a verdict type nobody rated has an UNKNOWN thumbs-down rate, not a perfect
   * one. Rendering 0% would put it at the top of a "best performing" table.
   */
  thumbsDownRate: number | null;
}

export interface FeedbackBreakdown {
  overall: RateCell;
  byVerdict: Record<Verdict, RateCell>;
  /** On-device vs cloud extraction — the comparison the spec asks for. */
  bySource: Record<"on_device" | "in_cloud", RateCell>;
  byClaimType: Record<ClaimType, RateCell>;
  /**
   * Thumbs-down counts by reason.
   *
   * Deliberately counts, not rates: the denominator for "how many negative
   * verdicts were about extraction" is the set of negative verdicts, and
   * percentages of that would imply a precision the sample sizes in a
   * 50-team beta cannot support.
   */
  negativeByReason: Record<NegativeReason, number>;
  /** The free-text, for triage. Not aggregated — read one at a time. */
  details: FeedbackDetail[];
}

export interface FeedbackDetail {
  verdict: Verdict;
  reason: NegativeReason;
  detail: string;
}

const emptyCell = (): RateCell => ({ positive: 0, negative: 0, total: 0, thumbsDownRate: null });

function addTo(cell: RateCell, sentiment: UserFeedbackSentiment): void {
  if (sentiment === "positive") cell.positive += 1;
  else cell.negative += 1;
  cell.total += 1;
  cell.thumbsDownRate = cell.negative / cell.total;
}

const VERDICT_KEYS: Verdict[] = ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"];
const CLAIM_TYPE_KEYS: readonly ClaimType[] = CLAIM_TYPES;

/**
 * Aggregates feedback rows into the three cuts the spec asks for.
 *
 * Every rate with a zero denominator is `null`. That rule is applied in exactly
 * one place (`RateCell.thumbsDownRate`) so it cannot drift between the three
 * breakdowns.
 *
 * NOTE for whoever reads the output: `bySource` compares on-device extraction
 * against cloud extraction *as they occurred in the field*. That is not a
 * controlled comparison — teams whose Nano is unavailable may be on different
 * hardware, different browsers, or simply unlucky. The spec asks whether
 * "on-device extraction has worse accuracy than cloud"; the honest answer this
 * data supports is "here is the thumbs-down rate of each", and the causal
 * reading needs the controlled comparison in `docs/26`.
 */
export function computeVerdictFeedback(rows: FeedbackRow[]): FeedbackBreakdown {
  const overall = emptyCell();
  const byVerdict = Object.fromEntries(VERDICT_KEYS.map((v) => [v, emptyCell()])) as Record<
    Verdict,
    RateCell
  >;
  const bySource = {
    on_device: emptyCell(),
    in_cloud: emptyCell(),
  } as Record<"on_device" | "in_cloud", RateCell>;
  const byClaimType = Object.fromEntries(CLAIM_TYPE_KEYS.map((c) => [c, emptyCell()])) as Record<
    ClaimType,
    RateCell
  >;
  const negativeByReason = Object.fromEntries(NEGATIVE_REASONS.map((r) => [r, 0])) as Record<
    NegativeReason,
    number
  >;
  const details: FeedbackBreakdown["details"] = [];

  for (const row of rows) {
    addTo(overall, row.sentiment);
    const verdictCell = byVerdict[row.verdict];
    if (verdictCell) addTo(verdictCell, row.sentiment);
    addTo(bySource[row.inferenceSource], row.sentiment);
    const typeCell = byClaimType[row.claimType];
    if (typeCell) addTo(typeCell, row.sentiment);

    if (row.sentiment === "negative" && row.reason) {
      negativeByReason[row.reason] += 1;
      const text = (row.detail ?? "").trim();
      if (text.length > 0) {
        details.push({ verdict: row.verdict, reason: row.reason, detail: text });
      }
    }
  }

  return { overall, byVerdict, bySource, byClaimType, negativeByReason, details };
}

/**
 * The share of negative feedback that is a claim about the verdict.
 *
 * This is the number that decides whether a 👎 pile is an accuracy problem or a
 * presentation problem. It is reported separately from any accuracy metric so
 * the two can never be confused.
 */
export function accuracySignalShare(breakdown: FeedbackBreakdown): number | null {
  const totalNegative = NEGATIVE_REASONS.reduce((sum, r) => sum + breakdown.negativeByReason[r], 0);
  if (totalNegative === 0) return null;
  const signals =
    breakdown.negativeByReason.verdict_incorrect + breakdown.negativeByReason.evidence_insufficient;
  return signals / totalNegative;
}
