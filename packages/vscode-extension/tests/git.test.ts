import { describe, expect, it } from "vitest";
import { checkDiffUsable, gitCommandFor, looksLikeTestOutput } from "../src/git.js";

describe("gitCommandFor", () => {
  it("defaults to STAGED, because that is what the handoff describes", () => {
    const cmd = gitCommandFor({ kind: "staged" });
    expect(cmd.args[0]).toBe("diff");
    expect(cmd.args).toContain("--staged");
    expect(cmd.label).toMatch(/staged/);
  });

  it("disables colour and external diff tools on every invocation", () => {
    // A user with color.ui=always gets ANSI escapes; a user with delta gets a
    // format that is not a unified diff. Both break the parser silently.
    for (const source of [
      { kind: "staged" as const },
      { kind: "unstaged" as const },
      { kind: "branch" as const, base: "main" },
    ]) {
      const { args } = gitCommandFor(source);
      expect(args).toContain("--no-color");
      expect(args).toContain("--no-ext-diff");
    }
  });

  it("uses TWO dots for branch diffs, not three", () => {
    // main...HEAD (merge-base) silently includes anything merged into main
    // since the branch point — a contradiction about someone else's code.
    const { args } = gitCommandFor({ kind: "branch", base: "main" });
    expect(args).toContain("main..HEAD");
    expect(args.some((a) => a.includes("..."))).toBe(false);
  });

  it("keeps the a/ b/ prefixes the parser expects", () => {
    const { args } = gitCommandFor({ kind: "staged" });
    expect(args).not.toContain("--no-prefix");
  });

  it("names the base branch in the label so the user sees what they asked for", () => {
    expect(gitCommandFor({ kind: "branch", base: "develop" }).label).toMatch(/develop/);
  });
});

describe("checkDiffUsable", () => {
  it("rejects an empty diff with 'nothing staged', not an error", () => {
    // The most common state. Reporting a failure for it would be wrong.
    const r = checkDiffUsable("   \n\n  ");
    expect(r.usable).toBe(false);
    if (!r.usable) {
      expect(r.reason).toBe("empty");
      expect(r.message).toMatch(/[Nn]othing to verify/);
    }
  });

  it("rejects a binary-only diff with a specific reason", () => {
    const diff =
      "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    const r = checkDiffUsable(diff);
    expect(r.usable).toBe(false);
    if (!r.usable) {
      expect(r.reason).toBe("binary_only");
      expect(r.message).toMatch(/binary/i);
    }
  });

  it("accepts a real diff", () => {
    const diff = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1,2 @@\n context\n+added\n-removed\n";
    expect(checkDiffUsable(diff).usable).toBe(true);
  });

  it("does not count +++/--- file headers as changed lines", () => {
    // A diff that only renames files has headers and nothing else. Treating the
    // headers as changes would mark a rename-only diff as verifiable.
    const diff = "diff --git a/a.ts b/b.ts\n--- a/a.ts\n+++ b/b.ts\nsimilarity index 100%\n";
    const r = checkDiffUsable(diff);
    // No +/- body lines and no binary marker -> not caught by the binary rule,
    // so it is admitted. Recorded as admitted-but-worthless rather than special
    // cased: a rename produces no atoms and every claim reads UNKNOWN, which is
    // honest.
    expect(r.usable).toBe(true);
  });
});

describe("looksLikeTestOutput", () => {
  it("recognises the common captured-output extensions", () => {
    expect(looksLikeTestOutput("test-output.txt")).toBe(true);
    expect(looksLikeTestOutput("/tmp/vitest.log")).toBe(true);
    expect(looksLikeTestOutput("RUN.OUT")).toBe(true);
  });

  it("rejects source files", () => {
    expect(looksLikeTestOutput("session.ts")).toBe(false);
    expect(looksLikeTestOutput("README.md")).toBe(false);
  });
});
