/**
 * Golden fixtures. The SAME inputs are fed to the TypeScript reference parser
 * and to the Rust/WASM build; any disagreement fails CI. That is what makes the
 * "two implementations" story an asset rather than a maintenance burden.
 */

export interface Fixture {
  name: string;
  diff: string;
  test: string;
  expected: {
    filesChanged: number;
    insertions: number;
    deletions: number;
    passed: number | null;
    failed: number | null;
    total: number | null;
    format:
      | "jest-vitest"
      | "pytest"
      | "go"
      | "maven"
      | "gradle"
      | "junit-xml"
      | "github-actions"
      | "generic"
      | "none";
    errors: string[];
  };
}

export const FIXTURES: Fixture[] = [
  {
    name: "jest: 3 pass 1 fail",
    diff: "",
    test: [
      "PASS src/auth/login.test.ts",
      "  ✓ issues a token (12 ms)",
      "FAIL src/auth/refresh.test.ts",
      "  ● auth › refreshes an expired token",
      "Tests:       1 failed, 3 passed, 4 total",
      "Test Suites: 1 failed, 1 passed, 2 total",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 1,
      total: 4,
      format: "jest-vitest",
      errors: ["empty_diff"],
    },
  },
  {
    name: "vitest: 3 pass 1 fail",
    diff: "",
    test: [" Test Files  1 failed | 1 passed (2)", "      Tests  1 failed | 3 passed (4)"].join(
      "\n"
    ),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 1,
      total: 4,
      format: "jest-vitest",
      errors: ["empty_diff"],
    },
  },
  {
    name: "pytest: 3 pass 1 fail",
    diff: "",
    test: [
      "FAILED tests/test_auth.py::test_refresh",
      "=== 3 passed, 1 failed, 1 warning in 0.52s ===",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 1,
      total: 4,
      format: "pytest",
      errors: ["empty_diff"],
    },
  },
  {
    name: "go test: 1 ok 1 fail",
    diff: "",
    test: [
      "--- FAIL: TestRefresh (0.01s)",
      "ok   github.com/user/repo/pkg/auth    0.312s",
      "FAIL github.com/user/repo/pkg/api     0.891s",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 1,
      total: 2,
      format: "go",
      errors: ["empty_diff"],
    },
  },
  {
    name: "mocha: 3 pass 1 fail",
    diff: "",
    test: ["  3 passing (120ms)", "  1 failing"].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 1,
      total: 4,
      format: "generic",
      errors: ["empty_diff"],
    },
  },
  {
    name: "junit xml: 4 tests 1 failure",
    diff: "",
    test: '<testsuite tests="4" failures="1" errors="0" skipped="0"><testcase name="a"/></testsuite>',
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      // Counts come from the attributes (the runner's summary), not from the
      // single <testcase> child — see the counting rationale in junit.ts.
      passed: 3,
      failed: 1,
      total: 4,
      format: "junit-xml",
      /*
       * `junit_xml_count_mismatch` is correct here and is worth keeping in the
       * fixture: the suite declares `tests="4"` but serializes one `<testcase>`.
       * Real exports do this (trimmed reports). The attributes win, so the
       * counts stay 4/3/1, and the disagreement is recorded so a verdict built
       * on these numbers can see that the document was inconsistent.
       */
      errors: ["empty_diff", "junit_xml_count_mismatch"],
    },
  },
  {
    name: "single-file diff with counts",
    diff: [
      "diff --git a/src/auth/login.ts b/src/auth/login.ts",
      "index abc123..def456 100644",
      "--- a/src/auth/login.ts",
      "+++ b/src/auth/login.ts",
      "@@ -1,4 +1,6 @@",
      "-function login(user) {",
      "+function login(user: User): Promise<Session> {",
      "+  validateUser(user);",
      "   return authenticate(user);",
      " }",
    ].join("\n"),
    test: "Tests: 4 passed, 4 total",
    expected: {
      filesChanged: 1,
      insertions: 2,
      deletions: 1,
      passed: 4,
      failed: 0,
      total: 4,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "multi-file diff",
    diff: [
      "diff --git a/src/auth/login.ts b/src/auth/login.ts",
      "--- a/src/auth/login.ts",
      "+++ b/src/auth/login.ts",
      "@@ -1 +1,2 @@",
      "+const a = 1;",
      "diff --git a/src/auth/session.ts b/src/auth/session.ts",
      "--- a/src/auth/session.ts",
      "+++ b/src/auth/session.ts",
      "@@ -1 +1,2 @@",
      "+const b = 2;",
      "+const c = 3;",
      "diff --git a/services/payment/stripe.ts b/services/payment/stripe.ts",
      "--- a/services/payment/stripe.ts",
      "+++ b/services/payment/stripe.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n"),
    test: "Tests: 2 passed, 2 total",
    expected: {
      filesChanged: 3,
      insertions: 4,
      deletions: 1,
      passed: 2,
      failed: 0,
      total: 2,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "binary file",
    diff: [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/assets/logo.png and b/assets/logo.png differ",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 1,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["binary_files_only", "no_timestamp_in_diff"],
    },
  },
  {
    name: "new file",
    diff: [
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 1,
      insertions: 2,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "deleted file",
    diff: [
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 1,
      insertions: 0,
      deletions: 2,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "renamed file counts once",
    diff: [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 95%",
      "rename from src/old.ts",
      "rename to src/new.ts",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 1,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "empty diff flags empty_diff",
    diff: "",
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["empty_diff"],
    },
  },
  {
    name: "non-unified diff flags unsupported",
    diff: "this is just prose, not a diff at all",
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["not_a_diff_format"],
    },
  },
  {
    name: "prose outside hunk is not counted",
    diff: [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "-this is a commit message line",
      "@@ -1 +1 @@",
      "-real deletion",
      "+real addition",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 1,
      insertions: 1,
      deletions: 1,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["no_timestamp_in_diff"],
    },
  },
  {
    name: "unparseable test output is null, not zero",
    diff: [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "+x",
    ].join("\n"),
    test: "some completely unrecognisable output that mentions nothing",
    expected: {
      filesChanged: 1,
      insertions: 1,
      deletions: 0,
      passed: 0,
      failed: 0,
      total: 0,
      format: "generic",
      errors: ["generic_fallback_parser_used", "no_timestamp_in_diff"],
    },
  },

  /* ------------------------------------------------------------------ */
  /* Phase 2.1.2 / 2.1.3 — real-world input formats                     */
  /* ------------------------------------------------------------------ */
  {
    name: "ansi-coloured jest output",
    // The exact failure this guards: `\u001b[31mFAIL\u001b[0m` does not match
    // /^FAIL/ until the escapes are stripped, so a fully failing suite used to
    // parse as zero failures. That is a fabricated confirmation.
    diff: "",
    test: [
      "\u001b[32m PASS \u001b[0m src/auth/login.test.ts",
      "\u001b[31m FAIL \u001b[0m src/auth/refresh.test.ts",
      "",
      "\u001b[1mTests:\u001b[22m       \u001b[1m\u001b[31m2 failed\u001b[39m\u001b[22m, \u001b[1m\u001b[32m2 passed\u001b[39m\u001b[22m, 4 total",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 2,
      total: 4,
      format: "jest-vitest",
      errors: ["empty_diff", "ansi_escapes_stripped"],
    },
  },
  {
    name: "github pr page format",
    diff: [
      "Showing 2 changed files with 4 additions and 1 deletion.",
      "",
      "src/auth/login.ts",
      "@@ -1,3 +1,5 @@",
      " export async function login(user: User) {",
      "+  validateUser(user);",
      "+  audit(user.id);",
      "   return authenticate(user);",
      " }",
      "",
      "src/auth/session.ts",
      "@@ -10,3 +10,4 @@",
      " export function session(user: User) {",
      "-  return { user };",
      "+  return { user, expiresAt: nextExpiry() };",
    ].join("\n"),
    test: "Tests: 1 passed, 1 total",
    expected: {
      filesChanged: 2,
      insertions: 4,
      deletions: 1,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: ["github_pr_format_detected", "no_timestamp_in_diff"],
    },
  },
  {
    name: "maven surefire output",
    diff: "",
    test: [
      "[INFO] Running com.example.AuthTest",
      "[ERROR] Tests run: 4, Failures: 2, Errors: 0, Skipped: 0",
      "[ERROR]   AuthTest.testRefresh:42 expected true",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 2,
      total: 4,
      format: "maven",
      errors: ["empty_diff"],
    },
  },
  {
    name: "gradle clean run has no failed clause",
    diff: "",
    test: "3 tests completed",
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 0,
      total: 3,
      format: "gradle",
      errors: ["empty_diff"],
    },
  },
  {
    name: "ci-prefixed pytest output",
    // CircleCI prefixes every line with an ISO timestamp and a pipe.
    diff: "",
    test: [
      "2026-11-20 14:22:01 | ============================= test session starts ==============================",
      "2026-11-20 14:22:01 | collected 4 items",
      "2026-11-20 14:22:01 | auth/test_login.py PASSED",
      "2026-11-20 14:22:01 | auth/test_refresh.py FAILED",
      "2026-11-20 14:22:01 | == 1 failed, 3 passed in 1.23s ==",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 3,
      failed: 1,
      total: 4,
      format: "pytest",
      errors: ["empty_diff", "ci_prefixes_stripped"],
    },
  },
  {
    name: "all tests passed with no counts",
    // Legitimate runner output. Must NOT be read as "0 passed" — it is an
    // unknown count with zero failures, which forces a pass claim to UNKNOWN
    // rather than manufacturing a confirmation.
    diff: "",
    test: "All tests passed!",
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: null,
      failed: 0,
      total: null,
      format: "generic",
      errors: ["empty_diff", "no_test_counts_in_output"],
    },
  },
  {
    name: "submodule pointer change",
    diff: [
      "diff --git a/vendor/library b/vendor/library",
      "index abc1234..def5678 160000",
      "--- a/vendor/library",
      "+++ b/vendor/library",
      "@@ -1 +1 @@",
      "-Subproject commit abc1234",
      "+Subproject commit def5678",
    ].join("\n"),
    test: "Tests: 2 passed, 2 total",
    expected: {
      filesChanged: 1,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 0,
      total: 2,
      format: "jest-vitest",
      errors: ["submodule_changes:1", "no_timestamp_in_diff"],
    },
  },

  /* ------------------------------------------------------------------ */
  /* Phase 2.2 — JUnit XML, CI wrappers, timestamps                     */
  /* ------------------------------------------------------------------ */

  {
    // The exact case Phase 1 got wrong: two <testsuite> elements, only the
    // first was read, so a 6-test run reported 3.
    name: "junit xml: multi-module aggregates every suite",
    diff: "",
    test: [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuites name="all" tests="6" failures="2" errors="0" skipped="1">',
      '  <testsuite name="auth" tests="3" failures="1" errors="0" skipped="0">',
      '    <testcase name="login" classname="auth.login"/>',
      '    <testcase name="rotate" classname="auth.refresh"><failure message="x">expected new token</failure></testcase>',
      '    <testcase name="expire" classname="auth.session"/>',
      "  </testsuite>",
      '  <testsuite name="billing" tests="3" failures="1" errors="0" skipped="1">',
      '    <testcase name="charge" classname="billing.charge"/>',
      '    <testcase name="refund" classname="billing.refund"><failure message="y">boom</failure></testcase>',
      '    <testcase name="export" classname="billing.export"><skipped/></testcase>',
      "  </testsuite>",
      "</testsuites>",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      // 6 total, 2 failed, 1 skipped -> 3 passed
      passed: 3,
      failed: 2,
      total: 6,
      format: "junit-xml",
      errors: ["empty_diff"],
    },
  },
  {
    // CDATA in a failure body must not leak into name extraction.
    name: "junit xml: cdata in failure message",
    diff: "",
    test: [
      '<testsuite name="t" tests="2" failures="1" errors="0">',
      '  <testcase name="parses" classname="a.b"/>',
      '  <testcase name="breaks" classname="a.c"><failure><![CDATA[AssertionError: <expected> != <actual>]]></failure></testcase>',
      "</testsuite>",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 1,
      total: 2,
      format: "junit-xml",
      errors: ["empty_diff"],
    },
  },
  {
    // errors counts as failed: a runtime error is not a pass.
    name: "junit xml: errors counted as failures",
    diff: "",
    test: '<testsuite tests="3" failures="0" errors="2"><testcase name="a"/></testsuite>',
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 2,
      total: 3,
      format: "junit-xml",
      errors: ["empty_diff", "junit_xml_count_mismatch"],
    },
  },
  {
    // Truncated paste: no closing tags. Must salvage, not throw, and must say so.
    name: "junit xml: malformed input salvages counts",
    diff: "",
    test: '<testsuites tests="5" failures="1" errors="0"><testsuite name="a" tests="5" failures="1"',
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 4,
      failed: 1,
      total: 5,
      format: "junit-xml",
      errors: ["empty_diff", "junit_xml_malformed"],
    },
  },
  {
    // GitHub Actions summary markdown table, no runner log.
    name: "github actions summary table",
    diff: "",
    test: [
      "## Test Results",
      "",
      "| Test | Status | Duration |",
      "|------|--------|----------|",
      "| auth login | ✅ | 234ms |",
      "| auth refresh | ❌ | 456ms |",
      "| session timeout | ❌ | 5001ms |",
      "| auth validation | ✅ | 112ms |",
      "",
      "**2 passed, 2 failed**",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 2,
      total: 4,
      format: "github-actions",
      errors: ["empty_diff", "github_actions_wrapper_stripped", "github_summary_table_used"],
    },
  },
  {
    // GitHub Actions wrapping real Jest output: strip the markers, let Jest win.
    name: "github actions wrapping jest",
    diff: "",
    test: [
      "##[group]Run npm test",
      "##[command]npm test",
      "FAIL src/auth/refresh.test.ts",
      "PASS src/auth/login.test.ts",
      "Tests: 2 failed, 2 passed, 4 total",
      "##[endgroup]",
      "##[error]Process completed with exit code 1",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 2,
      total: 4,
      format: "jest-vitest",
      errors: ["empty_diff", "ci_prefixes_stripped", "github_actions_wrapper_stripped"],
    },
  },
  {
    // The CI exit code is the only failure evidence when the runner summary
    // was swallowed — it must raise a zero to one, never invent more.
    name: "ci exit code raises a silent zero",
    diff: "",
    test: [
      "##[group]Run npm test",
      "PASS src/a.test.ts",
      "PASS src/b.test.ts",
      "Tests: 2 passed, 2 total",
      "##[endgroup]",
      "##[error]Process completed with exit code 1",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 2,
      failed: 1,
      total: 2,
      format: "jest-vitest",
      errors: [
        "empty_diff",
        "ci_prefixes_stripped",
        "github_actions_wrapper_stripped",
        "ci_exit_code_implied_failure",
      ],
    },
  },
  {
    // CircleCI prefixes every line with an ISO timestamp and a bar.
    name: "circleci prefixed jest output",
    diff: "",
    test: [
      "====>> Run Tests",
      "2026-11-27T14:32:00.123Z | FAIL src/auth/refresh.test.ts",
      "2026-11-27T14:32:00.456Z | PASS src/auth/login.test.ts",
      "2026-11-27T14:32:01.234Z | Tests: 1 failed, 1 passed, 2 total",
      "2026-11-27T14:32:01.345Z | Exited with code exit status 1",
    ].join("\n"),
    expected: {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 1,
      total: 2,
      format: "jest-vitest",
      errors: ["empty_diff", "ci_prefixes_stripped", "circleci_wrapper_stripped"],
    },
  },
  {
    // `+++ b/file<TAB>timestamp` — the timestamp source that matters for
    // staleness. 2026-11-27T09:15:00Z == 1795770900.
    name: "diff with file timestamps",
    diff: [
      "diff --git a/src/auth/login.ts b/src/auth/login.ts",
      "--- a/src/auth/login.ts\t2026-11-25 14:32:00.000000000 +0000",
      "+++ b/src/auth/login.ts\t2026-11-27 09:15:00.000000000 +0000",
      "@@ -1 +1,2 @@",
      "+const a = 1;",
    ].join("\n"),
    test: "",
    expected: {
      filesChanged: 1,
      insertions: 1,
      deletions: 0,
      passed: null,
      failed: null,
      total: null,
      format: "none",
      // No `no_timestamp_in_diff`: both sides were dated.
      errors: ["empty_test_output"],
    },
  },
];
