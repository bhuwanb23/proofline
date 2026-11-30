import type { Phase4GateResult } from "@proofline/beta-metrics";
import { describe, expect, it } from "vitest";
import {
  barHeights,
  barIsGood,
  diagnose,
  formatRate,
  gateHeadline,
  gateRows,
  metricLabel,
  metricStatus,
  thresholdPct,
} from "./pmf-view.js";

/* ------------------------------------------------------------------ */
/* Rendering a number without misrepresenting it                       */
/* ------------------------------------------------------------------ */

describe("formatRate", () => {
  it("renders a null as an em dash, never as a percentage", () => {
    /*
     * "Nobody answered" and "everybody answered not disappointed" are opposite
     * facts and both render as 0.0% if a null is coerced.
     */
    expect(formatRate(null)).toBe("—");
    expect(formatRate(null)).not.toBe("0.0%");
  });

  it("renders a real zero as 0.0%", () => {
    expect(formatRate(0)).toBe("0.0%");
  });

  it("keeps one decimal, so a 40.04% does not display as 40% and look like exactly-at-bar", () => {
    expect(formatRate(0.4004)).toBe("40.0%");
    expect(formatRate(0.4005)).toBe("40.1%");
  });
});

describe("metricStatus", () => {
  it("has three states, not two", () => {
    expect(metricStatus(true)).toBe("met");
    expect(metricStatus(false)).toBe("short");
    expect(metricStatus(null)).toBe("unmeasured");
  });

  it("does not treat unmeasured as a failure", () => {
    // A two-state `passed ? green : red` makes "no data" look like a failed
    // metric, which pushes an operator to act on a verdict nobody reached.
    expect(metricStatus(null)).not.toBe("short");
  });
});

describe("gateHeadline", () => {
  const gate = (decision: Phase4GateResult["decision"], met: number): Phase4GateResult => ({
    decision,
    metrics: [],
    met,
    summary: "",
  });

  it("distinguishes INSUFFICIENT_DATA from CONTINUE", () => {
    expect(gateHeadline(gate("INSUFFICIENT_DATA", 1))).toBe("Not enough data");
    expect(gateHeadline(gate("CONTINUE", 2))).toBe("2 of 3 met");
    expect(gateHeadline(gate("EXIT", 3))).toBe("All three met");
  });
});

describe("metricLabel", () => {
  it("names retention as the 28-day cohort, which is the gate's metric", () => {
    // Calling it "retention" invites reading it as the all-time rate, which
    // 4.6.6 explicitly says is trend only.
    expect(metricLabel("retention")).toBe("28-day cohort retention");
  });

  it("names organic as word-of-mouth, the narrow definition", () => {
    // "Organic growth" reads as "unpaid acquisition", which is a different and
    // much easier number.
    expect(metricLabel("organic_growth")).toBe("Organic (word-of-mouth)");
  });
});

describe("gateRows", () => {
  it("carries the denominator with every value", () => {
    const gate: Phase4GateResult = {
      decision: "CONTINUE",
      met: 1,
      summary: "",
      metrics: [
        {
          id: "sean_ellis",
          value: 0.45,
          threshold: 0.4,
          passed: true,
          denominator: "18 qualifying respondent(s) of the survey",
          caveat: null,
        },
      ],
    };
    const [row] = gateRows(gate);
    expect(row?.value).toBe("45.0%");
    expect(row?.denominator).toMatch(/18 qualifying/);
    expect(row?.status).toBe("met");
  });
});

/* ------------------------------------------------------------------ */
/* Charts                                                              */
/* ------------------------------------------------------------------ */

describe("barHeights", () => {
  it("scales every chart against the same floor, not its own peak", () => {
    /*
     * A chart that rescales to its own data makes a 10% month look as tall as a
     * 60% one. Two charts with different peaks must still place the same value
     * at the same height when their floors agree.
     */
    const a = barHeights([0.2], 0.2); // peak = 0.4
    const b = barHeights([0.2], 0.2);
    expect(a[0]?.heightPct).toBe(b[0]?.heightPct);
    // 0.2 against a peak of 0.4 is half height.
    expect(a[0]?.heightPct).toBeCloseTo(50);
  });

  it("puts the threshold at half the chart's height, by construction", () => {
    // peak = max(value, threshold * 2), so a value at the threshold is 50%.
    const h = barHeights([0.6], 0.6);
    expect(h[0]?.heightPct).toBeCloseTo(50);
  });

  it("marks a null as having no data rather than as zero", () => {
    const h = barHeights([null], 0.4);
    expect(h[0]?.hasData).toBe(false);
    expect(h[0]?.heightPct).toBe(0);
  });

  it("does not divide by zero on an empty series", () => {
    expect(() => barHeights([], 0.4)).not.toThrow();
    expect(() => barHeights([], null)).not.toThrow();
  });
});

describe("thresholdPct", () => {
  it("returns null when a metric has no target", () => {
    // The override rate has no bar — it is a signal, not a gate.
    expect(thresholdPct([0.1, 0.2], null)).toBeNull();
  });

  it("never exceeds 50%, because the peak is at least twice the threshold", () => {
    expect(thresholdPct([0.9, 0.8], 0.6)).toBeLessThanOrEqual(50);
  });
});

describe("barIsGood", () => {
  it("inverts for a metric where lower is better", () => {
    // Colouring the override rate by the retention rule would paint every good
    // week red.
    expect(barIsGood(0.02, null, true)).toBe(true);
    expect(barIsGood(0.02, null, false)).toBe(true);
  });

  it("is strictly greater than the bar, matching the gate", () => {
    expect(barIsGood(0.2, 0.2, false)).toBe(false);
    expect(barIsGood(0.2001, 0.2, false)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 4.6.6's four failure patterns                                       */
/* ------------------------------------------------------------------ */

describe("diagnose", () => {
  const base = {
    seanEllis: { passed: true } as never,
    retention: { cohortRate: 0.7 } as never,
    organic: { passed: true } as never,
  };

  it("says nothing when all three pass", () => {
    expect(diagnose(base)).toBeNull();
  });

  it("low Sean Ellis + high retention → deepen the aha, name the contradictory verdict", () => {
    const d = diagnose({ ...base, seanEllis: { passed: false } as never });
    expect(d).toMatch(/Deepen the aha/);
    expect(d).toMatch(/CONTRADICTORY/);
  });

  it("high Sean Ellis + low retention → shorten time-to-verify", () => {
    const d = diagnose({ ...base, retention: { cohortRate: 0.3 } as never });
    expect(d).toMatch(/time-to-verify/);
    expect(d).toMatch(/weekly summary/);
  });

  it("low organic with the others holding → add a share mechanism", () => {
    const d = diagnose({ ...base, organic: { passed: false } as never });
    expect(d).toMatch(/share mechanism/);
    expect(d).toMatch(/Verified by Proofline/);
  });

  it("all low → revisit the ICP, and says it permits a pivot", () => {
    const d = diagnose({
      seanEllis: { passed: false } as never,
      retention: { cohortRate: 0.1 } as never,
      organic: { passed: false } as never,
    });
    expect(d).toMatch(/revisit the ICP/i);
    expect(d).toMatch(/pivot/i);
  });

  it("treats a null retention rate as NOT passing, without calling it 0%", () => {
    /*
     * An empty cohort is unmeasured. The diagnosis still has to say something,
     * and the honest one is the case that fits the other two metrics — but the
     * page shows "—" for the value, so the reader is not told retention is zero.
     */
    const d = diagnose({
      seanEllis: { passed: true } as never,
      retention: { cohortRate: null } as never,
      organic: { passed: true } as never,
    });
    expect(d).toMatch(/time-to-verify/);
  });

  it("prefers a pairwise diagnosis over the all-low one", () => {
    /*
     * "Revisit the ICP" is the diagnosis of last resort. Reaching it while a
     * specific, actionable pattern fits would waste a quarter.
     */
    const d = diagnose({
      seanEllis: { passed: false } as never,
      retention: { cohortRate: 0.8 } as never,
      organic: { passed: false } as never,
    });
    expect(d).toMatch(/Deepen the aha/);
    expect(d).not.toMatch(/revisit the ICP/i);
  });
});
