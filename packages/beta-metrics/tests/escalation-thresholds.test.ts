import { describe, expect, it } from "vitest";
import {
  ABOVE_WRONG_BAR,
  BELOW_RIGHT_BAR,
  DEFAULT_THRESHOLDS,
  type EscalationThresholds,
  MIN_TUNING_SAMPLE,
  THRESHOLD_STEP,
  escalationThresholdForRun,
  parseThresholds,
  shouldEscalate,
  thresholdFor,
  tuneThresholds,
} from "../src/escalation-thresholds.js";

describe("parseThresholds — the legacy NUMBER shape", () => {
  it("accepts a bare number string and applies it as the default", () => {
    const r = parseThresholds("0.7");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.shape).toBe("legacy_number");
      expect(r.thresholds.default).toBe(0.7);
      // Every claim type inherits it: the legacy key meant one threshold.
      expect(r.thresholds.completion).toBe(0.7);
      expect(r.thresholds.test_result).toBe(0.7);
      expect(r.thresholds.deployment).toBe(0.7);
    }
  });

  it("accepts 0 and 1 as legitimate extremes", () => {
    const zero = parseThresholds("0");
    expect(zero.ok && zero.thresholds.default === 0).toBe(true);
    const one = parseThresholds("1");
    expect(one.ok && one.thresholds.default === 1).toBe(true);
  });

  it("REJECTS an out-of-range number rather than clamping it", () => {
    // Clamping would hide a bad deploy. Falling back to the compiled default
    // and reporting the reason is what makes the mistake visible.
    const r = parseThresholds("1.4");
    expect(r.ok).toBe(false);
    expect(r.thresholds.default).toBe(DEFAULT_THRESHOLDS.default);
  });
});

describe("parseThresholds — the JSON shape", () => {
  it("parses 4.4.5's example object exactly", () => {
    const r = parseThresholds(
      '{"default":0.7,"completion":0.65,"test_result":0.5,"review_status":0.75,"deployment":0.8,"other":0.7}'
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.shape).toBe("object");
      expect(r.thresholds).toEqual({
        default: 0.7,
        completion: 0.65,
        test_result: 0.5,
        review_status: 0.75,
        deployment: 0.8,
        other: 0.7,
      });
    }
  });

  it("fills missing claim types from `default`, not from compiled defaults", () => {
    // {"default":0.6} legitimately means "raise everything to 0.6".
    const r = parseThresholds('{"default":0.6}');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.thresholds.completion).toBe(0.6);
      expect(r.thresholds.deployment).toBe(0.6);
      expect(r.thresholds.test_result).toBe(0.6);
    }
  });

  it("drops ONE bad value without reverting the whole object", () => {
    // A single typo must not restore every tuned threshold at once.
    const r = parseThresholds('{"default":0.7,"completion":0.65,"deployment":"high"}');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.thresholds.completion).toBe(0.65);
      expect(r.thresholds.deployment).toBe(0.7); // falls back to default
    }
  });

  it("rejects a JSON value outside 0..1 per field", () => {
    const r = parseThresholds('{"default":0.7,"deployment":1.9}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.thresholds.deployment).toBe(0.7);
  });
});

describe("parseThresholds — the failure modes that must not break escalation", () => {
  it("falls back to compiled defaults on an empty value", () => {
    for (const raw of [null, undefined, "", "   "]) {
      const r = parseThresholds(raw);
      expect(r.ok).toBe(false);
      expect(r.thresholds).toEqual(DEFAULT_THRESHOLDS);
    }
  });

  it("falls back on malformed JSON rather than throwing", () => {
    const r = parseThresholds('{"default":0.7,');
    expect(r.ok).toBe(false);
    expect(r.thresholds.default).toBe(0.7);
  });

  it("falls back on JSON that is not an object", () => {
    for (const raw of ["[0.7]", '"0.7"', "true", "null"]) {
      const r = parseThresholds(raw);
      expect(r.ok).toBe(false);
      expect(r.thresholds).toEqual(DEFAULT_THRESHOLDS);
    }
  });

  it("falls back on an object with no usable keys", () => {
    const r = parseThresholds('{"nonsense":1,"another":"x"}');
    expect(r.ok).toBe(false);
    expect(r.thresholds).toEqual(DEFAULT_THRESHOLDS);
  });

  it("REGRESSION: the migration trap. getNumber() of a JSON string is 0.", () => {
    /*
     * This is the whole reason the module exists.
     *
     * The repo's `readValues` calls `getNumber(rc, "cloud_escalation_min_confidence")`.
     * Firebase's number getter does not throw on a non-numeric value — it
     * returns 0 (firebase-ios-sdk #6188; rnfirebase and nativescript docs say
     * the same). So once 4.4.5's JSON object is deployed to a NUMBER-typed
     * parameter, every client reads 0.
     *
     * With a threshold of 0, `confidence < 0` is never true, so NOTHING is ever
     * escalated. No error, no log, and the type still says `number`.
     *
     * This test pins the correct reading of that exact string.
     */
    const deployedJson =
      '{"default":0.7,"completion":0.65,"test_result":0.5,"review_status":0.75,"deployment":0.8,"other":0.7}';

    // What the WRONG reader produces: getNumber() of a JSON string is 0, and
    // the code then compares against that 0 for EVERY claim type.
    const viaGetNumber = 0;
    expect(viaGetNumber).toBe(0);
    const asIfReadByGetNumber: EscalationThresholds = {
      default: viaGetNumber,
      completion: viaGetNumber,
      test_result: viaGetNumber,
      review_status: viaGetNumber,
      deployment: viaGetNumber,
      other: viaGetNumber,
    };
    // 0.2 < 0 is false -> nothing escalates, ever. Silence.
    expect(shouldEscalate(0.2, asIfReadByGetNumber, "completion")).toBe(false);
    expect(shouldEscalate(0.0, asIfReadByGetNumber, "completion")).toBe(false);

    // What the correct reader produces:
    const r = parseThresholds(deployedJson);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(shouldEscalate(0.2, r.thresholds, "completion")).toBe(true);
    }
  });
});

describe("thresholdFor", () => {
  it("returns the claim's own threshold", () => {
    expect(thresholdFor(DEFAULT_THRESHOLDS, "test_result")).toBe(0.5);
    expect(thresholdFor(DEFAULT_THRESHOLDS, "deployment")).toBe(0.8);
  });

  it("gives an UNKNOWN claim type `default`, not `other`", () => {
    /*
     * `other` is a real category ("fits none of the five"). A type this client
     * has never heard of is version skew, and the conservative knob is the
     * general one.
     */
    expect(thresholdFor(DEFAULT_THRESHOLDS, "brand_new_type")).toBe(DEFAULT_THRESHOLDS.default);
    expect(thresholdFor(DEFAULT_THRESHOLDS, "other")).toBe(DEFAULT_THRESHOLDS.other);
  });
});

describe("shouldEscalate", () => {
  it("escalates strictly below the threshold", () => {
    expect(shouldEscalate(0.64, DEFAULT_THRESHOLDS, "completion")).toBe(true);
  });

  it("does NOT escalate at exactly the threshold", () => {
    // Pinned because the boundary decides real cloud spend: `<=` would escalate
    // a whole confidence band that currently stays on-device.
    expect(shouldEscalate(0.65, DEFAULT_THRESHOLDS, "completion")).toBe(false);
  });

  it("does not escalate at full confidence", () => {
    expect(shouldEscalate(1, DEFAULT_THRESHOLDS, "deployment")).toBe(false);
  });

  it("uses different thresholds for different claim types on the same confidence", () => {
    // 0.55 confidence: deployment (0.8) escalates, test_result (0.5) does not.
    expect(shouldEscalate(0.55, DEFAULT_THRESHOLDS, "deployment")).toBe(true);
    expect(shouldEscalate(0.55, DEFAULT_THRESHOLDS, "test_result")).toBe(false);
  });
});

describe("tuneThresholds", () => {
  const current: EscalationThresholds = { ...DEFAULT_THRESHOLDS };

  it("suggests nothing on an undersized sample, and says why", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 5, overridden: 5 },
          belowThreshold: { total: 5, overridden: 5 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBeNull();
    expect(adj.reason).toMatch(/insufficient sample/);
    expect(adj.reason).toMatch(new RegExp(String(MIN_TUNING_SAMPLE)));
  });

  it("RAISES when confident claims are overridden above the bar", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 100, overridden: 30 },
          belowThreshold: { total: 100, overridden: 31 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBe(0.7); // 0.65 + 0.05
    expect(adj.reason).toMatch(/raise/);
  });

  it("RAISES even when the below band is BETTER — a working threshold is not a reason to keep a bad rate", () => {
    /*
     * The first version of this function got this backwards: it compared the
     * two rates RELATIVELY and raised only when they were similar. With 30%
     * above and 5% below, that condition fired on a threshold that was working
     * perfectly. Rates differing is evidence the threshold works, not evidence
     * it does not — and 30% of confident claims being wrong is bad on its own
     * terms.
     */
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 100, overridden: 30 },
          belowThreshold: { total: 100, overridden: 5 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBe(0.7);
    expect(adj.reason).toMatch(/raise/);
  });

  it("does NOT raise when confident claims are mostly right", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 100, overridden: 10 },
          belowThreshold: { total: 100, overridden: 40 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBeNull();
  });

  it("LOWERS when even unconfident claims are mostly right", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "test_result",
          aboveThreshold: { total: 100, overridden: 10 },
          belowThreshold: { total: 100, overridden: 5 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBe(0.45); // 0.5 - 0.05
    expect(adj.reason).toMatch(/lower/);
  });

  it("holds steady when the below-rate is above the lower bar", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "review_status",
          aboveThreshold: { total: 100, overridden: 10 },
          belowThreshold: { total: 100, overridden: 20 },
        },
      ],
      current
    )[0]!;
    expect(adj.suggested).toBeNull();
    expect(adj.reason).toMatch(/hold/);
  });

  it("pins both bars as numbers, because they decide real behaviour", () => {
    expect(ABOVE_WRONG_BAR).toBe(0.2);
    expect(BELOW_RIGHT_BAR).toBe(0.1);
    expect(THRESHOLD_STEP).toBe(0.05);
  });

  it("does not raise at EXACTLY the bar — the bar is strict", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 100, overridden: 20 }, // exactly 0.20
          belowThreshold: { total: 100, overridden: 30 },
        },
      ],
      current
    )[0]!;
    // 20% is AT the bar, not above it, and below-rate 30% is above the lower
    // bar, so nothing moves.
    expect(adj.suggested).toBeNull();
  });

  it("never raises above 1.0", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "deployment",
          aboveThreshold: { total: 100, overridden: 50 },
          belowThreshold: { total: 100, overridden: 50 },
        },
      ],
      { ...current, deployment: 1 }
    )[0]!;
    expect(adj.suggested).toBeNull();
    expect(adj.reason).toMatch(/maximum/);
  });

  it("never lowers below 0", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "test_result",
          aboveThreshold: { total: 100, overridden: 40 },
          belowThreshold: { total: 100, overridden: 0 },
        },
      ],
      { ...current, test_result: 0 }
    )[0]!;
    // 40% above is past the raise bar, so it suggests a raise (0.05), never a
    // negative number.
    expect(adj.suggested).toBe(0.05);
    expect(adj.suggested! >= 0).toBe(true);
  });

  it("reports the observed rates alongside the suggestion", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "completion",
          aboveThreshold: { total: 100, overridden: 30 },
          belowThreshold: { total: 100, overridden: 40 },
        },
      ],
      current
    )[0]!;
    expect(adj.aboveRate).toBeCloseTo(0.3);
    expect(adj.belowRate).toBeCloseTo(0.4);
  });

  it("handles an empty bucket without dividing by zero", () => {
    const adj = tuneThresholds(
      [
        {
          claimType: "other",
          aboveThreshold: { total: 0, overridden: 0 },
          belowThreshold: { total: 0, overridden: 0 },
        },
      ],
      current
    )[0]!;
    expect(adj.aboveRate).toBeNull();
    expect(adj.suggested).toBeNull();
  });
});

describe("DEFAULT_THRESHOLDS", () => {
  it("matches 4.4.5's example values", () => {
    expect(DEFAULT_THRESHOLDS).toEqual({
      default: 0.7,
      completion: 0.65,
      test_result: 0.5,
      review_status: 0.75,
      deployment: 0.8,
      other: 0.7,
    });
  });

  it("has every claim type as a key", () => {
    for (const key of [
      "default",
      "completion",
      "test_result",
      "review_status",
      "deployment",
      "other",
    ]) {
      expect(DEFAULT_THRESHOLDS[key as keyof EscalationThresholds]).toBeTypeOf("number");
    }
  });
});

describe("escalationThresholdForRun", () => {
  it("takes the MAXIMUM threshold across the run's claim types", () => {
    // Not the minimum. A run with one deployment claim has a claim whose
    // evidence base is weakest, and keeping it on-device is the failure the
    // juror exists to prevent.
    expect(escalationThresholdForRun(DEFAULT_THRESHOLDS, ["test_result", "deployment"])).toBe(0.8);
  });

  it("uses the single claim type's threshold when there is only one", () => {
    expect(escalationThresholdForRun(DEFAULT_THRESHOLDS, ["review_status"])).toBe(0.75);
  });

  it("falls back to `default` for a run with no claims", () => {
    // A handoff that produced zero claims still runs; it should not get
    // threshold 0 (never escalate) by accident.
    expect(escalationThresholdForRun(DEFAULT_THRESHOLDS, [])).toBe(DEFAULT_THRESHOLDS.default);
  });

  it("treats an unknown claim type as `default`, so version skew cannot lower it", () => {
    expect(escalationThresholdForRun(DEFAULT_THRESHOLDS, ["future_type"])).toBe(
      DEFAULT_THRESHOLDS.default
    );
  });

  it("only moves toward MORE escalation as claim types are added", () => {
    // The stability property that makes MAX defensible.
    const a = escalationThresholdForRun(DEFAULT_THRESHOLDS, ["test_result"]);
    const b = escalationThresholdForRun(DEFAULT_THRESHOLDS, ["test_result", "deployment"]);
    expect(b).toBeGreaterThanOrEqual(a);
  });

  it("escalates a run at a confidence that would not escalate its cheapest claim", () => {
    // The behaviour the choice is about: 0.6 is above test_result's 0.5 but
    // below deployment's 0.8, so the run escalates.
    const t = escalationThresholdForRun(DEFAULT_THRESHOLDS, ["test_result", "deployment"]);
    expect(0.6 < t).toBe(true);
  });
});
