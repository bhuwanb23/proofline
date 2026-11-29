import { describe, expect, it } from "vitest";
import {
  FETCH_PR_MESSAGES,
  MAX_DIFF_BYTES,
  assemblePrResult,
  checkDiffSize,
  countDiffLines,
  summariseCheckRuns,
  testCountsAreReal,
  validateFetchPrRequest,
} from "../src/github-app-pure.js";
import { parsePrUrl } from "../src/github-app-pure.js";

const REF = (() => {
  const r = parsePrUrl("https://github.com/facebook/react/pull/123");
  if (!r.ok) throw new Error("fixture URL must parse");
  return r.value;
})();

describe("validateFetchPrRequest", () => {
  it("accepts a well-formed GitHub PR URL", () => {
    const v = validateFetchPrRequest({ prUrl: "https://github.com/facebook/react/pull/123" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.ref.source).toBe("github_pr");
  });

  it("tolerates a PR URL with a trailing sub-page and anchor", () => {
    const v = validateFetchPrRequest({ prUrl: "https://github.com/o/r/pull/9/files#diff-abc" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.ref.number).toBe(9);
  });

  it("rejects a GitLab MR with its OWN error, not pr_not_found", () => {
    // The user pasted a valid URL for the other provider. Saying "PR not found"
    // would send them to check a PR that exists.
    const v = validateFetchPrRequest({ prUrl: "https://gitlab.com/g/p/-/merge_requests/5" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.kind).toBe("not_a_github_pr");
  });

  it("rejects a look-alike host — the SSRF case 3.4's parser guards", () => {
    for (const url of [
      "https://github.com.evil.tld/o/r/pull/1",
      "https://evilgithub.com/o/r/pull/1",
      "http://github.com/o/r/pull/1",
      "https://user:tok@github.com/o/r/pull/1",
    ]) {
      expect(validateFetchPrRequest({ prUrl: url }).ok).toBe(false);
    }
  });

  it("rejects an issue URL — it parses as a URL but is not a PR", () => {
    expect(validateFetchPrRequest({ prUrl: "https://github.com/o/r/issues/4" }).ok).toBe(false);
  });

  it("rejects non-string and missing input without throwing", () => {
    expect(validateFetchPrRequest(null).ok).toBe(false);
    expect(validateFetchPrRequest({}).ok).toBe(false);
    expect(validateFetchPrRequest({ prUrl: 42 }).ok).toBe(false);
  });
});

describe("checkDiffSize", () => {
  it("accepts a diff under the ceiling and reports bytes", () => {
    const r = checkDiffSize("a".repeat(100));
    expect(r.ok).toBe(true);
    expect(r.bytes).toBe(100);
  });

  it("rejects at exactly one byte over, and names the limit", () => {
    const r = checkDiffSize("a".repeat(MAX_DIFF_BYTES + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/500KB/);
  });

  it("accepts exactly at the ceiling — the limit is inclusive", () => {
    expect(checkDiffSize("a".repeat(MAX_DIFF_BYTES)).ok).toBe(true);
  });

  it("measures BYTES not characters, so non-ASCII is counted honestly", () => {
    // '★' is 3 bytes in UTF-8. 200 of them is 600 bytes but 200 characters —
    // a length-based check would call this fine at a 500-byte limit.
    const r = checkDiffSize("★".repeat(200), 500);
    expect(r.ok).toBe(false);
    expect(r.bytes).toBe(600);
  });
});

describe("countDiffLines", () => {
  it("counts changed lines and ignores the +++/--- file headers", () => {
    const diff = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,2 +1,3 @@",
      " context",
      "+added one",
      "+added two",
      "-removed",
      " context",
    ].join("\n");
    expect(countDiffLines(diff)).toBe(3);
  });

  it("does not count a bare '---' or '+++' line twice", () => {
    expect(countDiffLines("--- a\n+++ b")).toBe(0);
  });

  it("returns 0 for an empty diff", () => {
    expect(countDiffLines("")).toBe(0);
  });
});

describe("summariseCheckRuns", () => {
  it("renders a parser-readable summary line from completed runs", () => {
    const out = summariseCheckRuns([
      { name: "build", status: "completed", conclusion: "success" },
      { name: "test (jest)", status: "completed", conclusion: "failure" },
    ]);
    expect(out).toMatch(/PASS {2}build/);
    expect(out).toMatch(/FAIL {2}test \(jest\)/);
    expect(out).toMatch(/Tests: {7}1 failed, 1 passed, 2 total/);
  });

  it("is readable by the REAL evidence parser — the only thing that matters", async () => {
    // The whole point of the format: the parser counts it without changes.
    const { parseEvidence } = await import("@proofline/evidence-parser");
    const out = summariseCheckRuns([
      { name: "build", status: "completed", conclusion: "success" },
      { name: "test (jest)", status: "completed", conclusion: "failure" },
    ]);
    const parsed = parseEvidence("", out!);
    expect(parsed.testStats.failed).toBe(1);
    expect(parsed.testStats.passed).toBe(1);
    expect(parsed.testStats.total).toBe(2);
  });

  it("promotes a failing run's title into the failed-test-name slot", () => {
    const out = summariseCheckRuns([
      {
        name: "test",
        status: "completed",
        conclusion: "failure",
        output: { title: "12 failing tests in refresh.test.ts" },
      },
    ]);
    expect(out).toMatch(/● 12 failing tests in refresh\.test\.ts/);
  });

  it("counts pending runs as neither pass nor fail", () => {
    const out = summariseCheckRuns([
      { name: "build", status: "in_progress", conclusion: null },
      { name: "lint", status: "completed", conclusion: "success" },
    ]);
    expect(out).toMatch(/PENDING {2}build/);
    expect(out).toMatch(/1 passed/);
    expect(out).toMatch(/0 failed/);
  });

  it("treats neutral and skipped as non-failing", () => {
    const out = summariseCheckRuns([
      { name: "a", status: "completed", conclusion: "neutral" },
      { name: "b", status: "completed", conclusion: "skipped" },
    ]);
    expect(out).toMatch(/0 failed, 2 passed/);
  });

  it("returns null for no runs at all, so the caller knows CI was not consulted", () => {
    expect(summariseCheckRuns([])).toBeNull();
    expect(summariseCheckRuns(null)).toBeNull();
    expect(summariseCheckRuns({ not: "an array" })).toBeNull();
  });

  it("omits the Tests line when every run is still pending", () => {
    const out = summariseCheckRuns([{ name: "build", status: "queued" }]);
    expect(out).not.toMatch(/^Tests:/m);
    // ...but says the checks are running, which is not the same as "no CI".
    expect(out).toMatch(/1 still running/);
  });

  it("keeps pending runs OUT of the total when some have finished", () => {
    // Including them would inflate the denominator a count-based claim is
    // judged against.
    const out = summariseCheckRuns([
      { name: "a", status: "completed", conclusion: "success" },
      { name: "b", status: "in_progress" },
    ]);
    expect(out).toMatch(/0 failed, 1 passed, 1 total/);
    expect(out).toMatch(/1 still running, not counted above/);
  });

  it("survives a malformed run object instead of throwing", () => {
    const out = summariseCheckRuns([{}, { name: 42, status: null }]);
    expect(typeof out).toBe("string");
  });

  it("truncates a huge check title rather than blowing up the UI slot", () => {
    const out = summariseCheckRuns([
      { name: "t", status: "completed", conclusion: "failure", output: { title: "x".repeat(500) } },
    ]);
    expect(out!.length).toBeLessThan(400);
  });
});

describe("testCountsAreReal", () => {
  it("says synthesised check-run counts are NOT real test counts", () => {
    // The guard's testCountsKnown flag: a claim about counts must soften to
    // UNKNOWN when the "tests" are really check runs.
    expect(testCountsAreReal("check_runs")).toBe(false);
    expect(testCountsAreReal("pasted")).toBe(true);
    expect(testCountsAreReal("none")).toBe(false);
  });
});

describe("assemblePrResult", () => {
  const diff = "--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n context\n+added";

  it("joins title and body into the handoff text, title first", () => {
    const r = assemblePrResult({
      ref: REF,
      diff,
      prTitle: "Auth module complete",
      prBody: "Adds session handling.",
      checkRuns: [],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.prDescription).toBe("Auth module complete\n\nAdds session handling.");
    }
  });

  it("handles a null PR body (GitHub allows it)", () => {
    const r = assemblePrResult({ ref: REF, diff, prTitle: "T", prBody: null, checkRuns: [] });
    if (r.ok) expect(r.value.prDescription).toBe("T");
  });

  it("reports testOutput null when there are no check runs", () => {
    const r = assemblePrResult({ ref: REF, diff, prTitle: "T", prBody: "", checkRuns: [] });
    if (r.ok) {
      expect(r.value.testOutput).toBeNull();
      expect(r.value.testOutputSource).toBe("none");
    }
  });

  it("rejects an oversized diff with the spec's message", () => {
    const r = assemblePrResult({
      ref: REF,
      diff: "a".repeat(MAX_DIFF_BYTES + 1),
      prTitle: "T",
      prBody: "",
      checkRuns: [],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("diff_too_large");
      expect(r.message).toBe(FETCH_PR_MESSAGES.diff_too_large);
    }
  });

  it("names the repo, so an app_not_installed prompt can say which one", () => {
    const r = assemblePrResult({ ref: REF, diff, prTitle: "T", prBody: "", checkRuns: [] });
    if (r.ok) expect(r.value.repoFullName).toBe("facebook/react");
  });
});

describe("FETCH_PR_MESSAGES", () => {
  it("uses the spec's wording verbatim for the four it names", () => {
    expect(FETCH_PR_MESSAGES.app_not_installed).toBe(
      "Install the Proofline GitHub App on this repo first"
    );
    expect(FETCH_PR_MESSAGES.repo_not_accessible).toBe("The app doesn't have access to this repo");
    expect(FETCH_PR_MESSAGES.pr_not_found).toBe("PR not found");
    expect(FETCH_PR_MESSAGES.diff_too_large).toBe(
      "PR diff exceeds 500KB — paste manually or use a smaller PR"
    );
  });

  it("has a message for every error kind", () => {
    for (const kind of [
      "app_not_installed",
      "repo_not_accessible",
      "pr_not_found",
      "diff_too_large",
      "not_a_github_pr",
      "rate_limited",
      "github_unavailable",
      "unauthenticated",
    ] as const) {
      expect(FETCH_PR_MESSAGES[kind].length).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Parity with the client's copy                                       */
/* ------------------------------------------------------------------ */

describe("the server parser and the client parser agree", () => {
  /**
   * Two implementations of one guard, deliberately (see github-app-pure.ts).
   *
   * The duplication is only defensible if they cannot disagree about what is
   * hostile. This suite is that condition: the same inputs, through both, must
   * produce the same ACCEPT/REJECT verdict. It does not require the same error
   * string — only the same decision, because the decision is what protects the
   * fetch.
   */
  const HOSTILE = [
    "https://github.com.evil.tld/o/r/pull/1",
    "https://evilgithub.com/o/r/pull/1",
    "https://github.com@evil.tld/o/r/pull/1",
    "http://github.com/o/r/pull/1",
    "https://user:tok@github.com/o/r/pull/1",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "not a url at all",
    "",
    "https://github.com/o/r/issues/4",
    "https://github.com/o/r/pull/abc",
    "https://github.com/o/r/pull/0",
    "https://gitlab.com/o/r/-/merge_requests/notanumber",
    "https://bitbucket.org/o/r/pull-requests/1",
  ];

  const LEGITIMATE = [
    "https://github.com/facebook/react/pull/123",
    "https://github.com/o/r/pull/1",
    "https://github.com/o/r/pull/9/files#diff-abc",
    "https://github.com/a-b_c.d/e_f/pull/4294967295",
    "https://gitlab.com/gitlab-org/security/-/merge_requests/5",
  ];

  it("rejects every hostile URL on BOTH sides", async () => {
    const client = await import("@proofline/evidence-parser").catch(() => null);
    // The client parser lives in firebase-layer; import it directly by path.
    const clientParser = await import("../../packages/firebase-layer/src/import-sources.js").catch(
      () => null
    );
    void client;
    if (!clientParser) {
      // The point of the test is agreement, so if the client copy cannot be
      // resolved the test must FAIL rather than silently pass.
      throw new Error("could not load the client parser for the parity check");
    }

    for (const url of HOSTILE) {
      const server = parsePrUrl(url);
      const cli = (
        clientParser as { parseImportUrl: (u: string) => { ok: boolean } }
      ).parseImportUrl(url);
      expect(server.ok, `server accepted hostile: ${url}`).toBe(false);
      expect(cli.ok, `client accepted hostile: ${url}`).toBe(false);
      expect(server.ok, `disagreement on: ${url}`).toBe(cli.ok);
    }
  });

  it("accepts every legitimate URL on BOTH sides", async () => {
    const clientParser = await import("../../packages/firebase-layer/src/import-sources.js");
    for (const url of LEGITIMATE) {
      const server = parsePrUrl(url);
      const cli = (
        clientParser as { parseImportUrl: (u: string) => { ok: boolean } }
      ).parseImportUrl(url);
      expect(server.ok, `server rejected legitimate: ${url}`).toBe(true);
      expect(cli.ok, `client rejected legitimate: ${url}`).toBe(true);
    }
  });

  it("agrees on the parsed NUMBER and owner, not just on accept/reject", async () => {
    const clientParser = await import("../../packages/firebase-layer/src/import-sources.js");
    for (const url of LEGITIMATE) {
      const server = parsePrUrl(url);
      const cli = (
        clientParser as {
          parseImportUrl: (u: string) => { ok: boolean; value?: { number: number; owner: string } };
        }
      ).parseImportUrl(url);
      expect(server.ok && cli.ok).toBe(true);
      if (server.ok && cli.value) {
        expect(server.value.number).toBe(cli.value.number);
        expect(server.value.owner).toBe(cli.value.owner);
      }
    }
  });
});
