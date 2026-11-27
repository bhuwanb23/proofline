import type { EvidenceAtom, Verdict, VerdictResponse } from "@proofline/shared-types";

/**
 * Post-generation guards.
 *
 * The `responseSchema` is a request to the model, not a contract it honours.
 * Models cite atom IDs that do not exist, promote UNSUPPORTED to SUPPORTED
 * when the prose reads confidently, and prove absence from a truncated diff.
 * These functions are where the product's claims become true rather than
 * intended.
 */

export interface GuardedVerdict extends VerdictResponse {
  /** Citations that named an atom the parser never minted. Never shown as evidence. */
  rejectedCitations: string[];
  /** True when a guard changed the verdict or dropped a citation. */
  adjusted: boolean;
  /** Human-readable note explaining any adjustment, for the evidence drawer. */
  adjustmentReason: string | null;
}

/**
 * Strips invented citations and enforces the truncation rule.
 *
 * The truncation rule is the important one: a truncated diff can prove
 * presence, never absence. A juror reading a partial diff cannot distinguish
 * "this function is not there" from "this function is in the part I was not
 * shown", so UNSUPPORTED and CONTRADICTED must soften to UNKNOWN. This is not
 * a nicety — it is the difference between a tool that says "I don't know" and
 * one that confidently accuses someone of lying.
 */
export function guardVerdict(
  raw: VerdictResponse,
  atoms: EvidenceAtom[],
  opts: { truncated: boolean; testCountsKnown: boolean }
): GuardedVerdict {
  const allowed = new Set(atoms.map((atom) => atom.id));

  const kept = raw.citedAtomIds.filter((id) => allowed.has(id));
  const rejected = raw.citedAtomIds.filter((id) => !allowed.has(id));

  let verdict = raw.verdict;
  let adjustmentReason: string | null = null;

  /*
   * STALE is deliberately NOT softened by truncation.
   *
   * The softening rule exists because absence cannot be proven from a partial
   * diff. Staleness is not an absence claim — it says "this evidence is real but
   * old", and truncation cannot make evidence younger or older. Softening a STALE
   * verdict to UNKNOWN here would throw away the one signal staleness detection
   * exists to deliver.
   */

  /* --- absence cannot be proven from a partial diff --- */
  if (
    opts.truncated &&
    verdict !== "STALE" &&
    (verdict === "UNSUPPORTED" || verdict === "CONTRADICTED")
  ) {
    const decisive = kept
      .map((id) => atoms.find((atom) => atom.id === id))
      .filter((atom): atom is EvidenceAtom => atom !== undefined)
      .some((atom) => atom.decisive);

    // A decisive atom is one the parser minted from complete evidence — e.g.
    // a parsed failing test count — so it can still settle the claim even when
    // the diff was cut.
    if (!decisive) {
      adjustmentReason = `Verdict softened from ${verdict} to UNKNOWN: the diff was truncated, so absence cannot be proven.`;
      verdict = "UNKNOWN";
    }
  }

  /* --- unparseable tests cannot confirm or refute test claims --- */
  if (!opts.testCountsKnown && isTestClaim(raw, atoms, kept)) {
    if (verdict === "SUPPORTED" || verdict === "CONTRADICTED") {
      // A test claim resolved against unparseable output is a guess dressed as
      // a finding. This is the false-confirmation failure the nullable test
      // counts exist to prevent.
      const hasNonTestEvidence = kept.some(
        (id) => !atoms.find((atom) => atom.id === id)?.kind.startsWith("test")
      );
      if (!hasNonTestEvidence) {
        adjustmentReason =
          "Verdict softened to UNKNOWN: the test output could not be parsed, so pass/fail is unknown.";
        verdict = "UNKNOWN";
      }
    }
  }

  const adjusted = rejected.length > 0 || verdict !== raw.verdict;

  return {
    verdict,
    reasoning: raw.reasoning,
    citedAtomIds: kept,
    confidence: adjusted ? Math.min(raw.confidence, 0.5) : raw.confidence,
    rejectedCitations: rejected,
    adjusted,
    adjustmentReason,
  };
}

function isTestClaim(raw: VerdictResponse, atoms: EvidenceAtom[], kept: string[]): boolean {
  if (kept.some((id) => atoms.find((atom) => atom.id === id)?.kind.startsWith("test"))) {
    return true;
  }
  return /test|spec|suite|passing|failing/i.test(raw.reasoning);
}

/**
 * Deterministic fallback when a classification call fails outright.
 *
 * Never returns SUPPORTED. A failure to classify is not evidence of anything,
 * and defaulting to the optimistic verdict is how a flaky network turns into a
 * fabricated confirmation.
 */
export function fallbackVerdict(reason: string, repairs: string[] = []): GuardedVerdict {
  return {
    verdict: "UNKNOWN" as Verdict,
    reasoning:
      repairs.includes("empty_reasoning") || repairs.length > 0
        ? "Classification failed — marked Unknown rather than guessed."
        : "Classification failed — please try again.",
    citedAtomIds: [],
    confidence: 0,
    rejectedCitations: [],
    adjusted: true,
    adjustmentReason: reason,
  };
}

/** Rejects atom IDs the model invented, without discarding the whole verdict. */
export function validateCitations(
  cited: string[],
  allowedAtomIds: string[]
): {
  valid: string[];
  invalid: string[];
} {
  const allowed = new Set(allowedAtomIds);
  return {
    valid: cited.filter((id) => allowed.has(id)),
    invalid: cited.filter((id) => !allowed.has(id)),
  };
}
