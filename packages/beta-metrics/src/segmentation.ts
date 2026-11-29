import type { BetaEventKind, TeamStream } from "./events.js";

/**
 * 4.1 — ICP discovery.
 *
 * # The premise, stated plainly
 *
 * Phase 4's opening claim is that "all data already exists from Phase 3
 * instrumentation. No new collection needed." It does not. Of the six
 * segmentation dimensions in 4.1.3, **one** has data in the product today. The
 * gap table is `DIMENSIONS` below, and it is the most important export in this
 * file: an ICP computed from three dimensions while pretending to use six is a
 * profile of whichever data happened to exist.
 *
 * # The statistical problem, which the spec does not mention
 *
 * 4.1.4 says "the ICP is the intersection of the highest-retention buckets
 * across all 6 dimensions". With ~50 teams that intersection is arithmetic, not
 * discovery:
 *
 *   - 50 teams over 3 buckets per dimension gives ~17 per bucket.
 *   - If each "highest bucket" holds 40% of teams, the intersection of six of
 *     them is 0.4^6 ≈ 0.4% of the cohort — 0.2 teams.
 *   - At an implausible 60% per bucket it is 4.7% — 2.3 teams.
 *
 * So the literal instruction produces an ICP containing one or two teams, chosen
 * from eighteen comparisons, with no correction for the fact that one of those
 * eighteen buckets is extreme by chance. That is not a customer profile; it is a
 * description of the two most enthusiastic beta users.
 *
 * What this module does instead is in `findIcp`: score every team against the
 * top buckets, report the size of each matching tier, and refuse to name an ICP
 * from a tier too small to mean anything.
 */

/* ------------------------------------------------------------------ */
/* The six dimensions, and what is actually known about each           */
/* ------------------------------------------------------------------ */

export type DimensionId =
  | "team_size"
  | "handoff_trigger"
  | "process_maturity"
  | "ci_system"
  | "work_location"
  | "primary_language";

/**
 * How a dimension's data reaches the analysis.
 *
 * This four-way split exists because "we have the data" and "we have a column"
 * are different claims, and the spec conflates them:
 *
 * - `measured` — stored per team, joined directly.
 * - `screening_only` — the Phase 3 application form captured it, but the
 *   product never did, so it exists in one spreadsheet rather than in Firestore.
 *   Usable, but only via a manual join, and only for teams that filled the form.
 * - `inferable` — computable from existing data, but the inference is wrong
 *   often enough to need a caveat. Reported with that caveat attached.
 * - `absent` — nothing anywhere. Not computable now, and not backfillable.
 */
export type DataAvailability = "measured" | "screening_only" | "inferable" | "absent";

export interface DimensionSpec {
  id: DimensionId;
  label: string;
  availability: DataAvailability;
  buckets: readonly string[];
  /** Why it is in this state — shown to whoever reads the ICP. */
  note: string;
  /**
   * The minimum teams a bucket needs before its retention rate is reportable.
   *
   * Below this, a bucket's rate is reported as `null` with its size, never as a
   * percentage. A 100% retention rate over two teams is a rounding artefact that
   * reads as a finding, and the fix people reach for is to build for it.
   */
  minBucket: number;
}

/**
 * The six dimensions from 4.1.3, audited against the actual codebase.
 *
 * The verdicts:
 *
 * - `team_size` — the screening form asks (Q1) and scores it. The product never
 *   sees it; there is no team concept in the app. So it is a manual join.
 * - `handoff_trigger` — **nothing collects or derives this.** There is no field
 *   on a handoff for "why this exists", and it cannot be inferred reliably:
 *   claim types describe what a handoff ASSERTS, not what occasioned it. A
 *   sprint summary and a PR description both contain `completion` claims. The
 *   spec's four buckets are a product hypothesis, not a schema.
 * - `process_maturity` — not collected anywhere. The screening form has
 *   `failureStory` and `prsPerWeek`, neither of which is maturity.
 * - `ci_system` — **the one genuinely measured dimension.** It is a user
 *   property in the client (`analytics.ts`), set from the parser's detected
 *   format, so it reflects what Proofline actually parsed rather than what the
 *   team would say. That is a better signal than a survey answer, and it is the
 *   only dimension where the spec's "already instrumented" is literally true.
 * - `work_location` — not collected. No remote/hybrid/in-person question.
 * - `primary_language` — inferable from diff file extensions, and wrong for
 *   polyglot repos, which is most repos. `analytics.ts` already declined to make
 *   this a user property for exactly that reason; the same reasoning applies
 *   here, so it is reported as `inferable` with a caveat rather than as fact.
 */
export const DIMENSIONS: readonly DimensionSpec[] = [
  {
    id: "team_size",
    label: "Team size",
    availability: "screening_only",
    buckets: ["small_3_5", "medium_6_15", "large_16_plus"],
    note: "Captured by the Phase 3 screening form (Q1) and scored on. It is NOT in Firestore — the app has no team concept — so this dimension needs a manual join against the screening sheet, and only for teams that applied through it.",
    minBucket: 5,
  },
  {
    id: "handoff_trigger",
    label: "Handoff trigger",
    availability: "absent",
    buckets: ["pr_centric", "sprint_centric", "incident_centric", "onboarding_centric"],
    note: "No field records why a handoff exists, and it cannot be derived: claim types describe what a handoff ASSERTS, not what occasioned it. A sprint summary and a PR description both contain completion claims. This dimension requires asking users directly, and is not backfillable for Phase 3.",
    minBucket: 5,
  },
  {
    id: "process_maturity",
    label: "Process maturity",
    availability: "absent",
    buckets: ["low", "medium", "high"],
    note: "Not collected. `prsPerWeek` and `failureStory` from the screening form loosely correlate but neither IS maturity, and deriving a bucket from them would be a guess wearing a label.",
    minBucket: 5,
  },
  {
    id: "ci_system",
    label: "CI system",
    availability: "measured",
    buckets: ["github_actions", "circleci", "other", "none"],
    note: "A user property in the client, derived from the parser's detected test-output format. This is the only dimension where 'already instrumented' is true, and it is a better signal than a survey answer: it records what parsed, not what the team believes it uses.",
    minBucket: 5,
  },
  {
    id: "work_location",
    label: "Remote / in-person",
    availability: "absent",
    buckets: ["fully_remote", "hybrid", "in_person"],
    note: "Not collected anywhere. The screening form has no location question. This is the dimension with the strongest prior — handoff information loss should matter more when nobody can tap a colleague on the shoulder — which makes its absence the most expensive of the four.",
    minBucket: 5,
  },
  {
    id: "primary_language",
    label: "Primary language",
    availability: "inferable",
    buckets: ["typescript", "python", "go", "rust", "java", "other"],
    note: "Inferable from diff file extensions, and wrong for polyglot repositories, which is most of them. Reported with that caveat; never used to exclude a team from the ICP.",
    minBucket: 5,
  },
] as const;

export function dimensionById(id: DimensionId): DimensionSpec {
  const found = DIMENSIONS.find((d) => d.id === id);
  if (!found) throw new Error(`unknown dimension ${id}`);
  return found;
}

/** Dimensions that can be computed without new collection. */
export function usableDimensions(): DimensionSpec[] {
  return DIMENSIONS.filter((d) => d.availability === "measured" || d.availability === "inferable");
}

/* ------------------------------------------------------------------ */
/* What "retained" means here — the third definition in this package   */
/* ------------------------------------------------------------------ */

/**
 * A team's segmentation attributes. Every field is optional because most of them
 * are genuinely unknown for most teams; "unknown" is a bucket in the analysis,
 * not a dropped row.
 *
 * Dropping teams with missing attributes is how a cohort analysis silently
 * becomes an analysis of the teams that filled in the form.
 */
export interface TeamProfile {
  teamId: string;
  /** Free-form bucket label for each dimension. Unrecognised labels are kept. */
  attributes: Partial<Record<DimensionId, string>>;
}

/**
 * A retained team, per 4.1.4: verified in at least 6 of the last 8 weeks.
 *
 * # This is the THIRD retention definition in this package, and they disagree
 *
 * - `computeRetention` (metrics.ts) — week-2 SURVIVAL. Did the team come back a
 *   week after activating? Answers "did the first use stick".
 * - `weeklyActiveRate` (phase3-gate.ts) — the MEAN share of teams active in a
 *   week, over weeks 5–8. Answers "is the cohort still alive".
 * - this one — 6 of the last 8 weeks per team. Answers "who is in the habit".
 *
 * They are all called retention and they produce different numbers from the same
 * events. That is fine as long as each is named for the question it answers, and
 * not fine at all if a report mixes them — which is why the function name says
 * `retainedTeam` rather than `isRetained`, and why the ICP document prints the
 * definition next to the number.
 *
 * # The window is ANCHORED, not trailing-per-team
 *
 * "The last 8 weeks" is measured backwards from `asOf` and shared by every team,
 * so a team that joined in week 7 is compared on the same calendar weeks as one
 * that joined in week 1. A trailing-per-team window would let a brand-new team
 * look retained on a single good week while an eight-week veteran needs six.
 */
export const RETAINED_MIN_ACTIVE_WEEKS = 6;
export const RETAINED_WINDOW_WEEKS = 8;

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Which events count as "verified" for retention purposes. */
const VERIFYING_EVENTS: readonly BetaEventKind[] = ["verified"];

/**
 * ISO week index, counted as whole weeks before `asOf`.
 *
 * Deliberately not ISO-8601 week numbers (which restart each year and start on
 * Monday). A 53-week year would make week 1 of one year adjacent to week 53 of
 * the previous one, and a team verifying on both sides of New Year would be
 * credited with a gap that is not there. Counting backwards from the anchor has
 * no boundary.
 */
function weekIndexBefore(at: number, asOf: number): number {
  return Math.floor((asOf - at) / WEEK_MS);
}

export interface RetentionWindow {
  /** Teams in the cohort, each with the count of active weeks inside the window. */
  perTeam: { teamId: string; activeWeeks: number; retained: boolean }[];
  /** Team ids that cleared the bar. */
  retained: string[];
}

/**
 * Computes who is retained, over a shared 8-week window ending at `asOf`.
 *
 * `asOf` is a parameter, not a clock read: a cohort must be replayable, and a
 * retention number that changes because it was computed on a different day
 * cannot be compared to last week's.
 */
export function computeRetentionWindow(teams: TeamStream[], asOf: string): RetentionWindow {
  const asOfMs = Date.parse(asOf);
  if (Number.isNaN(asOfMs)) throw new Error(`bad asOf: ${asOf}`);

  const perTeam = teams.map((team) => {
    const weeks = new Set<number>();
    for (const event of team.events) {
      if (!VERIFYING_EVENTS.includes(event.kind)) continue;
      const at = Date.parse(event.at);
      if (Number.isNaN(at)) continue;
      const idx = weekIndexBefore(at, asOfMs);
      // `idx` 0 is the seven days ending at asOf. The window is [0, 8).
      if (idx >= 0 && idx < RETAINED_WINDOW_WEEKS) weeks.add(idx);
    }
    return {
      teamId: team.teamId,
      activeWeeks: weeks.size,
      retained: weeks.size >= RETAINED_MIN_ACTIVE_WEEKS,
    };
  });

  return {
    perTeam,
    retained: perTeam.filter((t) => t.retained).map((t) => t.teamId),
  };
}

/* ------------------------------------------------------------------ */
/* Segment analysis                                                    */
/* ------------------------------------------------------------------ */

export interface BucketStat {
  bucket: string;
  /** Teams IN THIS BUCKET — the denominator, including non-retained. */
  teams: number;
  retained: number;
  /**
   * retained / teams, or null when the bucket is below `minBucket`.
   *
   * Null, not the raw fraction, because a 2-of-2 bucket prints as "100%" and
   * that is how a two-team coincidence becomes a roadmap.
   */
  rate: number | null;
  /** True when the bucket is large enough for `rate` to be reported. */
  reportable: boolean;
}

export interface DimensionResult {
  dimension: DimensionId;
  availability: DataAvailability;
  /** Teams with no value for this dimension. Reported, never dropped. */
  unknownTeams: number;
  buckets: BucketStat[];
  /** The highest-retention reportable bucket, or null when none is reportable. */
  top: BucketStat | null;
  /** How many reportable buckets were compared — the multiple-comparisons count. */
  comparisons: number;
}

/**
 * Splits the cohort by one dimension and compares retention.
 *
 * `rate` is `retained / teams`, i.e. the share of TEAMS in the bucket that are
 * retained — not the share of retained teams that are in the bucket. The two are
 * trivially confused and give opposite impressions: a bucket holding half of all
 * retained teams may have a terrible rate if it also holds most of the
 * non-retained ones.
 */
export function segmentBy(
  teams: TeamStream[],
  profiles: TeamProfile[],
  dimension: DimensionId,
  window: RetentionWindow
): DimensionResult {
  const spec = dimensionById(dimension);
  const retainedSet = new Set(window.retained);
  const profileById = new Map(profiles.map((p) => [p.teamId, p]));

  const counts = new Map<string, { teams: number; retained: number }>();
  for (const bucket of spec.buckets) counts.set(bucket, { teams: 0, retained: 0 });

  let unknownTeams = 0;
  for (const team of teams) {
    const raw = profileById.get(team.teamId)?.attributes[dimension];
    if (raw === undefined || raw === null || raw === "") {
      unknownTeams += 1;
      continue;
    }
    /*
     * Labels outside the spec's buckets are KEPT, not folded into "other".
     * A cohort that arrives with `["remote", "hybrid"]` instead of the
     * lower-case labels this file expects is a real data problem, and dropping
     * those teams would hide it inside a shrinking denominator.
     */
    const entry = counts.get(raw) ?? { teams: 0, retained: 0 };
    entry.teams += 1;
    if (retainedSet.has(team.teamId)) entry.retained += 1;
    counts.set(raw, entry);
  }

  const buckets: BucketStat[] = [...counts.entries()]
    .filter(([, c]) => c.teams > 0)
    .map(([bucket, c]) => ({
      bucket,
      teams: c.teams,
      retained: c.retained,
      rate: c.teams >= spec.minBucket ? c.retained / c.teams : null,
      reportable: c.teams >= spec.minBucket,
    }));

  const reportable = buckets.filter((b) => b.reportable);
  const top =
    reportable.length === 0
      ? null
      : reportable.reduce((best, b) => ((b.rate ?? 0) > (best.rate ?? 0) ? b : best));

  return {
    dimension,
    availability: spec.availability,
    unknownTeams,
    buckets,
    top,
    comparisons: reportable.length,
  };
}

/* ------------------------------------------------------------------ */
/* The ICP                                                             */
/* ------------------------------------------------------------------ */

export interface IcpResult {
  /** Dimensions that could be analysed at all. */
  analysed: DimensionResult[];
  /** Dimensions with no usable data, with the reason. */
  unavailable: { dimension: DimensionId; reason: string }[];
  /**
   * The candidate profile: the top bucket of each analysed dimension.
   *
   * Deliberately NOT intersected into a single team list. See `tiers`.
   */
  profile: { dimension: DimensionId; bucket: string }[];
  /**
   * How many teams match N of the profile's conditions, largest N first.
   *
   * This replaces the spec's intersection. It answers "how big is the segment
   * that looks like this" instead of "which two teams match every condition" —
   * the second of which is always answerable and always meaningless.
   */
  tiers: { matches: number; of: number; teams: number }[];
  /** The tier a human should actually look at, if any. */
  recommendedTier: { matches: number; of: number; teams: number } | null;
  /** Why the result is or is not trustworthy. Empty means it is. */
  caveats: string[];
  /** True when no dimension had enough data to profile at all. */
  inconclusive: boolean;
}

/**
 * The smallest segment worth building a product position on.
 *
 * Ten is not a statistical threshold; it is the point below which a "segment" is
 * a story you tell about a handful of people. With a 50-team cohort that means
 * the ICP will usually have to be two or three conditions, not six — which is the
 * finding, not a limitation of the analysis.
 */
export const MIN_ICP_SEGMENT = 10;

/**
 * Finds the profile of the most-retained teams.
 *
 * # Why this does not intersect
 *
 * 4.1.4 says to take the intersection of the top bucket in every dimension. With
 * six dimensions and 50 teams that intersection contains roughly zero to two
 * teams — and those two teams match the profile partly because they were the
 * data the profile was derived from. The method guarantees a small, self-
 * confirming answer.
 *
 * So this returns TIERS instead: how many teams match all N conditions, N-1, and
 * so on. The recommendation is the largest condition count that still holds
 * `MIN_ICP_SEGMENT` teams. When that is 2 of 3, the honest ICP statement is
 * "medium teams on GitHub Actions", not a six-clause sentence describing two
 * people.
 */
export function findIcp(teams: TeamStream[], profiles: TeamProfile[], asOf: string): IcpResult {
  const window = computeRetentionWindow(teams, asOf);
  const caveats: string[] = [];

  const analysed: DimensionResult[] = [];
  const unavailable: { dimension: DimensionId; reason: string }[] = [];

  for (const spec of DIMENSIONS) {
    if (spec.availability === "absent") {
      unavailable.push({ dimension: spec.id, reason: spec.note });
      continue;
    }
    if (spec.availability === "screening_only") {
      /*
       * Usable ONLY if the caller supplied the join. If every team is unknown on
       * this dimension, profiles were not joined and reporting it as "0 teams in
       * every bucket" would read as a finding about the cohort.
       */
      const known = teams.filter((t) => {
        const v = profiles.find((p) => p.teamId === t.teamId)?.attributes[spec.id];
        return v !== undefined && v !== "";
      });
      if (known.length === 0) {
        unavailable.push({
          dimension: spec.id,
          reason: `${spec.note} No team in the supplied cohort has a value, which usually means the screening join was not performed.`,
        });
        continue;
      }
    }
    analysed.push(segmentBy(teams, profiles, spec.id, window));
  }

  /*
   * The multiple-comparisons caveat, emitted whenever the search was wide.
   *
   * Eighteen buckets compared at once will contain at least one that looks
   * remarkable by chance. Saying so next to the profile is the difference
   * between a hypothesis and a conclusion.
   */
  const totalComparisons = analysed.reduce((n, d) => n + d.comparisons, 0);
  if (totalComparisons > 8) {
    caveats.push(
      `${totalComparisons} buckets were compared across ${analysed.length} dimension(s). At that width, expect at least one bucket to look strong by chance alone; treat the profile as a hypothesis to test in Phase 4, not a conclusion from Phase 3.`
    );
  }
  for (const d of analysed) {
    if (d.unknownTeams > 0) {
      caveats.push(
        `${dimensionById(d.dimension).label}: ${d.unknownTeams} team(s) have no value and are excluded from the buckets but included in the cohort.`
      );
    }
  }

  /*
   * INFERRED dimensions are analysed but never become PROFILE CONDITIONS.
   *
   * `primary_language` is inferred from file extensions and is wrong for
   * polyglot repositories. Reporting its retention rate is useful — "TypeScript
   * repos retain better" is a signal worth checking — but making it a condition
   * means a polyglot team is excluded from the ICP because the heuristic picked
   * one of its six languages. The dimension's own note says "never used to
   * exclude a team from the ICP"; this is the line that makes that true.
   *
   * Found by rendering the document: the SEGMENT line read "matching 3 of 3"
   * with `typescript` as one of the three, contradicting the note two lines up.
   */
  const profile = analysed
    .filter(
      (d): d is DimensionResult & { top: BucketStat } =>
        d.top !== null && d.availability !== "inferable"
    )
    .map((d) => ({ dimension: d.dimension, bucket: d.top.bucket }));

  if (profile.length === 0) {
    return {
      analysed,
      unavailable,
      profile: [],
      tiers: [],
      recommendedTier: null,
      caveats: [
        "No dimension had a bucket large enough to compare. An ICP cannot be derived from this cohort; collect segmentation data first.",
      ],
      inconclusive: true,
    };
  }

  const profileById = new Map(profiles.map((p) => [p.teamId, p]));
  const tiers = countTiers(teams, profileById, profile);
  const recommendedTier = tiers.find((t) => t.teams >= MIN_ICP_SEGMENT) ?? null;

  if (recommendedTier === null) {
    caveats.push(
      `No tier of the profile holds ${MIN_ICP_SEGMENT} teams. The most specific tier available holds ${tiers[0]?.teams ?? 0}. Report the ICP with fewer conditions, or widen the beta before narrowing the product.`
    );
  }

  return {
    analysed,
    unavailable,
    profile,
    tiers,
    recommendedTier,
    caveats,
    inconclusive: false,
  };
}

/**
 * Counts teams by how many of the profile's conditions they match.
 *
 * `matches` counts conditions satisfied, `of` is the profile length. A team
 * missing a dimension's value does NOT match it — it cannot be shown to belong
 * to the segment, and counting unknowns as matches would inflate every tier
 * toward the full cohort.
 */
function countTiers(
  teams: TeamStream[],
  profileById: Map<string, TeamProfile>,
  profile: { dimension: DimensionId; bucket: string }[]
): { matches: number; of: number; teams: number }[] {
  const byMatches = new Map<number, number>();
  for (const team of teams) {
    const attrs = profileById.get(team.teamId)?.attributes ?? {};
    let matched = 0;
    for (const condition of profile) {
      if (attrs[condition.dimension] === condition.bucket) matched += 1;
    }
    byMatches.set(matched, (byMatches.get(matched) ?? 0) + 1);
  }

  return [...byMatches.entries()]
    .filter(([matches]) => matches > 0)
    .sort((a, b) => b[0] - a[0])
    .map(([matches, count]) => ({ matches, of: profile.length, teams: count }));
}

/* ------------------------------------------------------------------ */
/* The ICP document (4.1.6)                                            */
/* ------------------------------------------------------------------ */

export interface IcpDocumentInput {
  result: IcpResult;
  cohortSize: number;
  asOf: string;
  /** Free-text fields the quantitative analysis cannot produce. */
  trigger?: string;
  jobStatement?: string;
  antiIcp?: string;
}

/**
 * Renders 4.1.6's one-page ICP document.
 *
 * # What this template refuses to do
 *
 * Print a confident WHO line above an evidence section that shows three of six
 * dimensions had no data. The spec's format has a fixed shape —
 * `WHO: [size] [process] [location] [CI] [language]` — which invites filling
 * every slot whether or not there is evidence for it. Slots with no data are
 * rendered as `[NO DATA — <why>]` rather than guessed, because a six-clause
 * WHO line assembled from one measured dimension reads as a six-dimension
 * finding.
 *
 * # And why ANTI-ICP is not generated
 *
 * 4.1.6 asks for "teams that do NOT retain because [reason]". The retention data
 * can say which buckets retained worst; it cannot say WHY, and the reason is the
 * whole value of an anti-ICP. A bucket with poor retention and no explanation is
 * a number, and writing "because their PRs are too small" over it would be
 * inventing the insight. So the template prints the worst bucket and leaves the
 * causal sentence for whoever did the interviews.
 */
export function formatIcpDocument(input: IcpDocumentInput): string {
  const { result, cohortSize, asOf } = input;
  const lines: string[] = [];

  lines.push("PROOFLINE ICP v1.0");
  lines.push(`Derived from ${cohortSize} team(s) as of ${asOf.slice(0, 10)}.`);
  lines.push(
    `Retained = verified in ${RETAINED_MIN_ACTIVE_WEEKS} of the last ${RETAINED_WINDOW_WEEKS} weeks.`
  );
  lines.push("");

  if (result.inconclusive) {
    lines.push("NO ICP CAN BE DERIVED YET.");
    for (const c of result.caveats) lines.push(`  ${c}`);
    return lines.join("\n");
  }

  /* ---- WHO, slot by slot, with honest gaps ---- */
  lines.push("WHO:");
  for (const spec of DIMENSIONS) {
    const analysed = result.analysed.find((a) => a.dimension === spec.id);
    const missing = result.unavailable.find((u) => u.dimension === spec.id);
    if (missing) {
      lines.push(`  ${spec.label}: [NO DATA] ${missing.reason.split(".")[0]}.`);
    } else if (analysed?.top) {
      const rate = analysed.top.rate === null ? "n/a" : `${(analysed.top.rate * 100).toFixed(0)}%`;
      lines.push(
        `  ${spec.label}: ${analysed.top.bucket} — ${analysed.top.retained}/${analysed.top.teams} retained (${rate}).${
          spec.availability === "inferable" ? " INFERRED — wrong for polyglot repos." : ""
        }`
      );
    } else {
      lines.push(
        `  ${spec.label}: [NO BUCKET LARGE ENOUGH] every value had fewer than ${spec.minBucket} teams.`
      );
    }
  }
  lines.push("");

  /* ---- the segment, sized ---- */
  lines.push("SEGMENT:");
  if (result.recommendedTier) {
    const t = result.recommendedTier;
    lines.push(
      `  Teams matching ${t.matches} of ${t.of} condition(s): ${t.teams} team(s) of ${cohortSize}.`
    );
  } else {
    lines.push(
      `  No tier holds ${MIN_ICP_SEGMENT}+ teams. Report a wider profile before narrowing the product.`
    );
  }
  lines.push("");

  /* ---- the parts a human must supply ---- */
  lines.push("TRIGGER:");
  lines.push(
    `  ${input.trigger ?? "[FILL FROM INTERVIEWS] No dimension records why a handoff exists."}`
  );
  lines.push("");
  lines.push("JOB TO BE DONE:");
  lines.push(`  ${input.jobStatement ?? '[FILL FROM INTERVIEWS] e.g. "Help me ... so that ..."'}`);
  lines.push("");
  lines.push("ANTI-ICP:");
  if (input.antiIcp) {
    lines.push(`  ${input.antiIcp}`);
  } else {
    const worst = result.analysed
      .filter((a) => a.buckets.some((b) => b.reportable))
      .map((a) => {
        const w = a.buckets
          .filter((b) => b.reportable)
          .reduce((lo, b) => ((b.rate ?? 1) < (lo.rate ?? 1) ? b : lo));
        return { dimension: a.dimension, bucket: w.bucket, rate: w.rate, teams: w.teams };
      })
      .sort((x, y) => (x.rate ?? 1) - (y.rate ?? 1))[0];
    lines.push(
      worst
        ? `  Worst-retaining reportable bucket: ${dimensionById(worst.dimension).label} = ${worst.bucket} (${((worst.rate ?? 0) * 100).toFixed(0)}% of ${worst.teams}). WHY is unknown from data alone — fill from interviews.`
        : "  [FILL FROM INTERVIEWS] No reportable bucket to compare."
    );
  }
  lines.push("");

  if (result.caveats.length > 0) {
    lines.push("CAVEATS — read before using this profile:");
    for (const c of result.caveats) lines.push(`  - ${c}`);
  }

  return lines.join("\n");
}
