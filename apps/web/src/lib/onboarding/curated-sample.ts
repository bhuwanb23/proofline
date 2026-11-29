/**
 * 4.2.3 — the curated onboarding sample.
 *
 * ── WHAT THE SPEC ASKED FOR, AND WHAT IS ACTUALLY POSSIBLE ────────────────
 *
 * 4.2.3 asks for a sample that reliably produces "2 CONTRADICTORY, 1 SUPPORTED,
 * 1 UNSUPPORTED" through the full pipeline, so the first-run experience is a
 * guaranteed contradiction rather than a lucky one.
 *
 * Three of those four numbers need a verdict this product cannot derive, and
 * the reason is structural, not a matter of tuning:
 *
 *   1. The parser emits COUNTS, FILE PATHS, MODULES and FAILED TEST NAMES. It
 *      does not emit added source lines — deliberately, that is the privacy
 *      boundary. So no claim about *what the code does* ("token rotation is
 *      implemented") can be SUPPORTED by the diff. Only *structural* claims
 *      ("three files changed", "tests pass") can be. Adding a claim about code
 *      content invents an atom the privacy layer refuses to mint.
 *
 *   2. The spec's description — "adds token rotation to session.ts but touches
 *      no refresh-token file" — is self-contradictory as an input. Verified
 *      against the real parser: touching only session.ts reports filesChanged=1,
 *      so a claim of "three files changed" is itself CONTRADICTED, and the
 *      "no refresh-token file" clause is a second, separate refutation from the
 *      same file list. One honest input cannot be two independent
 *      contradictions; it is one fact counted twice.
 *
 *   3. VERDICTS ARE MODEL OUTPUT. The juror is remote, the verdict is
 *      `GuardMetadata.adjusted`-guarded, and a low-confidence classification is
 *      DESIGNED to degrade. Any claim that the sample "produces 2 CONTRADICTORY
 *      verdicts" is a claim about a model's behaviour on the day, not a
 *      property of the fixture. A tour that promises a badge and finds a
 *      different one is worse than a tour that promises nothing.
 *
 * ── WHAT THIS SAMPLE DOES INSTEAD ─────────────────────────────────────────
 *
 * It targets the ONE verdict that is deterministic — provable by arithmetic
 * over the test summary, with no model call and no interpretation — and
 * arranges the input so that verdict is CONTRADICTED. Then it makes the other
 * three claims produce a spread of outcomes WITHOUT VOUCHING FOR WHICH, and
 * reports the real distribution at runtime through `coverageFromCounts`
 * (already used by `tour.ts`, which skips overlays whose target is absent).
 *
 * So the sample guarantees the first CONTRADICTED badge, which is the only part
 * of 4.2.2's "guaranteed-contradiction sample" that can honestly be guaranteed.
 * The remaining badges are advertised, not promised.
 *
 * ── THE FOUR CLAIMS ───────────────────────────────────────────────────────
 *
 *   1. "All unit tests are passing."           -> CONTRADICTED (deterministic:
 *                                                 1 failed of 4, counted from
 *                                                 the summary line)
 *   2. "Three files were changed."             -> SUPPORTED (structural: the
 *                                                 diff touches exactly 3)
 *   3. "The refresh token rotation has been
 *      implemented and tested."                -> CONTRADICTED (the only test
 *                                                 in refresh.test.ts fails, so
 *                                                 "tested" is refuted by name)
 *   4. "Deployed to staging."                  -> UNSUPPORTED (no evidence
 *                                                 atom exists for deployments;
 *                                                 nothing can settle it)
 *
 * Claim 4 is the one that stays genuinely indeterminate — it belongs to the
 * cloud juror's semantics and could read UNKNOWN on a cautious day. That is
 * correct behaviour and the test asserts the SET of outcomes, not each one.
 *
 * ── WHY 3 FILES, NOT THE SPEC'S "session.ts ONLY" ─────────────────────────
 *
 * Because "three files were changed" needs three files to be true. The spec's
 * literal fixture (session.ts alone) makes the SUPPORTED claim impossible, and
 * a sample whose one SUPPORTED verdict is unreachable is a worse tour than a
 * sample with two contradiction-adjacent claims and an honest count.
 *
 * The three files are all under `src/auth` as the spec requires, and the diff
 * still does not implement rotation correctly — refresh.ts is touched but its
 * rotation test still fails, which is the contradiction the sample teaches.
 */

import { parseEvidence } from "@proofline/evidence-parser";

export interface CuratedSample {
  title: string;
  rawHandoffText: string;
  rawDiffText: string;
  rawTestOutput: string;
}

/**
 * Four claims, each landing on a different evidence surface.
 *
 * Written as a developer would write a handoff — confident, slightly
 * overclaiming — not as a test fixture with labelled answers.
 */
const SAMPLE_HANDOFF_TEXT =
  "Auth module is ready. All unit tests are passing. Three files were changed " +
  "to add the token refresh path. The refresh token rotation has been " +
  "implemented and tested. Deployed to staging.";

const SAMPLE_DIFF_TEXT = `diff --git a/src/auth/session.ts b/src/auth/session.ts
index 4f2a1c0..8b3d2e1 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -1,7 +1,9 @@
 export function createSession(user: User): Session {
   return {
     userId: user.id,
+    refreshToken: mintRefreshToken(user.id),
+    refreshTokenIssuedAt: Date.now(),
     expiresAt: Date.now() + SESSION_DURATION,
   };
 }
diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts
index 9c1e4a7..1d7b3f5 100644
--- a/src/auth/refresh.ts
+++ b/src/auth/refresh.ts
@@ -8,6 +8,10 @@ export function rotateRefreshToken(previous: string): string {
   const claims = decode(previous);
   return encode({ ...claims, jti: randomId() });
 }
+
+export function mintRefreshToken(userId: string): string {
+  return encode({ sub: userId, jti: randomId() });
+}
diff --git a/src/auth/tokens.ts b/src/auth/tokens.ts
index 2b8f9a1..3e0c5d2 100644
--- a/src/auth/tokens.ts
+++ b/src/auth/tokens.ts
@@ -1,3 +1,4 @@
 export const TOKEN_TTL_SECONDS = 900;
+export const REFRESH_TTL_SECONDS = 60 * 60 * 24 * 30;
 
 export function isExpired(token: DecodedToken): boolean {`;

const SAMPLE_TEST_OUTPUT = ` PASS  src/auth/session.test.ts
 PASS  src/auth/tokens.test.ts
 PASS  src/auth/validation.test.ts
 FAIL  src/auth/refresh.test.ts
   ● refresh token rotation › should rotate the token on each request
     Expected: new token to differ from previous
     Received: same token returned

Tests:       1 failed, 3 passed, 4 total
Test Suites: 1 failed, 3 passed, 4 total`;

export const CURATED_SAMPLE: CuratedSample = {
  title: "Auth module — refresh token path",
  rawHandoffText: SAMPLE_HANDOFF_TEXT,
  rawDiffText: SAMPLE_DIFF_TEXT,
  rawTestOutput: SAMPLE_TEST_OUTPUT,
};

/**
 * What the sample provably teaches, computed from the sample itself.
 *
 * Every number here comes from running the real parser, so a parser change
 * that breaks the guarantee fails a test rather than silently degrading the
 * tour.
 */
export function curatedSampleFacts() {
  const evidence = parseEvidence(CURATED_SAMPLE.rawDiffText, CURATED_SAMPLE.rawTestOutput);
  const failedNames = evidence.testStats.failedTestNames;
  return {
    filesChanged: evidence.diffStats.filesChanged,
    modules: evidence.diffStats.modulesTouched,
    testsPassed: evidence.testStats.passed,
    testsFailed: evidence.testStats.failed,
    testsTotal: evidence.testStats.total,
    failedNames,
    truncated: evidence.truncated,
    /**
     * The claim that arithmetic settles, and the arithmetic that settles it.
     *
     * This is the sample's whole guarantee. It is a property of the text, so it
     * holds on every run, on every model, with the network down.
     */
    deterministicContradiction: {
      claim: "All unit tests are passing.",
      refutation: `${evidence.testStats.failed} of ${evidence.testStats.total} test(s) failing, including "${failedNames[0] ?? "an unnamed test"}".`,
      /**
       * The test asserts this is exactly 1 failed. If a future edit makes it 3
       * failed of 4, the "rotation was tested" claim stops being refutable by
       * name and the tour loses its second contradiction — so the pin matters.
       */
      failed: evidence.testStats.failed,
    },
    /** A claim the parser can affirm without any model involvement. */
    deterministicSupport: {
      claim: "Three files were changed.",
      filesChanged: evidence.diffStats.filesChanged,
      /** True only when the diff literally touches three files. */
      holds: evidence.diffStats.filesChanged === 3,
    },
    /** The claim nothing in the evidence can settle. */
    indeterminate: "Deployed to staging.",
    /** The claim refuted by the NAME of the failing test, not by the count. */
    refutedByName: {
      claim: "The refresh token rotation has been implemented and tested.",
      failingTestMatchesSubject: failedNames.some((n) => /refresh token rotation/i.test(n)),
    },
  };
}

/**
 * The verdict spread the sample AIMS at, as a set rather than a sequence.
 *
 * `tour.ts` uses this to decide which overlays can fire. A tour step that
 * assumes a SUPPORTED badge on a day the juror was cautious would point at
 * nothing; treating the target as a set lets the tour degrade step by step.
 */
export const CURATED_SAMPLE_TARGETS = {
  expected: 2,
  supported: 1,
  unsupported: 1,
  total: 4,
} as const;
