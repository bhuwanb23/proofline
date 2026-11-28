import { describe, expect, it } from "vitest";
import {
  type FeedbackRow,
  MAX_FEEDBACK_DETAIL_CHARS,
  accuracySignalShare,
  computeVerdictFeedback,
  isAccuracySignal,
  normalizeVerdictFeedback,
} from "../src/verdict-feedback.js";

const AT = "2026-11-28T10:00:00.000Z";

const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  verdict: "SUPPORTED",
  claimType: "test_result",
  inferenceSource: "on_device",
  sentiment: "positive",
  reason: null,
  ...over,
});

describe("the breakdown covers every verdict", () => {
  it("has a cell for all five, so none is silently merged into 'other'", () => {
    const breakdown = computeVerdictFeedback([]);
    expect(Object.keys(breakdown.byVerdict).sort()).toEqual([
      "CONTRADICTED",
      "STALE",
      "SUPPORTED",
      "UNKNOWN",
      "UNSUPPORTED",
    ]);
  });
});

describe("a thumbs-down is not an accuracy label", () => {
  it("only the two reading-level reasons count as accuracy signals", () => {
    expect(isAccuracySignal("verdict_incorrect")).toBe(true);
    expect(isAccuracySignal("evidence_insufficient")).toBe(true);

    /*
     * These two feel like accuracy problems and are not:
     *
     *  - `claim_extraction` is a STAGE 1 failure. Extraction has its own F1 and
     *    claim-type accuracy in docs/26. Charging the classifier for the
     *    extractor's mistake would double-count the same defect.
     *  - `other` is unclassified by definition; promoting it to "the verdict was
     *    wrong" would invent a diagnosis the user did not give.
     */
    expect(isAccuracySignal("claim_extraction")).toBe(false);
    expect(isAccuracySignal("other")).toBe(false);
  });

  it("reports the share of negatives that are claims about the verdict", () => {
    const breakdown = computeVerdictFeedback([
      row({ sentiment: "negative", reason: "verdict_incorrect" }),
      row({ sentiment: "negative", reason: "evidence_insufficient" }),
      row({ sentiment: "negative", reason: "claim_extraction" }),
      row({ sentiment: "negative", reason: "other" }),
    ]);
    expect(accuracySignalShare(breakdown)).toBe(0.5);
  });

  it("returns null, not 1.0, when there is no negative feedback", () => {
    // The `1/0` trap: a share of nothing is unknown, not perfect.
    const breakdown = computeVerdictFeedback([row(), row()]);
    expect(accuracySignalShare(breakdown)).toBeNull();
  });
});

describe("normalizeVerdictFeedback", () => {
  it("accepts a bare 👍 and stores no reason or text", () => {
    const out = normalizeVerdictFeedback({ sentiment: "positive" }, AT);
    expect(out).toEqual({
      ok: true,
      value: { sentiment: "positive", reason: null, detail: null, at: AT },
    });
  });

  it("discards text supplied with a 👍", () => {
    // Frictionless positive feedback: a field nobody reads is worse than no field.
    const out = normalizeVerdictFeedback({ sentiment: "positive", detail: "great" }, AT);
    expect(out.ok && out.value.detail).toBeNull();
  });

  it("refuses a 👎 with no reason", () => {
    // A 👎 with no diagnosis is a number nobody can act on.
    const out = normalizeVerdictFeedback({ sentiment: "negative" }, AT);
    expect(out).toEqual({ ok: false, error: "reason_required" });
  });

  it("accepts a 👎 with a reason and trims text", () => {
    const out = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "verdict_incorrect", detail: "  it was SUPPORTED  " },
      AT
    );
    expect(out.ok && out.value.reason).toBe("verdict_incorrect");
    expect(out.ok && out.value.detail).toBe("it was SUPPORTED");
  });

  it("stores null for whitespace-only text rather than an empty string", () => {
    const out = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "other", detail: "   \n  " },
      AT
    );
    expect(out.ok && out.value.detail).toBeNull();
  });

  it("caps the free text", () => {
    const out = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "other", detail: "x".repeat(5_000) },
      AT
    );
    expect(out.ok && out.value.detail?.length).toBe(MAX_FEEDBACK_DETAIL_CHARS);
  });

  it("rejects an unknown sentiment and an unknown reason", () => {
    expect(normalizeVerdictFeedback({ sentiment: "meh" as never }, AT).ok).toBe(false);
    expect(
      normalizeVerdictFeedback({ sentiment: "negative", reason: "the_vibes_were_off" as never }, AT)
    ).toEqual({ ok: false, error: "unknown_reason" });
  });
});

describe("computeVerdictFeedback", () => {
  it("returns null rates for every cut when nothing was rated", () => {
    const b = computeVerdictFeedback([]);
    expect(b.overall.thumbsDownRate).toBeNull();
    for (const v of Object.values(b.byVerdict)) expect(v.thumbsDownRate).toBeNull();
    expect(b.bySource.on_device.thumbsDownRate).toBeNull();
    expect(b.bySource.in_cloud.thumbsDownRate).toBeNull();
  });

  it("computes a thumbs-down rate per verdict", () => {
    const b = computeVerdictFeedback([
      row({ verdict: "CONTRADICTED", sentiment: "negative", reason: "verdict_incorrect" }),
      row({ verdict: "CONTRADICTED", sentiment: "positive" }),
      row({ verdict: "CONTRADICTED", sentiment: "positive" }),
      row({ verdict: "CONTRADICTED", sentiment: "positive" }),
      row({ verdict: "SUPPORTED", sentiment: "positive" }),
    ]);
    expect(b.byVerdict.CONTRADICTED.thumbsDownRate).toBe(0.25);
    expect(b.byVerdict.CONTRADICTED.total).toBe(4);
    // SUPPORTED was rated once and liked: a real 0%, not an unknown.
    expect(b.byVerdict.SUPPORTED.thumbsDownRate).toBe(0);
    // STALE was never rated: unknown, and must not read as a perfect score.
    expect(b.byVerdict.STALE.thumbsDownRate).toBeNull();
  });

  it("separates on-device from cloud", () => {
    const b = computeVerdictFeedback([
      row({ inferenceSource: "on_device", sentiment: "negative", reason: "other" }),
      row({ inferenceSource: "on_device", sentiment: "positive" }),
      row({ inferenceSource: "in_cloud", sentiment: "positive" }),
      row({ inferenceSource: "in_cloud", sentiment: "positive" }),
    ]);
    expect(b.bySource.on_device.thumbsDownRate).toBe(0.5);
    expect(b.bySource.in_cloud.thumbsDownRate).toBe(0);
  });

  it("counts reasons rather than computing rates over negatives", () => {
    const b = computeVerdictFeedback([
      row({ sentiment: "negative", reason: "verdict_incorrect" }),
      row({ sentiment: "negative", reason: "verdict_incorrect" }),
      row({ sentiment: "negative", reason: "claim_extraction" }),
    ]);
    expect(b.negativeByReason.verdict_incorrect).toBe(2);
    expect(b.negativeByReason.claim_extraction).toBe(1);
    expect(b.negativeByReason.evidence_insufficient).toBe(0);
  });

  it("keeps free text only where it exists, and only on negatives", () => {
    const b = computeVerdictFeedback([
      row({ sentiment: "negative", reason: "verdict_incorrect", detail: "should be STALE" }),
      row({ sentiment: "negative", reason: "other", detail: "no idea why" }),
      row({ sentiment: "negative", reason: "other", detail: "   " }),
      row({ sentiment: "positive", detail: "ignored" }),
    ]);
    expect(b.details).toHaveLength(2);
    expect(b.details.map((d) => d.detail)).toEqual(["should be STALE", "no idea why"]);
  });

  it("does not lose a row with an unexpected claim type", () => {
    // Forward-compatibility: a new claim type from a newer client must not throw
    // or silently vanish from the overall total.
    const b = computeVerdictFeedback([
      row({ claimType: "perf_claim" as never, sentiment: "negative", reason: "other" }),
    ]);
    expect(b.overall.total).toBe(1);
    expect(b.negativeByReason.other).toBe(1);
  });
});
