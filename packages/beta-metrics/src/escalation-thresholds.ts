import { CLAIM_TYPES, type ClaimType } from "./verdict-feedback.js";

/**
 * 4.4.5 — per-claim-type escalation thresholds.
 *
 * ── THE BUG THIS FILE EXISTS TO PREVENT ───────────────────────────────────
 *
 * 4.4.5 says: "The client parses the JSON and uses the claim-type-specific
 * threshold. `cloud_escalation_min_confidence` key type remains string
 * (JSON-encoded)."
 *
 * and shows:
 *
 *     const thresholds = JSON.parse(remoteConfig.getString('cloud_escalation_min_confidence'));
 *     const threshold = thresholds[claim.claimType] ?? thresholds.default;
 *     const shouldEscalate = abstractionConfidence < threshold;
 *
 * The client-side snippet is correct. The `readValues` call that already exists
 * in this repo is not — it reads the same key with `getNumber`:
 *
 *     cloud_escalation_min_confidence: getNumber(rc, "cloud_escalation_min_confidence")
 *
 * Firebase's number getter does not throw on a non-numeric value. It returns
 * **0**. Verified against three independent sources (firebase-ios-sdk issue
 * #6188; react-native-firebase docs; nativescript-firebase docs): "if the value
 * is not numeric, the value will be 0".
 *
 * So the deployment sequence the spec describes —
 *
 *   1. ship v1: key is NUMBER, value "0.7"      -> works
 *   2. deploy v2: key becomes STRING, value '{"default":0.7,...}'
 *   3. old clients still running: getNumber('{"default":...}') -> 0
 *   4. new clients: JSON.parse works
 *
 * — silently disables escalation for every client on step 3, and does so with
 * `0 < confidence` never true, no error, and a TypeScript type that says
 * `number` so nothing complains. The escalation path that Stage 1's confidence
 * gating depends on just stops happening. A claim the on-device model was
 * unsure about is never sent to the juror, so it gets whatever verdict the
 * weaker model produced, and nobody finds out.
 *
 * ── THE FIX, IN THREE PARTS ───────────────────────────────────────────────
 *
 * 1. **Read with `getString`, never `getNumber`.** The value type is metadata;
 *    the getters still coerce, and coercion of JSON to number is 0.
 *
 * 2. **Accept BOTH shapes.** A bare number string (`"0.7"`) is the legacy
 *    single-value shape and every client in the field has it cached. Treating
 *    it as `{ default: 0.7 }` is the migration, and it must be explicit rather
 *    than an accident of parsing.
 *
 * 3. **Never let a malformed config disable escalation.** An unparseable value
 *    falls back to the compiled-in default, per-field, the same way
 *    `remote-config.ts` already handles every other key. A config typo must not
 *    be able to turn off a safety path.
 */

/*
 * `CLAIM_TYPES` and `ClaimType` are imported from `verdict-feedback.ts` rather
 * than redeclared.
 *
 * This package has NO dependencies by design — it is the measurement instrument
 * and must be runnable from a bare node process. `verdict-feedback.ts` already
 * pins the five claim types against the same closed set `shared-types` uses, and
 * a second copy here would be a second thing to keep in sync.
 */

/** The shape 4.4.5 wants in Remote Config. */
export interface EscalationThresholds {
  default: number;
  completion: number;
  test_result: number;
  review_status: number;
  deployment: number;
  other: number;
}

/**
 * The shipped defaults.
 *
 * These are 4.4.5's example values, which are plausible — `test_result` lowest,
 * because a failing test is mechanically checkable and the on-device model
 * usually gets it; `deployment` highest, because "deployed to staging" has no
 * evidence atom to cite and the weaker model guesses.
 *
 * They are NOT tuned. Tuning requires override data that does not exist yet
 * (see `tuneThresholds`), and shipping guessed numbers as if measured would be
 * the same dishonesty as 4.1's `[NO DATA]` slots.
 */
export const DEFAULT_THRESHOLDS: EscalationThresholds = {
  default: 0.7,
  completion: 0.65,
  test_result: 0.5,
  review_status: 0.75,
  deployment: 0.8,
  other: 0.7,
};

export type ThresholdParse =
  | { ok: true; thresholds: EscalationThresholds; shape: "object" | "legacy_number" }
  | { ok: false; reason: string; thresholds: EscalationThresholds };

/**
 * Parses whatever Remote Config actually handed us.
 *
 * `raw` is a string because every Remote Config value is a string on the wire,
 * regardless of its declared value type. Passing a `getValue()` result through
 * `.asString()` and parsing here keeps one implementation for both the legacy
 * NUMBER parameter and the new JSON one.
 */
export function parseThresholds(
  raw: string | null | undefined,
  fallback: EscalationThresholds = DEFAULT_THRESHOLDS
): ThresholdParse {
  if (raw == null || raw.trim().length === 0) {
    return { ok: false, reason: "empty", thresholds: fallback };
  }

  const trimmed = raw.trim();

  /*
   * The legacy shape: a bare number.
   *
   * This is what every deployed client has cached RIGHT NOW, and what the
   * template ships before the migration. It means "one threshold for
   * everything", which is exactly `default`.
   */
  const asNumber = Number(trimmed);
  if (Number.isFinite(asNumber)) {
    if (asNumber < 0 || asNumber > 1) {
      return { ok: false, reason: "number out of range", thresholds: fallback };
    }
    return {
      ok: true,
      shape: "legacy_number",
      thresholds: fillMissing({ default: asNumber }, fallback),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: "not a number and not JSON", thresholds: fallback };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "JSON is not an object", thresholds: fallback };
  }

  const record = parsed as Record<string, unknown>;
  const present: Partial<EscalationThresholds> = {};

  for (const key of ["default", ...CLAIM_TYPES] as const) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) {
      present[key] = value;
    }
    /*
     * A bad value for ONE claim type is dropped, not fatal: the other five
     * still apply and the bad one inherits `default`. Refusing the whole object
     * would mean a single typo reverts every tuned threshold at once.
     */
  }

  if (Object.keys(present).length === 0) {
    return { ok: false, reason: "no usable threshold keys", thresholds: fallback };
  }

  return { ok: true, shape: "object", thresholds: fillMissing(present, fallback) };
}

function fillMissing(
  present: Partial<EscalationThresholds>,
  fallback: EscalationThresholds
): EscalationThresholds {
  /*
   * `default` is resolved FIRST, then each claim type falls back to it, then to
   * the compiled-in value. That order is what makes a partial object useful —
   * `{"default":0.6}` legitimately means "raise everything to 0.6".
   */
  const resolvedDefault = present.default ?? fallback.default;
  return {
    default: resolvedDefault,
    completion: present.completion ?? resolvedDefault,
    test_result: present.test_result ?? resolvedDefault,
    review_status: present.review_status ?? resolvedDefault,
    deployment: present.deployment ?? resolvedDefault,
    other: present.other ?? fallback.other,
  };
}

/** The threshold that applies to a specific claim. */
export function thresholdFor(
  thresholds: EscalationThresholds,
  claimType: ClaimType | string
): number {
  if ((CLAIM_TYPES as readonly string[]).includes(claimType)) {
    return thresholds[claimType as ClaimType];
  }
  /*
   * An unknown claim type — a new enum member deployed before this client
   * updated — gets `default`, not `other`. `other` is a real category meaning
   * "this claim fits none of the five"; a type we simply do not know yet is a
   * version skew, and the conservative knob is the general one.
   */
  return thresholds.default;
}

/**
 * The threshold for a RUN, from the claim types it produced.
 *
 * ── THE MISMATCH IN 4.4.5's MODEL, AND HOW IT IS RESOLVED ─────────────────
 *
 * 4.4.5 says:
 *
 *     const threshold = thresholds[claim.claimType] ?? thresholds.default;
 *     const shouldEscalate = abstractionConfidence < threshold;
 *
 * That is per-CLAIM, but `abstractionConfidence` is per-RUN: Stage 1 produces
 * one abstraction for the whole handoff, with one confidence, and many claims
 * of different types hanging off it. There is no `claim` in scope at the moment
 * the escalation decision is made — the decision happens once, for the run.
 *
 * So the spec's snippet cannot be applied as written. Something has to collapse
 * N claim types to one threshold, and the choice is not neutral:
 *
 * **MAX** — escalate if ANY claim type present would escalate. More cloud calls,
 * fewer missed escalations.
 *
 * MIN would be the cost-saving choice and it is wrong here: a run containing one
 * `deployment` claim (threshold 0.8) and three `test_result` claims (0.5) has a
 * claim whose evidence base is weakest — "deployed to staging" has no atom it
 * can cite. Taking the minimum would keep that claim on-device at confidence
 * 0.6, which is exactly the case the juror exists for.
 *
 * The asymmetry is the argument: an unnecessary cloud call costs a fraction of a
 * cent, and a wrongly-kept local verdict costs a wrong accusation in someone's
 * PR review.
 *
 * MAX is also stable under the thing that would make MIN dangerous: as claims
 * are added, MAX only moves toward more escalation, never less.
 */
export function escalationThresholdForRun(
  thresholds: EscalationThresholds,
  claimTypes: readonly (ClaimType | string)[]
): number {
  if (claimTypes.length === 0) return thresholds.default;
  let max = 0;
  for (const claimType of claimTypes) {
    const t = thresholdFor(thresholds, claimType);
    if (t > max) max = t;
  }
  return max;
}

/**
 * The escalation decision itself.
 *
 * Strictly-less-than, matching the existing `escalationMinConfidence` semantics
 * in `buildVerdictRequests`: confidence EQUAL to the threshold does not
 * escalate. Pinned by a test because the boundary decides real cloud spend.
 */
export function shouldEscalate(
  abstractionConfidence: number,
  thresholds: EscalationThresholds,
  claimType: ClaimType | string
): boolean {
  return abstractionConfidence < thresholdFor(thresholds, claimType);
}

/* ------------------------------------------------------------------ */
/* Tuning                                                              */
/* ------------------------------------------------------------------ */

/** One claim type's observed override behaviour at a threshold. */
export interface ThresholdObservation {
  claimType: ClaimType;
  /** Claims whose abstraction confidence was ABOVE the current threshold. */
  aboveThreshold: { total: number; overridden: number };
  /** Claims whose abstraction confidence was AT OR BELOW it. */
  belowThreshold: { total: number; overridden: number };
}

/**
 * The minimum sample before a threshold moves.
 *
 * Per bucket, per claim type. Thirty is not a statistical guarantee — it is the
 * point below which a single unusual week can move a rate by double digits. The
 * cost of waiting is a slightly-wrong threshold for a month; the cost of moving
 * early is a threshold fitted to noise that then persists.
 */
export const MIN_TUNING_SAMPLE = 30;

/**
 * The two bars 4.4.5 describes in words but does not give numbers for.
 *
 * The spec's rules are:
 *   - "If override rate is HIGH for a claim type even when confidence is high,
 *      that claim type's threshold should be RAISED (escalate more)."
 *   - "If override rate is LOW even when confidence is low, that claim type's
 *     threshold can be LOWERED (escalate less, save cloud costs)."
 *
 * "High" and "low" have to become numbers somewhere. They are here, and the
 * reasoning matters because these two constants decide real behaviour:
 *
 * ABOVE_WRONG_BAR = 0.20
 *   One confident claim in five being overridden by a human means confidence is
 *   not carrying information. Below 20%, a confident claim is mostly right and
 *   escalating all of them to the expensive model would be spending to fix a
 *   problem that is not happening.
 *
 * BELOW_RIGHT_BAR = 0.10
 *   When fewer than one in ten unconfident claims is overridden, the
 *   low-confidence band is ALSO mostly right — so escalating it buys little.
 *   Under 10% is the point where "just accept the on-device verdict" starts
 *   being the cheaper good answer.
 *
 * These are judgement calls with no data behind them, which is stated rather
 * than dressed up: the codebase has no override history yet. Re-tune them once
 * `tuneThresholds` has a month of real output.
 */
export const ABOVE_WRONG_BAR = 0.2;
export const BELOW_RIGHT_BAR = 0.1;

/** One step of the threshold, per tuning run. */
export const THRESHOLD_STEP = 0.05;

export interface ThresholdAdjustment {
  claimType: ClaimType;
  current: number;
  suggested: number | null;
  /** Why it moved, or why it did not. */
  reason: string;
  aboveRate: number | null;
  belowRate: number | null;
}

/**
 * 4.4.5's tuning rule, made executable.
 *
 * ── THE MISTAKE THIS FUNCTION MADE FIRST, AND WHY IT IS RECORDED ──────────
 *
 * The first version triggered on the RELATIVE comparison "above-rate is not
 * lower than below-rate", framing it as "the threshold is not separating
 * confident claims from unconfident ones". A test caught it: with a 30%
 * override rate above and 5% below, that condition was satisfied — 30 >= 5 — so
 * it RAISED the threshold on a claim type whose threshold was working
 * perfectly. The rates differing is evidence the threshold works, not evidence
 * it does not.
 *
 * The rule is about absolute rates: 30% of confident claims being wrong is bad
 * on its own terms, regardless of what the unconfident band did.
 *
 * Returned adjustments are SUGGESTIONS. Nothing here writes to Remote Config;
 * that is a human action on a monthly cadence, per the spec.
 */
export function tuneThresholds(
  observations: ThresholdObservation[],
  current: EscalationThresholds
): ThresholdAdjustment[] {
  return observations.map((obs) => {
    const aboveTotal = obs.aboveThreshold.total;
    const belowTotal = obs.belowThreshold.total;
    const base = {
      claimType: obs.claimType,
      current: current[obs.claimType],
      aboveRate: aboveTotal === 0 ? null : obs.aboveThreshold.overridden / aboveTotal,
      belowRate: belowTotal === 0 ? null : obs.belowThreshold.overridden / belowTotal,
    };

    if (aboveTotal < MIN_TUNING_SAMPLE || belowTotal < MIN_TUNING_SAMPLE) {
      return {
        ...base,
        suggested: null,
        reason: `insufficient sample (${aboveTotal} above, ${belowTotal} below; need ${MIN_TUNING_SAMPLE} each)`,
      };
    }

    const aboveRate = base.aboveRate as number;
    const belowRate = base.belowRate as number;

    /*
     * Raise: confident claims are wrong too often. Confidence is not carrying
     * information for this claim type, so send more of them to the juror.
     */
    if (aboveRate > ABOVE_WRONG_BAR) {
      const next = Math.min(1, round2(base.current + THRESHOLD_STEP));
      if (next === base.current) {
        return { ...base, suggested: null, reason: "already at maximum (1.0)" };
      }
      return {
        ...base,
        suggested: next,
        reason: `confident claims are overridden ${pct(aboveRate)} of the time (bar: ${pct(ABOVE_WRONG_BAR)}) — raise`,
      };
    }

    /*
     * Lower: escalation is not buying accuracy. Both bands are mostly right, so
     * the extra cloud calls for low-confidence claims are not earning their
     * cost.
     */
    if (belowRate <= BELOW_RIGHT_BAR) {
      if (base.current === 0) {
        return { ...base, suggested: null, reason: "already at minimum (0)" };
      }
      const next = Math.max(0, round2(base.current - THRESHOLD_STEP));
      return {
        ...base,
        suggested: next,
        reason: `even unconfident claims are overridden only ${pct(belowRate)} of the time — lower`,
      };
    }

    return {
      ...base,
      suggested: null,
      reason: `rates (${pct(aboveRate)} above, ${pct(belowRate)} below) are inside both bars — hold`,
    };
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(0)}%`;
}
