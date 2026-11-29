import type { TeamStream } from "./events.js";
import {
  RETAINED_MIN_ACTIVE_WEEKS,
  RETAINED_WINDOW_WEEKS,
  computeRetentionWindow,
} from "./segmentation.js";

/**
 * 4 — the Phase 4 exit gate: the three PMF metrics.
 *
 * # What was here before
 *
 * Nothing. Phases 1–3 built the four Phase 3 metrics, the override rate, NPS
 * capture, and the four-tier decision gate. The Phase 4 exit gate — Sean Ellis
 * >40%, weekly active retention >60%, organic growth >20% — had no code at all,
 * which meant Phase 4 could not end for a mechanical reason rather than a
 * market one.
 *
 * # The three metrics do not share a denominator, and that is the main hazard
 *
 * - Sean Ellis: share of SURVEY RESPONDENTS who would be "very disappointed".
 * - Retention: share of TEAMS active in 6 of the last 8 weeks.
 * - Organic growth: share of NEW SIGNUPS who arrived without a paid or
 *   outbound-touched channel.
 *
 * A report that prints them side by side invites reading all three as a share of
 * "users". Each type below carries its own denominator and the formatter prints
 * both, every time.
 */

/* ------------------------------------------------------------------ */
/* 1. Sean Ellis                                                       */
/* ------------------------------------------------------------------ */

/** The three answers the standard question allows. */
export const SEAN_ELLIS_ANSWERS = [
  "very_disappointed",
  "somewhat_disappointed",
  "not_disappointed",
] as const;
export type SeanEllisAnswer = (typeof SEAN_ELLIS_ANSWERS)[number];

export interface SeanEllisResponse {
  teamId: string;
  answer: SeanEllisAnswer;
  /**
   * Days between the team's first verification and their answer.
   *
   * The standard survey excludes people who have not used the product enough to
   * have an opinion. A team that answered on day one is describing the landing
   * page, not the product, and including them inflates the number in whichever
   * direction the landing page happened to move them.
   */
  daysSinceFirstUse: number;
  /**
   * Whether this team is inside the ICP.
   *
   * `null` means "not yet segmented". The standard excludes non-ICP respondents
   * because PMF is a claim about a market, not about everyone who ever signed
   * up. Excluding them requires knowing who they are, so a cohort with no ICP
   * gets the caveat rather than a silent inclusion.
   */
  inIcp: boolean | null;
}

/**
 * The standard's minimum time-in-product, in days.
 *
 * Sean Ellis' own method says respondents should have experienced the product
 * at least twice. Seven days is the common operationalisation and it is stated
 * as a threshold rather than buried, so the exclusion is auditable.
 */
export const SEAN_ELLIS_MIN_DAYS = 7;

/** The bar. Strictly greater than: 40% exactly does not pass. */
export const SEAN_ELLIS_TARGET = 0.4;

export interface SeanEllisResult {
  /** very_disappointed / qualifying respondents, or null when there are none. */
  score: number | null;
  veryDisappointed: number;
  qualifying: number;
  /** Responses excluded for time-in-product. */
  excludedTooNew: number;
  /** Responses excluded for being outside the ICP. */
  excludedNotIcp: number;
  /** True when no ICP was supplied, so nothing could be excluded on that basis. */
  icpUnknown: boolean;
  passed: boolean | null;
  caveat: string | null;
}

/**
 * Computes the Sean Ellis score.
 *
 * `qualifying` is the denominator and it is NOT `responses.length`. Both
 * exclusions happen before the division, and both counts are reported so a
 * reader can see what was removed and disagree with the exclusions rather than
 * with the result.
 */
export function computeSeanEllis(responses: SeanEllisResponse[]): SeanEllisResult {
  let veryDisappointed = 0;
  let qualifying = 0;
  let excludedTooNew = 0;
  let excludedNotIcp = 0;
  const icpUnknown = responses.some((r) => r.inIcp === null);

  for (const r of responses) {
    if (r.daysSinceFirstUse < SEAN_ELLIS_MIN_DAYS) {
      excludedTooNew += 1;
      continue;
    }
    if (r.inIcp === false) {
      excludedNotIcp += 1;
      continue;
    }
    qualifying += 1;
    if (r.answer === "very_disappointed") veryDisappointed += 1;
  }

  const score = qualifying === 0 ? null : veryDisappointed / qualifying;

  /*
   * The caveat that stops this number being over-read.
   *
   * Sean Ellis' own guidance is that 40% is only meaningful on a sample of
   * ~40 responses. With 50 beta teams that is nearly the whole cohort, so a
   * response rate below 60% means the score describes the most engaged third
   * of the customers — which is exactly the group that would say "very
   * disappointed" if the product vanished tomorrow, whatever it was.
   */
  const caveats: string[] = [];
  if (icpUnknown) {
    caveats.push(
      "No ICP was supplied, so non-ICP respondents could not be excluded. The score describes everyone who answered, not the target market."
    );
  }
  if (qualifying > 0 && qualifying < 25) {
    caveats.push(
      `${qualifying} qualifying response(s). Below ~25 the score is directional only — the standard error on a 40% split at n=25 is about ±10 points.`
    );
  }

  return {
    score,
    veryDisappointed,
    qualifying,
    excludedTooNew,
    excludedNotIcp,
    icpUnknown,
    passed: score === null ? null : score > SEAN_ELLIS_TARGET,
    caveat: caveats.length > 0 ? caveats.join(" ") : null,
  };
}

/* ------------------------------------------------------------------ */
/* 2. Weekly active retention (reused, not reimplemented)              */
/* ------------------------------------------------------------------ */

/**
 * Phase 4's retention metric is the SAME definition as 4.1.4's:
 * verified in 6 of the last 8 weeks.
 *
 * Deliberately delegated rather than reimplemented. This package already has
 * three things called retention — week-2 survival, the Phase 3 weekly-active
 * mean, and the 6-of-8 habit measure — and a FOURTH definition for the exit gate
 * would be the one that quietly disagreed with the ICP that was built on the
 * third. `computeRetentionWindow` is the habit measure and both 4.1 and this
 * gate call it.
 */
export function computeExitRetention(
  teams: TeamStream[],
  asOf: string
): { rate: number | null; retained: number; cohort: number; passed: boolean | null } {
  const window = computeRetentionWindow(teams, asOf);
  const cohort = window.perTeam.length;
  const retained = window.retained.length;
  const rate = cohort === 0 ? null : retained / cohort;
  return {
    rate,
    retained,
    cohort,
    // ">60%" in the spec: strictly greater, so exactly 60% does not pass.
    passed: rate === null ? null : rate > PHASE4_RETENTION_TARGET,
  };
}

/** The exit bar, strictly greater than. */
export const PHASE4_RETENTION_TARGET = 0.6;

/* ------------------------------------------------------------------ */
/* 3. Organic growth                                                   */
/* ------------------------------------------------------------------ */

/**
 * How a team arrived. This vocabulary has to exist before organic growth can be
 * measured at all, and the spec does not define one.
 *
 * `paid`, `outbound`, `partner` are the non-organic channels — Proofline did
 * something to make them arrive. `referral`, `word_of_mouth`, `content`,
 * `open_source`, `organic_search` are organic — the team found it or was told by
 * someone with no incentive.
 *
 * `direct_unknown` exists because it will happen and because the alternative is
 * worse: folding un-attributed signups into "organic" is the single most common
 * way an organic-growth number becomes fiction. A founder who emails fifty
 * people by hand and sees fifty `direct` signups will report 100% organic growth
 * unless the vocabulary forces the ambiguity to be visible.
 */
export const ACQUISITION_CHANNELS = [
  "referral",
  "word_of_mouth",
  "content",
  "open_source",
  "organic_search",
  "paid",
  "outbound",
  "partner",
  "direct_unknown",
] as const;
export type AcquisitionChannel = (typeof ACQUISITION_CHANNELS)[number];

const NON_ORGANIC: readonly AcquisitionChannel[] = ["paid", "outbound", "partner"];

/**
 * Whether a channel counts as organic.
 *
 * `direct_unknown` counts as NOT organic. It is the conservative choice, and the
 * conservative choice is correct here because the metric gates a phase: a
 * mis-attributed signup counted as organic can wave through a market that is
 * being bought rather than earned.
 */
export function isOrganic(channel: AcquisitionChannel): boolean {
  return !NON_ORGANIC.includes(channel) && channel !== "direct_unknown";
}

export interface SignupRecord {
  teamId: string;
  channel: AcquisitionChannel;
  signedUpAt: string;
}

export interface OrganicGrowthResult {
  /** organic / attributable signups, or null when there are none. */
  rate: number | null;
  organic: number;
  /**
   * Signups with a KNOWN channel. The denominator.
   *
   * `direct_unknown` is excluded from the denominator entirely rather than
   * counted as non-organic, because including it would mean "we failed to
   * attribute this" lowers the rate and "we recorded it properly" raises it —
   * making the metric a measure of the CRM rather than of the market.
   */
  attributable: number;
  unattributed: number;
  byChannel: Record<string, number>;
  passed: boolean | null;
  caveat: string | null;
}

/** The exit bar, strictly greater than. */
export const ORGANIC_GROWTH_TARGET = 0.2;

/**
 * Computes organic growth.
 *
 * Note what this is NOT: a growth RATE. 4's exit gate says "organic growth
 * >20%", which most naturally reads as a share of signups rather than a
 * period-over-period growth rate — and the share is what the channel vocabulary
 * can actually support. A period-over-period rate needs a window definition the
 * spec does not give, and inventing one would make the metric un-recomputable
 * by anyone else. Recorded as a deviation.
 */
export function computeOrganicGrowth(signups: SignupRecord[]): OrganicGrowthResult {
  const byChannel: Record<string, number> = {};
  let organic = 0;
  let attributable = 0;
  let unattributed = 0;

  for (const s of signups) {
    byChannel[s.channel] = (byChannel[s.channel] ?? 0) + 1;
    if (s.channel === "direct_unknown") {
      unattributed += 1;
      continue;
    }
    attributable += 1;
    if (isOrganic(s.channel)) organic += 1;
  }

  const rate = attributable === 0 ? null : organic / attributable;
  const caveats: string[] = [];
  if (unattributed > 0 && attributable > 0) {
    caveats.push(
      `${unattributed} signup(s) have no recorded channel and are excluded from the denominator. If they are mostly hand-recruited, the true organic rate is lower than this.`
    );
  }
  if (attributable > 0 && attributable < 20) {
    caveats.push(`${attributable} attributable signup(s) — too few for a stable rate.`);
  }

  return {
    rate,
    organic,
    attributable,
    unattributed,
    byChannel,
    passed: rate === null ? null : rate > ORGANIC_GROWTH_TARGET,
    caveat: caveats.length > 0 ? caveats.join(" ") : null,
  };
}

/* ------------------------------------------------------------------ */
/* The Phase 4 exit gate                                               */
/* ------------------------------------------------------------------ */

export type Phase4Decision = "EXIT" | "CONTINUE" | "INSUFFICIENT_DATA";

export interface Phase4GateInput {
  seanEllis: SeanEllisResult;
  retention: ReturnType<typeof computeExitRetention>;
  organic: OrganicGrowthResult;
}

export interface Phase4GateResult {
  decision: Phase4Decision;
  metrics: {
    id: "sean_ellis" | "retention" | "organic_growth";
    value: number | null;
    threshold: number;
    passed: boolean | null;
    /** What the denominator actually was, in words. */
    denominator: string;
    caveat: string | null;
  }[];
  met: number;
  summary: string;
}

/**
 * Evaluates the three exit metrics.
 *
 * # No tiers, unlike Phase 3
 *
 * 3.6.6 allowed a "3 of 4 and the fourth is close" tier. Phase 4's gate has no
 * such clause, and none was invented: the exit gate is the claim that the
 * product has found a repeatable motion, and a repeatable motion with one of its
 * three legs short is the thing you spend a phase disproving, not shipping past.
 * Two of three is CONTINUE.
 */
export function evaluatePhase4Gate(input: Phase4GateInput): Phase4GateResult {
  const metrics: Phase4GateResult["metrics"] = [
    {
      id: "sean_ellis",
      value: input.seanEllis.score,
      threshold: SEAN_ELLIS_TARGET,
      passed: input.seanEllis.passed,
      denominator: `${input.seanEllis.qualifying} qualifying respondent(s) of the survey`,
      caveat: input.seanEllis.caveat,
    },
    {
      id: "retention",
      value: input.retention.rate,
      threshold: PHASE4_RETENTION_TARGET,
      passed: input.retention.passed,
      denominator: `${input.retention.retained} of ${input.retention.cohort} team(s) active in ${RETAINED_MIN_ACTIVE_WEEKS} of ${RETAINED_WINDOW_WEEKS} weeks`,
      caveat: null,
    },
    {
      id: "organic_growth",
      value: input.organic.rate,
      threshold: ORGANIC_GROWTH_TARGET,
      passed: input.organic.passed,
      denominator: `${input.organic.organic} organic of ${input.organic.attributable} attributable signup(s)`,
      caveat: input.organic.caveat,
    },
  ];

  const judged = metrics.filter((m) => m.passed !== null);
  const met = judged.filter((m) => m.passed === true).length;

  if (judged.length < 3) {
    return {
      decision: "INSUFFICIENT_DATA",
      metrics,
      met,
      summary: `${judged.length} of 3 metrics produced a value. The exit gate cannot be evaluated on partial data.`,
    };
  }

  if (met === 3) {
    return {
      decision: "EXIT",
      metrics,
      met,
      summary: "All three PMF metrics cleared their bars: the repeatable motion is identified.",
    };
  }

  return {
    decision: "CONTINUE",
    metrics,
    met,
    summary: `${met} of 3 metrics met (${judged
      .filter((m) => m.passed === false)
      .map((m) => m.id)
      .join(", ")} short). Phase 4 continues.`,
  };
}
