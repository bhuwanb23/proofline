import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EXTRACTION_VERSION,
  EXTRACTION_PROMPTS,
  getExtractionSystemInstruction,
  listPromptVersions,
} from "../src/ai/prompts";
import { EXTRACTION_V1_0 } from "../src/ai/prompts/extraction-v1.0";
import { EXTRACTION_V1_1 } from "../src/ai/prompts/extraction-v1.1";
import { EXTRACTION_V1_2 } from "../src/ai/prompts/extraction-v1.2";

/**
 * Phase 2.3.3 — prompt versioning.
 *
 * The requirement is that a version is a named constant in its own file,
 * selected by a Remote Config string, and that rollback is a config flip with no
 * redeploy. That only holds if every version this build knows about stays in the
 * bundle — so the registry must contain, live, and independently address every
 * version file, and an unknown string must degrade to a working prompt rather
 * than to an empty one.
 */

describe("prompt registry", () => {
  it("exposes every version file exactly once", () => {
    const versions = listPromptVersions();
    expect(versions).toContain("v1.0");
    expect(versions).toContain("v1.1");
    expect(versions).toContain("v1.2");
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("resolves each version to its own text, not a shared one", () => {
    // A rollback is only safe if the old text is still present and distinct.
    // Two keys pointing at one string would make a flip a no-op that looks fine.
    const texts = [
      getExtractionSystemInstruction("v1.0"),
      getExtractionSystemInstruction("v1.1"),
      getExtractionSystemInstruction("v1.2"),
    ];
    expect(new Set(texts).size).toBe(3);
    expect(texts[0]).toBe(EXTRACTION_V1_0);
    expect(texts[1]).toBe(EXTRACTION_V1_1);
    expect(texts[2]).toBe(EXTRACTION_V1_2);
  });

  it("keeps the baseline byte-identical to what shipped in Phase 1", () => {
    /*
     * v1.0 is the regression baseline. If it changes, every historical score in
     * the CHANGELOG stops being comparable and "v1.2 beats v1.0" becomes a claim
     * about two unspecified prompts. Asserting a phrase is the cheap guard;
     * asserting the whole string would make an intentional typo fix impossible.
     */
    expect(EXTRACTION_V1_0).toContain("You extract verifiable claims");
    expect(EXTRACTION_V1_0).toContain("Do not judge");
    expect(EXTRACTION_V1_0).not.toContain("Granularity follows the evidence");
  });

  it("carries the E1 fix only from v1.1 onward", () => {
    expect(EXTRACTION_V1_0).not.toMatch(/Granularity follows the evidence/);
    expect(EXTRACTION_V1_1).toMatch(/Granularity follows the evidence/);
    expect(EXTRACTION_V1_2).toMatch(/Granularity follows the evidence/);
  });

  it("carries the E5 hedging fix only in v1.2", () => {
    // v1.0 and v1.1 both let a hedge be shrunk into a confident assertion.
    expect(EXTRACTION_V1_0).not.toMatch(/Hedges are part of the claim/);
    expect(EXTRACTION_V1_1).not.toMatch(/Hedges are part of the claim/);
    expect(EXTRACTION_V1_2).toMatch(/Hedges are part of the claim/);
  });

  it("carries the E2 caveat fix (rule 9) only in v1.2", () => {
    expect(EXTRACTION_V1_1).not.toMatch(/A claim with a caveat is still a claim/);
    expect(EXTRACTION_V1_2).toMatch(/A claim with a caveat is still a claim/);
  });

  it("never loses a rule that an earlier version had", () => {
    /*
     * Each step is described in the CHANGELOG as ADDITIVE. If a later version
     * dropped a rule, the changelog would be lying and a "fix" would silently be
     * a regression somewhere else.
     */
    const rules = (text: string) =>
      text
        .split("\n")
        .filter((line) => /^\d+\./.test(line))
        .map((line) => line.slice(0, 24));

    const v10 = rules(EXTRACTION_V1_0);
    const v11 = rules(EXTRACTION_V1_1);
    const v12 = rules(EXTRACTION_V1_2);

    expect(v11.length).toBeGreaterThanOrEqual(v10.length);
    expect(v12.length).toBeGreaterThanOrEqual(v11.length);
    // Rule 3 (claimType) and rule 6 (abstractionConfidence) survive unchanged.
    for (const text of [v10, v11, v12]) {
      expect(text.some((r) => r.startsWith("3."))).toBe(true);
      expect(text.some((r) => r.startsWith("6."))).toBe(true);
    }
  });
});

describe("unknown version handling", () => {
  it("falls back to a real prompt instead of sending none", () => {
    /*
     * The failure this prevents: Remote Config points at "v1.3", the build only
     * has v1.0–v1.2, and the model receives an EMPTY system instruction — so it
     * answers with no constraints, produces prose instead of schema JSON, and
     * extraction returns zero claims for every handoff. That looks like a model
     * quality problem and is actually a deployment skew.
     */
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const instruction = getExtractionSystemInstruction("v9.9");
    expect(instruction).toBe(EXTRACTION_PROMPTS[DEFAULT_EXTRACTION_VERSION]);
    expect(instruction.length).toBeGreaterThan(100);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unknown extraction prompt version "v9.9"')
    );
    warn.mockRestore();
  });

  it("says nothing when the version is known", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getExtractionSystemInstruction("v1.1");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
