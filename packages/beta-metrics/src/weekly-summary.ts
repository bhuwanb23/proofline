/**
 * 4.2.4 — the weekly summary's arithmetic, separated from its delivery.
 *
 * # Why this is a pure module and not a scheduled function body
 *
 * The spec asks for a Cloud Function on a Scheduler trigger that emails a
 * digest. Two of those three things are testable code and one is deployment
 * configuration:
 *
 *   - WHICH teams get a summary, and WHAT each summary says, is arithmetic over
 *     handoff documents. That is this file. It takes a clock, a list of
 *     completed handoffs, and a list of preferences, and returns the summaries
 *     to send.
 *   - The cron expression, the SendGrid credential, and the Trigger Email
 *     extension's template are configuration. They live in `functions/src` and
 *     in this package's README, and they are the part that cannot be covered by
 *     a unit test no matter how it is written.
 *
 * Splitting them means the interesting half — the selection rule, the week
 * boundary, the quiet-hours decision — has tests, and the half that cannot be
 * tested is small enough to read in one sitting.
 *
 * # The week boundary is ISO-8601, and that is a decision
 *
 * The spec says `{isoWeek}`. ISO weeks start on MONDAY and week 1 is the week
 * containing the first Thursday. That is not the same as "last 7 days": a team
 * that did one handoff on Sunday evening and one on Monday morning has two
 * weeks' worth of activity under ISO and one under a rolling window.
 *
 * The scheduler fires Monday 09:00 UTC, so the ISO week that just ended is the
 * one to report — and using the ISO number rather than a timestamp is what lets
 * the document ID be the same string on every retry. A retried job overwrites
 * its own summary instead of sending a second email.
 */

/** A handoff, reduced to what the summary needs. */
export interface SummaryHandoff {
  handoffId: string;
  ownerUid: string;
  title: string;
  status: string;
  createdAt: string;
  verdictCounts?: Record<string, number> | null;
  overriddenCount?: number | null;
  claimCount: number;
}

export interface SummaryPreferences {
  ownerUid: string;
  /** Absent means the default, which is true. */
  weeklyEmailEnabled?: boolean;
  /** Absent means no address on file — the summary is written but not sent. */
  email?: string | null;
}

/** What 4.2.4 says a summary aggregates. */
export interface WeeklySummary {
  ownerUid: string;
  /** ISO-8601 week, e.g. `2026-W13`. The document ID's last segment. */
  isoWeek: string;
  /** Monday 00:00 UTC of the week reported. */
  weekStart: string;
  /** Sunday 23:59:59.999 UTC of the week reported. */
  weekEnd: string;
  /** Handoffs that completed verification in the week. 0 means no summary. */
  handoffsVerified: number;
  totalClaims: number;
  contradictionsFound: number;
  overridesApplied: number;
  /**
   * The claims text of the contradiction pattern seen most often, or null.
   *
   * The spec calls this `topContradiction` and leaves its type open. It is a
   * CLAIM TITLE, not a count: "the refresh token rotation has been implemented
   * and tested" repeating across three handoffs is the useful insight, and
   * "the most common verdict was CONTRADICTED" is not an insight at all.
   */
  topContradiction: string | null;
  /** Human-readable one-paragraph body, ready for the email template. */
  body: string;
}

/* ------------------------------------------------------------------ */
/* ISO week arithmetic                                                 */
/* ------------------------------------------------------------------ */

/**
 * The ISO-8601 week label for an instant: `YYYY-Www`.
 *
 * Implemented here rather than pulled from a date library because the rule is
 * nine lines and a dependency for it would be the fourth date library in this
 * repo. The subtlety is that the year in the label is the ISO week-year, not
 * the calendar year: 2027-01-01 is in week 53 of 2026, and a naive
 * `date.getFullYear()` gets that wrong one week in seven.
 */
export function isoWeekLabel(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // Thursday of this week decides the week-year. 0=Sun..6=Sat -> make Mon=0.
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const isoYear = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** Monday 00:00 UTC of the ISO week containing `at`. */
export function isoWeekStart(at: Date): Date {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum);
  return d;
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

/**
 * The teams that should receive a summary: at least one COMPLETE handoff in the
 * week.
 *
 * "Complete" is `status === "classified"`. Not `exported`, not "had claims" —
 * a run that finished classification put verdicts in front of a human, which is
 * the thing worth emailing about. A team that started three handoffs and
 * finished none gets nothing, and that is the correct outcome: the summary would
 * be a list of zeroes, and a weekly email that says "you did nothing" is the
 * fastest way to get filtered.
 *
 * Opted-out teams are excluded here rather than at send time, so the count in
 * the ops report ("summaries generated") matches the count of emails actually
 * queued.
 */
export function selectWeeklyRecipients(input: {
  handoffs: SummaryHandoff[];
  preferences: SummaryPreferences[];
  /**
   * An instant WITHIN the week to report — not "now".
   *
   * This distinction is the whole reason the parameter exists. The job runs
   * Monday 09:00 and must report the week that ENDED the previous Sunday. If the
   * window were derived from the run time, Monday 09:00 falls in the ISO week
   * that started seven hours earlier, so the job would scan a week containing
   * almost nothing, find no handoffs, and send nothing — every week, silently.
   *
   * The caller passes the instant it means (the scheduler passes `now - 1 day`,
   * which is always the Sunday of the week being reported). Tests pass what
   * they mean too. No default: a default here would be the bug.
   */
  reportWeek: string;
}): { summary: WeeklySummary; email: string | null }[] {
  const now = new Date(input.reportWeek);
  const weekStart = isoWeekStart(now);
  const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000 - 1);
  const label = isoWeekLabel(now);

  const prefsByUid = new Map(input.preferences.map((p) => [p.ownerUid, p]));
  const byOwner = new Map<string, SummaryHandoff[]>();

  for (const handoff of input.handoffs) {
    if (handoff.status !== "classified") continue;
    const at = Date.parse(handoff.createdAt);
    if (Number.isNaN(at)) continue;
    if (at < weekStart.getTime() || at > weekEnd.getTime()) continue;
    const list = byOwner.get(handoff.ownerUid) ?? [];
    list.push(handoff);
    byOwner.set(handoff.ownerUid, list);
  }

  const out: { summary: WeeklySummary; email: string | null }[] = [];
  for (const [ownerUid, list] of byOwner) {
    const pref = prefsByUid.get(ownerUid);
    /*
     * Default is ON, per 4.2.4. `undefined` means "never configured", which is
     * every team on day one, so treating it as opted-out would make the feature
     * dead on arrival. Only an explicit `false` opts out.
     */
    if (pref?.weeklyEmailEnabled === false) continue;

    const summary = buildSummary({ ownerUid, weekStart, weekEnd, label, handoffs: list });
    /*
     * A team with no email on file still gets a summary DOCUMENT.
     *
     * The document is the record; the email is a notification about the record.
     * Generating the document even when delivery is impossible means the
     * settings screen can show "last week's summary" without depending on
     * whether the mail extension was configured — and it means flipping the
     * toggle on later does not produce an empty history.
     */
    out.push({ summary, email: pref?.email ?? null });
  }

  return out.sort((a, b) => a.summary.ownerUid.localeCompare(b.summary.ownerUid));
}

/* ------------------------------------------------------------------ */
/* Aggregation                                                         */
/* ------------------------------------------------------------------ */

export function buildSummary(args: {
  ownerUid: string;
  weekStart: Date;
  weekEnd: Date;
  label: string;
  handoffs: SummaryHandoff[];
}): WeeklySummary {
  const { ownerUid, weekStart, weekEnd, label, handoffs } = args;

  let totalClaims = 0;
  let contradictionsFound = 0;
  let overridesApplied = 0;
  /* Contradiction surface, as a frequency map. */
  const patterns = new Map<string, number>();

  for (const h of handoffs) {
    totalClaims += h.claimCount;
    const counts = h.verdictCounts ?? {};
    const contradicted = counts.CONTRADICTED ?? 0;
    contradictionsFound += contradicted;
    overridesApplied += h.overriddenCount ?? 0;

    /*
     * The handoff TITLE stands in for the claim text.
     *
     * The claims themselves live in a subcollection, and reading every claim of
     * every handoff in the week to find the most repeated sentence would turn a
     * weekly job into a full collection scan. The title is written by the person
     * who wrote the handoff and is what they will recognise in an email. When a
     * title yields no contradictions it contributes nothing, which is correct.
     */
    if (contradicted > 0) {
      patterns.set(h.title, (patterns.get(h.title) ?? 0) + contradicted);
    }
  }

  const topContradiction = [...patterns.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return {
    ownerUid,
    isoWeek: label,
    weekStart: weekStart.toISOString(),
    weekEnd: weekEnd.toISOString(),
    handoffsVerified: handoffs.length,
    totalClaims,
    contradictionsFound,
    overridesApplied,
    topContradiction,
    body: composeBody({
      handoffsVerified: handoffs.length,
      totalClaims,
      contradictionsFound,
      overridesApplied,
      topContradiction,
      label,
    }),
  };
}

/**
 * The email body.
 *
 * Written to be true when the numbers are unflattering. A team whose week was
 * one handoff with two contradictions gets a sentence that says so, not a
 * "great week!" opener with the numbers underneath — a digest that congratulates
 * regardless of content teaches the reader to stop opening it.
 */
function composeBody(args: {
  handoffsVerified: number;
  totalClaims: number;
  contradictionsFound: number;
  overridesApplied: number;
  topContradiction: string | null;
  label: string;
}): string {
  const { handoffsVerified, totalClaims, contradictionsFound, overridesApplied } = args;
  const lines: string[] = [];

  lines.push(
    handoffsVerified === 1
      ? `Your team verified 1 handoff (${args.label}).`
      : `Your team verified ${handoffsVerified} handoffs (${args.label}).`
  );
  lines.push(
    `${totalClaims} claim${totalClaims === 1 ? "" : "s"} checked, ${contradictionsFound} contradicted by the code.`
  );
  if (overridesApplied > 0) {
    lines.push(
      `${overridesApplied} verdict${overridesApplied === 1 ? " was" : "s were"} corrected by a reviewer.`
    );
  }
  if (args.topContradiction) {
    lines.push(`Most frequent contradiction: "${args.topContradiction}".`);
  }
  if (contradictionsFound === 0 && handoffsVerified > 0) {
    /*
     * Zero contradictions is stated as a result, not skipped.
     *
     * A quiet week and a broken parser look identical if the email only
     * mentions contradictions when there are some. Saying "none" out loud means
     * a week of silence reads as a signal.
     */
    lines.push("No contradictions surfaced this week.");
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* The Firestore path                                                  */
/* ------------------------------------------------------------------ */

/** `weeklySummaries/{ownerUid}/weeks/{isoWeek}` — 4.2.4's path, exactly. */
export function weeklySummaryPath(ownerUid: string, isoWeek: string): string {
  return `weeklySummaries/${ownerUid}/weeks/${isoWeek}`;
}

/**
 * The summary is only sendable when the schedule fired on the week it means to
 * report.
 *
 * A Monday 09:00 run reports the week that ENDED the previous Sunday. If the
 * job is re-run on a Wednesday — a retry, or a manual backfill — the ISO week
 * containing "now" is a DIFFERENT, incomplete week, and generating a summary
 * for it would email people a partial week and then email them again the
 * following Monday with the real one.
 *
 * So the job takes an explicit `reportWeek` instant and refuses to default it
 * from the clock. Deployment passes "yesterday" and this function checks that
 * yesterday is in the week being reported.
 */
export function resolvesToReportedWeek(now: string, reportWeek: string): boolean {
  return isoWeekLabel(new Date(now)) === isoWeekLabel(new Date(reportWeek));
}
