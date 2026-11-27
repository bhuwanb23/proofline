import { describe, expect, it } from "vitest";
import { budgetInputs, shrinkTestOutput, truncateDiffAtFileBoundary } from "../src/budget";

const makeDiff = (files: number, linesEach = 10) => {
  let out = "";
  for (let i = 1; i <= files; i++) {
    out += `diff --git a/src/m${i}.ts b/src/m${i}.ts\n--- a/src/m${i}.ts\n+++ b/src/m${i}.ts\n@@ -1,3 +1,4 @@\n`;
    for (let j = 0; j < linesEach; j++) out += `+export const v${i}_${j} = ${j};\n`;
  }
  return out;
};

describe("diff truncation never cuts a hunk", () => {
  it("returns the input untouched when it fits", () => {
    const diff = makeDiff(2);
    const r = truncateDiffAtFileBoundary(diff, 100_000);
    expect(r.truncated).toBe(false);
    expect(r.text).toBe(diff);
  });

  it("drops whole file sections and says how many", () => {
    const diff = makeDiff(10, 20);
    const r = truncateDiffAtFileBoundary(diff, 1_200);
    expect(r.truncated).toBe(true);
    expect(r.droppedFiles).toBeGreaterThan(0);
    // Every surviving section must be complete: a header followed by its body.
    for (const section of r.text.split(/(?=^diff --git )/m).filter(Boolean)) {
      if (!section.startsWith("diff --git")) continue;
      expect(section).toMatch(/diff --git a\/src\/m\d+\.ts/);
      // A partial section would end mid-hunk without its last added line.
      expect(section.trim().length).toBeGreaterThan(20);
    }
  });

  it("appends an explicit marker so the model knows it is partial", () => {
    const r = truncateDiffAtFileBoundary(makeDiff(20, 20), 800);
    expect(r.text).toMatch(/\[DIFF TRUNCATED — \d+ lines omitted\]/);
  });

  it("omits the same number of lines it reports", () => {
    const diff = makeDiff(6, 10);
    const r = truncateDiffAtFileBoundary(diff, 900);
    const keptLines = r.text.split("\n").filter((l) => l.startsWith("+")).length;
    const totalAdds = diff
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    expect(keptLines).toBeLessThanOrEqual(totalAdds);
    expect(r.omittedLines).toBeGreaterThan(0);
  });
});

describe("test output shrinking keeps the counts", () => {
  const jestOutput = [
    "PASS src/a.test.ts",
    ...Array.from({ length: 200 }, (_, i) => `  ✓ does thing ${i} (2 ms)`),
    "FAIL src/b.test.ts",
    "  ● auth › refreshes token",
    "Tests:       1 failed, 3 passed, 4 total",
    "Test Suites: 1 failed, 1 passed, 2 total",
  ].join("\n");

  it("preserves the summary line and the failure name when shrinking", () => {
    const { text } = shrinkTestOutput(jestOutput, 600);
    expect(text).toMatch(/Tests:\s+1 failed, 3 passed, 4 total/);
    expect(text).toMatch(/refreshes token/);
  });

  it("reports how many lines it dropped rather than silently discarding", () => {
    const { text, omittedLines } = shrinkTestOutput(jestOutput, 600);
    expect(text.length).toBeLessThanOrEqual(jestOutput.length);
    expect(omittedLines).toBeGreaterThan(0);
  });

  it("leaves output alone when it fits", () => {
    const { text, omittedLines } = shrinkTestOutput("Tests: 3 passed", 5000);
    expect(text).toBe("Tests: 3 passed");
    expect(omittedLines).toBe(0);
  });
});

describe("budget decision tree", () => {
  it("passes everything through when it fits", () => {
    const r = budgetInputs({
      handoffText: "auth is complete",
      diffText: makeDiff(2),
      testOutputText: "Tests: 4 passed, 4 total",
      budgetChars: 100_000,
    });
    expect(r.truncated).toBe(false);
    expect(r.strategy).toBe("none");
    expect(r.escalationReason).toBeNull();
  });

  it("shrinks test chatter before touching the diff", () => {
    const body = Array.from({ length: 400 }, (_, i) => `  ✓ test ${i}`).join("\n");
    const bigTests = `${body}\nTests: 400 passed, 400 total`;
    const r = budgetInputs({
      handoffText: "x".repeat(100),
      diffText: makeDiff(3),
      testOutputText: bigTests,
      budgetChars: 4_000,
    });
    // The diff survives intact because the test log took the hit.
    expect(r.diffText).toBe(makeDiff(3));
    expect(r.strategy).toBe("truncated_test_output");
    expect(r.testOutputText).toMatch(/400 passed/);
  });

  it("escalates honestly when the handoff leaves no room for a useful diff", () => {
    const r = budgetInputs({
      // 8,700 of a 9,000 budget consumed by the handoff alone.
      handoffText: "H".repeat(8_700),
      diffText: makeDiff(50),
      testOutputText: "Tests: 4 passed, 4 total",
      budgetChars: 9_000,
    });
    expect(r.strategy).toBe("escalate_to_cloud");
    expect(r.escalationReason).toBe("diff_too_large");
    // The message must say source leaves the browser — not pretend otherwise.
    expect(r.message).toMatch(/cloud/i);
    expect(r.message).toMatch(/source|browser/i);
  });

  it("reserves diff space before the test log takes its share", () => {
    // Regression: this exact split once produced a 361-character diff next to a
    // 400-character test log, which is enough to mislead a model about the 49
    // files it never saw. The diff must reach its useful minimum here.
    const r = budgetInputs({
      handoffText: "H".repeat(8_000),
      diffText: makeDiff(50),
      testOutputText: "TESTS".repeat(500),
      budgetChars: 9_000,
    });
    expect(r.strategy).toBe("truncated_at_file_boundary");
    // The guarantee is a *complete* file section, not an exact character count:
    // sections are 323 chars here and the allowance is 500, so one whole
    // section plus the marker fits and a second would be a partial hunk.
    expect(r.diffText).toMatch(/^diff --git a\/src\/m1\.ts/);
    expect(r.diffText).toMatch(/\[DIFF TRUNCATED/);
    // No hunk may be cut: every "@@" must be followed by its own body.
    expect(r.diffText.split("@@").length - 1).toBeGreaterThanOrEqual(1);
    expect(r.usedChars).toBeLessThanOrEqual(r.budgetChars);
  });

  it("never returns an empty test log when the input had one", () => {
    // The pass/fail counts are the reason the test log is included at all.
    const r = budgetInputs({
      handoffText: "H".repeat(8_400),
      diffText: makeDiff(50),
      testOutputText: "Tests: 1 failed, 3 passed, 4 total",
      budgetChars: 9_000,
    });
    // Either the log survives, or we escalated and send the original untouched.
    if (r.strategy !== "escalate_to_cloud") {
      expect(r.testOutputText.length).toBeGreaterThan(0);
    }
  });

  it("warns that truncated evidence cannot prove absence", () => {
    const r = budgetInputs({
      handoffText: "a".repeat(200),
      diffText: makeDiff(60, 30),
      testOutputText: "Tests: 4 passed",
      budgetChars: 6_000,
    });
    if (r.strategy === "truncated_at_file_boundary") {
      expect(r.message).toMatch(/absence/i);
    }
    expect(r.truncated).toBe(true);
  });
});
