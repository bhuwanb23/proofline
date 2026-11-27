import { ESCALATION_REASONS, EscalationReasonSchema } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import {
  EMPTY_REASONING_FALLBACK,
  isZeroConfidence,
  normalizeClaims,
  normalizeConfidence,
  normalizeReasoning,
  normalizeVerdict,
  recoverClaimsArray,
} from "../src/ai/normalize";

/**
 * Phase 2.1.4 — the six response failure modes.
 *
 * The theme running through every assertion here: a repair must never make the
 * system look more certain than it is. Where an unknown value has to be mapped
 * to a known one, it maps DOWN (towards UNSUPPORTED/UNKNOWN), never up towards
 * SUPPORTED. Several tests exist purely to pin that direction.
 */

describe("failure 1/2 — recovering a claims array from the wrong key", () => {
  it("passes through a correct response untouched", () => {
    const { claims, recoveredFrom } = recoverClaimsArray({ claims: [{ text: "a" }] });
    expect(claims).toEqual([{ text: "a" }]);
    expect(recoveredFrom).toBeNull();
  });

  it("recovers claimsFound — the exact key the spec names", () => {
    const { claims, recoveredFrom } = recoverClaimsArray({
      claimsFound: [{ text: "auth is complete" }],
      summary: "…",
    });
    expect(claims).toHaveLength(1);
    expect(recoveredFrom).toBe("claimsFound");
  });

  it("recovers an unexpected key holding claim-shaped data", () => {
    const { claims, recoveredFrom } = recoverClaimsArray({
      whatever: [{ claim: "tests pass" }],
    });
    expect(claims).toHaveLength(1);
    expect(recoveredFrom).toBe("whatever");
  });

  it("REFUSES to adopt an array that is not claim-shaped", () => {
    // The dangerous over-reach: treating any array as claims. A `warnings` array
    // of strings would become claims and each string would be "verified".
    const { claims, recoveredFrom } = recoverClaimsArray({
      warnings: ["something happened"],
      counts: [1, 2, 3],
    });
    expect(claims).toBeNull();
    expect(recoveredFrom).toBeNull();
  });

  it("returns null for non-objects", () => {
    expect(recoverClaimsArray(null).claims).toBeNull();
    expect(recoverClaimsArray("text").claims).toBeNull();
    expect(recoverClaimsArray(42).claims).toBeNull();
  });
});

describe("failure 2b — repairing individual claims", () => {
  it("recovers text from an aliased key", () => {
    const { claims, repairs } = normalizeClaims([{ statement: "auth works" }]);
    expect(claims[0]?.text).toBe("auth works");
    expect(repairs).toContain("claim_0_text_key_recovered");
  });

  it("assigns an index when the model omitted it", () => {
    const { claims, repairs } = normalizeClaims([{ text: "a" }, { text: "b" }]);
    expect(claims.map((c) => c.index)).toEqual([0, 1]);
    expect(repairs.filter((r) => r.endsWith("index_assigned"))).toHaveLength(2);
  });

  it("preserves a supplied index", () => {
    const { claims } = normalizeClaims([{ index: 7, text: "a" }]);
    expect(claims[0]?.index).toBe(7);
  });

  it("defaults an unknown claimType to other", () => {
    const { claims, repairs } = normalizeClaims([{ text: "a", claimType: "vibes" }]);
    expect(claims[0]?.claimType).toBe("other");
    expect(repairs).toContain("claim_0_type_normalized");
  });

  it("maps a recognisable near-miss claimType", () => {
    const { claims } = normalizeClaims([{ text: "a", claimType: "tests_passing" }]);
    expect(claims[0]?.claimType).toBe("test_result");
  });

  it("drops a claim with no recoverable text rather than inventing one", () => {
    const { claims, repairs } = normalizeClaims([{ claimType: "completion" }, { text: "kept" }]);
    expect(claims).toHaveLength(1);
    expect(claims[0]?.text).toBe("kept");
    expect(repairs).toContain("claim_0_dropped_no_text");
  });

  it("accepts a bare string array as claims", () => {
    const { claims } = normalizeClaims(["all tests pass", "auth complete"]);
    expect(claims).toHaveLength(2);
    expect(claims[1]?.text).toBe("auth complete");
  });
});

describe("failure 5 — verdict normalisation", () => {
  it("accepts every canonical verdict unchanged", () => {
    for (const v of ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"]) {
      const result = normalizeVerdict(v);
      expect(result.verdict).toBe(v);
      expect(result.adjusted).toBe(false);
    }
  });

  it("normalises the spec's PARTIALLY_SUPPORTED down to UNSUPPORTED", () => {
    // The spec's example. Mapping it UP to SUPPORTED would be the single most
    // damaging default available.
    const result = normalizeVerdict("PARTIALLY_SUPPORTED");
    expect(result.verdict).toBe("UNSUPPORTED");
    expect(result.adjusted).toBe(true);
    expect(result.original).toBe("PARTIALLY_SUPPORTED");
  });

  it("normalises LIKELY_SUPPORTED down, not up", () => {
    expect(normalizeVerdict("LIKELY_SUPPORTED").verdict).toBe("UNSUPPORTED");
  });

  it("maps UNCLEAR to UNKNOWN and CONFLICTING to CONTRADICTED", () => {
    expect(normalizeVerdict("UNCLEAR").verdict).toBe("UNKNOWN");
    expect(normalizeVerdict("CONFLICTING").verdict).toBe("CONTRADICTED");
  });

  it("is case- and separator-insensitive", () => {
    expect(normalizeVerdict("partially supported").verdict).toBe("UNSUPPORTED");
    expect(normalizeVerdict("partially-supported").verdict).toBe("UNSUPPORTED");
    expect(normalizeVerdict("  Contradictory  ").verdict).toBe("CONTRADICTED");
  });

  it("NEVER guesses SUPPORTED for an unrecognised word", () => {
    // The invariant that matters: an unparseable classification cannot become
    // a confirmation. If this test ever fails, the tool is unsafe.
    for (const junk of ["probably fine", "idk", "", "A+", "LGTM"]) {
      expect(normalizeVerdict(junk).verdict).not.toBe("SUPPORTED");
    }
  });

  it("treats a non-string verdict as UNKNOWN", () => {
    expect(normalizeVerdict(null).verdict).toBe("UNKNOWN");
    expect(normalizeVerdict(3).verdict).toBe("UNKNOWN");
  });
});

describe("failure 6 — empty reasoning", () => {
  it("keeps real reasoning", () => {
    const { reasoning, wasEmpty } = normalizeReasoning("two of four tests failed");
    expect(reasoning).toBe("two of four tests failed");
    expect(wasEmpty).toBe(false);
  });

  it("substitutes a placeholder for empty, null, and whitespace", () => {
    for (const value of ["", "   ", null, undefined, 42]) {
      const { reasoning, wasEmpty } = normalizeReasoning(value);
      expect(reasoning).toBe(EMPTY_REASONING_FALLBACK);
      expect(wasEmpty).toBe(true);
    }
  });
});

describe("failure 4 — confidence", () => {
  it("treats exactly zero as a failure to abstract", () => {
    expect(isZeroConfidence(0)).toBe(true);
    expect(isZeroConfidence(0.01)).toBe(false);
    expect(isZeroConfidence(null)).toBe(false);
  });

  it("rescales a 0-100 confidence", () => {
    // Models ignore the 0–1 range often enough that rejecting the response
    // would throw away a usable verdict.
    const result = normalizeConfidence(85);
    expect(result.confidence).toBeCloseTo(0.85);
    expect(result.adjusted).toBe(true);
  });

  it("treats an impossible confidence as zero, not as certainty", () => {
    expect(normalizeConfidence(150).confidence).toBe(0);
    expect(normalizeConfidence(Number.NaN).confidence).toBe(0);
    expect(normalizeConfidence(-1).confidence).toBe(0);
  });
});

describe("escalation reasons", () => {
  it("treats zero and low confidence as different facts", () => {
    /*
     * Both mean "the cloud had to finish the job", but they describe opposite
     * failures: zero is a model that produced nothing usable, low is a model
     * that answered but was unsure. A single `escalated` boolean would make the
     * two indistinguishable in the log, and the fixes are entirely different.
     */
    expect(ESCALATION_REASONS).toContain("zero_confidence");
    expect(ESCALATION_REASONS).toContain("low_confidence");
    expect(ESCALATION_REASONS).toContain("diff_too_large");
    expect(ESCALATION_REASONS).toContain("nano_unavailable");
    expect(new Set(ESCALATION_REASONS).size).toBe(ESCALATION_REASONS.length);
  });

  it("parses every reason and rejects a plausible near-miss", () => {
    for (const reason of ESCALATION_REASONS) {
      expect(EscalationReasonSchema.safeParse(reason).success).toBe(true);
    }
    // The kind of string a hand-typed log field produces.
    expect(EscalationReasonSchema.safeParse("zero-confidence").success).toBe(false);
    expect(EscalationReasonSchema.safeParse("").success).toBe(false);
    expect(EscalationReasonSchema.safeParse(null).success).toBe(false);
  });

  it("marks confidence exactly 0 but not 0.01", () => {
    // The boundary the whole `zero_confidence` reason hangs off. If
    // isZeroConfidence used `<` instead of `<=`, real zeroes would be recorded
    // as low confidence and the distinction above would be silently lost.
    expect(isZeroConfidence(0)).toBe(true);
    expect(isZeroConfidence(0.01)).toBe(false);
  });
});
