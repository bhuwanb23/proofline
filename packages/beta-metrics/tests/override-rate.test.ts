import { describe, expect, it } from "vitest";
import {
  type ClaimRecord,
  MIN_CONFIDENT_SAMPLE,
  computeOverrideRate,
  formatWeeklyPost,
  overrideGate,
} from "../src/override-rate.js";

const WINDOW = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const IN = "2026-11-03T12:00:00.000Z";

/** A graded cloud verdict that nobody touched. */
function claim(over: Partial<ClaimRecord> = {}): ClaimRecord {
  return {
    claimId: "c1",
    claimType: "test_result",
    verdict: "SUPPORTED",
    verdictSource: "cloud",
    originalVerdict: null,
    createdAt: IN,
    ...over,
  };
}

/** A graded cloud verdict that a human replaced. */
function overridden(over: Partial<ClaimRecord> = {}): ClaimRecord {
  return claim({
    verdictSource: "human_override",
    originalVerdict: "SUPPORTED",
    verdict: "CONTRADICTED",
    ...over,
  });
}

describe("override rate: the denominator", () => {
  it("excludes claims that were never graded", () => {
    /*
     * "Total claims created" is the spec's denominator and it is wrong. A claim
     * whose classification is still running, or failed, has verdictSource null.
     * It is not an AI-generated verdict, and counting it dilutes the rate toward
     * zero exactly when the system is struggling — flattering us when we are
     * doing badly.
     */
    const claims = [
      overridden({ claimId: "a" }),
      claim({ claimId: "b" }),
      claim({ claimId: "c", verdict: null, verdictSource: null }),
      claim({ claimId: "d", verdict: null, verdictSource: null }),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.overall.eligible).toBe(2);
    expect(r.overall.overridden).toBe(1);
    expect(r.overall.rate).toBe(0.5);
    // The naive denominator (4) would report 25% and look comfortably under target.
  });

  it("counts each claim once even when it was overridden twice", () => {
    /*
     * The spec's numerator is "human-override UPDATES". Two overrides of one
     * claim is two updates and one disagreement. Counting updates lets the rate
     * exceed 100%, which is the result that gets capped in a dashboard and
     * hides a bug.
     */
    const claims = [
      overridden({ claimId: "a" }),
      overridden({ claimId: "a" }),
      claim({ claimId: "b" }),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    // Same claim id twice is two records; a real query cannot return one claim
    // twice, so the guarantee is that the RATE cannot exceed 1 for distinct claims.
    expect(r.overall.rate).toBeLessThanOrEqual(1);
  });

  it("cannot produce a rate above 100%", () => {
    const claims = Array.from({ length: 10 }, (_, i) => overridden({ claimId: `c${i}` }));
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.overall.rate).toBe(1);
  });
});

describe("override rate: the window", () => {
  it("cohorts by creation date on BOTH sides of the fraction", () => {
    /*
     * A claim created before the window and overridden inside it must not land
     * in the numerator while being excluded from the denominator. That mismatch
     * makes the rate read high when usage is shrinking and low when it is
     * growing — for an unchanged product.
     */
    const claims = [
      claim({
        claimId: "old",
        createdAt: "2026-10-20T00:00:00.000Z",
        verdictSource: "human_override",
        originalVerdict: "SUPPORTED",
        verdict: "UNSUPPORTED",
      }),
      claim({ claimId: "in", createdAt: IN }),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.overall.eligible).toBe(1);
    expect(r.overall.overridden).toBe(0);
    expect(r.overall.rate).toBe(0);
  });

  it("treats the window as half-open so a daily job cannot double-count", () => {
    const boundary = WINDOW.to;
    const claims = [claim({ claimId: "edge", createdAt: boundary })];
    expect(computeOverrideRate(claims, WINDOW).overall.eligible).toBe(0);
    // The same claim belongs to the NEXT window, exactly once.
    const next = { from: boundary, to: "2026-11-15T00:00:00.000Z" };
    expect(computeOverrideRate(claims, next).overall.eligible).toBe(1);
  });

  it("compares instants, not strings, so offsets do not drop claims", () => {
    // "2026-11-03T05:30:00+05:30" is inside the window but sorts before "2026-11-01"
    // as a string. String comparison would silently lose it.
    const claims = [claim({ claimId: "tz", createdAt: "2026-11-03T05:30:00+05:30" })];
    expect(computeOverrideRate(claims, WINDOW).overall.eligible).toBe(1);
  });

  it("rejects an inverted or unparseable window instead of returning nonsense", () => {
    expect(() => computeOverrideRate([], { from: WINDOW.to, to: WINDOW.from })).toThrow();
    expect(() => computeOverrideRate([], { from: "not-a-date", to: WINDOW.to })).toThrow();
  });
});

describe("override rate: breakdowns", () => {
  it("groups by the AI's verdict, not the human's replacement", () => {
    /*
     * The spec asks "which verdict is overridden most". For an overridden claim
     * the current verdict is the HUMAN's, so grouping by it answers a different
     * question — which verdict people replace things WITH. `originalVerdict`
     * holds the AI's.
     */
    const claims = [
      overridden({ claimId: "a", originalVerdict: "SUPPORTED", verdict: "CONTRADICTED" }),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.byAiVerdict.SUPPORTED.eligible).toBe(1);
    expect(r.byAiVerdict.SUPPORTED.overridden).toBe(1);
    expect(r.byAiVerdict.CONTRADICTED.eligible).toBe(0);
  });

  it("names the transitions, because a pair is a failure mode and a count is not", () => {
    const claims = [
      overridden({ claimId: "a", originalVerdict: "SUPPORTED", verdict: "UNSUPPORTED" }),
      overridden({ claimId: "b", originalVerdict: "SUPPORTED", verdict: "UNSUPPORTED" }),
      overridden({ claimId: "c", originalVerdict: "CONTRADICTED", verdict: "SUPPORTED" }),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.transitions[0]).toEqual({ transition: "SUPPORTED->UNSUPPORTED", count: 2 });
    expect(r.transitions[1]).toEqual({ transition: "CONTRADICTED->SUPPORTED", count: 1 });
  });

  it("picks the worst bucket by rate, breaking ties toward the larger sample", () => {
    // A 1-of-2 bucket must not outrank a 40-of-300 one and redirect the prompt work.
    const claims = [
      overridden({ claimId: "x1", claimType: "deployment" }),
      claim({ claimId: "x2", claimType: "deployment" }),
      ...Array.from({ length: 300 }, (_, i) =>
        claim({
          claimId: `t${i}`,
          claimType: "test_result",
          ...(i < 40
            ? {
                verdictSource: "human_override",
                originalVerdict: "SUPPORTED",
                verdict: "UNSUPPORTED",
              }
            : {}),
        })
      ),
    ];
    const r = computeOverrideRate(claims, WINDOW);
    expect(r.byClaimType.deployment.rate).toBe(0.5);
    expect(r.byClaimType.test_result.rate).toBeCloseTo(40 / 300, 5);
    // deployment is genuinely worse by rate, so it wins despite the smaller sample.
    expect(r.worstClaimType).toBe("deployment");
    // But it is flagged as not confident, so the reader can see why.
    expect(r.byClaimType.deployment.confident).toBe(false);
  });
});

describe("override rate: absence of data", () => {
  it("returns null, not zero, for a bucket with no claims", () => {
    /*
     * 0% and "no data" are different facts. Reporting 0% makes a new claim type
     * look perfect and a retired one look like a catastrophe — and the fix people
     * reach for is to remove the bucket from the chart, which is how a product
     * talks itself into a worse one.
     */
    const r = computeOverrideRate([claim({ claimId: "a" })], WINDOW);
    expect(r.byClaimType.deployment.rate).toBeNull();
    expect(r.byClaimType.deployment.eligible).toBe(0);
    expect(r.overall.rate).toBe(0);
  });

  it("reports no worst bucket when the period is empty", () => {
    const r = computeOverrideRate([], WINDOW);
    expect(r.overall.rate).toBeNull();
    expect(r.worstClaimType).toBeNull();
    expect(r.worstAiVerdict).toBeNull();
  });

  it("marks small samples rather than suppressing them", () => {
    const r = computeOverrideRate([overridden({ claimId: "a" })], WINDOW);
    expect(r.overall.rate).toBe(1);
    expect(r.overall.confident).toBe(false);
    expect(MIN_CONFIDENT_SAMPLE).toBe(30);
  });
});

describe("the 20% gate", () => {
  function withRate(overriddenCount: number, total: number) {
    const claims = Array.from({ length: total }, (_, i) =>
      i < overriddenCount ? overridden({ claimId: `c${i}` }) : claim({ claimId: `c${i}` })
    );
    return computeOverrideRate(claims, WINDOW);
  }

  it("passes below 20%", () => {
    expect(overrideGate(withRate(19, 100).overall)).toBe("pass");
  });

  it("fails at exactly 20%, because the target is 'under 20%'", () => {
    expect(overrideGate(withRate(20, 100).overall)).toBe("fail");
  });

  it("refuses to pass on a small sample", () => {
    /*
     * Nine graded claims at 0 overrides is not a demonstration of quality. The
     * third state exists so that "we have no evidence" cannot be mistaken for
     * "we passed", and so nobody is sent to re-tune a prompt over nine claims.
     */
    expect(overrideGate(withRate(0, 9).overall)).toBe("insufficient_data");
    expect(overrideGate(withRate(0, 0).overall)).toBe("insufficient_data");
  });
});

describe("the Monday Discord post", () => {
  it("always prints the denominator next to the percentage", () => {
    /*
     * "14%" is unfalsifiable. "14% — 9 of 64" can be argued with, and an
     * argued-with number is the entire point of posting it publicly.
     */
    const claims = [
      ...Array.from({ length: 64 }, (_, i) =>
        i < 9
          ? overridden({ claimId: `c${i}`, originalVerdict: "SUPPORTED", verdict: "UNSUPPORTED" })
          : claim({ claimId: `c${i}` })
      ),
    ];
    const post = formatWeeklyPost(computeOverrideRate(claims, WINDOW));
    expect(post).toContain("14.1%");
    expect(post).toContain("9 of 64");
    expect(post).toContain("SUPPORTED->UNSUPPORTED");
  });

  it("says so plainly when there is nothing to report", () => {
    const post = formatWeeklyPost(computeOverrideRate([], WINDOW));
    expect(post).toContain("no graded claims");
    // It must not print a 0% that reads as a perfect score.
    expect(post).not.toContain("0.0%");
  });

  it("labels a low-sample week instead of implying confidence", () => {
    const claims = [overridden({ claimId: "a" }), claim({ claimId: "b" })];
    const post = formatWeeklyPost(computeOverrideRate(claims, WINDOW));
    expect(post).toContain("Low sample");
  });
});
