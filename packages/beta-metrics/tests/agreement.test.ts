import { describe, expect, it } from "vitest";
import {
  RESPONSE_SLA_HOURS,
  betaHealth,
  computeBugResponses,
  computeUserCommitments,
} from "../src/agreement.js";
import type { BetaEvent, TeamStream } from "../src/events.js";

const T0 = Date.parse("2026-03-02T00:00:00Z");
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();
const day = (n: number) => at(n * 24);

function team(teamId: string, events: BetaEvent[]): TeamStream {
  return { teamId, wave: 1, events };
}

const invite = (teamId: string, h = 0): BetaEvent => ({
  teamId,
  kind: "invited",
  at: at(h),
  wave: 1,
});

/* ------------------------------------------------------------------ */

describe("user side of the agreement (3.1.4)", () => {
  it("counts a week as met only at three real handoffs", () => {
    const t = team("a", [
      invite("a"),
      { teamId: "a", kind: "verified", at: at(1) },
      { teamId: "a", kind: "verified", at: at(2) },
      { teamId: "a", kind: "verified", at: at(3) },
      { teamId: "a", kind: "verified", at: at(200) }, // week 2, only one
    ]);
    const r = computeUserCommitments([t]);
    const week = r.handoffCompliance[0];
    expect(week?.weeksMet).toBe(1);
    expect(week?.weeksObserved).toBeGreaterThanOrEqual(2);
  });

  it("measures weeks observed from the invite, so a late recruit is not scored as failing", () => {
    /*
     * Wave 3 joins in week 6. Judging them against a six-week streak would report
     * the recruitment calendar as a compliance problem and would make Wave 3 look
     * categorically worse than Wave 1 on every commitment — which is the opposite
     * of what the wave split is for.
     */
    const early = team("early", [
      invite("early"),
      { teamId: "early", kind: "verified", at: day(1) },
      { teamId: "early", kind: "verified", at: day(1.1) },
      { teamId: "early", kind: "verified", at: day(1.2) },
    ]);
    const late = team("late", [
      invite("late", 24 * 40),
      { teamId: "late", kind: "verified", at: day(41) },
      { teamId: "late", kind: "verified", at: day(41.1) },
      { teamId: "late", kind: "verified", at: day(41.2) },
    ]);
    const r = computeUserCommitments([early, late]);
    const lateWeek = r.handoffCompliance.find((x) => x.teamId === "late");
    expect(lateWeek?.weeksObserved).toBe(1);
    expect(lateWeek?.weeksMet).toBe(1);
  });

  it("counts DISTINCT claims for feedback coverage, not thumbs", () => {
    /*
     * The inflation this stops: a team that thumbs the same verdict five times.
     * Volume would hit a 50% bar; breadth would not. The commitment is about
     * giving an opinion across the verdicts they see, not about tapping.
     */
    const t = team("a", [
      invite("a"),
      { teamId: "a", kind: "verified", at: at(1), claimsShown: 10 },
      { teamId: "a", kind: "feedback", at: at(2), claimId: "c1", sentiment: "up" },
      { teamId: "a", kind: "feedback", at: at(3), claimId: "c1", sentiment: "up" },
      { teamId: "a", kind: "feedback", at: at(4), claimId: "c1", sentiment: "up" },
    ]);
    const cov = computeUserCommitments([t]).feedbackCoverage[0];
    expect(cov?.claimsJudged).toBe(1);
    expect(cov?.rate).toBeCloseTo(0.1, 5);
  });

  it("returns null coverage when nothing was shown, rather than 0% or 100%", () => {
    // A team that never got a verdict has not failed to give feedback on verdicts.
    const t = team("a", [invite("a")]);
    const cov = computeUserCommitments([t]).feedbackCoverage[0];
    expect(cov?.rate).toBeNull();
  });

  it("expects one interview per 30 days, so a three-week-old team is not behind", () => {
    const fresh = team("fresh", [
      invite("fresh"),
      { teamId: "fresh", kind: "verified", at: day(5) },
    ]);
    const r = computeUserCommitments([fresh]);
    expect(r.interviews[0]?.expected).toBe(0);
    expect(r.interviews[0]?.met).toBe(true);
  });

  it("marks a two-month team behind when it has done no interview", () => {
    const old = team("old", [
      invite("old"),
      { teamId: "old", kind: "verified", at: day(1) },
      { teamId: "old", kind: "verified", at: day(59) },
    ]);
    const r = computeUserCommitments([old]);
    expect(r.interviews[0]?.expected).toBe(1);
    expect(r.interviews[0]?.met).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

describe("our side of the agreement (3.1.4)", () => {
  it("measures the 48h bug response from the two timestamps", () => {
    const r = computeBugResponses([
      team("a", [
        invite("a"),
        { teamId: "a", kind: "bug", at: at(0), caseId: "b1" },
        { teamId: "a", kind: "bugResponse", at: at(20), caseId: "b1" },
      ]),
    ]);
    expect(r.responded).toBe(1);
    expect(r.medianHours).toBe(20);
    expect(r.slaMet).toBe(true);
  });

  it("flags a 49-hour reply as a breach", () => {
    const r = computeBugResponses([
      team("a", [
        invite("a"),
        { teamId: "a", kind: "bug", at: at(0), caseId: "b1" },
        { teamId: "a", kind: "bugResponse", at: at(49), caseId: "b1" },
      ]),
    ]);
    expect(r.breaches).toBe(1);
    expect(r.slaMet).toBe(false);
  });

  it("counts an unanswered report that is already past the SLA as a breach", () => {
    /*
     * The failure this catches is the one that actually happens: the bug nobody
     * opened. Without a reference "now", an unanswered report has no duration, so
     * the naive implementation reports zero breaches and the SLA looks perfect
     * while a report sits there for a week.
     */
    const teams = [team("a", [invite("a"), { teamId: "a", kind: "bug", at: at(0), caseId: "b1" }])];
    const r = computeBugResponses(teams, at(72));
    expect(r.unanswered).toBe(1);
    expect(r.breaches).toBe(1);
    expect(r.slaMet).toBe(false);
  });

  it("does not count a fresh unanswered report as a breach yet", () => {
    // Filed an hour ago is not a broken promise. Distinguishing these two is the
    // entire reason `now` is a parameter.
    const teams = [team("a", [invite("a"), { teamId: "a", kind: "bug", at: at(0), caseId: "b1" }])];
    const r = computeBugResponses(teams, at(1));
    expect(r.unanswered).toBe(1);
    expect(r.breaches).toBe(0);
    expect(r.slaMet).toBe(false); // Still not "met": unanswered is unanswered.
  });

  it("ignores a bugResponse with no matching report", () => {
    // A reply to nothing is not a response to a bug. Counting it would let a
    // stray event improve the SLA.
    const r = computeBugResponses([
      team("a", [invite("a"), { teamId: "a", kind: "bugResponse", at: at(5), caseId: "ghost" }]),
    ]);
    expect(r.reports).toHaveLength(0);
    expect(r.responded).toBe(0);
  });

  it("reports slaMet on zero reports, with the count alongside so it cannot be read as praise", () => {
    const r = computeBugResponses([team("a", [invite("a")])]);
    expect(r.slaMet).toBe(true);
    expect(r.reports).toHaveLength(0);
    expect(r.medianHours).toBeNull();
  });

  it("names the SLA in one place", () => {
    expect(RESPONSE_SLA_HOURS).toBe(48);
  });
});

/* ------------------------------------------------------------------ */

describe("the two columns", () => {
  it("never blends our failures into a user score", () => {
    /*
     * Ten teams fully compliant, and we have ignored three bug reports. A blended
     * "agreement score" would read about 77% and look fine. The summary must say
     * both things, and ours must be the loud one.
     */
    const teams = Array.from({ length: 10 }, (_, i) => {
      const id = `t${i}`;
      const events: BetaEvent[] = [invite(id)];
      for (let w = 0; w < 3; w++) {
        for (let k = 0; k < 3; k++)
          events.push({ teamId: id, kind: "verified", at: day(w * 7 + k * 0.1) });
      }
      if (i < 3) {
        events.push({ teamId: id, kind: "bug", at: day(1), caseId: `b${i}` });
      }
      return team(id, events);
    });

    const health = betaHealth(teams, day(10));
    expect(health.user.handoffCompliantTeams).toBe(10);
    expect(health.ours.unanswered).toBe(3);
    expect(health.summary).toMatch(/WE OWE 3/);
  });

  it("says so plainly when we are meeting our side", () => {
    const health = betaHealth(
      [
        team("a", [
          invite("a"),
          { teamId: "a", kind: "bug", at: at(0), caseId: "b1" },
          { teamId: "a", kind: "bugResponse", at: at(2), caseId: "b1" },
        ]),
      ],
      at(10)
    );
    expect(health.summary).toMatch(/all bug reports answered within 48h/);
  });
});
