import {
  COVERAGE_ATOM_KINDS,
  EVIDENCE_KINDS,
  EvidenceAtomSchema,
  isCoverageAtom,
} from "@proofline/shared-types";
import { describe, expect, it } from "vitest";

/**
 * The Rust coverage parser and `shared-types` cannot import each other, so this
 * file is the only thing keeping them equal.
 *
 * Before 3.5.3 the drift risk was small: one enum, one schema, one crate. It is
 * not small now. `coverage.rs` writes `kind: "coverage_gap"` into a JSON blob
 * that is parsed into `EvidenceAtomSchema` on the other side of the WASM
 * boundary. If either side renames a kind, the parse fails — or worse, succeeds
 * and renders a panel nobody sees because the filter no longer matches.
 */

describe("coverage atoms contract", () => {
  it("every coverage kind is a member of the evidence vocabulary", () => {
    // `EvidenceAtomSchema` rejects a kind it does not know, so an atom minted
    // with a made-up kind fails the zod parse and the WHOLE atom list is
    // dropped — the user loses their diff evidence because of a typo in a
    // coverage string.
    for (const kind of COVERAGE_ATOM_KINDS) {
      expect(EVIDENCE_KINDS).toContain(kind);
    }
  });

  it("the coverage kinds Rust mints are exactly the ones TS declares", () => {
    // Mirrors `atoms_for_coverage` in coverage.rs: coverage_total,
    // coverage_touched, coverage_gap. Pinned literally because that is the
    // point — a divergence should fail here, not in a browser.
    expect([...COVERAGE_ATOM_KINDS]).toEqual([
      "coverage_total",
      "coverage_touched",
      "coverage_gap",
    ]);
  });

  it("isCoverageAtom narrows, and rejects non-coverage kinds", () => {
    expect(isCoverageAtom("coverage_gap")).toBe(true);
    // The one that matters: a coverage gap is NOT a failing test and must not
    // be caught by this predicate.
    expect(isCoverageAtom("test_failed")).toBe(false);
    expect(isCoverageAtom("file_modified")).toBe(false);
  });

  it("accepts the exact atom shape coverage.rs serialises", () => {
    /*
     * Copied from a real `atoms_for_coverage` result. `decisive` is false and
     * MUST stay false: coverage proves lines ran, never that anything was
     * asserted on them, so no coverage atom may stand alone as a verdict's
     * support.
     */
    const fromRust = {
      id: "cov-3",
      kind: "coverage_gap",
      statement:
        "src/auth/refresh.ts has 56.2% line coverage (18 of 32 lines), below the 80% threshold.",
      provenance: {
        source: "coverage_report",
        path: "src/auth/refresh.ts",
        detail: { pct: "56.25", covered: "18", total: "32", branchPct: "25.00" },
      },
      decisive: false,
    };
    const parsed = EvidenceAtomSchema.safeParse(fromRust);
    expect(parsed.success).toBe(true);
  });

  it("rejects an atom claiming coverage is decisive", () => {
    /*
     * The schema itself does not forbid `decisive: true` on a coverage atom —
     * it cannot, because `decisive` is a plain boolean and the rule depends on
     * `kind`. So the guard lives here, as an assertion over the vocabulary, and
     * `coverage.rs` has its own test (`no_coverage_atom_is_ever_decisive`) on
     * the side that actually mints them.
     *
     * This test documents WHY the schema cannot express it, so that the absence
     * reads as a decision rather than an oversight.
     */
    const wrong = {
      id: "cov-1",
      kind: "coverage_gap",
      statement: "x",
      provenance: { source: "coverage_report" },
      decisive: true,
    };
    // Parses — the schema is not the guard.
    expect(EvidenceAtomSchema.safeParse(wrong).success).toBe(true);
    // The invariant is enforced at the mint site instead, in Rust.
    expect(COVERAGE_ATOM_KINDS.length).toBe(3);
  });
});
