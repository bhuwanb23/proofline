import type { ParsedEvidence } from "@proofline/evidence-parser";
import type { EvidenceAtom } from "@proofline/shared-types";

/**
 * Turns parser output into citable evidence atoms.
 *
 * Every atom is minted here, from parser output. The model may cite these ids
 * but never creates one — which is what lets the UI say "evidence is never
 * invented" and mean it literally.
 *
 * Extracted from `useHandoffVerification` in Phase 3 so the live evaluation
 * script can mint atoms without importing a React hook (and with it, Firebase).
 * Pure function: two types in, atoms out.
 */

export function buildAtomsFromEvidence(
  evidence: ParsedEvidence,
  truncated: boolean,
  /**
   * 3.5.3 — coverage atoms, minted by the Rust coverage parser.
   *
   * Passed in rather than computed here because coverage parsing needs the
   * report AND the diff's file list, and because this function stays a pure
   * two-types-in-atoms-out mapping. The atoms arrive already shaped; they are
   * appended, never rebuilt, so their `decisive: false` cannot be lost in
   * translation.
   */
  coverageAtoms: EvidenceAtom[] = []
): EvidenceAtom[] {
  const atoms: EvidenceAtom[] = [];
  const { diffStats, testStats } = evidence;

  atoms.push({
    id: "diff_files",
    kind: "file_modified",
    statement: `${diffStats.filesChanged} file(s) changed, +${diffStats.insertions} / −${diffStats.deletions} lines`,
    provenance: { source: "diff-parser" },
    decisive: false,
  });

  if (diffStats.modulesTouched.length > 0) {
    atoms.push({
      id: "diff_modules",
      kind: "file_modified",
      statement: `Modules touched: ${diffStats.modulesTouched.join(", ")}`,
      provenance: {
        source: "diff-parser",
        detail: { modules: diffStats.modulesTouched.join(",") },
      },
      decisive: false,
    });
  }

  if (testStats.total !== null) {
    atoms.push({
      id: "test_total",
      kind: "test_total",
      statement: `${testStats.total} test(s) reported by the ${testStats.format} parser`,
      provenance: { source: "test-parser", detail: { format: testStats.format } },
      decisive: false,
    });
  }

  if (testStats.passed !== null) {
    atoms.push({
      id: "test_passed",
      kind: "test_passed",
      statement: `${testStats.passed} test(s) passed`,
      provenance: { source: "test-parser" },
      decisive: testStats.passed > 0,
    });
  }

  if (testStats.failed !== null && testStats.failed > 0) {
    const names =
      testStats.failedTestNames.length > 0 ? ` (${testStats.failedTestNames.join(", ")})` : "";
    atoms.push({
      id: "test_failed",
      kind: "test_failed",
      statement: `${testStats.failed} of ${testStats.total ?? "?"} test(s) failing${names}`,
      provenance: { source: "test-parser" },
      decisive: true,
    });
  }

  if (truncated) {
    atoms.push({
      id: "diff_truncated",
      kind: "diff_truncated",
      statement: "The diff was truncated before on-device processing — absence cannot be proven.",
      provenance: { source: "budget" },
      decisive: false,
    });
  }

  if (diffStats.filesChanged === 0) {
    atoms.push({
      id: "diff_empty",
      kind: "diff_empty",
      statement: "No parseable diff was provided.",
      provenance: { source: "diff-parser" },
      decisive: false,
    });
  }

  for (const parseError of evidence.parseErrors) {
    atoms.push({
      id: `parse_${parseError}`,
      kind: "diff_empty",
      statement: `Parser note: ${parseError.replace(/_/g, " ")}`,
      provenance: { source: "parser", detail: { code: parseError } },
      decisive: false,
    });
  }

  /*
   * Coverage atoms go last, after the diff and test evidence they are about.
   * They are always `decisive: false` (see coverage.rs) — including the gap
   * atoms, which refute a coverage claim but cannot settle a behaviour one.
   */
  atoms.push(...coverageAtoms);

  return atoms;
}
