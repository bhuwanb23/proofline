/**
 * The beta event log — the only source the four metrics are computed from.
 *
 * WHY THIS IS A SEPARATE PACKAGE AND NOT A FEW `logEvent` CALLS
 *
 * Phase 3's go/no-go decision is made from four numbers. If those numbers are
 * computed ad hoc — a query here, a spreadsheet there — then the decision is
 * only as good as whoever last edited the spreadsheet, and nobody can re-derive
 * it later. A decision that cannot be re-derived is a decision that cannot be
 * defended, and "we felt it was going well" is not a Phase 4 go-ahead.
 *
 * So: one append-only event stream, one pure function from stream to metrics, one
 * pure function from metrics to decision. Everything downstream is reproducible
 * from the events, and the whole thing is testable without a Firebase project.
 *
 * DELIBERATE OMISSIONS
 *
 * No timestamps are captured automatically. Every event carries the time it is
 * reported with, supplied by the caller. That is not laziness — it is what makes
 * the retention calculation testable. A function that reads `Date.now()` cannot
 * be given a 30-day-old cohort and checked.
 *
 * No user identifiers beyond an opaque `teamId`. Nothing here needs to know who
 * a person is, and a metrics package is exactly the wrong place to start
 * collecting identities.
 */

/**
 * Everything the beta agrees to measure.
 *
 * The first five are the four metrics. The last three exist because 3.1.4 is a
 * TWO-SIDED agreement and the first five only bind the beta user. `interview`,
 * `bug` and `bugResponse` make the obligations in the other direction countable:
 * "we respond to bug reports within 48 hours" is either true or false on any given
 * Friday, and nobody finds out which unless it is recorded as data.
 */
export type BetaEventKind =
  /** Invited and accepted access. Start of the funnel. */
  | "invited"
  /** Opened the app at least once. Weak — anyone does this. */
  | "opened"
  /** Completed a verification against real inputs. This is ACTIVATION. */
  | "verified"
  /** Left feedback (thumbs or written). Drives Principle 5. */
  | "feedback"
  /** Answered the NPS survey (or declined — see `score`). */
  | "nps"
  /** Completed the monthly 20-minute user interview. A USER commitment. */
  | "interview"
  /** Filed a bug report. A USER commitment ("report bugs, don't go silent"). */
  | "bug"
  /**
   * We replied to a bug report. OUR commitment, and the one most likely to be
   * broken silently: nobody audits the founder's inbox in week 6.
   */
  | "bugResponse";

export interface BetaEvent {
  /** Opaque team identifier. One per team, not per person. */
  teamId: string;
  kind: BetaEventKind;
  /**
   * ISO-8601 UTC timestamp, supplied by the caller.
   *
   * Every function in this package takes time as input rather than reading the
   * clock, so a cohort can be replayed and the answers do not change between
   * runs. A metric that drifts when re-computed is not a metric.
   */
  at: string;
  /**
   * Which wave the team was in (1–3). Required on `invited`; carried through so
   * a metric can be split by wave without joining another table.
   *
   * Waves are the unit of comparison that matters: Wave 1 is high-trust, warm
   * contacts; Wave 3 is cold, self-serve. If retention holds across waves the
   * product works, and if it only holds for Wave 1 the product works for people
   * who like you — which is the single most common way a beta lies.
   */
  wave?: 1 | 2 | 3;
  /** For `nps`: the 0–10 answer. */
  score?: number;
  /** For `feedback`: did they mark the specific run good or bad. */
  sentiment?: "up" | "down";
  /**
   * For `feedback`: which claim the thumbs applied to.
   *
   * Needed to measure the agreement's "👍/👎 on at least 50% of verdicts they
   * see". Without it, a thousand thumbs on one claim is indistinguishable from
   * engagement. Coverage is DISTINCT claims judged / claims shown, so this field
   * is what stops feedback VOLUME being mistaken for feedback BREADTH.
   */
  claimId?: string;
  /**
   * For `verified`: how many claim verdicts the run put in front of the team.
   *
   * The denominator for feedback coverage. Recorded at write time because it is
   * a property of that run — the number of claims a diff produced — and
   * recomputing it later would mean re-parsing a diff we no longer have.
   */
  claimsShown?: number;
  /**
   * For `bug` / `bugResponse`: correlates a report with our reply.
   *
   * Response latency is computed from the two timestamps, never stored as a
   * pre-computed "hours" field: a duration written by the thing being measured
   * can be wrong in the flattering direction.
   */
  caseId?: string;
  /**
   * Whether this verification was a FIRST verification for the team.
   *
   * Redundant with the stream (it can be derived) and stored anyway because the
   * derivation is the thing most likely to be got wrong: "first" depends on
   * sort order, and a stream collected out of order would silently mark the
   * wrong run as first. Recording it at write time — when the client already
   * knows — removes an ordering dependency from a headline metric.
   */
  firstVerification?: boolean;
}

/** A team's whole history, in the order the events arrived. */
export interface TeamStream {
  teamId: string;
  wave: 1 | 2 | 3;
  events: BetaEvent[];
}
