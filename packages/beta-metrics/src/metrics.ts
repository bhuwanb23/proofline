import type { TeamStream } from "./events.js";

/**
 * The four Phase 3 metrics, computed from the event stream.
 *
 * Each definition below names the thing it is TRYING to measure, the thing it
 * actually measures, and the specific way it can be inflated. That last part is
 * not decoration: every one of these four has an obvious version that looks
 * better and means less, and the version implemented here is the one that resists
 * it. If a future change makes a number go up, check it against the inflation
 * note in its doc comment before believing it.
 */

const DAY_MS = 86_400_000;

function parse(at: string): number {
  const t = Date.parse(at);
  if (Number.isNaN(t)) {
    /*
     * Refuse rather than coerce. `new Date("not a date")` is `Invalid Date`, and
     * every arithmetic operation on it yields NaN — which propagates silently
     * into a retention percentage and renders as "NaN%". A metrics package that
     * reports NaN has failed in the one way it must not: by producing a number
     * that looks like a result.
     */
    throw new Error(`beta-metrics: unparseable timestamp ${JSON.stringify(at)}`);
  }
  return t;
}

/* ------------------------------------------------------------------ */
/* Activation                                                          */
/* ------------------------------------------------------------------ */

export interface ActivationResult {
  /** Teams that produced at least one real verification. */
  activated: number;
  /** Teams that accepted access. The denominator. */
  invited: number;
  /** activated / invited, or null when nobody was invited. */
  rate: number | null;
  /** Teams that opened the app but never verified — the drop-off worth naming. */
  openedOnly: string[];
  /** Median hours from invite to first verification, over activated teams. */
  medianHoursToFirstValue: number | null;
}

/**
 * ACTIVATION: did a team get to first real value, and how long did it take?
 *
 * What it measures: a team that completed one verification against its own code.
 * Not a signup, not an app open, not a demo click.
 *
 * INFLATION NOTE: the tempting version is "signed up". It is always higher and
 * means nothing — a signup is a person being polite. The next-tempting version is
 * "opened the app". Also meaningless: the demo mode exists and takes one click.
 * Activation requires a verification that reached `complete`, which requires real
 * diff and test output.
 *
 * `medianHoursToFirstValue` is reported because the spec names time-to-first-value
 * as a Phase 3 metric. It is a MEDIAN, not a mean: one team that verified in
 * minute two and one that took three weeks average to eleven days, which
 * describes neither. The median describes what a typical team experiences.
 *
 * Returns `null` for `rate` when `invited === 0` rather than 0. "Nobody invited"
 * and "everybody bounced" are different facts and must not render identically.
 */
export function computeActivation(teams: TeamStream[]): ActivationResult {
  /*
   * The denominator is teams that received an invite EVENT, not every team in the
   * array.
   *
   * This was wrong on the first pass — `const invited = teams.length` — and a test
   * caught it. The array can legitimately contain a team whose invite has not been
   * written yet (an import in progress, an out-of-order stream), and counting its
   * absence from activation as a failure would drop the rate for a reason that has
   * nothing to do with the product.
   *
   * Same distinction as `rate: null` vs `rate: 0`: "we have not invited them" and
   * "we invited them and they bounced" must not aggregate into one number.
   */
  const openedOnly: string[] = [];
  const hoursToFirst: number[] = [];
  let activated = 0;
  let invited = 0;

  for (const team of teams) {
    const sorted = [...team.events].sort((a, b) => parse(a.at) - parse(b.at));
    const invite = sorted.find((e) => e.kind === "invited");
    if (!invite) continue; // Never invited: not part of the denominator.
    invited += 1;

    const first = sorted.find((e) => e.kind === "verified");
    const opened = sorted.some((e) => e.kind === "opened");

    if (first) {
      activated += 1;
      hoursToFirst.push((parse(first.at) - parse(invite.at)) / 3_600_000);
    } else if (opened) {
      openedOnly.push(team.teamId);
    }
  }

  /*
   * Median, computed off a sorted copy with explicit bounds.
   *
   * `noUncheckedIndexedAccess` is ON for this package, so `hoursToFirst[i]` is
   * `number | undefined` and has to be handled rather than asserted with `!`. The
   * arithmetic below is written so the two middle elements are READ into locals and
   * checked, which also makes the even-length branch — the one that is easy to get
   * off by one — readable on its own.
   */
  const sortedHours = [...hoursToFirst].sort((a, b) => a - b);
  let medianHoursToFirstValue: number | null = null;
  if (sortedHours.length > 0) {
    const mid = Math.floor(sortedHours.length / 2);
    if (sortedHours.length % 2 === 1) {
      medianHoursToFirstValue = sortedHours[mid] ?? null;
    } else {
      const lo = sortedHours[mid - 1];
      const hi = sortedHours[mid];
      medianHoursToFirstValue = lo !== undefined && hi !== undefined ? (lo + hi) / 2 : null;
    }
  }

  return {
    activated,
    invited,
    rate: invited === 0 ? null : activated / invited,
    openedOnly,
    medianHoursToFirstValue,
  };
}

/* ------------------------------------------------------------------ */
/* Retention                                                           */
/* ------------------------------------------------------------------ */

export interface RetentionResult {
  /** Teams in the cohort that could have been retained (activated at least once). */
  cohort: number;
  /** Of those, teams active in the retention window. */
  retained: number;
  rate: number | null;
  /** Per-team detail, so a surprising number can be audited. */
  detail: { teamId: string; wave: 1 | 2 | 3; activeInWindow: boolean; activeDays: number }[];
}

/**
 * WEEK-2 RETENTION: did the team still use it a week after activation?
 *
 * "Active" means a `verified` event inside the window [activation + 7d,
 * activation + 14d]. Verifying again exactly a week later is the habit the whole
 * product hypothesis rests on; a team that verified once and never returned is an
 * activation, not a retention.
 *
 * INFLATION NOTES — there are three, and all three are easy to get wrong:
 *
 * 1. **Window anchored to activation, not to invite.** Anchoring to invite lets a
 *    team that signed up and did nothing for six days count as retained because
 *    they verified on day seven. That is a slow activation, not a habit.
 *
 * 2. **A week, not "ever again".** "Verified twice ever" is satisfied by anyone
 *    who liked the demo enough to try it twice in one sitting. The window forces
 *    a return AFTER a gap.
 *
 * 3. **The cohort excludes never-activated teams.** Teams that never activated
 *    cannot be retained, so including them in the denominator means retention
 *    falls when ACTIVATION fails — two different problems averaged into one
 *    number. Activation is measured separately, above, on its own denominator.
 *
 * `activeDays` counts DISTINCT calendar days with a verification inside the
 * window, because three verifications on one afternoon is one session. It is
 * reported, not scored — a team using it on two separate days in a week is a
 * meaningfully different signal from a team that binged once.
 */
export function computeRetention(
  teams: TeamStream[],
  opts: { windowStartDays?: number; windowEndDays?: number } = {}
): RetentionResult {
  const startDays = opts.windowStartDays ?? 7;
  const endDays = opts.windowEndDays ?? 14;

  const detail: RetentionResult["detail"] = [];

  for (const team of teams) {
    const sorted = [...team.events].sort((a, b) => parse(a.at) - parse(b.at));
    const first = sorted.find((e) => e.kind === "verified");
    if (!first) continue; // Not in the cohort — see inflation note 3.

    const activatedAt = parse(first.at);
    const lo = activatedAt + startDays * DAY_MS;
    const hi = activatedAt + endDays * DAY_MS;

    const inWindow = sorted.filter((e) => {
      if (e.kind !== "verified") return false;
      const t = parse(e.at);
      return t >= lo && t < hi;
    });

    const days = new Set(inWindow.map((e) => Math.floor((parse(e.at) - lo) / DAY_MS)));

    detail.push({
      teamId: team.teamId,
      wave: team.wave,
      activeInWindow: inWindow.length > 0,
      activeDays: days.size,
    });
  }

  const retained = detail.filter((d) => d.activeInWindow).length;
  return {
    cohort: detail.length,
    retained,
    rate: detail.length === 0 ? null : retained / detail.length,
    detail,
  };
}

/**
 * Splits retention by wave.
 *
 * The single most useful cut in the whole beta. Wave 1 is warm contacts who will
 * tolerate anything; Wave 3 is cold and self-serve. A product with 80% Wave-1
 * retention and 15% Wave-3 retention has a distribution problem, not a retention
 * problem, and the aggregate number hides that completely.
 *
 * Returns only waves that have a non-empty cohort, so an empty Wave 3 is not
 * reported as "0% retained" — it is not reported at all.
 */
export function retentionByWave(
  teams: TeamStream[]
): { wave: 1 | 2 | 3; rate: number | null; cohort: number }[] {
  const byWave = new Map<1 | 2 | 3, TeamStream[]>();
  for (const t of teams) {
    const list = byWave.get(t.wave) ?? [];
    list.push(t);
    byWave.set(t.wave, list);
  }
  return [...byWave.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([wave, list]) => {
      const r = computeRetention(list);
      return { wave, rate: r.rate, cohort: r.cohort };
    });
}

/* ------------------------------------------------------------------ */
/* NPS                                                                 */
/* ------------------------------------------------------------------ */

export interface NpsResult {
  /** 0–10 answers received. */
  responses: number;
  /** Responses / teams invited. */
  responseRate: number | null;
  promoters: number;
  passives: number;
  detractors: number;
  /** %promoters − %detractors, in −100..100. */
  score: number | null;
}

/**
 * NPS: would they recommend it?
 *
 * Standard definition: 9–10 promoter, 7–8 passive, 0–6 detractor;
 * score = %promoters − %detractors.
 *
 * INFLATION NOTE — this is the metric most often reported dishonestly, in two
 * specific ways:
 *
 * 1. **Reporting the score without the response rate.** A score of 60 from 4
 *    responses out of 50 teams is not a score of 60; it is a score of 60 from
 *    8% of the cohort, and the 42 who did not answer are the interesting part.
 *    `responseRate` is returned alongside and both must be quoted together.
 *
 * 2. **Dropping the final question because the answers were bad.** The number is
 *    what it is. `null` is returned only when there are NO responses, which is a
 *    different statement from a low score.
 *
 * The spec calls NPS a Phase 3 metric; note that willingness-to-pay is the other
 * half of that and is NOT captured here — it comes from the interview script, not
 * from an event.
 */
export function computeNps(teams: TeamStream[]): NpsResult {
  const scores: number[] = [];
  for (const team of teams) {
    for (const e of team.events) {
      if (e.kind !== "nps" || e.score === undefined) continue;
      if (!Number.isInteger(e.score) || e.score < 0 || e.score > 10) {
        throw new Error(`beta-metrics: NPS score out of range: ${e.score}`);
      }
      scores.push(e.score);
    }
  }

  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  const passives = scores.length - promoters - detractors;

  /*
   * Integer arithmetic, deliberately.
   *
   * `(promoters / n) * 100 - (detractors / n) * 100` in floating point gives
   * 62.50000000000001 for the obvious input, which then prints as 62.5 and
   * compares unequal to 62.5 in a test. Rounding once at the end of an exact
   * integer expression keeps the number exact.
   */
  const score = scores.length === 0 ? null : ((promoters - detractors) * 100) / scores.length;

  return {
    responses: scores.length,
    responseRate: teams.length === 0 ? null : scores.length / teams.length,
    promoters,
    passives,
    detractors,
    score,
  };
}

/* ------------------------------------------------------------------ */
/* Feedback responsiveness (Principle 5)                               */
/* ------------------------------------------------------------------ */

export interface FeedbackResult {
  total: number;
  up: number;
  down: number;
  /** Teams that gave no feedback at all. Named, not counted — these are interviews waiting to happen. */
  silentTeams: string[];
}

/**
 * Principle 5 says every piece of feedback must produce a response within 48 h
 * and a fix or explicit decision within two weeks. This counts the feedback
 * itself; the RESPONSE half lives in the issue tracker and cannot be measured
 * from this stream. Reporting only this half is the difference between "we got
 * 40 pieces of feedback" and "we acted on 40 pieces of feedback", and Phase 3
 * fails on the second, not the first.
 */
export function computeFeedback(teams: TeamStream[]): FeedbackResult {
  let total = 0;
  let up = 0;
  let down = 0;
  const silentTeams: string[] = [];

  for (const team of teams) {
    const fb = team.events.filter((e) => e.kind === "feedback");
    for (const e of fb) {
      total += 1;
      if (e.sentiment === "up") up += 1;
      if (e.sentiment === "down") down += 1;
    }
    if (fb.length === 0) silentTeams.push(team.teamId);
  }

  return { total, up, down, silentTeams };
}
