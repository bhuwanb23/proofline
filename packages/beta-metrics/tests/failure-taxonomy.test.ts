import { describe, expect, it } from "vitest";
import {
  FAILURE_MODES,
  FAILURE_MODE_DEFINITIONS,
  MIN_MEANINGFUL_SHARE,
  claimTypeConcentration,
  expectedModeForDirection,
  failureDistribution,
  isFailureMode,
  modesByStage,
  stageForMode,
  validateClassification,
} from "../src/failure-taxonomy.js";

describe("the taxonomy itself", () => {
  it("has exactly the six modes the spec names", () => {
    expect(FAILURE_MODES).toEqual(["F1", "F2", "F3", "F4", "F5", "F6"]);
  });

  it("gives every mode a name, a stage, a signal and a remedy", () => {
    for (const mode of FAILURE_MODES) {
      const d = FAILURE_MODE_DEFINITIONS[mode];
      expect(d.code).toBe(mode);
      expect(d.name.length).toBeGreaterThan(3);
      expect(d.signal.length).toBeGreaterThan(40);
      expect(d.remedy.length).toBeGreaterThan(20);
      expect(["stage1_extraction", "stage2_judgement"]).toContain(d.stage);
    }
  });

  it("assigns F1, F2 and F6 to stage 2 and F3, F4, F5 to stage 1", () => {
    // The split is the whole routing decision in 4.4.3 step 4: which prompt
    // string changes.
    expect(modesByStage("stage2_judgement")).toEqual(["F1", "F2", "F6"]);
    expect(modesByStage("stage1_extraction")).toEqual(["F3", "F4", "F5"]);
  });

  it("gives every mode a DIFFERENT name", () => {
    // A duplicate name makes the distribution ambiguous to read.
    const names = FAILURE_MODES.map((m) => FAILURE_MODE_DEFINITIONS[m].name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("recognises its own codes and nothing else", () => {
    for (const mode of FAILURE_MODES) expect(isFailureMode(mode)).toBe(true);
    for (const bad of ["F0", "F7", "f1", "", null, 1, undefined, {}]) {
      expect(isFailureMode(bad)).toBe(false);
    }
  });

  it("returns the stage for a mode", () => {
    expect(stageForMode("F6")).toBe("stage2_judgement");
    expect(stageForMode("F5")).toBe("stage1_extraction");
  });
});

describe("expectedModeForDirection", () => {
  /*
   * F1 and F2 are mirror images. A classifier that gets the direction wrong
   * sends the fix to the wrong stage, which is worse than no classification:
   * it looks like it worked.
   */
  it("maps CONTRADICTORY -> SUPPORTED to F1", () => {
    expect(expectedModeForDirection("CONTRADICTORY", "SUPPORTED")).toBe("F1");
  });

  it("maps SUPPORTED -> CONTRADICTORY to F2", () => {
    expect(expectedModeForDirection("SUPPORTED", "CONTRADICTORY")).toBe("F2");
  });

  it("maps UNSUPPORTED -> a definite verdict to F6", () => {
    // 4.4.2's F6: structured evidence answered the claim and Stage 2 still
    // reported nothing found.
    expect(expectedModeForDirection("UNSUPPORTED", "SUPPORTED")).toBe("F6");
    expect(expectedModeForDirection("UNSUPPORTED", "CONTRADICTORY")).toBe("F6");
  });

  it("is case-insensitive", () => {
    expect(expectedModeForDirection("supported", "contradicted")).toBe("F2");
  });

  it("accepts BOTH spellings the spec and the codebase use", () => {
    /*
     * 4.4.2 is written against "CONTRADICTORY"; `VERDICTS` in shared-types is
     * `CONTRADICTED`. Matching only one would silently return null for every
     * F1 and F2, producing an empty distribution that looks like good news.
     */
    expect(expectedModeForDirection("CONTRADICTED", "SUPPORTED")).toBe("F1");
    expect(expectedModeForDirection("CONTRADICTORY", "SUPPORTED")).toBe("F1");
    expect(expectedModeForDirection("SUPPORTED", "CONTRADICTED")).toBe("F2");
    expect(expectedModeForDirection("SUPPORTED", "CONTRADICTORY")).toBe("F2");
    expect(expectedModeForDirection("UNSUPPORTED", "CONTRADICTED")).toBe("F6");
  });

  it("returns null when the verdict did not change", () => {
    // No override, no failure mode.
    expect(expectedModeForDirection("SUPPORTED", "SUPPORTED")).toBeNull();
    expect(expectedModeForDirection("UNSUPPORTED", "UNSUPPORTED")).toBeNull();
  });

  it("returns null for a direction that is not one of the six", () => {
    // STALE -> SUPPORTED and similar are real overrides but 4.4.2 assigns no
    // code, so forcing one would corrupt the distribution. These need a human.
    expect(expectedModeForDirection("STALE", "SUPPORTED")).toBeNull();
    expect(expectedModeForDirection("SUPPORTED", "UNSUPPORTED")).toBeNull();
  });
});

describe("validateClassification", () => {
  it("accepts a mode without a note", () => {
    const r = validateClassification({ mode: "F2", humanValidated: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.note).toBeUndefined();
  });

  it("rejects an LLM label that no human has confirmed", () => {
    /*
     * 4.4.3 step 2 allows LLM-assisted classification but requires human
     * validation. Without it the prompt fix chases the classifier's bias
     * rather than the product's failure.
     */
    const r = validateClassification({ mode: "F1", humanValidated: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/humanValidated/);
  });

  it("rejects a missing humanValidated flag rather than defaulting to true", () => {
    // Defaulting to "validated" would make the requirement decorative.
    const r = validateClassification({ mode: "F1" });
    expect(r.ok).toBe(false);
  });

  it("rejects an unknown mode and lists the valid ones", () => {
    const r = validateClassification({ mode: "F9", humanValidated: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("F1");
  });

  it("rejects a non-string note", () => {
    const r = validateClassification({ mode: "F3", humanValidated: true, note: 42 });
    expect(r.ok).toBe(false);
  });
});

describe("failureDistribution", () => {
  it("counts and shares each mode", () => {
    const d = failureDistribution(["F2", "F2", "F1", "F3"]);
    expect(d.total).toBe(4);
    const byMode = Object.fromEntries(d.counts.map((r) => [r.mode, r]));
    expect(byMode.F2?.count).toBe(2);
    expect(byMode.F2?.share).toBe(0.5);
    expect(byMode.F1?.count).toBe(1);
    expect(byMode.F4?.count).toBe(0);
  });

  it("names the top mode when it clearly leads", () => {
    const d = failureDistribution(["F2", "F2", "F2", "F1"]);
    expect(d.topMode).toBe("F2");
    expect(d.flat).toBe(false);
  });

  it("refuses to name a top mode when two modes tie", () => {
    /*
     * Breaking a tie by code order would send a prompt change to F1 simply
     * because "F1" sorts first. That is a coin flip presented as a decision.
     */
    const d = failureDistribution(["F1", "F2"]);
    expect(d.topMode).toBeNull();
    expect(d.flat).toBe(true);
    expect(d.tiedForTop).toEqual(["F1", "F2"]);
  });

  it("refuses to name a top mode when the distribution is flat", () => {
    // Six modes, one each: no mode is the theme.
    const d = failureDistribution([...FAILURE_MODES]);
    expect(d.flat).toBe(true);
    expect(d.topMode).toBeNull();
    expect(d.total).toBe(6);
  });

  it("uses MIN_MEANINGFUL_SHARE as the bar", () => {
    // 2 of 10 = 20%, under the 35% bar, so even a unique top is too small a
    // share to justify a targeted prompt revision.
    const d = failureDistribution(["F1", "F1", "F2", "F3", "F4", "F5", "F6", "F1", "F2", "F3"]);
    expect(MIN_MEANINGFUL_SHARE).toBe(0.35);
    expect(d.counts[0]?.mode).toBe("F1");
    expect(d.counts[0]?.share).toBe(0.3);
    expect(d.flat).toBe(true);
    expect(d.topMode).toBeNull();
  });

  it("is deterministic across runs — same input, same order", () => {
    // A report that reorders itself makes month-over-month comparison lie.
    const a = failureDistribution(["F3", "F1", "F2", "F1"]);
    const b = failureDistribution(["F2", "F1", "F3", "F1"]);
    expect(a.counts).toEqual(b.counts);
  });

  it("includes zero-count modes, so the report has a stable shape", () => {
    const d = failureDistribution(["F1"]);
    expect(d.counts).toHaveLength(6);
    expect(d.counts.filter((r) => r.count === 0)).toHaveLength(5);
  });

  it("handles an empty dataset without dividing by zero", () => {
    const d = failureDistribution([]);
    expect(d.total).toBe(0);
    expect(d.topMode).toBeNull();
    expect(d.flat).toBe(false);
    for (const row of d.counts) expect(row.share).toBe(0);
  });
});

describe("claimTypeConcentration", () => {
  it("shows which claim type a failure mode clusters in", () => {
    const rows = claimTypeConcentration(
      [
        { mode: "F2", claimType: "test_result" },
        { mode: "F2", claimType: "test_result" },
        { mode: "F2", claimType: "completion" },
        { mode: "F1", claimType: "completion" },
      ],
      "F2"
    );
    expect(rows[0]).toEqual({ claimType: "test_result", count: 2, share: 0.6666666666666666 });
    expect(rows[1]?.claimType).toBe("completion");
  });

  it("only counts the requested mode", () => {
    const rows = claimTypeConcentration(
      [
        { mode: "F1", claimType: "deployment" },
        { mode: "F2", claimType: "completion" },
      ],
      "F2"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.claimType).toBe("completion");
  });

  it("returns an empty list for an absent mode", () => {
    expect(claimTypeConcentration([{ mode: "F1", claimType: "other" }], "F6")).toEqual([]);
  });
});
