import type { TeamStream } from "./events.js";

/**
 * 3.1.4 — the Beta Agreement, as something checkable.
 *
 * WHY THIS IS CODE AND NOT A PARAGRAPH IN A GOOGLE DOC
 *
 * The agreement has two columns. One is what the beta user promises, one is what
 * we promise. In practice, exactly one of those columns gets tracked. A team that
 * stops giving feedback shows up as a silent red cell in a spreadsheet and gets a
 * "nudge". A team that never receives the 48-hour bug response promised to them
 * shows up as... nothing. There is no cell.
 *
 * That asymmetry is the thing this module exists to break. Both columns are
 * measured, both are reported, and they are reported SEPARATELY — see the note on
 * `betaHealth` for why averaging them into one "agreement score" would be a bug.
 *
 * These are not legal obligations. The spec says so, and it is right: the
 * enforcement is social, and Wave 1 is personal relationships. But a commitment
 * you cannot count is a commitment you cannot keep track of either, and the
 * founder in week 6 has no memory for which of fifty teams got a reply.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

function parse(at: string): number {
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new Error(`beta-metrics: unparseable timestamp ${JSON.stringify(at)}`);
  return t;
}

/* ------------------------------------------------------------------ */
/* User side                                                           */
/* ------------------------------------------------------------------ */

export interface UserCommitmentResult {
  /**
   * Teams meeting the 3-real-handoffs-per-week floor, week by week.
   *
   * The denominator is WEEKS-OF-ACTIVE-BETA, not weeks-of-calendar, and it counts
   * from each team's invite. A team invited in week 6 cannot have a six-week
   * streak, and scoring them against one would report the recruitment schedule as
   * a compliance failure.
   */
  handoffCompliance: { teamId: string; weeksMet: number; weeksObserved: number; rate: number }[];
  /** Aggregate: teams meeting the 3/week floor in a majority of their observed weeks. */
  handoffCompliantTeams: number;
  /**
   * Teams giving thumbs on at least 50% of the verdicts they were shown.
   *
   * Coverage, not volume. See `metrics.ts` for why.
   */
  feedbackCoverage: {
    teamId: string;
    claimsShown: number;
    claimsJudged: number;
    rate: number | null;
  }[];
  feedbackCompliantTeams: number;
  /** Interviews completed per team. The agreement is ONE PER MONTH. */
  interviews: { teamId: string; completed: number; expected: number; met: boolean }[];
  /** Teams that filed at least one bug report. Reporting is a commitment. */
  bugReporters: number;
}

export function computeUserCommitments(teams: TeamStream[]): UserCommitmentResult {
  const handoffCompliance = teams.map((team) => {
    const invite = team.events.find((e) => e.kind === "invited");
    if (!invite) return { teamId: team.teamId, weeksMet: 0, weeksObserved: 0, rate: 0 };
    const start = parse(invite.at);
    const verifications = team.events.filter((e) => e.kind === "verified").map((e) => parse(e.at));
    const lastEvent = Math.max(start, ...team.events.map((e) => parse(e.at)));

    const weeksObserved = Math.max(1, Math.floor((lastEvent - start) / WEEK_MS) + 1);
    let weeksMet = 0;
    for (let w = 0; w < weeksObserved; w++) {
      const lo = start + w * WEEK_MS;
      const hi = lo + WEEK_MS;
      const count = verifications.filter((t) => t >= lo && t < hi).length;
      if (count >= 3) weeksMet += 1;
    }
    return {
      teamId: team.teamId,
      weeksMet,
      weeksObserved,
      rate: weeksObserved === 0 ? 0 : weeksMet / weeksObserved,
    };
  });

  const feedbackCoverage = teams.map((team) => {
    const claimsShown = team.events
      .filter((e) => e.kind === "verified")
      .reduce((sum, e) => sum + (e.claimsShown ?? 0), 0);
    /*
     * DISTINCT claim ids, not events.
     *
     * Thumbing the same verdict five times is one opinion. Counting events would
     * let a team that pins one good result to their dashboard hit a 50% bar while
     * ignoring everything else — and coverage is the thing the commitment is
     * actually about.
     */
    const judged = new Set<string>();
    for (const e of team.events) {
      if (e.kind === "feedback" && e.claimId) judged.add(e.claimId);
    }
    const claimsJudged = judged.size;
    return {
      teamId: team.teamId,
      claimsShown,
      claimsJudged,
      rate: claimsShown === 0 ? null : claimsJudged / claimsShown,
    };
  });

  const interviews = teams.map((team) => {
    const invite = team.events.find((e) => e.kind === "invited");
    const completed = team.events.filter((e) => e.kind === "interview").length;
    if (!invite) return { teamId: team.teamId, completed, expected: 0, met: completed > 0 };
    const days = (Math.max(...team.events.map((e) => parse(e.at))) - parse(invite.at)) / DAY_MS;
    /* One interview per month of participation, where a month is 30 days. A team
       in for three weeks is expected to have done zero, not one. */
    const expected = Math.floor(days / 30);
    return { teamId: team.teamId, completed, expected, met: completed >= expected };
  });

  return {
    handoffCompliance,
    handoffCompliantTeams: handoffCompliance.filter((h) => h.weeksObserved > 0 && h.rate >= 0.5)
      .length,
    feedbackCoverage,
    feedbackCompliantTeams: feedbackCoverage.filter((f) => f.rate !== null && f.rate >= 0.5).length,
    interviews,
    bugReporters: teams.filter((t) => t.events.some((e) => e.kind === "bug")).length,
  };
}

/* ------------------------------------------------------------------ */
/* Our side                                                            */
/* ------------------------------------------------------------------ */

/** 48 hours, from the agreement. Named because the number appears in prose in three places. */
export const RESPONSE_SLA_HOURS = 48;

export interface BugResponseResult {
  reports: {
    teamId: string;
    caseId: string;
    reportedAt: string;
    respondedAt: string | null;
    hours: number | null;
  }[];
  responded: number;
  unanswered: number;
  medianHours: number | null;
  /** Reports that breached 48 hours, or are still open past it. */
  breaches: number;
  /** True only when every report got a reply inside the SLA. */
  slaMet: boolean;
}

export function computeBugResponses(teams: TeamStream[], now?: string): BugResponseResult {
  /*
   * `now` is optional and exists for one reason: an OPEN report can breach the SLA
   * without anyone replying. A report filed four days ago and never answered is
   * already a breach, and a report filed an hour ago is not. Without a reference
   * point those two are indistinguishable, and the function would report "no
   * breaches" for a bug nobody has opened.
   */
  const nowMs = now === undefined ? undefined : parse(now);
  const reports: BugResponseResult["reports"] = [];

  for (const team of teams) {
    const byCase = new Map<string, { reportedAt?: string; respondedAt?: string }>();
    for (const e of team.events) {
      if (e.kind !== "bug" && e.kind !== "bugResponse") continue;
      const caseId = e.caseId ?? "(no caseId)";
      const entry = byCase.get(caseId) ?? {};
      if (e.kind === "bug") entry.reportedAt = e.at;
      else entry.respondedAt = e.at;
      byCase.set(caseId, entry);
    }
    for (const [caseId, entry] of byCase) {
      if (entry.reportedAt === undefined) continue; // A reply with no report is not a response.
      const reportedMs = parse(entry.reportedAt);
      const respondedMs = entry.respondedAt === undefined ? undefined : parse(entry.respondedAt);
      const endMs = respondedMs ?? nowMs;
      const hours = endMs === undefined ? null : (endMs - reportedMs) / 3_600_000;
      reports.push({
        teamId: team.teamId,
        caseId,
        reportedAt: entry.reportedAt,
        respondedAt: entry.respondedAt ?? null,
        hours,
      });
    }
  }

  const answered = reports
    .filter((r) => r.respondedAt !== null)
    .map((r) => r.hours)
    .filter((h): h is number => h !== null);
  answered.sort((a, b) => a - b);
  const medianHours =
    answered.length === 0
      ? null
      : answered.length % 2 === 1
        ? (answered[Math.floor(answered.length / 2)] ?? null)
        : ((answered[answered.length / 2 - 1] ?? 0) + (answered[answered.length / 2] ?? 0)) / 2;

  /*
   * A breach is a report whose response took over 48h OR which has been open that
   * long. Both count. An unanswered report is worse than a late one, and an SLA
   * that only measures the reports somebody got round to answering is a
   * measurement of our diligence in replying to easy questions.
   */
  const breaches = reports.filter((r) => r.hours !== null && r.hours > RESPONSE_SLA_HOURS).length;
  const unanswered = reports.filter((r) => r.respondedAt === null).length;

  return {
    reports,
    responded: reports.length - unanswered,
    unanswered,
    medianHours,
    breaches,
    /*
     * `slaMet` requires (broadly) every report answered in time. On zero reports it
     * is TRUE but `reports.length === 0` is reported alongside it, because "we met
     * the SLA" and "nobody reported a bug" are different sentences and only one of
     * them is good news.
     */
    slaMet: breaches === 0 && unanswered === 0,
  };
}

/* ------------------------------------------------------------------ */
/* The two columns, reported together but never merged                 */
/* ------------------------------------------------------------------ */

export interface BetaHealthReport {
  user: UserCommitmentResult;
  ours: BugResponseResult;
  /**
   * Commitments are reported as two columns and there is deliberately no
   * "agreement score".
   *
   * A single blended number would let our missed bug responses be averaged away by
   * fifty teams who filled in a survey. The agreement is asymmetric on purpose: we
   * wrote the terms, we recruited them, and we owe them a reply. If both columns
   * must be reduced to one sentence it is "N of 50 teams are on track; we owe M
   * replies", which is two facts, not a percentage.
   */
  summary: string;
}

export function betaHealth(teams: TeamStream[], now?: string): BetaHealthReport {
  const user = computeUserCommitments(teams);
  const ours = computeBugResponses(teams, now);

  const owing =
    ours.unanswered + ours.breaches > 0
      ? `; WE OWE ${ours.unanswered} unanswered and breached the 48h SLA ${ours.breaches} time(s)`
      : "; all bug reports answered within 48h";

  return {
    user,
    ours,
    summary: `${user.handoffCompliantTeams} of ${teams.length} teams meeting 3 handoffs/week; ${user.feedbackCompliantTeams} at ≥50% feedback coverage; ${user.bugReporters} filed a bug${owing}`,
  };
}
