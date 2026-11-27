import { describe, expect, it } from "vitest";
import { MIN_HANDOFF_CHARS, classifyDiffShape, validateInputs } from "../src/validate-input";

/**
 * Phase 2.1, category A — user input errors.
 *
 * The theme: block only what genuinely cannot work, and let everything else
 * through with a note. Every extra thing blocked is a user who cannot use the
 * product to do the thing it exists for.
 */

const ok = {
  handoffText: "All tests passing, auth is complete.",
  diffText: "",
  testOutputText: "",
};

describe("handoff — the only hard requirement", () => {
  it("blocks an empty handoff", () => {
    const v = validateInputs({ ...ok, handoffText: "   " });
    expect(v.blocking.map((i) => i.code)).toContain("input_empty_handoff");
    expect(v.worthProcessing).toBe(false);
  });

  it("blocks a handoff too short to hold a claim", () => {
    const v = validateInputs({ ...ok, handoffText: "done" });
    expect(v.blocking.map((i) => i.code)).toContain("input_handoff_too_short");
  });

  it(`accepts exactly ${MIN_HANDOFF_CHARS} characters`, () => {
    const v = validateInputs({ ...ok, handoffText: "a".repeat(MIN_HANDOFF_CHARS) });
    expect(v.blocking).toHaveLength(0);
  });

  it("does NOT block prose lacking an obvious status word", () => {
    // The reversal that matters. A regex can suspect a claim is absent; it
    // cannot know. Blocking here would refuse "Auth is green, shipping it" and
    // give the user no way to argue. The model gets one shot instead.
    const v = validateInputs({
      ...ok,
      handoffText: "Auth is green, shipping it tonight with the usual caveats.",
    });
    expect(v.blocking).toHaveLength(0);
    expect(v.worthProcessing).toBe(true);
  });

  it("accepts a handoff mentioning failure", () => {
    const v = validateInputs({ ...ok, handoffText: "One test is failing but I merged anyway." });
    expect(v.blocking).toHaveLength(0);
  });
});

describe("diff — advisory only", () => {
  it("notes an empty diff without blocking", () => {
    // A handoff-only verification is legitimate: every claim comes back
    // UNSUPPORTED, and that is the correct answer.
    const v = validateInputs({ ...ok, diffText: "" });
    const note = v.advisory.find((i) => i.code === "input_no_diff");
    expect(note).toBeDefined();
    expect(note?.blocking).toBe(false);
    expect(v.blocking).toHaveLength(0);
  });

  it("notes pasted prose in the diff field without blocking", () => {
    const v = validateInputs({
      ...ok,
      diffText: "This is a meeting note about the auth work we discussed on Tuesday.",
    });
    expect(v.advisory.map((i) => i.code)).toContain("input_diff_not_a_diff");
    expect(v.blocking).toHaveLength(0);
  });

  it("notes context format as degraded, not broken", () => {
    const v = validateInputs({
      ...ok,
      diffText: "*** a/x.ts\n--- b/x.ts\n***************\n*** 1,2 ****",
    });
    expect(v.advisory.map((i) => i.code)).toContain("input_diff_context_format");
  });

  it("says nothing about a valid unified diff", () => {
    const v = validateInputs({ ...ok, diffText: "diff --git a/x b/x\n@@ -1 +1 @@\n+a" });
    expect(v.advisory.filter((i) => i.field === "diff")).toHaveLength(0);
  });
});

describe("test output — advisory only", () => {
  it("notes empty test output", () => {
    const v = validateInputs({ ...ok, testOutputText: "" });
    expect(v.advisory.map((i) => i.code)).toContain("input_test_output_empty");
  });

  it("notes output with neither numbers nor verdicts", () => {
    const v = validateInputs({ ...ok, testOutputText: "Running the suite now, please wait…" });
    expect(v.advisory.map((i) => i.code)).toContain("input_test_output_unrecognized");
  });

  it("accepts 'All tests passed!' even with no numbers", () => {
    // It has no counts but it does have a verdict word, and the parser has a
    // specific branch for exactly this.
    const v = validateInputs({ ...ok, testOutputText: "All tests passed!" });
    expect(v.advisory.filter((i) => i.code === "input_test_output_unrecognized")).toHaveLength(0);
  });

  it("accepts real Jest output", () => {
    const v = validateInputs({ ...ok, testOutputText: "Tests: 2 failed, 2 passed, 4 total" });
    expect(v.advisory.filter((i) => i.field === "testOutput")).toHaveLength(0);
  });
});

describe("a fully valid submission produces no noise", () => {
  it("is clean on the real demo inputs", () => {
    const v = validateInputs({
      handoffText: "Auth is fully complete and all unit tests are passing.",
      diffText:
        "diff --git a/src/auth/login.ts b/src/auth/login.ts\n@@ -1,2 +1,3 @@\n+validateUser(user)",
      testOutputText: "Tests: 2 failed, 2 passed, 4 total",
    });
    expect(v.blocking).toHaveLength(0);
    expect(v.advisory).toHaveLength(0);
    expect(v.worthProcessing).toBe(true);
  });
});

describe("classifyDiffShape", () => {
  it("recognises each shape", () => {
    expect(classifyDiffShape("diff --git a/x b/x\n@@ -1 +1 @@\n+a")).toBe("unified");
    expect(
      classifyDiffShape("diff --git a/l.png b/l.png\nBinary files a/l.png and b/l.png differ")
    ).toBe("binary");
    expect(classifyDiffShape("src/a.ts\n@@ -1,2 +1,3 @@\n+a")).toBe("github_pr");
    expect(classifyDiffShape("*** a/x.ts\n***************\n")).toBe("context");
    expect(classifyDiffShape("just some prose")).toBe("not_a_diff");
  });

  it("flags an absurdly large input before parsing it", () => {
    expect(classifyDiffShape("x".repeat(2_000_001))).toBe("huge");
  });
});
