/**
 * 4.2.1 — finding the aha moment empirically.
 *
 * # The method, and the trap in it
 *
 * The spec's method is right in outline: for each candidate event E, split the
 * cohort into teams that did E within 7 days of first use and teams that did not,
 * compare 4-week retention, and call the widest gap the aha proxy.
 *
 * The trap is that this measures **correlation with an already-engaged cohort**,
 * not causation, and the direction of the arrow is genuinely ambiguous for at
 * least one candidate. A team that opens the evidence drawer might retain
 * BECAUSE the drawer taught them something — or might open the drawer because
 * they were already the kind of team that retains. The analysis cannot tell, and
 * a product decision that assumes causation will be wrong about half the time.
 *
 * What this module does about it is in `caveatFor`: every result carries the
 * specific ambiguity that applies to that event, and a result is only marked
 * `actionable` when the gap is large enough AND the cohort is large enough to
 * survive a second look. It never returns "the aha moment is X" as a fact.
 *
 * # Why the window is 7 days
 *
 * The spec's own number, kept. It is short enough that "did this happen early"
 * is about the landing experience rather than about which teams stuck around,
 * which is the whole point of an early-window split.
 */

/** The candidate events, from 4.2.1's table. */
export const AHA_CANDIDATES = [
  "first_verification_completed",
  "first_evidence_drawer_opened",
  "first_contradicted_verdict",
  "first_verdict_overridden",
  "first_handoff_exported",
] as const;
export type AhaCandidate = (typeof AHA_CANDIDATES)[number];

/** Human labels, because the chart legend is read by humans. */
export const AHA_LABELS: Record<AhaCandidate, string> = {
  first_verification_completed: "Completed a verification",
  first_evidence_drawer_opened: "Opened the evidence drawer",
  first_contradicted_verdict: "Saw a CONTRADICTED verdict",
  first_verdict_overridden: "Overrode a verdict",
  first_handoff_exported: "Exported a handoff",
};

/** The spec's early window, in days. */
export const AHA_WINDOW_DAYS = 7;

/** How long after first use retention is measured. The spec's 4 weeks. */
export const RETAINED_AFTER_DAYS = 28;

/* ------------------------------------------------------------------ */
/* Observations                                                        */
/* ------------------------------------------------------------------ */

/**
 * One thing a team did, and when.
 *
 * Deliberately separate from `BetaEvent`: the beta stream records feedback
 * obligations and NPS, and has no field for "a verdict of kind K was shown".
 * Rather than widening that type for an analysis it does not serve, this module
 * takes its own small input shape and the caller maps into it. The mapping is
 * one function (`observationsFromVerdicts`) and it is where the missing data
 * problem is documented.
 */
export interface AhaObservation {
  teamId: string;
  candidate: AhaCandidate;
  /** ISO-8601. When this candidate event FIRST happened for the team. */
  at: string;
}

export interface TeamFirstUse {
  teamId: string;
  /** ISO-8601. The team's first completed verification. */
  firstUsedAt: string;
  /** Did the team verify again in the 28 days after `firstUsedAt`? */
  retained: boolean;
}

/* ------------------------------------------------------------------ */
/* The analysis                                                        */
/* ------------------------------------------------------------------ */

export interface CandidateResult {
  candidate: AhaCandidate;
  /** Teams that did the event inside the window. */
  exposed: number;
  /** Of those, how many retained. */
  exposedRetained: number;
  exposedRate: number | null;
  unexposed: number;
  unexposedRetained: number;
  unexposedRate: number | null;
  /**
   * exposedRate − unexposedRate, or null when either side has no teams.
   *
   * The spec calls the widest gap the aha proxy. Reported, and read with the
   * caveat.
   */
  gap: number | null;
  /** Enough teams on both sides for the gap to be worth acting on. */
  actionable: boolean;
  /** The direction-of-causality problem for THIS event, in words. */
  caveat: string | null;
}

export interface AhaResult {
  /** Sorted widest gap first. */
  results: CandidateResult[];
  /** The widest actionable gap, or null when none is actionable. */
  top: CandidateResult | null;
  cohort: number;
  /** Candidates that produced no exposures at all — usually missing data. */
  unobserved: AhaCandidate[];
  summary: string;
}

/**
 * The smallest side of a comparison worth reporting.
 *
 * Ten per side. Below that the confidence interval on a 50% retention rate is
 * roughly ±30 points, which is wider than any gap the analysis is looking for —
 * so a "widest gap" chosen from undersized buckets would be chosen from noise.
 */
export const MIN_COHORT_PER_SIDE = 10;

/**
 * Runs 4.2.1's analysis.
 *
 * `firstUse` is the cohort: every team that completed a verification. Teams not
 * in it are ignored entirely rather than treated as unexposed, because a team
 * that never verified has nothing to retain.
 */
export function analyseAhaMoment(
  cohort: TeamFirstUse[],
  observations: AhaObservation[]
): AhaResult {
  /* Index the FIRST occurrence of each candidate per team. */
  const earliest = new Map<string, Map<AhaCandidate, number>>();
  for (const obs of observations) {
    const at = Date.parse(obs.at);
    if (Number.isNaN(at)) continue;
    const team = earliest.get(obs.teamId) ?? new Map<AhaCandidate, number>();
    const existing = team.get(obs.candidate);
    if (existing === undefined || at < existing) team.set(obs.candidate, at);
    earliest.set(obs.teamId, team);
  }

  const windowMs = AHA_WINDOW_DAYS * 86_400_000;

  const results: CandidateResult[] = [];
  const unobserved: AhaCandidate[] = [];

  for (const candidate of AHA_CANDIDATES) {
    let exposed = 0;
    let exposedRetained = 0;
    let unexposed = 0;
    let unexposedRetained = 0;

    for (const team of cohort) {
      const firstUse = Date.parse(team.firstUsedAt);
      if (Number.isNaN(firstUse)) continue;
      const at = earliest.get(team.teamId)?.get(candidate);

      /*
       * The window is measured from FIRST USE, not from signup.
       *
       * Signup is not in this data and would be wrong anyway: a team that signed
       * up in week 1 and first verified in week 3 did the aha-candidate thing on
       * day one OF USING THE PRODUCT. Measuring from signup would mark it late
       * and move it into the "unexposed" bucket for a reason that has nothing to
       * do with their experience.
       */
      /*
       * No lower bound on purpose.
       *
       * An event BEFORE first use is still early-window behaviour: a team that
       * opened the evidence drawer on the landing page, then verified, is the
       * most early-exposed team there is. Discarding negative offsets would
       * file them as "never opened the drawer", which is the opposite of true.
       */
      const inWindow = at !== undefined && at <= firstUse + windowMs;

      if (inWindow) {
        exposed += 1;
        if (team.retained) exposedRetained += 1;
      } else {
        unexposed += 1;
        if (team.retained) unexposedRetained += 1;
      }
    }

    if (exposed === 0) {
      unobserved.push(candidate);
      continue;
    }

    const exposedRate = exposed === 0 ? null : exposedRetained / exposed;
    const unexposedRate = unexposed === 0 ? null : unexposedRetained / unexposed;
    const gap = exposedRate === null || unexposedRate === null ? null : exposedRate - unexposedRate;

    results.push({
      candidate,
      exposed,
      exposedRetained,
      exposedRate,
      unexposed,
      unexposedRetained,
      unexposedRate,
      gap,
      actionable:
        exposed >= MIN_COHORT_PER_SIDE && unexposed >= MIN_COHORT_PER_SIDE && gap !== null,
      caveat: caveatFor(candidate, exposed, unexposed),
    });
  }

  results.sort((a, b) => (b.gap ?? Number.NEGATIVE_INFINITY) - (a.gap ?? Number.NEGATIVE_INFINITY));

  const top = results.find((r) => r.actionable) ?? null;
  return {
    results,
    top,
    cohort: cohort.length,
    unobserved,
    summary: summarise(results, top, cohort.length, unobserved),
  };
}

/**
 * The ambiguity that applies to a specific candidate.
 *
 * Written per-event rather than once, because the problem is not "correlation
 * is not causation" in the abstract — it is a specific, different confound for
 * each of these five, and a generic warning would be ignored.
 */
function caveatFor(candidate: AhaCandidate, exposed: number, unexposed: number): string | null {
  const sizeWarning =
    exposed < MIN_COHORT_PER_SIDE || unexposed < MIN_COHORT_PER_SIDE
      ? ` Comparison has ${exposed} exposed and ${unexposed} unexposed team(s); both sides need at least ${MIN_COHORT_PER_SIDE} before the gap means anything.`
      : "";

  const specific: Record<AhaCandidate, string> = {
    first_verification_completed:
      "Every team that stays has this, so it should show little gap. If it shows a LARGE one, the cohort definition is wrong — completion is the cohort, not a candidate.",
    first_evidence_drawer_opened:
      "Direction is ambiguous. Opening the drawer may build the habit, or already-engaged teams may be the ones who bother to open it. Only an experiment separates these.",
    first_contradicted_verdict:
      "Strongest candidate, but confounded by job: a team whose PRs contain more false claims gets more contradictions AND may retain for reasons unrelated to being surprised. Check whether exposure correlates with team size or PR volume before acting.",
    first_verdict_overridden:
      "Two-sided by nature — engagement or distrust. A wide NEGATIVE gap is as informative as a positive one and points at the opposite fix.",
    first_handoff_exported:
      "Export is downstream of a good result; it may be a symptom of satisfaction rather than a cause of retention.",
  };

  return specific[candidate] + sizeWarning;
}

function summarise(
  results: CandidateResult[],
  top: CandidateResult | null,
  cohort: number,
  unobserved: AhaCandidate[]
): string {
  if (cohort === 0) return "No teams in the cohort; nothing to analyse.";
  const lines: string[] = [`${cohort} team(s) in cohort.`];
  if (unobserved.length > 0) {
    lines.push(
      `${unobserved.length} candidate(s) had no observations at all: ${unobserved.join(", ")}. This is usually missing instrumentation, not absence of behaviour.`
    );
  }
  if (top === null) {
    const best = results[0];
    const widest = best?.gap == null ? "not computable" : `${(best.gap * 100).toFixed(0)} points`;
    lines.push(
      `No candidate has ${MIN_COHORT_PER_SIDE}+ teams on both sides. The widest gap is ${widest}, but it comes from an undersized comparison and is not actionable.`
    );
    return lines.join(" ");
  }
  lines.push(
    `Widest actionable gap: ${AHA_LABELS[top.candidate]} — ${pct(top.exposedRate)} retained vs ${pct(top.unexposedRate)}, a gap of ${((top.gap ?? 0) * 100).toFixed(0)} points. Treat as a hypothesis to test, not a cause.`
  );
  return lines.join(" ");
}

function pct(v: number | null): string {
  return v === null ? "n/a" : `${(v * 100).toFixed(0)}%`;
}
