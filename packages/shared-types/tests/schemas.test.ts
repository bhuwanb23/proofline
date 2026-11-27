import { describe, expect, it } from "vitest";
import {
  ClaimSchema,
  ExtractionResponseSchema,
  HandoffSchema,
  TestStatsSchema,
  VerdictRequestSchema,
  VerdictResponseSchema,
  VerdictSchema,
} from "../src/index";

/**
 * These tests encode the schema decisions that the product's credibility
 * depends on. If one of them fails, a claim the submission makes has become
 * false — not merely "a test broke".
 */

describe("verdict vocabulary", () => {
  it("accepts exactly the five verdicts", () => {
    for (const v of ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"]) {
      expect(VerdictSchema.parse(v)).toBe(v);
    }
  });

  it("rejects a model inventing a new verdict", () => {
    expect(() => VerdictSchema.parse("PROBABLY_FINE")).toThrow();
    expect(() => VerdictSchema.parse("supported")).toThrow(); // casing is not loose
  });
});

describe("privacy boundary", () => {
  /**
   * The cloud request must be structurally incapable of carrying source code.
   * This is the claim the whole pitch rests on, so it is asserted, not assumed.
   */
  it("VerdictRequestSchema has no field that could carry source", () => {
    const keys = Object.keys(VerdictRequestSchema.shape);
    for (const forbidden of [
      "rawDiffText",
      "rawTestOutput",
      "rawHandoffText",
      "diffText",
      "sourceExcerpt",
      "code",
      "handoffText",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("strips an injected source field rather than passing it through", () => {
    const parsed = VerdictRequestSchema.parse({
      claimText: "auth is complete",
      claimType: "completion",
      evidenceStatements: ["0 of 1204 added lines match /refresh/i"],
      allowedAtomIds: ["atom:1"],
      testCounts: { passed: 2, failed: 2, total: 4 },
      filesChanged: 7,
      truncated: false,
      // a caller smuggling source through the boundary:
      rawDiffText: "diff --git a/auth.ts b/auth.ts ...",
    });
    expect(parsed).not.toHaveProperty("rawDiffText");
  });
});

describe("unknown test counts are representable", () => {
  /**
   * "0 failed" and "we could not parse the output" must not collapse into the
   * same value. If this regresses, an unparseable test log silently becomes
   * evidence that tests passed — the exact hallucination the product prevents.
   */
  it("accepts null for unparseable output", () => {
    const parsed = TestStatsSchema.parse({
      passed: null,
      failed: null,
      skipped: null,
      total: null,
      failedTestNames: [],
      format: "none",
    });
    expect(parsed.failed).toBeNull();
  });

  it("still rejects negative counts", () => {
    expect(() =>
      TestStatsSchema.parse({
        passed: -1,
        failed: 0,
        skipped: 0,
        total: 0,
        failedTestNames: [],
        format: "jest-vitest",
      })
    ).toThrow();
  });
});

describe("model output guards", () => {
  it("rejects an extraction that found no claims", () => {
    expect(() =>
      ExtractionResponseSchema.parse({
        claims: [],
        abstractionConfidence: 0.9,
        inferenceSource: "on_device",
      })
    ).toThrow(/no claims/i);
  });

  it("defaults probes and notes so callers never see undefined", () => {
    const parsed = ExtractionResponseSchema.parse({
      claims: [{ index: 0, text: "auth is complete", claimType: "completion" }],
      abstractionConfidence: 0.8,
      inferenceSource: "on_device",
    });
    expect(parsed.probes).toEqual([]);
    expect(parsed.notes).toEqual([]);
  });

  it("rejects an empty reasoning string from the model", () => {
    expect(() =>
      VerdictResponseSchema.parse({
        verdict: "UNSUPPORTED",
        reasoning: "",
        citedAtomIds: [],
        confidence: 0.4,
      })
    ).toThrow();
  });

  it("substitutes placeholder text for a missing claim reasoning on read", () => {
    // The substitution belongs on the persisted ClaimDoc, not on the model
    // response — the response should be rejected so the bug is visible.
    const claim = ClaimSchema.parse({
      id: "c1",
      handoffId: "h1",
      text: "auth is complete",
      claimType: "completion",
      extractionSource: "on_device",
      evidenceSummary: "",
      verdict: null,
      verdictSource: null,
      verdictReasoning: "   ",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(claim.verdictReasoning).toBe("No reasoning provided");
  });
});

describe("handoff document does not persist source", () => {
  it("rejects a handoff document carrying raw diff text", () => {
    const keys = Object.keys(HandoffSchema.shape);
    expect(keys).not.toContain("rawDiffText");
    expect(keys).not.toContain("rawHandoffText");
    expect(keys).not.toContain("rawTestOutput");
    expect(keys).toContain("inputMeta");
  });
});
