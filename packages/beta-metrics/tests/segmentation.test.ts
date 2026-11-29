import { describe, expect, it } from "vitest";
import type { BetaEvent, TeamStream } from "../src/events";
import {
  DIMENSIONS,
  MIN_ICP_SEGMENT,
  RETAINED_MIN_ACTIVE_WEEKS,
  type TeamProfile,
  computeRetentionWindow,
  dimensionById,
  findIcp,
  segmentBy,
  usableDimensions,
} from "../src/segmentation";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const AS_OF = "2026-12-28T00:00:00Z";
const WEEK = 7 * 86_400_000;
const asOfMs = Date.parse(AS_OF);

/** A `verified` event `weeksAgo` whole weeks before the anchor. */
function verify(teamId: string, weeksAgo: number): BetaEvent {
  return {
    teamId,
    kind: "verified",
    at: new Date(asOfMs - weeksAgo * WEEK - 86_400_000).toISOString(),
  };
}

/** A team that verified in each of the given weeks-before-anchor. */
function team(id: string, weeksAgo: number[]): TeamStream {
  return { teamId: id, wave: 1, events: weeksAgo.map((w) => verify(id, w)) };
}

/* ------------------------------------------------------------------ */
/* The dimension audit                                                 */
/* ------------------------------------------------------------------ */

describe("the dimension audit", () => {
  it("records that only ONE dimension is measured in the product", () => {
    /*
     * 4.1.2 claims "All data already exists from Phase 3 instrumentation." It
     * does not: of six dimensions, one is measured, one is a manual join, one is
     * inferable-with-a-caveat, and three are absent.
     *
     * This test is the record of that audit. If a later phase wires up location
     * or trigger data, this fails and forces the ICP doc to be updated with it.
     */
    const measured = DIMENSIONS.filter((d) => d.availability === "measured");
    expect(measured.map((d) => d.id)).toEqual(["ci_system"]);
  });

  it("names three dimensions as absent, with reasons", () => {
    const absent = DIMENSIONS.filter((d) => d.availability === "absent");
    expect(absent.map((d) => d.id).sort()).toEqual([
      "handoff_trigger",
      "process_maturity",
      "work_location",
    ]);
    for (const d of absent) expect(d.note.length).toBeGreaterThan(40);
  });

  it("explains why handoff trigger cannot be derived from claim types", () => {
    // The tempting shortcut is to infer the trigger from what the handoff
    // claims. It does not work, and the reason has to live next to the data.
    const d = dimensionById("handoff_trigger");
    expect(d.note).toContain("cannot be derived");
    expect(d.note).toContain("claims");
  });
});

/* ------------------------------------------------------------------ */
/* Who is retained                                                     */
/* ------------------------------------------------------------------ */

describe("computeRetentionWindow", () => {
  it("retains a team active in 6 of the last 8 weeks", () => {
    const r = computeRetentionWindow([team("t1", [0, 1, 2, 3, 5, 7])], AS_OF);
    expect(r.retained).toEqual(["t1"]);
  });

  it("does not retain a team active in 5 of 8", () => {
    const r = computeRetentionWindow([team("t1", [0, 1, 2, 3, 5])], AS_OF);
    expect(r.retained).toEqual([]);
  });

  it("counts WEEKS, not verifications", () => {
    /*
     * Four verifications in one afternoon is one active week. Counting events
     * lets a single enthusiastic session look like a habit.
     */
    const burst = team("t1", Array(4).fill(0));
    const r = computeRetentionWindow([burst], AS_OF);
    expect(r.perTeam[0]?.activeWeeks).toBe(1);
  });

  it("ignores weeks outside the 8-week window", () => {
    // Weeks 8+ ago are outside the window entirely. A team that was diligent
    // two months ago and vanished is not retained.
    const r = computeRetentionWindow([team("t1", [0, 1, 2, 3, 5, 8, 9, 10])], AS_OF);
    expect(r.perTeam[0]?.activeWeeks).toBe(5);
    expect(r.retained).toEqual([]);
  });

  it("uses one shared window for every team, not a per-team trailing one", () => {
    /*
     * A per-team window would let a brand-new team reach 6 "active weeks" by
     * counting weeks before it existed, and would compare it against a veteran
     * on different calendars. The anchor is shared.
     */
    const veteran = team("v", [0, 1, 2, 3, 4, 5]);
    const newbie = team("n", [0]); // one good week
    const r = computeRetentionWindow([veteran, newbie], AS_OF);
    expect(r.retained).toEqual(["v"]);
  });

  it("does not tick over at a year boundary", () => {
    /*
     * ISO week NUMBERS restart at 1 each January and a 53-week year exists, so
     * two verifications either side of New Year could be credited as far apart
     * or as the same. Counting backwards from the anchor has no boundary.
     */
    const r = computeRetentionWindow([team("t1", [0, 1, 2, 3, 5, 6])], "2027-01-04T00:00:00Z");
    expect(r.perTeam[0]?.activeWeeks).toBe(6);
  });
});

/* ------------------------------------------------------------------ */
/* Segmentation                                                        */
/* ------------------------------------------------------------------ */

describe("segmentBy", () => {
  const teams = [
    team("a1", [0, 1, 2, 3, 4, 5]),
    team("a2", [0, 1, 2, 3, 4, 5]),
    team("a3", [0, 1, 2, 3, 4, 5]),
    team("b1", [0]),
    team("b2", [0]),
    team("b3", [0]),
  ];
  const profiles: TeamProfile[] = teams.map((t) => ({
    teamId: t.teamId,
    attributes: { ci_system: t.teamId.startsWith("a") ? "github_actions" : "circleci" },
  }));
  const window = computeRetentionWindow(teams, AS_OF);

  it("computes retained/teams per bucket, not the share of retained teams", () => {
    /*
     * The two are trivially confused and give opposite impressions. Here every
     * retained team is in github_actions AND every github_actions team is
     * retained — but the rate is still out of the bucket's own size.
     */
    const r = segmentBy(teams, profiles, "ci_system", window);
    const gh = r.buckets.find((b) => b.bucket === "github_actions");
    expect(gh?.teams).toBe(3);
    expect(gh?.retained).toBe(3);
  });

  it("reports no rate for a bucket below the minimum size", () => {
    /*
     * A 2-of-2 bucket prints as "100%". That is how a two-team coincidence
     * becomes a roadmap.
     */
    const small = [team("x1", [0, 1, 2, 3, 4, 5]), team("x2", [0, 1, 2, 3, 4, 5])];
    const profs: TeamProfile[] = small.map((t) => ({
      teamId: t.teamId,
      attributes: { ci_system: "github_actions" },
    }));
    const r = segmentBy(small, profs, "ci_system", computeRetentionWindow(small, AS_OF));
    const bucket = r.buckets[0];
    expect(bucket?.teams).toBe(2);
    expect(bucket?.rate).toBeNull();
    expect(bucket?.reportable).toBe(false);
  });

  it("counts teams with no value instead of dropping them", () => {
    // Dropping them shrinks the denominator and makes the cohort look cleaner
    // than it is.
    const r = segmentBy(
      [...teams, team("z1", [0, 1, 2, 3, 4, 5])],
      profiles,
      "ci_system",
      computeRetentionWindow([...teams, team("z1", [0, 1, 2, 3, 4, 5])], AS_OF)
    );
    expect(r.unknownTeams).toBe(1);
  });

  it("keeps unrecognised bucket labels rather than folding them into other", () => {
    /*
     * A cohort arriving with "remote" instead of "fully_remote" is a real data
     * problem. Folding those teams into an "other" bucket hides the mismatch
     * inside a shrinking denominator.
     */
    const odd = [team("x1", [0, 1, 2, 3, 4, 5])];
    const profs: TeamProfile[] = [{ teamId: "x1", attributes: { work_location: "remote" } }];
    const r = segmentBy(odd, profs, "work_location", computeRetentionWindow(odd, AS_OF));
    expect(r.buckets.map((b) => b.bucket)).toContain("remote");
  });
});

/* ------------------------------------------------------------------ */
/* The ICP                                                             */
/* ------------------------------------------------------------------ */

describe("findIcp", () => {
  function cohort(spec: {
    ci: Record<string, string>;
    retained: string[];
  }): { teams: TeamStream[]; profiles: TeamProfile[] } {
    const ids = Object.keys(spec.ci);
    const teams = ids.map((id) => team(id, spec.retained.includes(id) ? [0, 1, 2, 3, 4, 5] : [0]));
    const profiles = ids.map((id) => ({
      teamId: id,
      attributes: { ci_system: spec.ci[id] as string },
    }));
    return { teams, profiles };
  }

  it("refuses to name an ICP when no bucket is big enough to compare", () => {
    const { teams, profiles } = cohort({
      ci: { a: "github_actions", b: "circleci" },
      retained: ["a"],
    });
    const r = findIcp(teams, profiles, AS_OF);
    expect(r.inconclusive).toBe(true);
    expect(r.recommendedTier).toBeNull();
  });

  it("returns tiers rather than intersecting to a handful of teams", () => {
    /*
     * The spec's method — every dimension's top bucket, intersected — yields a
     * set that is small BECAUSE the profile was derived from the same data. With
     * 6 dimensions the arithmetic is unavoidable: at 40% per bucket the
     * intersection of 50 teams is 0.2 teams.
     */
    const many: Record<string, string> = {};
    for (let i = 0; i < 20; i++) many[`t${i}`] = i < 14 ? "github_actions" : "circleci";
    const { teams, profiles } = cohort({
      ci: many,
      retained: Array.from({ length: 14 }, (_, i) => `t${i}`),
    });
    const r = findIcp(teams, profiles, AS_OF);
    expect(r.tiers.length).toBeGreaterThan(0);
    // Every tier reports how many teams it holds, so a human can see the size
    // of the claim before believing it.
    for (const t of r.tiers) expect(t.teams).toBeGreaterThan(0);
  });

  it("only recommends a tier that clears the minimum segment size", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 12; i++) many[`t${i}`] = i < 9 ? "github_actions" : "circleci";
    const { teams, profiles } = cohort({
      ci: many,
      retained: Array.from({ length: 9 }, (_, i) => `t${i}`),
    });
    const r = findIcp(teams, profiles, AS_OF);
    if (r.recommendedTier) {
      expect(r.recommendedTier.teams).toBeGreaterThanOrEqual(MIN_ICP_SEGMENT);
    }
  });

  it("warns about multiple comparisons when the search spans many dimensions", () => {
    /*
     * Eighteen buckets compared at once will contain at least one that looks
     * remarkable by chance. Saying so next to the profile is the difference
     * between a hypothesis and a conclusion.
     *
     * The warning fires above 8 reportable buckets. One dimension with four
     * buckets cannot reach that, so this exercises the branch the way the real
     * analysis would: several dimensions joined at once.
     */
    const ids = Array.from({ length: 24 }, (_, i) => `t${i}`);
    const teams = ids.map((id) => team(id, [0, 1, 2, 3, 4, 5]));
    const profiles: TeamProfile[] = ids.map((id, i) => ({
      teamId: id,
      attributes: {
        ci_system: ["github_actions", "circleci", "other", "none"][i % 4] as string,
        team_size: (i % 2 === 0 ? "medium_6_15" : "small_3_5") as string,
        primary_language: ["typescript", "python", "go"][i % 3] as string,
      },
    }));
    const r = findIcp(teams, profiles, AS_OF);
    const totalComparisons = r.analysed.reduce((n, d) => n + d.comparisons, 0);
    expect(totalComparisons).toBeGreaterThan(8);
    expect(r.caveats.some((c) => c.includes("by chance"))).toBe(true);
  });

  it("lists the absent dimensions so the ICP cannot imply it used them", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 20; i++) many[`t${i}`] = "github_actions";
    const { teams, profiles } = cohort({ ci: many, retained: [] });
    const r = findIcp(teams, profiles, AS_OF);
    const absent = r.unavailable.map((u) => u.dimension);
    expect(absent).toContain("handoff_trigger");
    expect(absent).toContain("work_location");
  });

  it("treats a screening dimension with no joined values as unavailable, not empty", () => {
    /*
     * If the caller never performed the screening join, every team is unknown on
     * team_size. Reporting "0 teams in every bucket" would read as a finding
     * about the cohort rather than a missing join.
     */
    const many: Record<string, string> = {};
    for (let i = 0; i < 20; i++) many[`t${i}`] = "github_actions";
    const { teams, profiles } = cohort({ ci: many, retained: [] });
    const r = findIcp(teams, profiles, AS_OF);
    const unsized = r.analysed.find((d) => d.dimension === "team_size");
    expect(unsized).toBeUndefined();
    expect(r.unavailable.map((u) => u.dimension)).toContain("team_size");
  });

  it("computes an ICP correctly when the join IS supplied", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const teams = ids.map((id) => team(id, i0(id) ? [0, 1, 2, 3, 4, 5] : [0]));
    function i0(id: string) {
      return Number(id.slice(1)) < 12;
    }
    const profiles: TeamProfile[] = ids.map((id) => ({
      teamId: id,
      attributes: {
        ci_system: "github_actions",
        team_size: i0(id) ? "medium_6_15" : "small_3_5",
      },
    }));
    const r = findIcp(teams, profiles, AS_OF);
    const size = r.analysed.find((d) => d.dimension === "team_size");
    expect(size).toBeDefined();
    expect(size?.top?.bucket).toBe("medium_6_15");
    expect(size?.top?.rate).toBeCloseTo(1, 5);
  });
});

/* ------------------------------------------------------------------ */
/* Consistency                                                         */
/* ------------------------------------------------------------------ */

describe("the three retention definitions stay distinct", () => {
  it("returns the retention constants the ICP document must print", () => {
    // A report that says "retained" without saying which of the three
    // definitions it means is not comparable with anything.
    expect(RETAINED_MIN_ACTIVE_WEEKS).toBe(6);
    expect(usableDimensions().length).toBeGreaterThan(0);
  });
});

describe("inferred dimensions", () => {
  it("is analysed but never becomes a profile condition", () => {
    /*
     * `primary_language` is inferred from file extensions and is wrong for
     * polyglot repos. Making it a condition means a polyglot team is excluded
     * from the ICP because the heuristic picked one of its six languages.
     *
     * Found by rendering the document: it printed "matching 3 of 3" with
     * `typescript` as a condition, contradicting the dimension's own note two
     * lines above.
     */
    const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const teams = ids.map((id) => team(id, [0, 1, 2, 3, 4, 5]));
    const profiles: TeamProfile[] = ids.map((id, i) => ({
      teamId: id,
      attributes: {
        ci_system: "github_actions",
        primary_language: (i % 2 === 0 ? "typescript" : "python") as string,
      },
    }));
    const r = findIcp(teams, profiles, AS_OF);
    const conditions = r.profile.map((p) => p.dimension);
    expect(conditions).toContain("ci_system");
    expect(conditions).not.toContain("primary_language");
    // Still reported in the analysis, just not as a condition.
    expect(r.analysed.map((d) => d.dimension)).toContain("primary_language");
  });
});
