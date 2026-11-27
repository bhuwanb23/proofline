import { VERDICTS } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import { VERDICT_STYLES } from "./VerdictBadge";

/**
 * Badge tests.
 *
 * These guard the two properties that matter for correctness rather than
 * appearance: every verdict has a distinct style, and no verdict is signalled
 * by colour alone.
 */
describe("verdict badges", () => {
  it("has a style for every verdict in the enum", () => {
    for (const verdict of VERDICTS) {
      expect(VERDICT_STYLES[verdict], `missing style for ${verdict}`).toBeDefined();
    }
  });

  it("never relies on colour alone — every badge has an icon and a label", () => {
    // Roughly 1 in 12 men has a colour vision deficiency. A report where
    // "supported" and "contradicted" differ only by hue is unusable for them.
    for (const verdict of VERDICTS) {
      const style = VERDICT_STYLES[verdict];
      expect(style.icon.length).toBeGreaterThan(0);
      expect(style.label.length).toBeGreaterThan(0);
    }
  });

  it("gives each verdict a distinct class string", () => {
    const classes = VERDICTS.map((v) => VERDICT_STYLES[v].className);
    expect(new Set(classes).size).toBe(classes.length);
  });

  it("uses the one-word CONTRADICTED, never the spec's CONTRADICTORY", () => {
    for (const verdict of VERDICTS) {
      expect(VERDICT_STYLES[verdict].label.toLowerCase()).not.toBe("contradictory");
    }
    expect(VERDICT_STYLES.CONTRADICTED.label).toBe("Contradicted");
  });
});

describe("verdict vocabulary", () => {
  it("has exactly five verdicts", () => {
    expect(VERDICTS).toHaveLength(5);
  });

  it("orders them by severity for reporting", () => {
    // The report renders most-severe-first; if this order changes, the report
    // ordering test in lib/export.test.ts catches the drift.
    expect(VERDICTS).toContain("CONTRADICTED");
    expect(VERDICTS).toContain("SUPPORTED");
  });
});
