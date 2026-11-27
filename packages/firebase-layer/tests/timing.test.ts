import { describe, expect, it, vi } from "vitest";
import {
  PERFORMANCE_BUDGET_MS,
  TIMING_INTERVALS,
  TIMING_MARKS,
  TimingRecorder,
  emitTiming,
  timingEventParams,
  timingSummary,
  timingTable,
} from "../src/timing";

/**
 * Phase 2.4 — timing instrumentation.
 *
 * The property under test throughout: a measurement that did not happen must
 * never be reported as a number. An absent mark reported as 0 ms would make WASM
 * parse look instantaneous, time-to-badge look perfect, and every percentile in
 * Analytics shift toward zero — the instrumentation would confidently describe a
 * system that was never observed.
 */

/** A clock that advances by a fixed step per read, so arithmetic is exact. */
function steppingClock(stepMs = 10): () => number {
  let t = 1000;
  return () => {
    t += stepMs;
    return t;
  };
}

function fullRun(stepMs = 10, condition: "A" | "C" | "unspecified" = "A") {
  const rec = new TimingRecorder({ runId: "r1", condition, now: steppingClock(stepMs) });
  for (const mark of TIMING_MARKS) rec.mark(mark);
  return rec;
}

describe("TimingRecorder", () => {
  it("records every mark the spec names", () => {
    expect(TIMING_MARKS).toHaveLength(13);
    expect(TIMING_MARKS[0]).toBe("T0");
    expect(TIMING_MARKS[12]).toBe("T12");
  });

  it("computes intervals from the recorded marks", () => {
    const report = fullRun(10).report();
    const wasm = report.intervals.find((i) => i.id === "wasm_parse");
    // The interval is T4→T6, not T5→T6: it includes the T5 mark and the work
    // between it and T6. Two clock steps.
    expect(wasm?.ms).toBe(20);
  });

  it("reports a missing interval as null, never as zero", () => {
    // The whole point. A zero would read as "instantaneous" and hide the fact
    // that the mark was never taken.
    const rec = new TimingRecorder({ now: steppingClock(5) });
    rec.mark("T0");
    rec.mark("T4");
    const report = rec.report();
    const wasm = report.intervals.find((i) => i.id === "wasm_parse");
    expect(wasm?.ms).toBeNull();
    expect(report.missing).toContain("T5");
    expect(report.missing).toContain("T6");
  });

  it("does not treat the first mark as necessarily T0", () => {
    // A caller that starts recording at T1 gets intervals relative to T1, and
    // T0→T10 is null rather than silently measured from T1.
    const rec = new TimingRecorder({ now: steppingClock(10) });
    rec.mark("T1");
    rec.mark("T2");
    expect(rec.report().intervals.find((i) => i.id === "model_init")?.ms).toBeNull();
  });

  it("keeps the FIRST value when a mark is recorded twice", () => {
    /*
     * Double-marking is realistic: a retry, a double render, a listener that
     * fires twice. Second-wins would replace the true instant with a later one
     * and make the run look slower than it was — biasing the baseline in the
     * direction that prompts someone to optimise something that is fine.
     */
    const clock = steppingClock(100);
    const rec = new TimingRecorder({ now: clock });
    rec.mark("T0"); // 100
    rec.mark("T1"); // 200 → T0→T1 = 100
    rec.mark("T1"); // 300 → must be ignored
    expect(rec.elapsed("T1")).toBe(100);
  });

  it("reports duplicates so the instrumentation bug is visible", () => {
    const rec = new TimingRecorder({ now: steppingClock(1) });
    rec.mark("T0");
    rec.mark("T9");
    rec.mark("T9");
    expect(rec.report().duplicated).toEqual(["T9"]);
  });

  it("reports total time as the span of recorded marks", () => {
    const report = fullRun(10).report();
    // 13 marks, first at step 1, last at step 13 → 12 steps of 10 ms.
    expect(report.totalMs).toBe(120);
  });
});

describe("budget", () => {
  it("flags an interval over its budget", () => {
    const rec = new TimingRecorder({ runId: "slow", condition: "A", now: steppingClock(1) });
    for (const mark of TIMING_MARKS) rec.mark(mark);
    // Override the clock for the two badge marks by using a big step instead:
    const slow = new TimingRecorder({ runId: "slow", condition: "A", now: steppingClock(20_000) });
    for (const mark of TIMING_MARKS) slow.mark(mark);

    const report = slow.report();
    expect(report.breaches.length).toBeGreaterThan(0);
    expect(report.breaches.join(" ")).toMatch(/time_to_first_badge/);
  });

  it("passes a fast run under condition A", () => {
    /*
     * 5 ms per step, so the T4→T6 interval is 10 ms — exactly AT the WASM
     * budget, not over it. The comparison is `>`, not `>=`: a target of "under
     * 10 ms" that fails at exactly 10.0 ms would make the boundary un-ownable on
     * a noisy machine. Recorded in docs/21 as a deliberate choice.
     */
    const report = fullRun(5, "A").report();
    expect(report.breaches).toEqual([]);
  });

  it("does NOT apply badge budgets to condition B (cold start)", () => {
    /*
     * The spec states the badge targets for Condition A with Nano warm. Holding
     * a cold-start run to them would make every B run "fail the budget" and send
     * someone optimising a target that was never meant to apply — the cold-start
     * cost is the model download, which no amount of app optimisation removes.
     */
    const cold = new TimingRecorder({ runId: "b", condition: "B", now: steppingClock(20_000) });
    for (const mark of TIMING_MARKS) cold.mark(mark);

    const coldBreaches = cold.report().breaches;
    expect(coldBreaches.some((b) => b.includes("time_to_first_badge"))).toBe(false);

    const warm = new TimingRecorder({ runId: "a", condition: "A", now: steppingClock(20_000) });
    for (const mark of TIMING_MARKS) warm.mark(mark);
    expect(warm.report().breaches.some((b) => b.includes("time_to_first_badge"))).toBe(true);
  });

  it("does NOT apply badge budgets to condition D (large input)", () => {
    const d = new TimingRecorder({ runId: "d", condition: "D", now: steppingClock(20_000) });
    for (const mark of TIMING_MARKS) d.mark(mark);
    expect(d.report().breaches.some((b) => b.includes("time_to_all_badges"))).toBe(false);
  });

  it("enforces the WASM parse budget in every condition", () => {
    // WASM parse cost does not depend on whether Nano is warm: the budget is
    // absolute, and the spec sets it as an unconditional target.
    expect(PERFORMANCE_BUDGET_MS.wasm_parse).toBe(10);
    for (const condition of ["A", "B", "C", "D"] as const) {
      const rec = new TimingRecorder({ condition, now: steppingClock(100) });
      rec.mark("T0");
      rec.mark("T4");
      rec.mark("T5");
      rec.mark("T6"); // 100 ms → over the 10 ms budget
      expect(
        rec.report().breaches.some((b) => b.includes("wasm_parse")),
        condition
      ).toBe(true);
    }
  });

  it("carries the spec's budget numbers", () => {
    expect(PERFORMANCE_BUDGET_MS).toEqual({
      wasm_parse: 10,
      handoff_write: 500,
      first_verdict_latency: 3_000,
      time_to_first_badge: 10_000,
      time_to_all_badges: 15_000,
    });
  });
});

describe("timingEventParams", () => {
  it("omits unrecorded intervals instead of sending zeros", () => {
    /*
     * A zero in an Analytics aggregate is a real data point. A run that never
     * reached T12 would then contribute a 0 to the P50 of time-to-all-badges and
     * make the system look faster than it is — an instrumentation bug that
     * improves the numbers it reports.
     */
    const rec = new TimingRecorder({ runId: "partial", now: steppingClock(10) });
    rec.mark("T0");
    rec.mark("T4");
    const params = timingEventParams(rec.report());

    expect(params).not.toHaveProperty("time_to_all_badges");
    expect(params).not.toHaveProperty("wasm_parse");
    expect(params.missing_marks).toContain("T12");
  });

  it("includes measured intervals as rounded integers", () => {
    const params = timingEventParams(fullRun(10, "A").report());
    expect(params.wasm_parse).toBe(20);
    expect(params.time_to_all_badges).toBe(120);
    expect(params.condition).toBe("A");
    expect(params.run_id).toBe("r1");
  });

  it("keeps parameter names short and flat, as Analytics requires", () => {
    const params = timingEventParams(fullRun(10).report());
    for (const key of Object.keys(params)) {
      expect(key.length).toBeLessThanOrEqual(40);
      expect(["string", "number"]).toContain(typeof params[key]);
    }
  });
});

describe("emitTiming", () => {
  it("swallows a throwing sink", () => {
    /*
     * Instrumentation must never break the feature it measures. A rejection from
     * logEvent — ad blocker, consent, quota — would otherwise surface as a
     * failed verification with a stack trace in performance code.
     */
    const sink = {
      log: () => {
        throw new Error("analytics blocked");
      },
    };
    expect(() => emitTiming(fullRun(10).report(), sink)).not.toThrow();
  });

  it("does nothing without a sink", () => {
    expect(() => emitTiming(fullRun(10).report(), null)).not.toThrow();
  });

  it("passes the event name through", () => {
    const log = vi.fn();
    emitTiming(fullRun(10).report(), { log }, "custom_event");
    expect(log).toHaveBeenCalledWith("custom_event", expect.any(Object));
  });
});

describe("rendering", () => {
  it("marks missing measurements as such, not as zero", () => {
    const rec = new TimingRecorder({ now: steppingClock(10) });
    rec.mark("T0");
    const rows = timingTable(rec.report());
    const wasm = rows.find((r) => r.interval.includes("WASM"));
    expect(wasm?.ms).toBe("not recorded");
  });

  it("summarises the two numbers users feel", () => {
    // 5 ms steps keep every interval inside its budget, so the summary line
    // reports the good case rather than one breach.
    const summary = timingSummary(fullRun(5, "A").report());
    expect(summary).toMatch(/first badge/);
    expect(summary).toMatch(/all badges/);
    expect(summary).toMatch(/within budget/);
  });

  it("says n/a rather than a number when nothing was measured", () => {
    const empty = new TimingRecorder({ now: steppingClock(1) }).report();
    expect(timingSummary(empty)).toMatch(/first badge n\/a/);
  });

  it("defines an interval for every pair the spec lists", () => {
    const ids = TIMING_INTERVALS.map((i) => i.id);
    for (const expected of [
      "model_init",
      "stage1_inference",
      "wasm_parse",
      "first_verdict_latency",
      "parallel_classification",
      "first_badge_render",
      "time_to_first_badge",
      "time_to_all_badges",
    ]) {
      expect(ids).toContain(expected);
    }
  });
});
