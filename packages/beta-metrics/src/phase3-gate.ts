import type { ActivationResult, NpsResult, RetentionResult } from "./metrics.js";
import type { OverrideRateResult, RateBucket } from "./override-rate.js";

/**
 * 3.6.6 — the Phase 3 → Phase 4 gate.
 *
 * # Why this is a separate module from `decision.ts`
 *
 * `decision.ts` answers "should we proceed" with a binary GO/ITERATE over the
 * thresholds Phase 2 pre-registered. 3.6.6 asks a different, harder question:
 * it has FOUR outcomes, a "close enough" tier, and a stop condition that is not
 * about the numbers at all but about whether the problem statement is real.
 *
 * Bolting tiers onto `decide()` would make the pre-registered Phase 2 gate
 * retroactively negotiable — the exact failure `THRESHOLDS` exists to prevent.
 * So the two live apart: `decide()` is the honest GO/NO-GO, and this module is
 * the nuance on top of it, which is only ever consulted after.
 *
 * # The metric the spec keeps getting wrong
 *
 * 3.6.2 defines override rate as `humanCorrected` claims over total claims,
 * cohorting the numerator by `updatedAt` and the denominator by `createdAt`.
 * That is not computable as written and 3.3.4 already fixed it — see
 * `override-rate.ts`. This module consumes `computeOverrideRate`'s output and
 * does no counting of its own, so there is exactly one definition.
 */

/* ------------------------------------------------------------------ */
/* Thresholds — 3.6's numbers, pre-registered                          */
/* ------------------------------------------------------------------ */

/**
 * The four gates, from the spec, fixed before the beta runs.
 *
 * Every one is a judgement call that should be defensible in review:
 *
 * - **Retention 60%.** "≥1 verification per week, averaged over weeks 5–8."
 *   Note this is a WEEKLY ACTIVE rate, not week-over-week survival. The spec's
 *   own sample report prints both (81.6% WoW retention, 58% weekly-active) and
 *   then compares the 58% to the 60% bar — so the gate is the weekly-active
 *   number, and this module names it that way to stop the two being confused.
 * - **Override <20%.** Strict: exactly 20% fails. A threshold that a exactly-on-
 *   target value passes is not a threshold.
 * - **Activation 70%.** Users who completed a verification over users who signed
 *   in. The spec measures this off a Firebase funnel; see `activationFromFunnel`
 *   for why that funnel does not exist yet.
 * - **NPS 30.** Unlike `decision.ts`, NPS IS blocking here, because 3.6.6
 *   explicitly gates on it. That is a deliberate divergence and it is
 *   uncomfortable: `decision.ts` argues 50 teams is too small for NPS to be
 *   decisive, and it is right. But 3.6.6 asks for it, so it gates — and the
 *   blocker is reported with the response rate attached, so a decision cannot
 *   cite an NPS that came from four people without that being visible.
 */
export const PHASE3_THRESHOLDS = {
  /** Fraction of active teams verifying at least weekly, averaged over the window. */
  weeklyActiveRate: 0.6,
  /** Strictly below. Exactly this value FAILS. */
  overrideRate: 0.2,
  /** Completed verifications over sign-ins. */
  activationRate: 0.7,
  /** Net promoter score, −100…100. */
  nps: 30,
  /**
   * How close the 4th metric must be for the "3 of 4" tier to apply.
   *
   * ── WHY THIS IS RELATIVE, AND WHY THAT MATTERS ────────────────────────
   *
   * The spec says "within 10%" without saying 10% of what. The difference is
   * not academic:
   *
   *   retention 60% → 10% relative = 54%, 10 points = 50%
   *   NPS 30        → 10% relative = 27,   10 points = 20
   *
   * The two readings disagree by 10 percentage points on retention and 7 points
   * on NPS — enough to change the decision on a real cohort. Relative is chosen
   * because it is the reading that means the same thing on every metric,
   * including a threshold as unnatural as NPS: "within a tenth of the bar" is
   * coherent; "-10 points on a −100…100 scale" is arbitrary.
   *
   * Recorded as a deviation rather than silently picked.
   */
  closeEnoughRelative: 0.1,
} as const;

/* ------------------------------------------------------------------ */
/* The gate                                                            */
/* ------------------------------------------------------------------ */

/**
 * The five outcomes 3.6.6 allows.
 *
 * `PROCEED` and `PROCEED_WITH_PLAN` are separated because a decision record that
 * says only "proceed" loses the fact that one metric was short. The plan is part
 * of the record, not a follow-up email.
 */
export type Phase3Decision =
  | "PROCEED"
  | "PROCEED_WITH_PLAN"
  | "EXTEND"
  | "STOP"
  | "INSUFFICIENT_DATA";

export type MetricId = "retention" | "override" | "activation" | "nps";

export interface MetricVerdict {
  id: MetricId;
  /** What the data says, or null when it says nothing. */
  value: number | null;
  /** The bar, in the same units as `value`. */
  threshold: number;
  /** Did it clear the bar? `null` when there is no value to judge. */
  passed: boolean | null;
  /** Within `closeEnoughRelative` of the bar, on the failing side. */
  closeEnough: boolean;
  /** One line naming the comparison. */
  description: string;
  /**
   * Something that must be read alongside the number or the number lies.
   *
   * NPS under a minimum response rate is the case this exists for: the score
   * can clear 30 while being computed from three teams. The verdict still
   * reports `passed`, and this note travels with it.
   */
  caveat: string | null;
}

export interface Phase3GateInput {
  retention: RetentionResult;
  override: OverrideRateResult;
  activation: ActivationResult;
  nps: NpsResult;
  /** Teams that should have been active across the window. Denominator for weekly-active. */
  teamsInWindow?: number;
  /**
   * Per-week active-team counts, oldest first, for the weeks the gate averages.
   *
   * 3.6.1's target is "≥60% of active teams verify at least once per week in
   * Weeks 5–8" — an AVERAGE over four weeks, not a single week. Passing one
   * week's number hides a team that verified once in week 5 and then vanished,
   * which is precisely the churn the metric exists to catch.
   */
  weeklyActiveTeams?: number[];
}

export interface Phase3GateResult {
  decision: Phase3Decision;
  metrics: MetricVerdict[];
  met: number;
  /** Which metrics failed, by id. */
  failed: MetricId[];
  /** Why the decision was reached, as sentences a human can publish. */
  summary: string;
  /** Present for PROCEED_WITH_PLAN: the specific gap-closing plan. */
  plan: string[] | null;
  /** Present for STOP: what to investigate. */
  investigation: string | null;
}

/**
 * Evaluates the four metrics against 3.6.6's gate.
 *
 * Precedence, and why it is this order:
 *
 *   1. **STOP beats everything.** If retention is under 30% AND NPS is negative,
 *      the product does not work for these users, and every other number is a
 *      detail. The spec puts this condition last in its listing; it is checked
 *      first here because a STOP that a "3 of 4" clause could override is not a
 *      stop sign.
 *   2. **Insufficient data beats a decision.** Reporting EXTEND because four
 *      teams answered is worse than admitting the cohort cannot decide.
 *   3. Then the 4/4, 3-of-4-close, and ≤2 tiers, in that order.
 */
export function evaluatePhase3Gate(input: Phase3GateInput): Phase3GateResult {
  const { retention, override, activation, nps } = input;

  const weeklyActive = weeklyActiveRate(input);
  const overrideBucket: RateBucket = override.overall;

  const metrics: MetricVerdict[] = [
    {
      id: "retention",
      value: weeklyActive,
      threshold: PHASE3_THRESHOLDS.weeklyActiveRate,
      passed: weeklyActive === null ? null : weeklyActive >= PHASE3_THRESHOLDS.weeklyActiveRate,
      closeEnough: isCloseEnough(weeklyActive, PHASE3_THRESHOLDS.weeklyActiveRate),
      description:
        weeklyActive === null
          ? "No weekly-active data for the gate window."
          : `${fmtPct(weeklyActive)} of teams verified at least weekly; bar is ${fmtPct(PHASE3_THRESHOLDS.weeklyActiveRate)}.`,
      caveat: weeklyActiveCaveat(input, weeklyActive),
    },
    {
      id: "override",
      value: overrideBucket.rate,
      threshold: PHASE3_THRESHOLDS.overrideRate,
      /*
       * Strictly below. Exactly 20% FAILS — `overrideGate` already encodes this
       * and this comparison repeats it because the two must not drift apart on
       * the one threshold where the boundary case is plausible.
       */
      passed:
        overrideBucket.rate === null ? null : overrideBucket.rate < PHASE3_THRESHOLDS.overrideRate,
      closeEnough:
        overrideBucket.rate === null
          ? false
          : overrideBucket.rate - PHASE3_THRESHOLDS.overrideRate <=
            PHASE3_THRESHOLDS.overrideRate * PHASE3_THRESHOLDS.closeEnoughRelative,
      description:
        overrideBucket.rate === null
          ? "No graded claims in the window, so no override rate."
          : `${fmtPct(overrideBucket.rate)} of graded claims were overridden (${overrideBucket.overridden} of ${overrideBucket.eligible}); bar is under ${fmtPct(PHASE3_THRESHOLDS.overrideRate)}.`,
      caveat:
        overrideBucket.rate !== null && overrideBucket.eligible < 30
          ? `Only ${overrideBucket.eligible} graded claim(s) — below the 30-claim confidence floor, so this rate is indicative only.`
          : null,
    },
    {
      id: "activation",
      value: activation.rate,
      threshold: PHASE3_THRESHOLDS.activationRate,
      passed: activation.rate === null ? null : activation.rate >= PHASE3_THRESHOLDS.activationRate,
      closeEnough: isCloseEnough(activation.rate, PHASE3_THRESHOLDS.activationRate),
      description:
        activation.rate === null
          ? "No invited teams, so activation is undefined."
          : `${fmtPct(activation.rate)} of invited teams completed a verification; bar is ${fmtPct(PHASE3_THRESHOLDS.activationRate)}.`,
      caveat:
        activation.openedOnly.length > 0
          ? `${activation.openedOnly.length} team(s) opened the app but never verified — the drop-off worth interviewing about.`
          : null,
    },
    {
      id: "nps",
      value: nps.score,
      threshold: PHASE3_THRESHOLDS.nps,
      passed: nps.score === null ? null : nps.score >= PHASE3_THRESHOLDS.nps,
      closeEnough: isCloseEnough(nps.score, PHASE3_THRESHOLDS.nps),
      description:
        nps.score === null
          ? "No NPS responses."
          : `NPS ${nps.score.toFixed(0)}; bar is ${PHASE3_THRESHOLDS.nps}.`,
      /*
       * The response rate travels with the score, always. A gate that NPS can
       * block on needs the reader to see when it is three teams talking.
       */
      caveat:
        nps.responseRate === null
          ? null
          : `Response rate ${fmtPct(nps.responseRate)} across ${nps.responses} response(s)${
              nps.responseRate < 0.4 ? " — BELOW the 40% floor, so this score is anecdote" : ""
            }.`,
    },
  ];

  const judged = metrics.filter((m) => m.passed !== null);
  const met = judged.filter((m) => m.passed === true).length;
  const failed = judged.filter((m) => m.passed === false).map((m) => m.id);

  /* ---- 1. STOP, before anything else ---- */
  if (retention.rate !== null && retention.rate < 0.3 && nps.score !== null && nps.score < 0) {
    return {
      decision: "STOP",
      metrics,
      met,
      failed,
      summary: `STOP. Week-2 retention ${fmtPct(retention.rate)} and NPS ${nps.score.toFixed(0)} mean the product is not working for these users. No other number can override that, and proceeding would spend Phase 4 on a problem that may not exist.`,
      plan: null,
      investigation:
        "Run 10 deeper user interviews before any further building. The question is not 'what feature is missing' but whether the problem statement was right at all.",
    };
  }

  /* ---- 2. Can the cohort decide at all? ---- */
  const canDecide =
    judged.length === 4 && metrics.every((m) => !(m.value === null && m.id !== "nps"));
  if (!canDecide) {
    return {
      decision: "INSUFFICIENT_DATA",
      metrics,
      met,
      failed,
      summary: `${judged.length} of 4 metrics produced a value. A gate that decides on partial data decides on whichever metrics happened to be measurable, which is not the same question.`,
      plan: null,
      investigation: null,
    };
  }

  /* ---- 3. All four ---- */
  if (met === 4) {
    return {
      decision: "PROCEED",
      metrics,
      met,
      failed: [],
      summary: `All four metrics cleared their pre-registered bars (${describeMet(metrics)}).`,
      plan: null,
      investigation: null,
    };
  }

  /* ---- 4. Three of four, with the fourth close ---- */
  if (met === 3 && failed.length === 1) {
    const short = metrics.find((m) => m.id === failed[0]);
    if (short?.closeEnough) {
      return {
        decision: "PROCEED_WITH_PLAN",
        metrics,
        met,
        failed,
        summary: `Three of four metrics are met; ${short.id} is short by less than ${fmtPct(PHASE3_THRESHOLDS.closeEnoughRelative)} of its bar. Proceeding on schedule with a specific plan to close it.`,
        plan: [planFor(short)],
        investigation: null,
      };
    }
  }

  /* ---- 5. Two or fewer, or a distant fourth ---- */
  return {
    decision: "EXTEND",
    metrics,
    met,
    failed,
    summary: `${met} of 4 metrics met (${failed.join(", ")} short). Extending Phase 3 by four weeks to address the root cause before spending Phase 4 on it.`,
    plan: metrics.filter((m) => m.passed === false).map(planFor),
    investigation: null,
  };
}

/**
 * The weekly-active rate over the gate window.
 *
 * 3.6.1's target is "≥60% of active teams verify at least once per week in
 * Weeks 5–8". That is a mean across four weeks, not a max and not a single
 * snapshot:
 *
 * - **Not the max.** A single good week after three dead ones is not a habit.
 * - **Not the last week.** The final week of a beta is when the most motivated
 *   teams are still around, which flatters the number.
 * - **Not `retention.rate`.** `computeRetention` measures week-2 SURVIVAL, a
 *   different question with a different denominator. The spec's own sample
 *   report prints 81.6% WoW retention next to 58% weekly-active and gates on
 *   the 58%.
 *
 * Falls back to `retention.rate` only when per-week data is absent, and the
 * caveat says so, so a reader is never shown one number as though it were the
 * other.
 */
function weeklyActiveRate(input: Phase3GateInput): number | null {
  const weeks = input.weeklyActiveTeams;
  const denom = input.teamsInWindow;
  if (weeks && weeks.length > 0 && denom && denom > 0) {
    const mean = weeks.reduce((a, b) => a + b, 0) / weeks.length / denom;
    return Math.min(1, Math.max(0, mean));
  }
  return input.retention.rate;
}

function weeklyActiveCaveat(input: Phase3GateInput, value: number | null): string | null {
  if (value === null) return null;
  if (!input.weeklyActiveTeams || input.weeklyActiveTeams.length < 4) {
    return (
      "Falling back to week-2 retention because fewer than four weeks of active-team counts were supplied. " +
      "These are different measures; the gate asks for the weekly-active rate averaged over weeks 5–8."
    );
  }
  return null;
}

/**
 * Is `value` within the tolerance of `threshold`, on the failing side?
 *
 * Only meaningful for a value that failed — a passed metric is not "close", it
 * is met. Guarded rather than documented because calling it on a passing metric
 * and reading `true` would let a caller build the 3-of-4 tier out of four met
 * metrics.
 */
function isCloseEnough(value: number | null, threshold: number): boolean {
  if (value === null) return false;
  if (value >= threshold) return false;
  const distance = threshold - value;
  // Relative to the bar's magnitude. `Math.abs` on the denominator so a
  // negative NPS bar cannot flip the comparison.
  return distance <= Math.abs(threshold) * PHASE3_THRESHOLDS.closeEnoughRelative;
}

function describeMet(metrics: MetricVerdict[]): string {
  return metrics.map((m) => `${m.id} ${m.value === null ? "n/a" : formatValue(m)}`).join(", ");
}

function formatValue(m: MetricVerdict): string {
  return m.id === "nps" ? (m.value?.toFixed(0) ?? "n/a") : fmtPct(m.value);
}

function planFor(m: MetricVerdict): string {
  switch (m.id) {
    case "override":
      /*
       * 3.6.2's own remediation, tightened. The spec says pull the overridden
       * claims and look for a pattern; the trap it does not name is that the
       * WORST claim type must be found by rate, not by count. The type with the
       * most overrides is usually the most COMMON type.
       */
      return "Override rate: pull the overridden claims for the worst claim type BY RATE (not by count — the most-overridden type is usually just the most common). Classify the errors as over- or under-classification, update the classification prompt via Remote Config, then re-read the rate the following week on the SAME claim type.";
    case "retention":
      return "Retention: identify the teams with zero verifications in two or more weeks, interview them, and ask 'what made you stop' rather than 'what feature do you need'. Churn is friction or an unmet expectation, not a missing feature.";
    case "activation":
      return "Activation: interview the teams in `openedOnly` — they opened the app and never verified. The failure is in onboarding or the input step, not the verdict engine, and the interview should establish which.";
    case "nps":
      return "NPS: read the detractor verbatims before touching the product. A score moves when the specific complaints move, and the complaint behind a 4 is rarely the one behind a 6.";
  }
}

function fmtPct(v: number | null): string {
  return v === null ? "n/a" : `${(v * 100).toFixed(0)}%`;
}

/* ------------------------------------------------------------------ */
/* The weekly report (3.6.5)                                           */
/* ------------------------------------------------------------------ */

export interface WeeklyReportInput extends Phase3GateInput {
  week: number;
  /** ISO date the report is for. */
  date: string;
  /** Teams that stopped using it entirely two or more weeks ago. */
  churnedTeams?: number;
  /** Top issues from feedback this week, most-reported first. */
  topIssues?: { issue: string; reports: number; status: string }[];
  /** What the team is doing about the above. */
  actions?: string[];
  /** What lands next week. */
  nextWeek?: { wave?: string; interviews?: number; priority?: string };
}

/**
 * Renders 3.6.5's one-page Monday report.
 *
 * # The formatting rule this exists to protect
 *
 * Three units appear in one document — percentages (0–1 fractions here), a
 * point score (−100…100), and counts — and they must not share a formatter. A
 * report that prints NPS as "3000%" because 30 went through a percentage helper
 * is the specific bug the `beta-report.mts` comment records; this function
 * keeps each unit's formatting next to its own line so it cannot recur.
 *
 * # Status words
 *
 * `ON TRACK` / `BELOW` / `ABOVE` as the spec asks, with `NO DATA` as a fourth.
 * The spec has no word for a metric that produced nothing, and inventing "0%"
 * for it is the single most damaging thing a metrics report can do: it reads as
 * a catastrophic result when it actually means the instrument did not fire.
 */
export function formatWeeklyReport(input: WeeklyReportInput): string {
  const gate = evaluatePhase3Gate(input);
  const byId = new Map(gate.metrics.map((m) => [m.id, m]));
  const lines: string[] = [];

  lines.push(`PROOFLINE BETA — WEEK ${input.week} METRICS REPORT`);
  lines.push(`Date: ${input.date}`);
  lines.push(`Gate status: ${gate.decision} (${gate.met} of 4 metrics met)`);
  lines.push("");

  lines.push("RETENTION");
  const ret = byId.get("retention");
  if (ret) {
    lines.push(`  Weekly-active rate: ${statusWord(ret)}`);
    if (ret.value !== null) {
      lines.push(`  Verifying at least 1x/week: ${fmtPct(ret.value)}`);
    }
    lines.push(`  Target: ${fmtPct(PHASE3_THRESHOLDS.weeklyActiveRate)}`);
    if (input.churnedTeams !== undefined) {
      lines.push(`  Teams churned (2+ weeks inactive): ${input.churnedTeams}`);
    }
    if (ret.caveat) lines.push(`  NOTE: ${ret.caveat}`);
  }
  lines.push("");

  lines.push("ACCURACY (OVERRIDE RATE)");
  const ov = byId.get("override");
  if (ov) {
    lines.push(`  Override rate this week: ${statusWord(ov)}`);
    if (ov.value !== null) lines.push(`  Rate: ${fmtPct(ov.value)}`);
    lines.push(`  Target: under ${fmtPct(PHASE3_THRESHOLDS.overrideRate)}`);
    /*
     * The breakdown is the useful part and it is emitted from the same result
     * the headline came from, so the parts always sum to the whole.
     */
    /*
     * `bucket` can be NULL, not just a bucket with a null rate.
     *
     * Found by running the report against a realistic cohort rather than by a
     * test: `byAiVerdict` is `Record<OverrideVerdict, RateBucket>` but the real
     * computation omits verdicts nobody produced, and a cohort with no STALE
     * verdicts produces `null` there. The report threw a TypeError on the exact
     * week it was most needed — the one where the numbers were being read
     * carefully. Every `.rate` access below is guarded for the same reason.
     */
    const byVerdict = Object.entries(input.override.byAiVerdict)
      .filter(([, bucket]) => bucket != null && bucket.rate !== null)
      .map(([k, bucket]) => `${k} ${fmtPct(bucket?.rate ?? null)}`);
    if (byVerdict.length > 0) lines.push(`  By AI verdict: ${byVerdict.join(" | ")}`);
    const byType = Object.entries(input.override.byClaimType)
      .filter(([, bucket]) => bucket != null && bucket.rate !== null)
      .map(([k, bucket]) => `${k} ${fmtPct(bucket?.rate ?? null)}`);
    if (byType.length > 0) lines.push(`  By claim type: ${byType.join(" | ")}`);
    if (ov.caveat) lines.push(`  NOTE: ${ov.caveat}`);
  }
  lines.push("");

  lines.push("ACTIVATION");
  const act = byId.get("activation");
  if (act) {
    lines.push(`  Completed first verification: ${statusWord(act)}`);
    if (act.value !== null) lines.push(`  Rate: ${fmtPct(act.value)}`);
    lines.push(`  Target: ${fmtPct(PHASE3_THRESHOLDS.activationRate)}`);
    lines.push(`  Opened but never verified: ${input.activation.openedOnly.length}`);
    if (act.caveat) lines.push(`  NOTE: ${act.caveat}`);
  }
  lines.push("");

  lines.push("NPS");
  const nps = byId.get("nps");
  if (nps) {
    lines.push(`  NPS: ${statusWord(nps)}`);
    // Points, not percent. This is the line the wrong formatter would break.
    lines.push(
      `  Score: ${input.nps.score === null ? "n/a" : input.nps.score.toFixed(0)} (points, −100 to 100)`
    );
    lines.push(`  Target: ${PHASE3_THRESHOLDS.nps} (points)`);
    if (nps.caveat) lines.push(`  NOTE: ${nps.caveat}`);
  }
  lines.push("");

  if (input.topIssues && input.topIssues.length > 0) {
    lines.push("TOP ISSUES FROM FEEDBACK THIS WEEK");
    for (const [i, issue] of input.topIssues.slice(0, 3).entries()) {
      lines.push(`  ${i + 1}. ${issue.issue} — ${issue.reports} report(s) — ${issue.status}`);
    }
    lines.push("");
  }

  if (input.actions && input.actions.length > 0) {
    lines.push("ACTIONS THIS WEEK");
    for (const action of input.actions) lines.push(`  [ ] ${action}`);
    lines.push("");
  }

  if (input.nextWeek) {
    lines.push("NEXT WEEK");
    if (input.nextWeek.wave) lines.push(`  ${input.nextWeek.wave}`);
    if (input.nextWeek.interviews !== undefined) {
      lines.push(`  Interviews scheduled: ${input.nextWeek.interviews}`);
    }
    if (input.nextWeek.priority) lines.push(`  Priority fix: ${input.nextWeek.priority}`);
  }

  return lines.join("\n");
}

function statusWord(m: MetricVerdict): string {
  if (m.passed === null) return "NO DATA";
  if (m.passed) return "ON TRACK";
  // "BELOW" for a rate that should be high, "BELOW" for an override rate too.
  // The spec's vocabulary has no "too high", and inventing one would break the
  // weekly template people read.
  return m.closeEnough ? "BELOW (close)" : "BELOW";
}

/* ------------------------------------------------------------------ */
/* The Phase 3 completion checklist (3.6.6)                            */
/* ------------------------------------------------------------------ */

/**
 * Every checkbox from 3.6.6's completion gate.
 *
 * The spec presents these as `□` marks in a doc. They are data here because a
 * checklist in prose is checked by whoever read it last, and this one decides
 * whether Phase 4 starts.
 *
 * `status: "blocked"` with a reason is the honest state for anything that is
 * not done. The alternative — leaving an item out — makes a half-finished phase
 * look complete, which is exactly the failure mode a checklist exists to stop.
 */
export interface CompletionItem {
  id: string;
  group: "recruitment" | "onboarding" | "feedback" | "inputs" | "evidence" | "metrics";
  label: string;
  /** `done` = shipped and verifiable. `blocked` = not done, with a reason. */
  status: "done" | "blocked";
  /**
   * Why, when blocked. Required for `blocked`, so "not done" always carries the
   * reason forward instead of becoming a mystery.
   */
  reason?: string;
}

/**
 * The checklist as of Phase 3 close.
 *
 * This is deliberately NOT a claim that Phase 3 is complete. It is the audit:
 * several items are blocked, and their reasons are the same ones recorded in
 * docs/33 and docs/34. A checklist that showed all green would be the single
 * most dishonest artifact in the repo.
 */
export const PHASE3_CHECKLIST: CompletionItem[] = [
  {
    id: "recruit-50",
    group: "recruitment",
    label: "50 teams with beta access",
    status: "blocked",
    reason: "Beta has not run; recruitment is operational, not code.",
  },
  {
    id: "recruit-waves",
    group: "recruitment",
    label: "All 3 waves completed",
    status: "blocked",
    reason: "Beta has not run.",
  },
  {
    id: "recruit-discord",
    group: "recruitment",
    label: "Beta Discord active",
    status: "blocked",
    reason: "Beta has not run.",
  },
  {
    id: "recruit-agreements",
    group: "recruitment",
    label: "Beta agreements acknowledged",
    status: "blocked",
    reason: "Beta has not run.",
  },

  {
    id: "onboarding-guided",
    group: "onboarding",
    label: "In-app guided onboarding complete",
    status: "done",
  },
  { id: "onboarding-sample", group: "onboarding", label: "Sample data pre-loaded", status: "done" },
  {
    id: "onboarding-video",
    group: "onboarding",
    label: "90-second onboarding video",
    status: "blocked",
    reason: "Script written (docs/27); not recorded.",
  },
  {
    id: "onboarding-docs",
    group: "onboarding",
    label: "Documentation site complete",
    status: "done",
  },

  {
    id: "feedback-thumbs",
    group: "feedback",
    label: "👍/👎 per-verdict feedback logging",
    status: "done",
  },
  {
    id: "feedback-button",
    group: "feedback",
    label: "Persistent feedback button → Discord",
    status: "done",
  },
  {
    id: "feedback-interviews",
    group: "feedback",
    label: "All 50 teams interviewed at least once",
    status: "blocked",
    reason: "Beta has not run.",
  },
  {
    id: "feedback-debugview",
    group: "feedback",
    label: "All events verified firing in DebugView",
    status: "blocked",
    reason:
      "Every event has an emit site as of 3.6, but the module is inert without VITE_FIREBASE_MEASUREMENT_ID (docs/31 §1). DebugView verification needs a live project.",
  },
  {
    id: "feedback-override-cron",
    group: "feedback",
    label: "Weekly override rate running automatically",
    status: "blocked",
    reason:
      "computeOverrideRate is implemented and tested; no onSchedule exists to run it weekly. Deliberate: a scheduled job needs a deployed project.",
  },

  { id: "inputs-github", group: "inputs", label: "GitHub PR description import", status: "done" },
  { id: "inputs-gitlab", group: "inputs", label: "GitLab MR description import", status: "done" },
  {
    id: "inputs-linear",
    group: "inputs",
    label: "Linear ticket import",
    status: "blocked",
    reason: "Needs a server-side token store; docs/33 §4.",
  },
  {
    id: "inputs-slack",
    group: "inputs",
    label: "Slack message paste labelled",
    status: "done",
    reason: "Shipped as placeholder copy rather than a tab; docs/33 §6.",
  },

  {
    id: "evidence-actions",
    group: "evidence",
    label: "GitHub Actions log import",
    status: "blocked",
    reason: "Logs are 403 unauthenticated; needs a reviewed credential (docs/34 §2).",
  },
  {
    id: "evidence-circleci",
    group: "evidence",
    label: "CircleCI artifact import",
    status: "blocked",
    reason: "The spec's own design puts the user's token in the client (docs/34 §3).",
  },
  {
    id: "evidence-coverage",
    group: "evidence",
    label: "Istanbul/NYC coverage import",
    status: "done",
  },
  {
    id: "evidence-coverage-drawer",
    group: "evidence",
    label: "Coverage stats in the evidence drawer",
    status: "done",
  },

  {
    id: "metrics-week8",
    group: "metrics",
    label: "Week 8 metrics report",
    status: "blocked",
    reason: "No beta has run. The formatter and gate are implemented and tested.",
  },
  {
    id: "metrics-evaluated",
    group: "metrics",
    label: "All four metrics evaluated",
    status: "blocked",
    reason: "No cohort data.",
  },
  {
    id: "metrics-decision-shared",
    group: "metrics",
    label: "Phase 4 decision shared with the community",
    status: "blocked",
    reason: "Depends on the above.",
  },
  {
    id: "metrics-quotes",
    group: "metrics",
    label: "Top 10 user quotes collected",
    status: "blocked",
    reason: "No users yet.",
  },
  {
    id: "metrics-changelog",
    group: "metrics",
    label: "Post-Phase 3 changelog published",
    status: "blocked",
    reason: "Depends on the beta.",
  },
];

export interface ChecklistResult {
  total: number;
  done: number;
  blocked: CompletionItem[];
  /** True only when every item is done AND a gate decision exists. */
  complete: boolean;
}

/**
 * Evaluates the checklist.
 *
 * `decision` is separate from the checkboxes on purpose: 3.6.6 says the phase
 * is complete when every box is checked AND the decision is made. A phase where
 * all the code shipped but nobody looked at the numbers is not complete, and
 * this signature makes that impossible to forget.
 */
export function evaluateChecklist(
  items: CompletionItem[] = PHASE3_CHECKLIST,
  decision: Phase3Decision | null = null
): ChecklistResult {
  const blocked = items.filter((i) => i.status === "blocked");
  return {
    total: items.length,
    done: items.length - blocked.length,
    blocked,
    complete: blocked.length === 0 && decision !== null,
  };
}

/* ------------------------------------------------------------------ */
/* The public decision post (3.6.6)                                    */
/* ------------------------------------------------------------------ */

/**
 * Renders the post the spec asks to put in front of the beta community.
 *
 * 3.6.6's last instruction is that the phase decision is not made by the team
 * alone — the numbers go to the users, with the question "does this match your
 * experience?". That only works if the post states the outcome and the gaps as
 * plainly as the internal record does, so this template has no room for a
 * summary that hides a failed metric behind a passed one.
 */
export function formatDecisionPost(result: Phase3GateResult, cohortSize: number): string {
  const lines: string[] = [];
  const headline = {
    PROCEED: "We are proceeding to Phase 4.",
    PROCEED_WITH_PLAN:
      "We are proceeding to Phase 4, with one metric short and a plan to close it.",
    EXTEND: "We are extending the beta by four weeks.",
    STOP: "We are stopping to re-examine the problem before building more.",
    INSUFFICIENT_DATA: "We do not have enough data to decide yet.",
  }[result.decision];

  lines.push("PHASE 3 DECISION");
  lines.push("");
  lines.push(headline);
  lines.push("");
  lines.push(
    `Here is what we measured across ${cohortSize} teams, against bars we set before the beta began:`
  );
  lines.push("");

  for (const m of result.metrics) {
    const mark = m.passed === true ? "MET" : m.passed === false ? "NOT MET" : "NO DATA";
    lines.push(`  ${m.id.toUpperCase()}: ${mark}`);
    lines.push(`    ${m.description}`);
    if (m.caveat) lines.push(`    Caveat: ${m.caveat}`);
  }

  lines.push("");
  if (result.plan && result.plan.length > 0) {
    lines.push("What we are doing about the gaps:");
    for (const step of result.plan) lines.push(`  - ${step}`);
    lines.push("");
  }
  if (result.investigation) {
    lines.push("What we are doing next:");
    lines.push(`  ${result.investigation}`);
    lines.push("");
  }

  /*
   * The question, asked directly. The spec is right that this is the point: the
   * community has the experience the numbers are a proxy for, and a post that
   * reports numbers without asking is a press release rather than a check.
   */
  lines.push(
    "Does this match your experience? If it does not, say so — a metric that disagrees with the people it measures is the metric that is wrong."
  );

  return lines.join("\n");
}
