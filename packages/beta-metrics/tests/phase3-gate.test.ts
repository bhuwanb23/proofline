import { describe, expect, it } from "vitest";
import type { ActivationResult, NpsResult, RetentionResult } from "../src/metrics";
import type { OverrideRateResult, RateBucket } from "../src/override-rate";
import {
  PHASE3_CHECKLIST,
  type Phase3GateInput,
  evaluateChecklist,
  evaluatePhase3Gate,
  formatDecisionPost,
  formatWeeklyReport,
} from "../src/phase3-gate";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const bucket = (rate: number | null, overridden = 0, eligible = 40): RateBucket => ({
  rate,
  overridden,
  eligible,
  // `confident` mirrors what `computeOverrideRate` sets: eligible >= 30.
  confident: eligible >= 30,
});

const override = (rate: number | null, eligible = 40): OverrideRateResult =>
  ({
    overall: bucket(rate, Math.round((rate ?? 0) * eligible), eligible),
    byClaimType: {},
    byAiVerdict: {},
    transitions: {},
    worstClaimType: null,
    worstAiVerdict: null,
  }) as OverrideRateResult;

const retention = (rate: number | null, cohort = 40): RetentionResult => ({
  cohort,
  retained: rate === null ? 0 : Math.round(rate * cohort),
  rate,
  detail: [],
});

const activation = (rate: number | null, openedOnly: string[] = []): ActivationResult =>
  ({
    invited: 50,
    activated: rate === null ? 0 : Math.round(rate * 50),
    rate,
    openedOnly,
    medianHoursToFirstValue: 4,
  }) as ActivationResult;

const nps = (score: number | null, responseRate = 0.6, responses = 30): NpsResult => ({
  score,
  responseRate,
  responses,
  promoters: 0,
  passives: 0,
  detractors: 0,
});

/** Everything passing unless overridden. */
function input(over: Partial<Phase3GateInput> = {}): Phase3GateInput {
  return {
    retention: retention(0.7),
    override: override(0.1),
    activation: activation(0.8),
    nps: nps(45),
    ...over,
  };
}

/* ------------------------------------------------------------------ */
/* The four tiers                                                      */
/* ------------------------------------------------------------------ */

describe("the gate tiers", () => {
  it("proceeds when all four clear their bars", () => {
    expect(evaluatePhase3Gate(input()).decision).toBe("PROCEED");
  });

  it("proceeds with a plan when three clear and the fourth is close", () => {
    /*
     * Retention 55% against a 60% bar: 5 points short, which is inside 10% of
     * 60 (6 points), so this is the 3-of-4 tier rather than an extension.
     */
    const r = evaluatePhase3Gate(input({ retention: retention(0.55) }));
    expect(r.decision).toBe("PROCEED_WITH_PLAN");
    expect(r.failed).toEqual(["retention"]);
    expect(r.plan?.[0]).toContain("Retention:");
  });

  it("extends when the fourth metric is NOT close", () => {
    // 40% against 60% is 20 points short — well outside the tolerance.
    const r = evaluatePhase3Gate(input({ retention: retention(0.4) }));
    expect(r.decision).toBe("EXTEND");
  });

  it("extends when two metrics fail even if both are close", () => {
    /*
     * The 3-of-4 tier is about ONE short metric. Two close-but-short metrics are
     * not "close enough overall" — that reading would let a product at 55/65
     * proceed, which the spec does not allow.
     */
    const r = evaluatePhase3Gate(
      input({ retention: retention(0.55), activation: activation(0.65) })
    );
    expect(r.decision).toBe("EXTEND");
    expect(r.met).toBe(2);
  });

  it("extends when three fail", () => {
    const r = evaluatePhase3Gate(
      input({ retention: retention(0.2), override: override(0.6), activation: activation(0.3) })
    );
    expect(r.decision).toBe("EXTEND");
    expect(r.met).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* The thresholds' edges                                               */
/* ------------------------------------------------------------------ */

describe("threshold edges", () => {
  it("treats an override rate of EXACTLY 20% as a failure", () => {
    /*
     * The spec says "<20%". Exactly 20 is not less than 20. A threshold that an
     * exactly-on-target value passes is not a threshold, and this is the one
     * boundary where a real cohort plausibly lands.
     */
    const r = evaluatePhase3Gate(input({ override: override(0.2) }));
    const m = r.metrics.find((x) => x.id === "override");
    expect(m?.passed).toBe(false);
  });

  it("treats 19.9% as a pass", () => {
    const r = evaluatePhase3Gate(input({ override: override(0.199) }));
    expect(r.metrics.find((x) => x.id === "override")?.passed).toBe(true);
  });

  it("treats retention of exactly 60% as meeting the bar", () => {
    // ">=60%" is inclusive, unlike the override bar. Both are the spec's.
    const r = evaluatePhase3Gate(input({ retention: retention(0.6) }));
    expect(r.metrics.find((x) => x.id === "retention")?.passed).toBe(true);
  });

  it("treats NPS of exactly 30 as meeting the bar", () => {
    const r = evaluatePhase3Gate(input({ nps: nps(30) }));
    expect(r.metrics.find((x) => x.id === "nps")?.passed).toBe(true);
  });

  it("treats NPS of 29 as failing but close", () => {
    // 30 − 29 = 1, inside 10% of 30 (3 points), so PROCEED_WITH_PLAN.
    const r = evaluatePhase3Gate(input({ nps: nps(29) }));
    expect(r.decision).toBe("PROCEED_WITH_PLAN");
  });
});

/* ------------------------------------------------------------------ */
/* STOP, and why it outranks everything                                */
/* ------------------------------------------------------------------ */

describe("the stop condition", () => {
  it("stops on low retention and negative NPS", () => {
    const r = evaluatePhase3Gate(input({ retention: retention(0.2), nps: nps(-10) }));
    expect(r.decision).toBe("STOP");
    expect(r.investigation).toContain("interviews");
  });

  it("stops even when the other two metrics are perfect", () => {
    /*
     * The spec lists STOP last in its gate listing. Implementing it in that
     * order would let "3 of 4 metrics met" reach PROCEED_WITH_PLAN before the
     * stop sign was ever read — a stop condition that a nearer branch can
     * shadow is decoration.
     */
    const r = evaluatePhase3Gate(
      input({
        retention: retention(0.2),
        nps: nps(-10),
        override: override(0.02),
        activation: activation(1),
      })
    );
    expect(r.decision).toBe("STOP");
  });

  it("does not stop on low retention alone", () => {
    // The condition is a conjunction. Low retention with decent NPS is a
    // retention problem, which EXTEND addresses; it is not "the product is
    // wrong".
    const r = evaluatePhase3Gate(input({ retention: retention(0.2), nps: nps(40) }));
    expect(r.decision).toBe("EXTEND");
  });

  it("does not stop on negative NPS alone", () => {
    const r = evaluatePhase3Gate(input({ retention: retention(0.4), nps: nps(-20) }));
    expect(r.decision).toBe("EXTEND");
  });
});

/* ------------------------------------------------------------------ */
/* Missing data                                                        */
/* ------------------------------------------------------------------ */

describe("insufficient data", () => {
  it("refuses to decide when a metric produced nothing", () => {
    // A gate that decides on partial data decides on whichever metrics
    // happened to be measurable.
    const r = evaluatePhase3Gate(input({ retention: retention(null) }));
    expect(r.decision).toBe("INSUFFICIENT_DATA");
  });

  it("does NOT fabricate 0% for a missing metric", () => {
    /*
     * The most damaging thing a metrics report can do: print a missing metric
     * as 0%, which reads as a catastrophic result when the instrument simply
     * did not fire.
     */
    const r = evaluatePhase3Gate(input({ override: override(null) }));
    expect(r.metrics.find((m) => m.id === "override")?.value).toBeNull();
    expect(r.metrics.find((m) => m.id === "override")?.passed).toBeNull();
  });

  it("reports an NPS gate that was met on a tiny sample, with the caveat attached", () => {
    /*
     * NPS is blocking in 3.6.6 (unlike decision.ts). If it can block, the reader
     * must see when it came from four people — so the caveat is not optional.
     */
    const r = evaluatePhase3Gate(input({ nps: nps(60, 0.08, 4) }));
    const m = r.metrics.find((x) => x.id === "nps");
    expect(m?.passed).toBe(true);
    expect(m?.caveat).toContain("BELOW the 40% floor");
  });

  it("flags an override rate computed on too few claims", () => {
    const r = evaluatePhase3Gate(input({ override: override(0.05, 8) }));
    expect(r.metrics.find((x) => x.id === "override")?.caveat).toContain("confidence floor");
  });
});

/* ------------------------------------------------------------------ */
/* Weekly-active vs week-2 retention                                   */
/* ------------------------------------------------------------------ */

describe("the retention measure", () => {
  it("averages weekly-active counts across the window, not a single week", () => {
    /*
     * 3.6.1: "≥60% of active teams verify at least once per week in Weeks 5–8".
     * Four weeks of 50-team counts: 40, 30, 20, 20 → mean 27.5/50 = 55%, a FAIL
     * — even though week 1 alone was 80% and would have passed.
     */
    const r = evaluatePhase3Gate(
      input({
        retention: retention(0.9), // deliberately different, to prove it is unused
        weeklyActiveTeams: [40, 30, 20, 20],
        teamsInWindow: 50,
      })
    );
    const m = r.metrics.find((x) => x.id === "retention");
    expect(m?.value).toBeCloseTo(0.55, 2);
    expect(m?.passed).toBe(false);
  });

  it("falls back to week-2 retention with a caveat when per-week data is absent", () => {
    const r = evaluatePhase3Gate(input({ retention: retention(0.65) }));
    const m = r.metrics.find((x) => x.id === "retention");
    expect(m?.value).toBeCloseTo(0.65, 2);
    expect(m?.caveat).toContain("different measures");
  });

  it("does not let one good week carry the average", () => {
    // 50, 10, 10, 10 → 20%, a clear fail. The max (100%) would have passed.
    const r = evaluatePhase3Gate(input({ weeklyActiveTeams: [50, 10, 10, 10], teamsInWindow: 50 }));
    expect(r.metrics.find((x) => x.id === "retention")?.passed).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* The weekly report                                                   */
/* ------------------------------------------------------------------ */

describe("formatWeeklyReport", () => {
  it("prints NPS in points, never as a percentage", () => {
    /*
     * The specific bug `beta-report.mts` records: NPS 30 through a percentage
     * formatter reads "3000%". Three units in one document and they must not
     * share a formatter.
     */
    const out = formatWeeklyReport({ ...input(), week: 6, date: "2026-11-30" });
    expect(out).toContain("Score: 45 (points");
    expect(out).not.toContain("4500%");
    expect(out).not.toContain("45%");
  });

  it("says NO DATA rather than 0% for a metric with no value", () => {
    const out = formatWeeklyReport({ ...input({ nps: nps(null) }), week: 4, date: "2026-11-02" });
    expect(out).toContain("NPS: NO DATA");
  });

  it("marks a close-but-short metric so the tier is legible", () => {
    const out = formatWeeklyReport({
      ...input({ retention: retention(0.55) }),
      week: 8,
      date: "2026-12-28",
    });
    expect(out).toContain("BELOW (close)");
  });

  it("carries the response-rate caveat into the printed report", () => {
    const out = formatWeeklyReport({
      ...input({ nps: nps(60, 0.08, 4) }),
      week: 8,
      date: "2026-12-28",
    });
    expect(out).toContain("BELOW the 40% floor");
  });

  it("prints the decision at the top, not buried", () => {
    const out = formatWeeklyReport({ ...input(), week: 8, date: "2026-12-28" });
    expect(out.split("\n")[2]).toContain("Gate status: PROCEED");
  });
});

/* ------------------------------------------------------------------ */
/* The completion checklist                                            */
/* ------------------------------------------------------------------ */

describe("the phase 3 checklist", () => {
  it("is NOT complete, and says which items block it", () => {
    /*
     * The single most important assertion in this file. A checklist that shows
     * all green would be the most dishonest artifact in the repo: three of the
     * six groups have blocked items whose reasons are documented in docs/33 and
     * docs/34, and the beta itself has not run.
     */
    const r = evaluateChecklist();
    expect(r.complete).toBe(false);
    expect(r.blocked.length).toBeGreaterThan(0);
  });

  it("gives every blocked item a reason", () => {
    // "Not done" without a reason becomes a mystery in week 9. The type allows
    // `reason` to be optional; this asserts the DATA never omits it.
    for (const item of evaluateChecklist().blocked) {
      expect(item.reason, `${item.id} is blocked with no reason`).toBeTruthy();
    }
  });

  it("stays incomplete even with every box checked, until a decision exists", () => {
    /*
     * 3.6.6: "Phase 3 is complete when every checkbox is checked AND the Phase 4
     * gate decision is made." A phase where all the code shipped but nobody
     * looked at the numbers is not complete.
     */
    const allDone = PHASE3_CHECKLIST.map((i) => ({ ...i, status: "done" as const }));
    expect(evaluateChecklist(allDone, null).complete).toBe(false);
    expect(evaluateChecklist(allDone, "PROCEED").complete).toBe(true);
  });

  it("records the shipped items as done rather than quietly omitting them", () => {
    const done = PHASE3_CHECKLIST.filter((i) => i.status === "done").map((i) => i.id);
    // The things 3.3–3.5 actually built.
    expect(done).toContain("inputs-github");
    expect(done).toContain("inputs-gitlab");
    expect(done).toContain("evidence-coverage");
    expect(done).toContain("feedback-thumbs");
  });

  it("names the Linear and Actions blockers by their real cause", () => {
    const byId = new Map(PHASE3_CHECKLIST.map((i) => [i.id, i]));
    expect(byId.get("inputs-linear")?.reason).toContain("server-side token");
    expect(byId.get("evidence-actions")?.reason).toContain("403");
  });
});

/* ------------------------------------------------------------------ */
/* The public decision post                                            */
/* ------------------------------------------------------------------ */

describe("formatDecisionPost", () => {
  it("states a failed metric as plainly as a passed one", () => {
    /*
     * The post goes to users who are being asked whether the numbers match
     * their experience. A template with room to bury a failure behind a success
     * would be used to bury it.
     */
    const r = evaluatePhase3Gate(input({ retention: retention(0.4) }));
    const post = formatDecisionPost(r, 50);
    expect(post).toContain("RETENTION: NOT MET");
    expect(post).toContain("OVERRIDE: MET");
  });

  it("asks the community the question the spec asks", () => {
    const post = formatDecisionPost(evaluatePhase3Gate(input()), 50);
    expect(post).toContain("Does this match your experience?");
  });

  it("never claims a decision when the data cannot support one", () => {
    const post = formatDecisionPost(evaluatePhase3Gate(input({ retention: retention(null) })), 50);
    expect(post).toContain("do not have enough data");
  });
});

describe("formatWeeklyReport against a partial breakdown", () => {
  it("survives a byAiVerdict map that omits verdicts nobody produced", () => {
    /*
     * Caught by running the report on a realistic cohort, not by a test.
     *
     * `OverrideRateResult.byAiVerdict` is typed `Record<OverrideVerdict, RateBucket>`,
     * but the real computation only produces entries for verdicts that occurred
     * — a cohort with no STALE verdicts has `null`/absent there. The report
     * dereferenced `.rate` unguarded and threw a TypeError, on the week the
     * numbers were being read most carefully.
     *
     * The type said it could not happen; the type was wrong. This pins the
     * runtime shape the type fails to describe.
     */
    const partial = {
      ...override(0.12),
      byAiVerdict: {
        SUPPORTED: bucket(0.08, 2, 25),
        CONTRADICTED: bucket(0, 0, 18),
        UNSUPPORTED: bucket(0.33, 7, 21),
        STALE: null,
        UNKNOWN: null,
      },
      byClaimType: {
        completion: bucket(0.1, 3, 30),
        test_result: null,
      },
    } as unknown as OverrideRateResult;

    expect(() =>
      formatWeeklyReport({ ...input({ override: partial }), week: 8, date: "2026-12-28" })
    ).not.toThrow();

    const out = formatWeeklyReport({
      ...input({ override: partial }),
      week: 8,
      date: "2026-12-28",
    });
    // The ones that exist are printed; the ones that do not are simply absent.
    expect(out).toContain("SUPPORTED");
    expect(out).not.toContain("STALE");
  });
});
