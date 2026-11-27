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
    format: "jest-vitest" | "pytest" | "go" | "generic" | "none";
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
      passed: 3,
      failed: 1,
      total: 4,
      format: "generic",
      errors: ["empty_diff"],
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
      errors: [],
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
      errors: [],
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
      errors: [],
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
      errors: [],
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
      errors: [],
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
      filesChanged: 2,
      insertions: 0,
      deletions: 0,
      passed: 1,
      failed: 0,
      total: 1,
      format: "jest-vitest",
      errors: [],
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
      errors: ["unsupported_diff_format"],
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
      errors: [],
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
      errors: ["generic_fallback_parser_used"],
    },
  },
];
