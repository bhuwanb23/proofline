import {
  CLAIM_TYPES as METRICS_CLAIM_TYPES,
  NEGATIVE_REASONS,
  computeVerdictFeedback,
} from "@proofline/beta-metrics";
import { CLAIM_TYPES as SHIPPED_CLAIM_TYPES, VERDICTS } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";

/**
 * The vocabulary bridge.
 *
 * `@proofline/beta-metrics` has no dependencies — every metric is a pure
 * function of plain arrays so the decision record in `beta/` can be recomputed
 * from JSON by anything with no build step. The price of that property is two
 * redeclared string unions.
 *
 * A redeclared union is only safe if something fails when the two copies drift.
 * That something is this file, and it lives here rather than in beta-metrics
 * because beta-metrics cannot import shared-types without giving up the property
 * it is testing.
 *
 * The failure mode being prevented is quiet: if the app adds a sixth verdict and
 * this package does not, the feedback breakdown would have no cell for it and
 * every 👎 on that verdict would vanish from the per-verdict table while still
 * counting in the overall rate. The two numbers would then disagree with no
 * error anywhere.
 */
describe("feedback vocabulary matches the shipped product", () => {
  it("claim types are identical", () => {
    expect([...METRICS_CLAIM_TYPES]).toEqual([...SHIPPED_CLAIM_TYPES]);
  });

  it("every shipped verdict has a breakdown cell", () => {
    const breakdown = computeVerdictFeedback([]);
    for (const verdict of VERDICTS) {
      expect(breakdown.byVerdict).toHaveProperty(verdict);
    }
    expect(Object.keys(breakdown.byVerdict).sort()).toEqual([...VERDICTS].sort());
  });

  it("the four negative reasons are exactly the UI's four options", () => {
    // Pinned as a literal so a rename in the metrics package cannot silently
    // orphan historical Firestore documents written under the old string.
    expect([...NEGATIVE_REASONS]).toEqual([
      "verdict_incorrect",
      "evidence_insufficient",
      "claim_extraction",
      "other",
    ]);
  });
});
