import { parseEvidence } from "@proofline/evidence-parser";
import { describe, expect, it } from "vitest";
import { DEMO_DIFF_TEXT, DEMO_TEST_OUTPUT } from "../../../../../demo/scenario";
import { CURATED_SAMPLE, CURATED_SAMPLE_TARGETS, curatedSampleFacts } from "./curated-sample";

describe("4.2.3 curated sample", () => {
  const facts = curatedSampleFacts();

  it("is 3 files, all under src/auth, as 4.2.3 requires", () => {
    expect(facts.filesChanged).toBe(3);
    expect(facts.modules).toEqual(["auth"]);
  });

  it("is 3 of 4 passing with exactly one failure", () => {
    expect(facts.testsPassed).toBe(3);
    expect(facts.testsFailed).toBe(1);
    expect(facts.testsTotal).toBe(4);
  });

  it("has a COMPLETE (untruncated) diff so absence claims are provable", () => {
    // The guard caps absence-based verdicts at UNKNOWN when truncated. If the
    // sample were ever truncated, the spec's contradictions would silently
    // degrade to UNKNOWN and the tour would have nothing to point at.
    expect(facts.truncated).toBe(false);
  });

  it("guarantees a contradiction from arithmetic alone, with no model", () => {
    expect(facts.deterministicContradiction.failed).toBe(1);
    expect(facts.deterministicContradiction.refutation).toMatch(/1 of 4 test\(s\) failing/);
    expect(facts.deterministicContradiction.refutation).toMatch(/refresh token rotation/);
  });

  it("supports the file-count claim structurally", () => {
    expect(facts.deterministicSupport.holds).toBe(true);
    expect(facts.deterministicSupport.filesChanged).toBe(3);
  });

  it("refutes the rotation claim by the failing test's NAME", () => {
    expect(facts.refutedByName.failingTestMatchesSubject).toBe(true);
    expect(facts.failedNames[0]).toMatch(/refresh token rotation/i);
  });

  it("leaves one claim genuinely unsettleable", () => {
    expect(facts.indeterminate).toMatch(/staging/i);
  });

  it("aims at 4 claims producing 2 + 1 + 1", () => {
    expect(CURATED_SAMPLE_TARGETS.total).toBe(4);
    expect(
      CURATED_SAMPLE_TARGETS.expected +
        CURATED_SAMPLE_TARGETS.supported +
        CURATED_SAMPLE_TARGETS.unsupported
    ).toBe(CURATED_SAMPLE_TARGETS.total);
  });

  it("is a DIFFERENT fixture from the demo, not a copy", () => {
    // The demo fixture is 2 files and 2 failures. Reusing it would mean the
    // video's numbers and the tour's numbers cannot both be right.
    expect(CURATED_SAMPLE.rawDiffText).not.toBe(DEMO_DIFF_TEXT);
    expect(CURATED_SAMPLE.rawTestOutput).not.toBe(DEMO_TEST_OUTPUT);
  });

  it("has 4 claims, one per evidence surface (prose, not code)", () => {
    // Rough claim count: sentence-per-claim, no semicolons.
    const sentences = CURATED_SAMPLE.rawHandoffText
      .split(/(?<=[.!?])\s+/)
      .filter((s) => s.trim().length > 0);
    expect(sentences).toHaveLength(5); // 4 claims + the "Auth module is ready" opener
  });

  it("passes the parser unchanged — the sample is a real input, not a mock", () => {
    const direct = parseEvidence(CURATED_SAMPLE.rawDiffText, CURATED_SAMPLE.rawTestOutput);
    expect(direct.diffStats.filesChanged).toBe(facts.filesChanged);
    expect(direct.testStats.failed).toBe(facts.testsFailed);
  });
});

describe("the spec's literal 4.2.3 fixture, tested against the real parser", () => {
  /**
   * The spec describes the sample as "3 files in src/auth, adding token
   * rotation to session.ts but touching no refresh-token file". Those two
   * clauses describe different diffs. This test records the empirical result so
   * the choice is checkable rather than asserted in a comment.
   */
  const SPEC_LITERAL_DIFF = `diff --git a/src/auth/session.ts b/src/auth/session.ts
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -1,5 +1,8 @@
 export function createSession(user: User): Session {
   return {
     userId: user.id,
+    refreshToken: rotateRefreshToken(user.id),
     expiresAt: Date.now() + SESSION_DURATION,
   };
 }`;

  it("reports 1 file, so the spec's 'three files' clause is refuted by its own fixture", () => {
    const e = parseEvidence(SPEC_LITERAL_DIFF, CURATED_SAMPLE.rawTestOutput);
    expect(e.diffStats.filesChanged).toBe(1);
  });

  it("carries no added code into the evidence, so 'rotation is implemented' cannot be SUPPORTED", () => {
    const e = parseEvidence(SPEC_LITERAL_DIFF, CURATED_SAMPLE.rawTestOutput);
    // The parser's output has no field that could hold the added line.
    expect(Object.keys(e)).not.toContain("addedLines");
    expect(Object.keys(e)).not.toContain("sourceLines");
    expect(e.diffStats.filesChanged).toBe(1);
    expect(e.diffStats.insertions).toBe(1);
  });
});
