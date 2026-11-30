import type {
  Phase4GateResult,
  SeanEllisAnswer,
  SeanEllisResponse,
  SeanEllisResult,
} from "./pmf-gate.js";

/**
 * 4.6 — the MEASUREMENT layer: who gets surveyed, what counts as active, and
 * how a response is classified.
 *
 * `pmf-gate.ts` already computes the three scores and the exit gate, and it is
 * not reimplemented here. What that file does not contain — because it takes
 * already-classified inputs — is the part that decides which inputs exist at
 * all. That is this file, and it is where 4.6's real defects live.
 */

/* ------------------------------------------------------------------ */
/* 1. Sean Ellis: when to ask, and what the answers mean               */
/* ------------------------------------------------------------------ */

/**
 * 4.6.2's trigger: five completed verifications, and no response in 90 days.
 *
 * ── WHY 90 DAYS IS A PROBLEM AND WHAT REPLACES IT ────────────────────────
 *
 * The spec sets the cadence as "quarterly (Month 6 and Month 9)" AND says "has
 * not responded in the last 90 days". Both together mean a user can legitimately
 * be asked four times in a year — but Phase 4 runs for roughly four months, so
 * the cadence clause and the cooldown clause describe different products.
 *
 * Worse, re-asking a user after 90 days CORRUPTS THE DENOMINATOR. 4.6.2's own
 * formula is:
 *
 *     score = very_disappointed / (all responses except "no longer use")
 *
 * A user who answered "somewhat" in Month 6 and "very" in Month 9 appears twice,
 * so they are two responses in a sample of forty — the same person carrying 5%
 * of the score. The standard Sean Ellis method does not do this: it is one
 * response per respondent per quarter, and the quarter is the unit of analysis.
 *
 * So the cooldown here is per QUARTER, not per 90 days, and the window is
 * explicit. A respondent's latest answer within the current quarter counts; a
 * new quarter is a new sample.
 */
export const SURVEY_TAG = "sean_ellis_v1";
export const SURVEY_MIN_VERIFICATIONS = 5;

/** 4.6.2's cooldown, expressed against a quarter rather than a rolling 90 days. */
export const SURVEY_COOLDOWN_QUARTERS = 1;

/** `YYYY-Qn`, the unit of analysis for the score. */
export function quarterKey(at: Date): string {
  const q = Math.floor(at.getUTCMonth() / 3) + 1;
  return `${at.getUTCFullYear()}-Q${q}`;
}

export interface SurveyCandidate {
  ownerUid: string;
  /** Completed verifications all-time. */
  verificationCount: number;
  /** When they last answered, ISO, or null. */
  lastAnsweredAt: string | null;
}

export interface SurveyDecision {
  shouldSurvey: boolean;
  /** Why, in the words the dashboard shows. */
  reason: string;
}

/**
 * Whether to show the survey to a user right now.
 *
 * The order of the checks is the message the user would see, so it is also the
 * order of the bugs: a user who has answered this quarter must not be asked
 * again merely because they crossed five verifications again.
 */
export function shouldSurveyNow(candidate: SurveyCandidate, now: Date): SurveyDecision {
  if (candidate.verificationCount < SURVEY_MIN_VERIFICATIONS) {
    return {
      shouldSurvey: false,
      reason: `${candidate.verificationCount} of ${SURVEY_MIN_VERIFICATIONS} verifications — not yet`,
    };
  }

  if (candidate.lastAnsweredAt === null) {
    return { shouldSurvey: true, reason: "eligible: never asked" };
  }

  const last = new Date(candidate.lastAnsweredAt);
  if (Number.isNaN(last.getTime())) {
    /*
     * An unparseable timestamp is treated as "already answered" rather than
     * "never asked". Erring toward silence is the only safe direction for a
     * modal: the cost is one missed response, against annoying a user who has
     * already answered.
     */
    return { shouldSurvey: false, reason: "last response has an unreadable date" };
  }

  if (quarterKey(last) === quarterKey(now)) {
    return {
      shouldSurvey: false,
      reason: `already answered in ${quarterKey(now)} — next eligible in the following quarter`,
    };
  }

  return { shouldSurvey: true, reason: `eligible: last answered in ${quarterKey(last)}` };
}

/**
 * 4.6.2's four options, mapped to what the score does with them.
 *
 * The spec's score formula excludes "N/A — I no longer use Proofline" from the
 * denominator. That is the standard method and it is followed. But the SPEC'S
 * OPTION SET and the SEAN ELLIS STANDARD are not the same four options, and the
 * difference matters for what the number means:
 *
 *   Standard:  Very disappointed / Somewhat / Not disappointed
 *   Spec:      Very disappointed / Somewhat / Not disappointed / No longer use
 *
 * "No longer use" is doing something the standard handles differently: a person
 * who has churned is not in the market for the question at all. Excluding them
 * raises the score, and EXCLUDING THEM IS CORRECT — but only if the churned
 * population is reported alongside it. A product where 60% of activated users
 * churn can post 60% "very disappointed" from the remaining 40% and pass 4.6's
 * gate while retention fails. That combination is 4.6.6's second failure
 * pattern, and it is only diagnosable if both numbers are on the page.
 */
export type SurveyOption =
  | "very_disappointed"
  | "somewhat_disappointed"
  | "not_disappointed"
  | "no_longer_use";

export const SURVEY_OPTIONS: { id: SurveyOption; label: string }[] = [
  { id: "very_disappointed", label: "Very disappointed" },
  { id: "somewhat_disappointed", label: "Somewhat disappointed" },
  { id: "not_disappointed", label: "Not disappointed (it's not really that useful)" },
  { id: "no_longer_use", label: "N/A — I no longer use Proofline" },
];

/**
 * Split raw answers into the score's inputs.
 *
 * Returns the churn count separately and never folds it into the denominator —
 * `computeSeanEllis` in `pmf-gate.ts` has no concept of "no longer use", which
 * is correct for the standard instrument, so the exclusion happens here and the
 * count is reported.
 */
export function classifySurveyResponses(
  answers: readonly { ownerUid: string; answer: SurveyOption; answeredAt: string }[]
): {
  scored: SeanEllisResponse[];
  noLongerUse: { ownerUid: string; answeredAt: string }[];
  duplicatesDropped: number;
} {
  /*
   * One response per respondent, latest wins.
   *
   * The spec's formula divides by a count of responses, not respondents, so two
   * answers from one person would weight them double. That happens the moment
   * the cooldown is a rolling 90 days rather than a quarter — see the note on
   * SURVEY_COOLDOWN_QUARTERS.
   */
  const latest = new Map<string, { ownerUid: string; answer: SurveyOption; answeredAt: string }>();
  let duplicatesDropped = 0;

  for (const a of answers) {
    const existing = latest.get(a.ownerUid);
    if (existing) {
      duplicatesDropped += 1;
      if (new Date(a.answeredAt) <= new Date(existing.answeredAt)) continue;
    }
    latest.set(a.ownerUid, a);
  }

  const scored: SeanEllisResponse[] = [];
  const noLongerUse: { ownerUid: string; answeredAt: string }[] = [];

  for (const a of latest.values()) {
    if (a.answer === "no_longer_use") {
      noLongerUse.push({ ownerUid: a.ownerUid, answeredAt: a.answeredAt });
      continue;
    }
    scored.push({
      teamId: a.ownerUid,
      answer: a.answer as SeanEllisAnswer,
      /*
       * `pmf-gate.ts` wants both of these and neither is in 4.6.2's storage
       * schema. They are filled by the caller, which has the handoff history;
       * a zero here would silently exclude every respondent as "too new", so
       * the default is deliberately the permissive one and the caller is
       * expected to supply the real value.
       */
      daysSinceFirstUse: Number.POSITIVE_INFINITY,
      inIcp: null,
    });
  }

  return { scored, noLongerUse, duplicatesDropped };
}

/* ------------------------------------------------------------------ */
/* 2. Weekly active retention                                          */
/* ------------------------------------------------------------------ */

/**
 * 4.6.3 computes "active this week" from `handoffs/ where createdAt within the
 * last 7 days`.
 *
 * ── THAT IS THE WRONG FIELD ──────────────────────────────────────────────
 *
 * `createdAt` is when the handoff was CREATED — i.e. when someone pasted a diff
 * and pressed go. 4.6.3's own definition of retained is "completed ≥1
 * verification", and 4.6.3's own definition of activated is "status ==
 * complete". A handoff created inside the window but still `classifying` would
 * count as activity under the `createdAt` query, and a handoff created six days
 * ago and completed this morning would not be counted for this week at all.
 *
 * The document carries `createdAt` and `updatedAt` only — there is no
 * `completedAt` — so the correct field is `updatedAt`, and only for rows whose
 * status is already `complete`. `updatedAt` is written on every status
 * transition, and for a completed handoff the last transition IS completion.
 *
 * The residual inaccuracy: a completed handoff that is later reviewed or
 * re-annotated gets a fresh `updatedAt` and counts as activity for the week of
 * the EDIT rather than the week of the verification. That over-counts returned
 * users. It is recorded here rather than fixed because the correct fix is a
 * `completedAt` field written by the classification Function, which is a schema
 * change this phase should not make late.
 */
export const ACTIVITY_FIELD_NOTE =
  "Activity is dated by `updatedAt` on a completed handoff, not `createdAt`. " +
  "A handoff created last week and completed this week counts THIS week.";

export interface HandoffActivity {
  ownerUid: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface RetentionSnapshot {
  /** Users who have ever completed a verification. All-time activated. */
  totalActivated: number;
  /** Of those, the ones active in the window. */
  activeThisWeek: number;
  /** activeThisWeek / totalActivated, or null with no activated users. */
  allTimeRate: number | null;
  /** Activated users inside the 28-day cohort. */
  cohortSize: number;
  /** Of the cohort, the ones active in the window. */
  cohortActive: number;
  /** cohortActive / cohortSize, or null with an empty cohort. */
  cohortRate: number | null;
}

export const COHORT_DAYS = 28;
const WEEK_MS = 7 * 86_400_000;

function parse(iso: string): number {
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * 4.6.3's retention, both halves.
 *
 * The cohort rate is the primary metric, as the spec says, and the reason is
 * arithmetic rather than taste: the all-time rate has a denominator that can
 * only grow, so it falls every month as early users churn. A number that
 * declines for structural reasons cannot answer "is retention improving".
 */
export function computeRetentionSnapshot(
  handoffs: readonly HandoffActivity[],
  now: Date
): RetentionSnapshot {
  const nowMs = now.getTime();
  const windowStart = nowMs - WEEK_MS;
  const cohortStart = nowMs - COHORT_DAYS * 86_400_000;

  /** First completion, per user — the activation date. */
  const firstCompleted = new Map<string, number>();
  /** Latest activity, per user, but only for completed rows. */
  const lastActive = new Map<string, number>();

  for (const h of handoffs) {
    if (h.status !== "complete") continue;
    /*
     * Activation is the FIRST completion, and for a completed row the
     * completion instant is `updatedAt` — it is written on the transition to
     * `complete`, which is the last transition that matters for an activated
     * user. No such field exists on the document, so `updatedAt` stands in for
     * `completedAt`; see ACTIVITY_FIELD_NOTE for the over-count this creates.
     */
    const completedAt = parse(h.updatedAt);

    const prev = firstCompleted.get(h.ownerUid);
    if (prev === undefined || completedAt < prev) firstCompleted.set(h.ownerUid, completedAt);

    const last = lastActive.get(h.ownerUid);
    if (last === undefined || completedAt > last) lastActive.set(h.ownerUid, completedAt);
  }

  const totalActivated = firstCompleted.size;
  let activeThisWeek = 0;
  let cohortSize = 0;
  let cohortActive = 0;

  for (const [uid, activation] of firstCompleted) {
    const active = (lastActive.get(uid) ?? Number.NEGATIVE_INFINITY) >= windowStart;
    if (active) activeThisWeek += 1;

    if (activation >= cohortStart) {
      cohortSize += 1;
      if (active) cohortActive += 1;
    }
  }

  return {
    totalActivated,
    activeThisWeek,
    allTimeRate: totalActivated === 0 ? null : activeThisWeek / totalActivated,
    cohortSize,
    cohortActive,
    cohortRate: cohortSize === 0 ? null : cohortActive / cohortSize,
  };
}

/**
 * The gate value.
 *
 * 4.6.6 says the 28-day cohort retention is what the exit gate measures, so the
 * gate must read `cohortRate` and not `allTimeRate`. Passing the wrong one is a
 * one-word mistake that changes the verdict for every early product: the
 * all-time rate is lower by construction, so the gate would never exit.
 */
export function gateRetentionRate(snapshot: RetentionSnapshot): number | null {
  return snapshot.cohortRate;
}

/* ------------------------------------------------------------------ */
/* 3. Organic growth: the attribution question                        */
/* ------------------------------------------------------------------ */

/**
 * 4.6.4's signup options, verbatim.
 *
 * ── WHY THIS VOCABULARY DISAGREES WITH `pmf-gate.ts` ─────────────────────
 *
 * `pmf-gate.ts` defines a nine-value `ACQUISITION_CHANNELS` because it also has
 * to describe users who arrived through paid or outbound channels — it is
 * measuring the whole funnel. 4.6.4's question is asked of USERS, and offers six
 * options. Both are right for their job, and they must not be collapsed: the
 * spec's `colleague` is not `pmf-gate`'s `referral` (a referral has a link and
 * therefore an inviter; "a colleague told me" has neither).
 *
 * The mapping between them is explicit in `toAcquisitionChannel`, and it is
 * lossy in one direction only — which is stated there.
 */
export const ATTRIBUTION_OPTIONS = [
  { id: "colleague", label: "A colleague or friend told me" },
  { id: "twitter", label: "Saw it on Twitter/X" },
  { id: "reddit", label: "Saw it on Reddit" },
  { id: "search", label: "Found it via search" },
  { id: "blog", label: "Read about it in a blog/newsletter" },
  { id: "other", label: "Other" },
] as const;

export type AttributionSource = (typeof ATTRIBUTION_OPTIONS)[number]["id"];

/**
 * 4.6.4's decision: only `colleague` is organic.
 *
 * ── THIS IS NARROWER THAN `pmf-gate.ts` AND THAT IS THE POINT ────────────
 *
 * 4.6.4 says: "Organic = responses where source == colleague". Its own gloss is
 * that "a colleague or friend told me" is the proxy for word-of-mouth, and it
 * acknowledges the proxy is imperfect.
 *
 * `pmf-gate.ts`'s `isOrganic` treats `content`, `open_source` and
 * `organic_search` as organic too — which is the right definition for a growth
 * funnel, because none of those are paid. It is the WRONG definition for 4.6.4's
 * metric, which is not asking "did we pay for this user" but "are users telling
 * each other about it".
 *
 * A product whose entire growth is a viral Hacker News post has 100% organic
 * acquisition and 0% word-of-mouth. Conflating them would let a launch spike
 * satisfy a PMF gate that exists to detect a repeatable motion. So the two
 * definitions are kept apart, and `organicGrowthFromAttribution` implements the
 * narrow one the spec asks for.
 */
export function isWordOfMouth(source: AttributionSource): boolean {
  return source === "colleague";
}

export interface AttributionResponse {
  ownerUid: string;
  source: AttributionSource;
  otherText: string | null;
  createdAt: string;
}

export interface AttributionResult {
  /** colleague / all responses, or null with no responses. */
  rate: number | null;
  wordOfMouth: number;
  total: number;
  bySource: Record<string, number>;
  /** Responses with source `other` and no text — unattributable. */
  emptyOther: number;
  passed: boolean | null;
  caveat: string | null;
}

export const ORGANIC_ATTRIBUTION_TARGET = 0.2;

/**
 * The 4.6.4 metric, restricted to a calendar month.
 *
 * ── WHY `other` STAYS IN THE DENOMINATOR, UNLIKE `direct_unknown` ────────
 *
 * `pmf-gate.ts` removes unattributed signups from its denominator because its
 * channels come from a CRM and "we failed to record it" should not move a
 * market measurement.
 *
 * This is different. `other` is a REAL ANSWER from a REAL USER, chosen from the
 * same six options everyone else saw. Removing it would let the rate rise by
 * users picking `other` — an incentive to make the last option attractive.
 * Empty-text `other` responses are counted and reported, not dropped.
 */
export function organicGrowthFromAttribution(
  responses: readonly AttributionResponse[],
  month?: string
): AttributionResult {
  const inMonth =
    month === undefined
      ? [...responses]
      : responses.filter((r) => monthKeyOf(r.createdAt) === month);

  const bySource: Record<string, number> = {};
  let wordOfMouth = 0;
  let emptyOther = 0;

  for (const r of inMonth) {
    bySource[r.source] = (bySource[r.source] ?? 0) + 1;
    if (isWordOfMouth(r.source)) wordOfMouth += 1;
    if (r.source === "other" && (r.otherText === null || r.otherText.trim() === "")) {
      emptyOther += 1;
    }
  }

  const total = inMonth.length;
  const rate = total === 0 ? null : wordOfMouth / total;

  const caveats: string[] = [];
  if (total > 0 && total < 20) {
    caveats.push(`${total} response(s) this month — too few for a stable rate.`);
  }
  if (emptyOther > 0) {
    caveats.push(
      `${emptyOther} respondent(s) chose "Other" and typed nothing. They are in the denominator; ` +
        `if they would have said "colleague", the true rate is ${(((wordOfMouth + emptyOther) / total) * 100).toFixed(0)}%.`
    );
  }
  if (total > 0 && wordOfMouth === 0) {
    caveats.push(
      "No respondent named a colleague. A launch spike can produce 100% organic acquisition and " +
        "0% word-of-mouth; this metric measures the second and only the second."
    );
  }

  return {
    rate,
    wordOfMouth,
    total,
    bySource,
    emptyOther,
    passed: rate === null ? null : rate > ORGANIC_ATTRIBUTION_TARGET,
    caveat: caveats.length > 0 ? caveats.join(" ") : null,
  };
}

function monthKeyOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "invalid";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Maps 4.6.4's user-facing answer onto `pmf-gate.ts`'s funnel vocabulary.
 *
 * Lossy on purpose, and the loss is stated: `search` and `blog` both become
 * `content`/`organic_search`, which are organic for the FUNNEL but are not
 * word-of-mouth for the PMF metric. Anything that needs the PMF metric must call
 * `isWordOfMouth`, not `isOrganic`.
 */
export function toAcquisitionChannel(source: AttributionSource): string {
  switch (source) {
    case "colleague":
      return "word_of_mouth";
    case "twitter":
    case "reddit":
      return "content";
    case "search":
      return "organic_search";
    case "blog":
      return "content";
    case "other":
      return "direct_unknown";
  }
}

/* ------------------------------------------------------------------ */
/* 4. The dashboard's data contract                                    */
/* ------------------------------------------------------------------ */

/**
 * Everything 4.6.5 renders, in one shape.
 *
 * This lives here rather than in the screen because BOTH ends need it: the
 * callable that computes the numbers and the page that draws them. A type
 * declared in the screen would force the function to depend on an app, which is
 * the wrong direction — and would let the two drift apart the first time one
 * side changed a field.
 *
 * The trends are separate from the gate inputs on purpose. The gate is a
 * judgement about NOW; the trends are the evidence for 4.6.6's diagnosis, which
 * asks not "are we short" but "which way is this moving".
 */
export interface PmfDashboardData {
  seanEllis: SeanEllisResult;
  retention: RetentionSnapshot;
  /**
   * The 4.6.4 metric as asked — `colleague` over all responses.
   *
   * NOT `OrganicGrowthResult`: that type describes the nine-channel funnel and
   * counts content and search as organic, which is right for acquisition and
   * wrong for word-of-mouth. The gate receives a funnel-shaped value built from
   * this one; the page shows this one, because this is the number 4.6.1 names.
   */
  organic: AttributionResult;
  gate: Phase4GateResult;
  /** One point per ISO week, oldest first — the 12-week trend. */
  retentionTrend: { isoWeek: string; cohortRate: number | null }[];
  /** One point per calendar month, oldest first. */
  organicTrend: { month: string; rate: number | null }[];
  /** Quarter keys, oldest first. */
  seanEllisTrend: { quarter: string; score: number | null; responses: number }[];
  overrideRate: { isoWeek: string; rate: number | null }[];
}
