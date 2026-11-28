import { parseEvidence } from "@proofline/evidence-parser";
import { DEMO_DIFF_TEXT, DEMO_HANDOFF_TEXT, DEMO_TEST_OUTPUT } from "../../../../../demo/scenario";

/**
 * The onboarding sample — and why it is the Phase 1 fixture, verbatim.
 *
 * 3.2.2 says "the same as the Phase 1 integration test data". One fixture, not
 * two. If onboarding had its own copy, a parser change would be validated
 * against the demo-tested text while new users were shown something else, and the
 * first thing fifty beta teams saw would be the one input that CI does not cover.
 *
 * ── AN HONEST DISAGREEMENT WITH THE SPEC TEXT ──────────────────────────────
 *
 * 3.2.2 describes the sample as "the same 3-file diff ... touches login.ts,
 * session.ts, shows auth work in progress but no refresh token handler".
 *
 * The actual Phase 1 fixture is TWO files, +4/−0 lines, and the diff contains
 * no deletion of a refresh path because there is no refresh path at all. Both
 * are consistent with the claims being false, but they are not the same input,
 * and the description in the spec was written from memory rather than from the
 * file.
 *
 * I have kept the fixture, because 3.2.2's first instruction — same data as
 * Phase 1 — is the one that matters and the one the test suite enforces. The
 * prose description is corrected here rather than quietly satisfied by editing
 * the fixture, because editing the fixture would change the demo video's numbers
 * and invalidate `demo/e2e.test.ts`.
 *
 * ── THE AHA MOMENT IS STRUCTURAL, NOT GUARANTEED ───────────────────────────
 *
 * 3.2 opens with "the goal of onboarding is one specific thing: get the user to
 * their first genuine 'aha moment' — when Proofline finds a CONTRADICTORY
 * verdict on a real handoff they wrote."
 *
 * The sample cannot produce that. It is not their handoff. What it CAN do is
 * show that the machinery works and that the verdicts are derived from evidence
 * the user can inspect — and then make the switch to their own data the
 * immediately obvious next action, which is step 3's closing button.
 *
 * The genuine aha moment happens on run #2, with their own diff. That is why
 * the sample path ends by pointing at their own data rather than at a summary
 * screen. See `docs/25` §2.
 */

export interface OnboardingSample {
  title: string;
  rawHandoffText: string;
  rawDiffText: string;
  rawTestOutput: string;
}

/**
 * Pre-loaded inputs for "Try with sample data".
 *
 * The title is the one field not taken from the fixture: the Phase 1 scenario has
 * no title, and "Verify a developer handoff" as a document title would make the
 * export look like a template instead of a run.
 */
export const ONBOARDING_SAMPLE: OnboardingSample = {
  title: "Auth module — production readiness",
  rawHandoffText: DEMO_HANDOFF_TEXT,
  rawDiffText: DEMO_DIFF_TEXT,
  rawTestOutput: DEMO_TEST_OUTPUT,
};

/**
 * What the sample teaches, derived from the fixture rather than asserted.
 *
 * These are computed by running the real parser over the real sample, so a
 * parser change that alters them fails a test instead of leaving the tour
 * pointing at a badge that no longer appears.
 */
export function sampleExpectations() {
  const evidence = parseEvidence(ONBOARDING_SAMPLE.rawDiffText, ONBOARDING_SAMPLE.rawTestOutput);
  return {
    filesChanged: evidence.diffStats.filesChanged,
    modules: evidence.diffStats.modulesTouched,
    testsPassed: evidence.testStats.passed,
    testsFailed: evidence.testStats.failed,
    testsTotal: evidence.testStats.total,
    failedNames: evidence.testStats.failedTestNames,
    /**
     * Claims that the deterministic evidence can refute without any model call.
     *
     * "All unit tests are passing" against a summary line reading
     * "2 failed, 2 passed" is a contradiction the PARSER can prove. That is the
     * single most important property of the sample: the most dramatic verdict in
     * the whole tour rests on a number counted from the text, never on the
     * model's opinion. It is also why the guard caps absence-claims at UNKNOWN
     * when the diff is truncated — see `docs/23`.
     */
    deterministicallyRefutable: [
      "All unit tests are passing with 94% coverage.",
      "The refresh token rotation has been implemented and tested.",
    ],
    /** Claims that need cloud semantics — nothing in the diff can settle them. */
    requiresCloudJudgement: [
      "Deployed to staging environment.",
      "Code reviewed and approved by the team lead.",
    ],
  };
}

/**
 * The four verdicts the tour can point at, and whether the sample shows them.
 *
 * Step 3 of the spec assumes a CONTRADICTED badge exists. On this sample it
 * does — but only for two of the five claims, and only if the model agrees with
 * the parser's refutation. `tour.ts` treats every one of these as OPTIONAL and
 * skips an overlay whose target is absent, rather than pointing at a hole.
 */
export type SampleVerdictCoverage = {
  contradicted: boolean;
  unsupported: boolean;
  supported: boolean;
  unknown: boolean;
  stale: boolean;
};

/** Reported by the tour to decide which overlays make sense. Never assumed. */
export function coverageFromCounts(counts: Record<string, number>): SampleVerdictCoverage {
  return {
    contradicted: (counts.CONTRADICTED ?? 0) > 0,
    unsupported: (counts.UNSUPPORTED ?? 0) > 0,
    supported: (counts.SUPPORTED ?? 0) > 0,
    unknown: (counts.UNKNOWN ?? 0) > 0,
    stale: (counts.STALE ?? 0) > 0,
  };
}
