import { describe, expect, it } from "vitest";
import type { TeamStream } from "../src/events";
import {
  ORGANIC_GROWTH_TARGET,
  SEAN_ELLIS_TARGET,
  type SeanEllisResponse,
  type SignupRecord,
  computeExitRetention,
  computeOrganicGrowth,
  computeSeanEllis,
  evaluatePhase4Gate,
  isOrganic,
} from "../src/pmf-gate";

const AS_OF = "2026-12-28T00:00:00Z";
const WEEK = 7 * 86_400_000;
const asOfMs = Date.parse(AS_OF);

function team(id: string, weeksAgo: number[]): TeamStream {
  return {
    teamId: id,
    wave: 1,
    events: weeksAgo.map((w) => ({
      teamId: id,
      kind: "verified" as const,
      at: new Date(asOfMs - w * WEEK - 86_400_000).toISOString(),
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Sean Ellis                                                          */
/* ------------------------------------------------------------------ */

describe("computeSeanEllis", () => {
  const resp = (
    answer: SeanEllisResponse["answer"],
    days = 30,
    inIcp: boolean | null = true
  ): SeanEllisResponse => ({
    teamId: `t-${Math.random()}`,
    answer,
    daysSinceFirstUse: days,
    inIcp,
  });

  it("computes very_disappointed over qualifying respondents", () => {
    const r = computeSeanEllis([
      resp("very_disappointed"),
      resp("very_disappointed"),
      resp("somewhat_disappointed"),
      resp("not_disappointed"),
      resp("somewhat_disappointed"),
    ]);
    expect(r.qualifying).toBe(5);
    expect(r.score).toBeCloseTo(0.4, 5);
  });

  it("excludes respondents who have not used the product long enough", () => {
    /*
     * A team that answered on day one is describing the landing page. Including
     * them inflates the number in whichever direction the landing page moved
     * them, which is not a fact about the product.
     */
    const r = computeSeanEllis([
      resp("very_disappointed", 30),
      resp("very_disappointed", 1),
      resp("not_disappointed", 2),
    ]);
    expect(r.excludedTooNew).toBe(2);
    expect(r.qualifying).toBe(1);
    expect(r.score).toBe(1);
  });

  it("excludes respondents outside the ICP", () => {
    // PMF is a claim about a market, not about everyone who signed up.
    const r = computeSeanEllis([
      resp("very_disappointed", 30, true),
      resp("not_disappointed", 30, false),
    ]);
    expect(r.excludedNotIcp).toBe(1);
    expect(r.score).toBe(1);
  });

  it("says so when no ICP was supplied, rather than silently including everyone", () => {
    const r = computeSeanEllis([resp("very_disappointed", 30, null)]);
    expect(r.icpUnknown).toBe(true);
    expect(r.caveat).toContain("No ICP was supplied");
  });

  it("returns null, not 0, when nobody qualifies", () => {
    // "Nobody answered" and "nobody loves it" are different facts.
    const r = computeSeanEllis([resp("not_disappointed", 1)]);
    expect(r.score).toBeNull();
    expect(r.passed).toBeNull();
  });

  it("treats 40% exactly as a FAILURE", () => {
    // The spec says ">40%". A threshold an exactly-on-target value passes is not
    // a threshold.
    const r = computeSeanEllis([
      resp("very_disappointed"),
      resp("very_disappointed"),
      resp("somewhat_disappointed"),
      resp("somewhat_disappointed"),
      resp("not_disappointed"),
    ]);
    expect(r.score).toBeCloseTo(SEAN_ELLIS_TARGET, 5);
    expect(r.passed).toBe(false);
  });

  it("attaches a sample-size caveat below 25 qualifying responses", () => {
    const r = computeSeanEllis([resp("very_disappointed"), resp("not_disappointed")]);
    expect(r.caveat).toContain("directional only");
  });
});

/* ------------------------------------------------------------------ */
/* Retention                                                           */
/* ------------------------------------------------------------------ */

describe("computeExitRetention", () => {
  it("uses the same 6-of-8 definition as the ICP analysis", () => {
    const teams = [team("a", [0, 1, 2, 3, 4, 5]), team("b", [0, 1, 2, 3, 4, 5]), team("c", [0])];
    const r = computeExitRetention(teams, AS_OF);
    expect(r.retained).toBe(2);
    expect(r.cohort).toBe(3);
    expect(r.rate).toBeCloseTo(2 / 3, 5);
  });

  it("treats exactly 60% as a failure", () => {
    const teams = [
      team("a", [0, 1, 2, 3, 4, 5]),
      team("b", [0, 1, 2, 3, 4, 5]),
      team("c", [0, 1, 2, 3, 4, 5]),
      team("d", [0]),
      team("e", [0]),
    ];
    const r = computeExitRetention(teams, AS_OF);
    expect(r.rate).toBeCloseTo(0.6, 5);
    expect(r.passed).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Organic growth                                                      */
/* ------------------------------------------------------------------ */

describe("computeOrganicGrowth", () => {
  const signup = (channel: SignupRecord["channel"]): SignupRecord => ({
    teamId: `t-${Math.random()}`,
    channel,
    signedUpAt: AS_OF,
  });

  it("counts referral and word-of-mouth as organic, paid and outbound not", () => {
    expect(isOrganic("referral")).toBe(true);
    expect(isOrganic("word_of_mouth")).toBe(true);
    expect(isOrganic("open_source")).toBe(true);
    expect(isOrganic("paid")).toBe(false);
    expect(isOrganic("outbound")).toBe(false);
    expect(isOrganic("partner")).toBe(false);
  });

  it("treats direct_unknown as NOT organic", () => {
    /*
     * The conservative choice, and the conservative choice is right because this
     * metric gates a phase: a mis-attributed signup counted as organic can wave
     * through a market that is being bought rather than earned.
     */
    expect(isOrganic("direct_unknown")).toBe(false);
  });

  it("excludes unattributed signups from the denominator", () => {
    /*
     * Including `direct_unknown` in the denominator would mean "we failed to
     * attribute this" lowers the rate and "we recorded it properly" raises it —
     * making the metric a measure of the CRM rather than of the market. So they
     * are excluded AND counted, with a caveat pointing at the risk.
     */
    const r = computeOrganicGrowth([
      signup("referral"),
      signup("word_of_mouth"),
      signup("paid"),
      signup("direct_unknown"),
      signup("direct_unknown"),
    ]);
    expect(r.organic).toBe(2);
    expect(r.attributable).toBe(3);
    expect(r.unattributed).toBe(2);
    expect(r.rate).toBeCloseTo(2 / 3, 5);
    expect(r.caveat).toContain("no recorded channel");
  });

  it("treats exactly 20% as a failure", () => {
    const r = computeOrganicGrowth([
      signup("referral"),
      signup("paid"),
      signup("paid"),
      signup("paid"),
      signup("paid"),
    ]);
    expect(r.rate).toBeCloseTo(ORGANIC_GROWTH_TARGET, 5);
    expect(r.passed).toBe(false);
  });

  it("returns null when every signup is unattributed", () => {
    const r = computeOrganicGrowth([signup("direct_unknown")]);
    expect(r.rate).toBeNull();
    expect(r.passed).toBeNull();
  });

  it("breaks the count down by channel so the number is auditable", () => {
    const r = computeOrganicGrowth([signup("referral"), signup("referral"), signup("paid")]);
    expect(r.byChannel.referral).toBe(2);
    expect(r.byChannel.paid).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* The exit gate                                                       */
/* ------------------------------------------------------------------ */

describe("evaluatePhase4Gate", () => {
  const goodSean = computeSeanEllis(
    Array.from({ length: 30 }, (_, i) => ({
      teamId: `t${i}`,
      answer: (i < 20
        ? "very_disappointed"
        : "somewhat_disappointed") as SeanEllisResponse["answer"],
      daysSinceFirstUse: 30,
      inIcp: true,
    }))
  );
  const goodRetention = computeExitRetention(
    Array.from({ length: 10 }, (_, i) => team(`r${i}`, i < 8 ? [0, 1, 2, 3, 4, 5] : [0])),
    AS_OF
  );
  const goodOrganic = computeOrganicGrowth([
    ...Array.from({ length: 5 }, () => ({
      teamId: `o${Math.random()}`,
      channel: "referral" as const,
      signedUpAt: AS_OF,
    })),
    ...Array.from({ length: 5 }, () => ({
      teamId: `p${Math.random()}`,
      channel: "paid" as const,
      signedUpAt: AS_OF,
    })),
  ]);

  it("exits only when all three clear", () => {
    expect(
      evaluatePhase4Gate({ seanEllis: goodSean, retention: goodRetention, organic: goodOrganic })
        .decision
    ).toBe("EXIT");
  });

  it("continues when two of three are met, with NO close-enough tier", () => {
    /*
     * 3.6.6 allowed a "3 of 4, fourth close" tier. Phase 4's gate has no such
     * clause and none was invented: a repeatable motion with one leg short is
     * what you spend a phase disproving, not shipping past.
     */
    /*
     * 1 organic of 5 = 20%, which FAILS (">20%" is strictly greater). The
     * first version of this fixture used 1-of-2 = 50% and the gate correctly
     * said EXIT — the test was wrong, not the gate.
     */
    const shortOrganic = computeOrganicGrowth([
      { teamId: "a", channel: "referral", signedUpAt: AS_OF },
      { teamId: "b", channel: "paid", signedUpAt: AS_OF },
      { teamId: "c", channel: "paid", signedUpAt: AS_OF },
      { teamId: "d", channel: "outbound", signedUpAt: AS_OF },
      { teamId: "e", channel: "partner", signedUpAt: AS_OF },
    ]);
    const r = evaluatePhase4Gate({
      seanEllis: goodSean,
      retention: goodRetention,
      organic: shortOrganic,
    });
    expect(r.decision).toBe("CONTINUE");
    expect(r.met).toBe(2);
  });

  it("refuses to decide on partial data", () => {
    const noSurvey = computeSeanEllis([]);
    const r = evaluatePhase4Gate({
      seanEllis: noSurvey,
      retention: goodRetention,
      organic: goodOrganic,
    });
    expect(r.decision).toBe("INSUFFICIENT_DATA");
  });

  it("prints each metric's own denominator, because they differ", () => {
    const r = evaluatePhase4Gate({
      seanEllis: goodSean,
      retention: goodRetention,
      organic: goodOrganic,
    });
    const sean = r.metrics.find((m) => m.id === "sean_ellis");
    const ret = r.metrics.find((m) => m.id === "retention");
    // Respondents vs teams vs signups — three different populations.
    expect(sean?.denominator).toContain("respondent");
    expect(ret?.denominator).toContain("team");
    expect(r.metrics.find((m) => m.id === "organic_growth")?.denominator).toContain("signup");
  });
});
