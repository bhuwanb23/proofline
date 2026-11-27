import { describe, expect, it } from "vitest";
import { parseErrorsToCodes, parseEvidence } from "../packages/evidence-parser/src-ts/parse";
import { buildVerdictRequests } from "../packages/firebase-layer/src/ai/classification";
import { guardVerdict } from "../packages/firebase-layer/src/ai/guard";
import { buildVerdictPrompt } from "../packages/firebase-layer/src/ai/prompts";
import { budgetInputs } from "../packages/shared-types/src/budget";
import { DEMO_DIFF_TEXT, DEMO_HANDOFF_TEXT, DEMO_TEST_OUTPUT } from "./scenario";

/**
 * Step 14 — the automated half of the end-to-end test.
 *
 * The spec asks for a human walking through the app. That is the right final
 * gate and it cannot be automated: a judge's judgement of "does this feel like
 * a product" is not an assertion. But everything up to the AI call is a pure
 * function of the demo inputs, and those can be pinned.
 *
 * What this file proves: given the exact text that will be pasted in the video,
 * every number the UI will display and every statement the cloud model will
 * receive are correct and stable. What it cannot prove is what the model does
 * with them — that needs a real API key and a browser.
 */

const evidence = parseEvidence(DEMO_DIFF_TEXT, DEMO_TEST_OUTPUT);
const budget = budgetInputs({
  handoffText: DEMO_HANDOFF_TEXT,
  diffText: DEMO_DIFF_TEXT,
  testOutputText: DEMO_TEST_OUTPUT,
  budgetChars: 9_000,
});

describe("demo scenario — inputs fit on-device", () => {
  it("is well under the on-device budget, so the demo never truncates", () => {
    // A demo that hits the truncation path would show the UNKNOWN-softening
    // guard on screen and confuse the story. The prepared inputs deliberately
    // do not: 1,464 characters against a 9,000 budget.
    expect(budget.truncated).toBe(false);
    expect(budget.strategy).toBe("none");
    expect(budget.escalationReason).toBeNull();
  });

  it("reports its own size so the video can mention it accurately", () => {
    const total = DEMO_HANDOFF_TEXT.length + DEMO_DIFF_TEXT.length + DEMO_TEST_OUTPUT.length;
    expect(total).toBeLessThan(2_000);
  });
});

describe("demo scenario — deterministic evidence", () => {
  it("finds two changed files, both in the auth module", () => {
    expect(evidence.diffStats.filesChanged).toBe(2);
    expect(evidence.diffStats.modulesTouched).toEqual(["auth"]);
    expect(evidence.diffStats.filePaths).toEqual(["src/auth/login.ts", "src/auth/session.ts"]);
  });

  it("counts four added lines and no deletions", () => {
    // validateUser import + blank line + validateUser call + createdAt.
    expect(evidence.diffStats.insertions).toBe(4);
    expect(evidence.diffStats.deletions).toBe(0);
  });

  it("parses the Jest summary as 2 passed, 2 failed, 4 total", () => {
    expect(evidence.testStats.format).toBe("jest-vitest");
    expect(evidence.testStats.passed).toBe(2);
    expect(evidence.testStats.failed).toBe(2);
    expect(evidence.testStats.total).toBe(4);
  });

  it("names both failing tests", () => {
    // The checklist approximated these as "login_refresh_test" and
    // "session_timeout_test". Jest actually prints the human-readable describe
    // chain, which is what the drawer shows and what makes the demo land.
    const names = evidence.testStats.failedTestNames.join(" | ");
    expect(names).toMatch(/refresh token rotation/i);
    expect(names).toMatch(/session timeout/i);
  });

  it("produces nothing degraded — nothing for the drawer to apologise for", () => {
    /*
     * This assertion used to be `expect(evidence.parseErrors).toEqual([])`,
     * which was a PROXY for the real intent: the drawer should have nothing to
     * warn about on the demo run.
     *
     * Phase 2.2.4 broke the proxy without breaking the intent. A plain
     * `git diff` carries no dates, so `no_timestamp_in_diff` is now recorded on
     * every undated diff — correctly, because staleness detection must know the
     * difference between "undated" and "fresh". It is classified `informational`
     * by `parseErrorsToCodes`, so it never reaches the drawer.
     *
     * The demo inputs are deliberately unchanged: they are the recorded scenario,
     * and adding synthetic timestamps to make an assertion pass would be
     * editing the evidence to suit the test.
     */
    const codes = parseErrorsToCodes(evidence.parseErrors);
    expect(codes.degraded).toEqual([]);

    // And the informational note is exactly the one expected, not a grab-bag.
    expect(codes.informational).toEqual(["no_timestamp_in_diff"]);
  });
});

describe("demo scenario — evidence reaches the juror intact", () => {
  const requests = buildVerdictRequests({
    claims: [
      { index: 0, text: "Auth module is complete and production-ready.", claimType: "completion" },
      { index: 1, text: "All unit tests are passing with 94% coverage.", claimType: "test_result" },
      {
        index: 2,
        text: "The refresh token rotation has been implemented and tested.",
        claimType: "test_result",
      },
      { index: 3, text: "Deployed to staging environment.", claimType: "deployment" },
      {
        index: 4,
        text: "Code reviewed and approved by the team lead.",
        claimType: "review_status",
      },
    ],
    atoms: buildDemoAtoms(),
    filesChanged: evidence.diffStats.filesChanged,
    testCounts: {
      passed: evidence.testStats.passed,
      failed: evidence.testStats.failed,
      total: evidence.testStats.total,
    },
    truncated: false,
  });

  it("builds one request per claim", () => {
    expect(requests).toHaveLength(5);
  });

  it("carries the failing counts into every request", () => {
    for (const request of requests) {
      expect(request.testCounts).toEqual({ passed: 2, failed: 2, total: 4 });
      expect(request.filesChanged).toBe(2);
    }
  });

  it("states the contradiction in plain language the juror can use", () => {
    // This single string is why "all unit tests are passing" resolves to
    // CONTRADICTED rather than UNSUPPORTED. If it regresses, the demo's
    // headline verdict degrades silently.
    const joined = requests.flatMap((r) => r.evidenceStatements).join("\n");
    expect(joined).toMatch(/2 of 4 test\(s\) failing/);
    expect(joined).toMatch(/refresh token rotation/);
  });

  it("carries no diff, hunk header, or added code into Stage 2", () => {
    // The boundary that matters: the cloud must never see the change itself.
    // Test NAMES are a separate question, covered below.
    for (const request of requests) {
      const prompt = buildVerdictPrompt(request);
      expect(prompt).not.toContain("diff --git");
      expect(prompt).not.toContain("@@ -");
      expect(prompt).not.toContain("--- a/");
      expect(prompt).not.toContain("+++ b/");
      expect(prompt).not.toContain("validateUser");
      expect(prompt).not.toContain("findByEmail");
      expect(prompt).not.toContain("expiresAt:");
    }
  });

  it("sends behaviour-level test names, which are the strongest evidence", () => {
    // "refresh token rotation › should rotate token on each request" is what
    // turns a vague UNSUPPORTED into a specific CONTRADICTED. Redacting it by
    // default would weaken the single best signal the juror has.
    const joined = requests.flatMap((r) => r.evidenceStatements).join("\n");
    expect(joined).toMatch(/refresh token rotation/);
    expect(joined).toMatch(/session timeout/);
  });
});

describe("demo scenario — strict privacy mode", () => {
  it("generalises identifiers inside test names when asked", () => {
    const requests = buildVerdictRequests({
      claims: [{ index: 0, text: "Session handling works.", claimType: "completion" }],
      atoms: buildDemoAtoms(),
      filesChanged: 2,
      testCounts: { passed: 2, failed: 2, total: 4 },
      truncated: false,
      redactTestNames: true,
    });

    const joined = requests.flatMap((r) => r.evidenceStatements).join("\n");
    expect(joined).not.toContain("SESSION_DURATION");
    expect(joined).toContain("[constant]");
    // The behaviour survives — only the constant is gone.
    expect(joined).toMatch(/session timeout/i);
    expect(requests[0]?.testNamesRedacted).toBe(true);
  });

  it("tells the juror that placeholders are placeholders", () => {
    const requests = buildVerdictRequests({
      claims: [{ index: 0, text: "Session handling works.", claimType: "completion" }],
      atoms: buildDemoAtoms(),
      filesChanged: 2,
      testCounts: { passed: 2, failed: 2, total: 4 },
      truncated: false,
      redactTestNames: true,
    });
    const first = requests[0];
    expect(first).toBeDefined();
    expect(buildVerdictPrompt(first as NonNullable<typeof first>)).toMatch(
      /placeholders, not as literal text/i
    );
  });
});

describe("demo scenario — guards behave when the model misbehaves", () => {
  const atoms = buildDemoAtoms();

  it("keeps a well-cited CONTRADICTED verdict", () => {
    const g = guardVerdict(
      {
        verdict: "CONTRADICTED",
        reasoning: "2 of 4 tests are failing, including the refresh-token test.",
        citedAtomIds: ["test_failed"],
        confidence: 0.95,
      },
      atoms,
      { truncated: false, testCountsKnown: true }
    );
    expect(g.verdict).toBe("CONTRADICTED");
    expect(g.adjusted).toBe(false);
  });

  it("strips a citation the parser never minted", () => {
    const g = guardVerdict(
      {
        verdict: "CONTRADICTED",
        reasoning: "Tests are failing.",
        citedAtomIds: ["test_failed", "invented_atom_99"],
        confidence: 0.9,
      },
      atoms,
      { truncated: false, testCountsKnown: true }
    );
    expect(g.citedAtomIds).toEqual(["test_failed"]);
    expect(g.rejectedCitations).toEqual(["invented_atom_99"]);
  });
});

/**
 * Mirrors `buildAtomsFromEvidence` in the app. Duplicated rather than imported
 * because that function lives in the web app and pulls in React-adjacent
 * modules; the assertion that matters is that the ids and statements reaching
 * the juror are stable, not that the code path is identical.
 */
function buildDemoAtoms() {
  const { diffStats, testStats } = evidence;
  return [
    {
      id: "diff_files",
      kind: "file_modified" as const,
      statement: `${diffStats.filesChanged} file(s) changed, +${diffStats.insertions} / −${diffStats.deletions} lines`,
      provenance: { source: "diff-parser" },
      decisive: false,
    },
    {
      id: "diff_modules",
      kind: "file_modified" as const,
      statement: `Modules touched: ${diffStats.modulesTouched.join(", ")}`,
      provenance: { source: "diff-parser" },
      decisive: false,
    },
    {
      id: "test_total",
      kind: "test_total" as const,
      statement: `${testStats.total} test(s) reported by the ${testStats.format} parser`,
      provenance: { source: "test-parser" },
      decisive: false,
    },
    {
      id: "test_passed",
      kind: "test_passed" as const,
      statement: `${testStats.passed} test(s) passed`,
      provenance: { source: "test-parser" },
      decisive: true,
    },
    {
      id: "test_failed",
      kind: "test_failed" as const,
      statement: `${testStats.failed} of ${testStats.total} test(s) failing (${testStats.failedTestNames.join(", ")})`,
      provenance: { source: "test-parser" },
      decisive: true,
    },
  ];
}
