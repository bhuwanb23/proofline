import { describe, expect, it } from "vitest";
import { type JudgedClaim, computeAccuracy, disagreementsByVerdict } from "../src/accuracy.js";
import { THRESHOLDS, decide } from "../src/decision.js";
import type { TeamStream } from "../src/events.js";
import { computeActivation, computeNps, computeRetention } from "../src/metrics.js";
import { type Application, hasSpecificFailureStory, screen, screenAll } from "../src/screening.js";

const T0 = Date.parse("2026-01-01T00:00:00Z");
const day = (n: number) => new Date(T0 + n * 86_400_000).toISOString();

/* ------------------------------------------------------------------ */

describe("accuracy", () => {
  const judge = (
    modelVerdict: JudgedClaim["modelVerdict"],
    humanVerdict: JudgedClaim["humanVerdict"]
  ): JudgedClaim => ({
    claimId: `c${Math.random()}`,
    teamId: "t",
    modelVerdict,
    humanVerdict,
  });

  it("computes overall accuracy over decided claims", () => {
    const r = computeAccuracy([
      judge("SUPPORTED", "SUPPORTED"),
      judge("SUPPORTED", "SUPPORTED"),
      judge("UNSUPPORTED", "CONTRADICTED"),
      judge("STALE", "STALE"),
    ]);
    expect(r.judged).toBe(4);
    expect(r.overall).toBe(0.75);
  });

  it("counts undecidable claims separately and excludes them", () => {
    /*
     * The exclusion is visible rather than silent. Dropping "unclear" judgements
     * would remove exactly the cases the model finds hardest and report on the
     * easy remainder.
     */
    const r = computeAccuracy([
      judge("SUPPORTED", "SUPPORTED"),
      judge("UNKNOWN", null),
      judge("STALE", null),
    ]);
    expect(r.judged).toBe(1);
    expect(r.undecidable).toBe(2);
    expect(r.overall).toBe(1);
  });

  it("returns null precision when a class was never predicted", () => {
    // A model that never says CONTRADICTED has UNDEFINED contradicted precision.
    // 1.0 (vacuously true) and 0.0 (never tried) are both lies.
    const r = computeAccuracy([judge("SUPPORTED", "SUPPORTED")]);
    expect(r.contradictedPrecision).toBeNull();
    expect(r.supportedPrecision).toBe(1);
  });

  it("counts UNKNOWN as a class, so answering UNKNOWN constantly is punished", () => {
    /*
     * The inflation this stops: excluding UNKNOWN from scoring would let a model
     * that says "cannot verify" to everything score 100% on the classes it never
     * answered.
     */
    const r = computeAccuracy([
      judge("UNKNOWN", "SUPPORTED"),
      judge("UNKNOWN", "SUPPORTED"),
      judge("UNKNOWN", "UNSUPPORTED"),
    ]);
    expect(r.overall).toBe(0);
    expect(r.perVerdict.UNKNOWN.support).toBe(0);
    expect(r.perVerdict.SUPPORTED.recall).toBe(0);
  });

  it("separates a wrong SUPPORTED from a wrong UNSUPPORTED", () => {
    /*
     * These are not equally bad. A false SUPPORTED blesses a lie; a false
     * UNSUPPORTED withholds a blessing. Per-class precision is how the difference
     * shows up in one number.
     */
    const claims = [
      judge("SUPPORTED", "CONTRADICTED"), // blessed a lie
      judge("SUPPORTED", "CONTRADICTED"), // blessed a lie
      judge("SUPPORTED", "SUPPORTED"), // correct
      judge("UNSUPPORTED", "SUPPORTED"), // withheld
    ];
    const r = computeAccuracy(claims);
    expect(r.supportedPrecision).toBeCloseTo(1 / 3, 5);
    expect(r.overall).toBe(0.25);
  });

  it("groups disagreements into an interview agenda", () => {
    const claims = [
      judge("SUPPORTED", "CONTRADICTED"),
      judge("SUPPORTED", "CONTRADICTED"),
      judge("STALE", "UNSUPPORTED"),
      judge("UNSUPPORTED", "UNSUPPORTED"),
    ];
    const groups = disagreementsByVerdict(claims);
    const [first] = groups;
    expect(first).toBeDefined();
    expect(first?.modelVerdict).toBe("SUPPORTED");
    expect(first?.count).toBe(2);
    expect(groups.map((g) => g.modelVerdict)).not.toContain("UNSUPPORTED");
  });
});

/* ------------------------------------------------------------------ */

describe("decision", () => {
  function cohort(teams: number, retainedFraction: number, wave: 1 | 2 | 3 = 2): TeamStream[] {
    const retained = Math.round(teams * retainedFraction);
    return Array.from({ length: teams }, (_, i) => ({
      teamId: `t${i}`,
      wave,
      events: [
        { teamId: `t${i}`, kind: "invited" as const, at: day(0) },
        { teamId: `t${i}`, kind: "verified" as const, at: day(0), firstVerification: true },
        ...(i < retained ? [{ teamId: `t${i}`, kind: "verified" as const, at: day(7) }] : []),
      ],
    }));
  }

  const goodAccuracy = computeAccuracy(
    Array.from({ length: 20 }, () => ({
      claimId: "c",
      teamId: "t",
      modelVerdict: "SUPPORTED" as const,
      humanVerdict: "SUPPORTED" as const,
    }))
  );

  const goodNps = computeNps(
    Array.from({ length: 10 }, (_, i) => ({
      teamId: `t${i}`,
      wave: 2 as const,
      events: [{ teamId: `t${i}`, kind: "nps" as const, at: day(30), score: 9 }],
    }))
  );

  it("returns GO when retention and accuracy both clear", () => {
    const teams = cohort(12, 1);
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: goodAccuracy,
      nps: goodNps,
    });
    expect(r.decision).toBe("GO");
    expect(r.blockers).toEqual([]);
  });

  it("returns INSUFFICIENT_DATA, not GO, on a small cohort", () => {
    /*
     * The temptation at week 5: six warm teams, all retained, "on track". Six
     * teams is not evidence, and this guard is what says so out loud rather than
     * letting an enthusiastic week-5 read become a Phase 4 green light.
     */
    const teams = cohort(6, 1);
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: goodAccuracy,
      nps: goodNps,
    });
    expect(r.decision).toBe("INSUFFICIENT_DATA");
    expect(r.blockers).toEqual([]); // Not a "no" — a "not yet".
    expect(r.summary).toMatch(/too small/i);
  });

  it("returns ITERATE when retention fails and names it", () => {
    const teams = cohort(15, 0.2);
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: goodAccuracy,
      nps: goodNps,
    });
    expect(r.decision).toBe("ITERATE");
    expect(r.blockers).toContain("retention_rate");
  });

  it("returns ITERATE when accuracy fails even with perfect retention", () => {
    /*
     * The case that matters most: teams love it, it is wrong. A GO here would ship
     * a product that teaches people to trust falsehoods.
     */
    const teams = cohort(15, 1);
    const badAccuracy = computeAccuracy(
      Array.from({ length: 20 }, () => ({
        claimId: "c",
        teamId: "t",
        modelVerdict: "SUPPORTED" as const,
        humanVerdict: "CONTRADICTED" as const,
      }))
    );
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: badAccuracy,
      nps: goodNps,
    });
    expect(r.decision).toBe("ITERATE");
    expect(r.blockers).toContain("overall_accuracy");
    expect(r.blockers).toContain("supported_precision");
  });

  it("never lets a low NPS block a GO", () => {
    /*
     * Fifty teams is too small for NPS to be decisive, and making it a gate would
     * let four loud detractors veto a product twenty teams use weekly. It is
     * reported, not enforced.
     */
    const teams = cohort(15, 1);
    const angryNps = computeNps(
      Array.from({ length: 8 }, (_, i) => ({
        teamId: `t${i}`,
        wave: 2 as const,
        events: [{ teamId: `t${i}`, kind: "nps" as const, at: day(30), score: 2 }],
      }))
    );
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: goodAccuracy,
      nps: angryNps,
    });
    expect(angryNps.score).toBe(-100);
    expect(r.decision).toBe("GO");
    expect(r.criteria.find((c) => c.name === "nps")?.blocking).toBe(false);
  });

  it("calls a low-response NPS anecdote rather than signal", () => {
    /*
     * The denominator matters and my first version of this test got it wrong: it
     * passed a ONE-team array to `computeNps`, so a single response was 100% of the
     * respondents and the anecdote warning correctly did not fire. NPS response
     * rate is responses / teams, so the cohort has to be the real one.
     */
    const teams = cohort(15, 1);
    const thinNps = computeNps([
      ...teams.map((t) => ({ ...t, events: [...t.events] })),
      ...[
        {
          teamId: "t0",
          wave: 2 as const,
          events: [{ teamId: "t0", kind: "nps" as const, at: day(30), score: 10 }],
        },
      ],
    ]);
    const r = decide({
      activation: computeActivation(teams),
      retention: computeRetention(teams),
      accuracy: goodAccuracy,
      nps: thinNps,
    });
    const npsCriterion = r.criteria.find((c) => c.name === "nps");
    expect(npsCriterion?.description).toMatch(/ANECDOTE/);
  });

  it("ships thresholds that match the Phase 2 spec targets", () => {
    // The beta does not get a friendlier curve than the offline evaluation.
    expect(THRESHOLDS.overallAccuracy).toBe(0.75);
    expect(THRESHOLDS.supportedPrecision).toBe(0.85);
  });
});

/* ------------------------------------------------------------------ */

describe("screening", () => {
  const base: Application = {
    teamId: "t",
    teamSize: 8,
    prsPerWeek: 12,
    ci: "github_actions",
    host: "github",
    failureStory:
      "Last month a PR said the session refresh was complete, but the refresh handler was missing from the diff and we shipped a regression to production on Friday.",
    channel: "hn",
    role: "tech_lead",
  };

  it("accepts a textbook ICP application", () => {
    const r = screen(base);
    expect(r.score).toBe(5);
    expect(r.decision).toBe("accept");
  });

  it("declines a team that cannot name a specific failure", () => {
    /*
     * The spec's most important signal, and the least obvious: every operational
     * box ticked, but "handoffs are just annoying sometimes" means they have not
     * felt the pain hard enough to change behaviour. They churn politely.
     */
    const r = screen({ ...base, failureStory: "It's just annoying sometimes, you know?" });
    expect(r.score).toBe(4);
    expect(r.decision).toBe("accept");
    expect(r.reasons.find((x) => x.criterion === "specific_failure")?.passed).toBe(false);
  });

  it("declines below three criteria", () => {
    const r = screen({
      ...base,
      teamSize: 2,
      prsPerWeek: 1,
      ci: "none",
      failureStory: "Dunno.",
      role: "junior",
    });
    expect(r.score).toBe(0);
    expect(r.decision).toBe("decline");
  });

  it("waitlists at exactly three", () => {
    const r = screen({ ...base, teamSize: 2, ci: "none" });
    expect(r.score).toBe(3);
    expect(r.decision).toBe("waitlist");
  });

  it("warns about Bitbucket without scoring it", () => {
    /*
     * A warning is not a rejection. Bitbucket users can still paste `git diff`;
     * they just need onboarding to say so. Conflating "flagged" with "declined" is
     * how filters become unfair.
     */
    const r = screen({ ...base, host: "bitbucket" });
    expect(r.score).toBe(5);
    expect(r.decision).toBe("accept");
    expect(r.warnings.some((w) => /Bitbucket/.test(w))).toBe(true);
  });

  it("warns about a CTO but still scores the role as out-of-ICP", () => {
    const r = screen({ ...base, role: "cto" });
    expect(r.reasons.find((x) => x.criterion === "role")?.passed).toBe(false);
    expect(r.warnings.some((w) => /CTO/.test(w))).toBe(true);
  });

  it("requires a concrete marker in the failure story", () => {
    // Length alone is a bad proxy: three vague sentences pass a length check.
    expect(
      hasSpecificFailureStory(
        "It was bad and everyone was unhappy about it for a long time afterwards."
      )
    ).toBe(false);
    expect(
      hasSpecificFailureStory("The PR said auth was done but login.ts had no refresh handler.")
    ).toBe(true);
    expect(hasSpecificFailureStory("We rolled back a release because of it.")).toBe(true);
  });

  it("reports accept rate per channel so a dry funnel is visible early", () => {
    /*
     * If 30% of applicants decline-screen, Wave 3 cannot be filled from the
     * funnel — better known in week 2 than week 6.
     */
    const result = screenAll([
      base,
      { ...base, teamId: "t2", channel: "reddit" },
      { ...base, teamId: "t3", channel: "reddit", teamSize: 2, ci: "none", prsPerWeek: 1 },
    ]);
    expect(result.accepted).toHaveLength(2);
    expect(result.byChannel.hn?.acceptRate).toBe(1);
    expect(result.byChannel.reddit?.acceptRate).toBe(0.5);
  });
});
