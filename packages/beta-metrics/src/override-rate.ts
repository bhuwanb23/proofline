/**
 * 3.3.4 — the override rate, computed from claim records.
 *
 * In production this is the primary quality metric: it measures on real
 * handoffs what the Phase 2 prompt evaluation measured on an annotated dataset.
 *
 * ── THE SPEC'S DEFINITION IS NOT COMPUTABLE AS WRITTEN ─────────────────────
 *
 * The spec says:
 *
 *     Override Rate = (number of human-override Firestore updates)
 *                   / (total number of AI-generated verdicts)
 *
 * and instructs a daily Cloud Function to count claims whose `verdictSource`
 * changed `cloud` → `human_override` in the last 7 days, divided by "total
 * claims created in the same period".
 *
 * Three things go wrong with that, and each one biases the number:
 *
 * 1. UPDATES ARE NOT CLAIMS. A user who overrides a verdict, reconsiders, and
 *    overrides it again produces two "human-override updates" for one claim.
 *    The rate can exceed 100%, which is the kind of result that gets quietly
 *    capped in a dashboard and hides a bug. This module counts CLAIMS whose
 *    current source is `human_override`, so a claim contributes at most once.
 *
 * 2. THE DENOMINATOR INCLUDES CLAIMS THAT WERE NEVER GRADED. "Total claims
 *    created" includes claims whose classification is still running, or failed,
 *    or was lost — `verdictSource` null. Those are not AI-generated verdicts and
 *    they dilute the rate toward zero, flattering the number exactly when the
 *    system is struggling. Only `verdictSource != null` claims count.
 *
 * 3. THE TWO WINDOWS ARE DIFFERENT WINDOWS. "Overridden in the last 7 days"
 *    over "created in the last 7 days" mixes cohorts: a claim created on day 1
 *    and overridden on day 9 lands in the numerator and not the denominator.
 *    When usage grows the rate reads low; when usage shrinks it reads high. This
 *    module cohorts by `createdAt` on BOTH sides — a claim is either in the
 *    period or it is not, and it is on exactly one side of the fraction.
 *
 * The correction is not a technicality. An override rate that reads 14% during
 * a usage spike and 26% during a lull, for an unchanged product, would send
 * someone to re-tune a prompt that was never the problem.
 *
 * ── WHAT THIS METRIC CANNOT TELL YOU ───────────────────────────────────────
 *
 * An override is a signal that a person disagreed with a verdict. It is NOT
 * proof the verdict was wrong. Users override correct verdicts for reasons of
 * wording, of context we could not see, and occasionally of preference. So this
 * is a leaky proxy for inaccuracy, and `JudgedClaim` in `accuracy.ts` remains
 * the only ground truth. The two must be reported side by side and never
 * combined — see docs/29 §4.
 */

export type OverrideVerdict = "SUPPORTED" | "UNSUPPORTED" | "CONTRADICTED" | "STALE" | "UNKNOWN";

export type OverrideClaimType =
  | "completion"
  | "test_result"
  | "review_status"
  | "deployment"
  | "other";

export type VerdictSource = "cloud" | "human_override";

/**
 * The fields of one claim this metric needs, and nothing else.
 *
 * Deliberately not `ClaimDoc`: that schema carries evidence text and atom
 * citations, none of which belong in a metrics function, and accepting it would
 * make this untestable without constructing a full document.
 */
export interface ClaimRecord {
  claimId: string;
  claimType: OverrideClaimType;
  /** The verdict currently shown. Null before classification. */
  verdict: OverrideVerdict | null;
  /** Who produced the current verdict. Null before classification. */
  verdictSource: VerdictSource | null;
  /** The AI's verdict, preserved when a human overrode it. */
  originalVerdict: OverrideVerdict | null;
  /** ISO-8601. The cohort key — see note 3 above. */
  createdAt: string;
}

/**
 * Below this many graded claims in a bucket, the rate is reported but marked.
 *
 * With fifty teams, a claim type can easily have four claims in a week. A
 * 25% rate on four claims is one overridden claim and three that were fine, and
 * printing it next to a 22%-on-400 rate invites a comparison that means nothing.
 * The number is not suppressed — suppressing data is its own dishonesty — it is
 * labelled.
 */
export const MIN_CONFIDENT_SAMPLE = 30;

export interface RateBucket {
  /** Claims contributing to this bucket: graded, created in the window. */
  eligible: number;
  /** Of those, how many carry a human override now. */
  overridden: number;
  /**
   * overridden / eligible, or null at zero eligible.
   *
   * Null, not 0. A bucket with no data has an UNKNOWN rate; reporting 0% makes
   * a new claim type look perfect and a retired one look like a catastrophe,
   * and the fix people reach for is to delete the bucket from the chart.
   */
  rate: number | null;
  /** False when `eligible` is below `MIN_CONFIDENT_SAMPLE`. */
  confident: boolean;
}

export interface OverrideRateResult {
  /** The whole period, all buckets combined. */
  overall: RateBucket;
  byClaimType: Record<OverrideClaimType, RateBucket>;
  /** Grouped by the verdict the AI ORIGINALLY produced. See `aiVerdictOf`. */
  byAiVerdict: Record<OverrideVerdict, RateBucket>;
  /**
   * Transition pairs, e.g. `"SUPPORTED->UNSUPPORTED": 12`.
   *
   * Only for overridden claims. This is the breakdown that actually names a
   * failure mode: "we say SUPPORTED and they say UNSUPPORTED" is a prompt
   * problem, while a scattered spread of transitions is an evidence-extraction
   * problem. Sorted by count, descending.
   */
  transitions: { transition: string; count: number }[];
  /**
   * The most-overridden claim type, or null when every type is at zero
   * eligible — which is a real state in week 1 and must not be reported as
   * "completion, 0%".
   */
  worstClaimType: OverrideClaimType | null;
  /** The most-overridden original verdict, same null rule. */
  worstAiVerdict: OverrideVerdict | null;
  /** The window this was computed over, echoed for the stored document. */
  window: { from: string; to: string };
}

/**
 * The verdict the AI produced.
 *
 * For an overridden claim the current `verdict` is the HUMAN's, and grouping by
 * it would answer the wrong question — "which verdict do people replace things
 * with" rather than "which verdict of ours gets replaced", which is the one the
 * spec asks. `originalVerdict` is preserved by the override path for exactly
 * this reason.
 */
export function aiVerdictOf(claim: ClaimRecord): OverrideVerdict | null {
  if (claim.verdictSource === "human_override") return claim.originalVerdict;
  return claim.verdict;
}

/** True when the claim has a verdict from some source — i.e. it was graded. */
function isGraded(claim: ClaimRecord): boolean {
  return claim.verdictSource !== null && claim.verdict !== null;
}

const CLAIM_TYPES: OverrideClaimType[] = [
  "completion",
  "test_result",
  "review_status",
  "deployment",
  "other",
];

const VERDICTS: OverrideVerdict[] = [
  "SUPPORTED",
  "UNSUPPORTED",
  "CONTRADICTED",
  "STALE",
  "UNKNOWN",
];

/** Folds the raw counts into a bucket, applying the null-at-zero rule. */
function toBucket(eligible: number, overridden: number): RateBucket {
  return {
    eligible,
    overridden,
    rate: eligible === 0 ? null : overridden / eligible,
    confident: eligible >= MIN_CONFIDENT_SAMPLE,
  };
}

/**
 * Computes the override rate over a closed time window.
 *
 * `from` inclusive, `to` exclusive — half-open so that a daily job running at
 * 00:00 boundaries cannot count the boundary claim twice in consecutive runs.
 *
 * Both bounds are ISO strings and are compared as parsed instants, not as
 * strings, because a mix of `Z` and `+05:30` offsets would sort wrongly under
 * string comparison and silently drop claims from the window.
 */
export function computeOverrideRate(
  claims: readonly ClaimRecord[],
  window: { from: string; to: string }
): OverrideRateResult {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  if (Number.isNaN(from) || Number.isNaN(to)) {
    throw new Error("computeOverrideRate: window bounds must be ISO-8601 instants");
  }
  if (from >= to) {
    throw new Error("computeOverrideRate: window start must precede its end");
  }

  const byClaimType = Object.fromEntries(
    CLAIM_TYPES.map((t) => [t, { eligible: 0, overridden: 0 }])
  ) as Record<OverrideClaimType, { eligible: number; overridden: number }>;

  const byAiVerdict = Object.fromEntries(
    VERDICTS.map((v) => [v, { eligible: 0, overridden: 0 }])
  ) as Record<OverrideVerdict, { eligible: number; overridden: number }>;

  const transitionCounts = new Map<string, number>();

  let eligible = 0;
  let overridden = 0;

  for (const claim of claims) {
    const at = Date.parse(claim.createdAt);
    if (Number.isNaN(at)) continue;
    if (at < from || at >= to) continue;
    /* Ungraded claims are not AI-generated verdicts. See note 2. */
    if (!isGraded(claim)) continue;

    const isOverride = claim.verdictSource === "human_override";
    eligible += 1;
    if (isOverride) overridden += 1;

    byClaimType[claim.claimType].eligible += 1;
    if (isOverride) byClaimType[claim.claimType].overridden += 1;

    const aiVerdict = aiVerdictOf(claim);
    if (aiVerdict !== null) {
      byAiVerdict[aiVerdict].eligible += 1;
      if (isOverride) byAiVerdict[aiVerdict].overridden += 1;
    }

    if (isOverride && aiVerdict !== null && claim.verdict !== null) {
      const key = `${aiVerdict}->${claim.verdict}`;
      transitionCounts.set(key, (transitionCounts.get(key) ?? 0) + 1);
    }
  }

  const claimTypeBuckets = Object.fromEntries(
    CLAIM_TYPES.map((t) => [t, toBucket(byClaimType[t].eligible, byClaimType[t].overridden)])
  ) as Record<OverrideClaimType, RateBucket>;

  const aiVerdictBuckets = Object.fromEntries(
    VERDICTS.map((v) => [v, toBucket(byAiVerdict[v].eligible, byAiVerdict[v].overridden)])
  ) as Record<OverrideVerdict, RateBucket>;

  /*
   * "Worst" means highest rate AMONG BUCKETS WITH DATA, and ties break toward
   * the larger sample. Breaking a tie the other way would let a 1-of-2 bucket
   * outrank a 40-of-300 one and send the prompt work to the wrong place.
   */
  const worstOf = <K extends string>(
    buckets: Record<K, RateBucket>,
    keys: readonly K[]
  ): K | null => {
    let best: K | null = null;
    let bestRate = -1;
    let bestEligible = -1;
    for (const key of keys) {
      const b = buckets[key];
      if (b.rate === null) continue;
      if (b.rate > bestRate || (b.rate === bestRate && b.eligible > bestEligible)) {
        best = key;
        bestRate = b.rate;
        bestEligible = b.eligible;
      }
    }
    return best;
  };

  return {
    overall: toBucket(eligible, overridden),
    byClaimType: claimTypeBuckets,
    byAiVerdict: aiVerdictBuckets,
    transitions: [...transitionCounts.entries()]
      .map(([transition, count]) => ({ transition, count }))
      .sort((a, b) => b.count - a.count || a.transition.localeCompare(b.transition)),
    worstClaimType: worstOf(claimTypeBuckets, CLAIM_TYPES),
    worstAiVerdict: worstOf(aiVerdictBuckets, VERDICTS),
    window: { from: window.from, to: window.to },
  };
}

/* ------------------------------------------------------------------ */
/* The Phase 3 gate                                                    */
/* ------------------------------------------------------------------ */

/** Below this, the override rate is acceptable for beta. */
export const OVERRIDE_RATE_TARGET = 0.2;

export type GateVerdict = "pass" | "fail" | "insufficient_data";

/**
 * Compares the overall rate against the 20% target.
 *
 * `insufficient_data` is a third outcome rather than folding into `pass`.
 * A beta that has graded nine claims has not demonstrated a 15% override rate;
 * it has demonstrated nothing, and calling that a pass is how a gate becomes
 * decorative. The spec's escalation procedure — break down by type, run the
 * failure mode against the prompt dataset, bump Remote Config — should not be
 * triggered by nine claims either.
 */
export function overrideGate(overall: RateBucket): GateVerdict {
  if (overall.rate === null || !overall.confident) return "insufficient_data";
  return overall.rate < OVERRIDE_RATE_TARGET ? "pass" : "fail";
}

/* ------------------------------------------------------------------ */
/* The weekly Discord post                                             */
/* ------------------------------------------------------------------ */

/**
 * Formats the Monday `#roadmap` post.
 *
 * The spec asks for this by name, and the reason is worth keeping: a number
 * that only ever appears in a decision document at week 8 is a number nobody
 * can see moving. Posted weekly, 28% → 22% → 17% shows beta users their reports
 * did something.
 *
 * That also means the post must never round away the denominator. "Override
 * rate: 14%" is unfalsifiable; "14% — 9 of 64 verdicts, 3 teams" can be
 * argued with, and an argued-with number is the point.
 */
export function formatWeeklyPost(result: OverrideRateResult): string {
  const { overall } = result;
  const gate = overrideGate(overall);

  if (overall.rate === null) {
    return "**Override rate:** no graded claims this week. Nothing to report yet — the number appears once verdicts start landing.";
  }

  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    `**Override rate: ${pct(overall.rate)}** — ${overall.overridden} of ${overall.eligible} AI verdicts corrected by a human.`,
    `Target: under ${pct(OVERRIDE_RATE_TARGET)}. Status: ${gate === "pass" ? "within target" : "above target"}.`,
  ];

  if (!overall.confident) {
    lines.push(
      `_Low sample (${overall.eligible} claims, under ${MIN_CONFIDENT_SAMPLE}) — direction only, not a verdict._`
    );
  }

  if (result.worstClaimType) {
    const b = result.byClaimType[result.worstClaimType];
    if (b.rate !== null && b.overridden > 0) {
      lines.push(
        `Most corrected claim type: \`${result.worstClaimType}\` at ${pct(b.rate)} (${b.overridden}/${b.eligible}).`
      );
    }
  }

  const top = result.transitions[0];
  if (top) {
    lines.push(`Most common correction: \`${top.transition}\` ×${top.count}.`);
  }

  return lines.join("\n");
}
