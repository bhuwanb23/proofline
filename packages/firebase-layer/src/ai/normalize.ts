import type { Verdict } from "@proofline/shared-types";

/**
 * Response normalisation (Phase 2.1.4).
 *
 * The spec lists six ways a model response can be *structurally valid and
 * semantically wrong*. Phase 1 handled exactly one of them (invalid JSON →
 * throw). This module handles all six, and the guiding rule is:
 *
 *   **Recover what can be recovered, and record that a recovery happened.**
 *
 * A recovered value is not the same fact as a clean value, and the drawer must
 * be able to say so. Every function here returns an `adjusted` flag for that
 * reason — silently repairing a hallucinated verdict would make the system look
 * more reliable than it is, which is the one thing this product cannot afford.
 *
 * No Firebase imports: these are pure transforms over parsed JSON.
 */

/* ------------------------------------------------------------------ */
/* Failure 1/2 — JSON and schema recovery                             */
/* ------------------------------------------------------------------ */

/**
 * Attempts to find the claims array in a response that used a different key.
 *
 * Failure 2 in the spec. The model returns `{"claimsFound": [...]}` instead of
 * `{"claims": [...]}`. Throwing away a perfectly good extraction over a key name
 * is a waste; the data is there and its shape is checkable.
 *
 * Only the first array of objects that each look like a claim is accepted — a
 * broad "any array" heuristic would happily adopt a `warnings` array.
 */
export function recoverClaimsArray(parsed: unknown): {
  claims: unknown[] | null;
  recoveredFrom: string | null;
} {
  if (typeof parsed !== "object" || parsed === null) {
    return { claims: null, recoveredFrom: null };
  }

  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.claims)) return { claims: record.claims, recoveredFrom: null };

  // Preferred aliases first, then any key that happens to hold claim-shaped data.
  const preferred = ["claimsFound", "extracted", "results", "items", "data", "claimList"];
  for (const key of preferred) {
    const value = record[key];
    if (Array.isArray(value) && value.some(looksLikeClaim)) {
      return { claims: value, recoveredFrom: key };
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    if (value.every(looksLikeClaim) || value.some(looksLikeClaim)) {
      return { claims: value, recoveredFrom: key };
    }
  }

  return { claims: null, recoveredFrom: null };
}

function looksLikeClaim(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const hasText = typeof candidate.text === "string" || typeof candidate.claim === "string";
  return hasText;
}

/**
 * Normalises the claim objects themselves.
 *
 * Three repairs, each of which appeared in the spec or in a real failure:
 *   - `text` under the wrong key (`claim`, `statement`, `description`)
 *   - a missing `index` — assigned positionally, because probes reference index
 *     and an undefined index silently breaks claim↔probe linkage
 *   - an unknown `claimType` — defaulted to `other` rather than failing, since
 *     the type only selects which evidence matters
 */
export function normalizeClaims(raw: unknown[]): {
  claims: { index: number; text: string; claimType: string }[];
  repairs: string[];
} {
  const repairs: string[] = [];
  const out: { index: number; text: string; claimType: string }[] = [];

  for (const [position, value] of raw.entries()) {
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      const textCandidate =
        pickString(record, ["text", "claim", "statement", "description", "assertion"]) ?? "";

      if (!textCandidate) {
        repairs.push(`claim_${position}_dropped_no_text`);
        continue;
      }
      if (typeof record.text !== "string") repairs.push(`claim_${position}_text_key_recovered`);

      const rawType = typeof record.claimType === "string" ? record.claimType : null;
      const claimType = normalizeClaimType(rawType);
      if (rawType && claimType !== rawType) repairs.push(`claim_${position}_type_normalized`);

      const index =
        typeof record.index === "number" && Number.isInteger(record.index) && record.index >= 0
          ? record.index
          : out.length;
      if (typeof record.index !== "number") repairs.push(`claim_${position}_index_assigned`);

      out.push({ index, text: textCandidate.trim(), claimType });
    } else if (typeof value === "string" && value.trim().length > 0) {
      // A bare array of strings is a legitimate model output shape.
      repairs.push(`claim_${position}_was_bare_string`);
      out.push({ index: out.length, text: value.trim(), claimType: "other" });
    }
  }

  return { claims: out, repairs };
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function normalizeClaimType(raw: string | null): string {
  const valid = new Set(["completion", "test_result", "review_status", "deployment", "other"]);
  if (!raw) return "other";
  if (valid.has(raw)) return raw;

  const lower = raw.toLowerCase();
  if (lower.includes("test")) return "test_result";
  if (lower.includes("deploy") || lower.includes("release") || lower.includes("ship"))
    return "deployment";
  if (lower.includes("review") || lower.includes("approv")) return "review_status";
  if (lower.includes("complet") || lower.includes("done") || lower.includes("finish"))
    return "completion";
  return "other";
}

/* ------------------------------------------------------------------ */
/* Failure 5 — invalid verdict enumeration                            */
/* ------------------------------------------------------------------ */

/**
 * Maps a hallucinated verdict onto a real one.
 *
 * The mapping direction is not arbitrary. Every unknown value resolves to the
 * *least* confirming verdict available, never the most:
 *
 *   PARTIALLY_SUPPORTED → UNSUPPORTED   (we could not establish support)
 *   LIKELY_SUPPORTED    → UNSUPPORTED   (a likelihood is not support)
 *   probably_true       → UNKNOWN       (no evidence claim either way)
 *   UNCLEAR             → UNKNOWN
 *   CONFLICTING         → CONTRADICTED  (the model saw a conflict; that IS one)
 *
 * Choosing `SUPPORTED` for anything ambiguous would be the single most damaging
 * possible default — it manufactures the confirmations this tool exists to
 * catch.
 */
const VERDICT_ALIASES: Record<string, Verdict> = {
  // direct case variants
  supported: "SUPPORTED",
  support: "SUPPORTED",
  true: "SUPPORTED",
  verified: "SUPPORTED",
  confirmed: "SUPPORTED",

  contradicted: "CONTRADICTED",
  contradictory: "CONTRADICTED",
  contradiction: "CONTRADICTED",
  conflict: "CONTRADICTED",
  conflicting: "CONTRADICTED",
  false: "CONTRADICTED",
  refuted: "CONTRADICTED",
  incorrect: "CONTRADICTED",

  stale: "STALE",
  outdated: "STALE",
  expired: "STALE",

  unsupported: "UNSUPPORTED",
  partially_supported: "UNSUPPORTED",
  partiallysupported: "UNSUPPORTED",
  "partially-supported": "UNSUPPORTED",
  partially: "UNSUPPORTED",
  likely_supported: "UNSUPPORTED",
  probably_supported: "UNSUPPORTED",
  weak: "UNSUPPORTED",
  insufficient: "UNSUPPORTED",
  insufficient_evidence: "UNSUPPORTED",

  unknown: "UNKNOWN",
  unclear: "UNKNOWN",
  uncertain: "UNKNOWN",
  indeterminate: "UNKNOWN",
  "n/a": "UNKNOWN",
  na: "UNKNOWN",
  none: "UNKNOWN",
};

export function normalizeVerdict(raw: unknown): {
  verdict: Verdict;
  adjusted: boolean;
  original: string | null;
} {
  if (typeof raw !== "string") {
    return { verdict: "UNKNOWN", adjusted: true, original: raw == null ? null : String(raw) };
  }

  const direct = raw.toUpperCase().trim();
  if (direct === "SUPPORTED" || direct === "CONTRADICTED" || direct === "STALE") {
    return { verdict: direct, adjusted: false, original: null };
  }
  if (direct === "UNSUPPORTED" || direct === "UNKNOWN") {
    return { verdict: direct, adjusted: false, original: null };
  }

  const key = raw.toLowerCase().trim().replace(/\s+/g, "_");
  const mapped = VERDICT_ALIASES[key];
  if (mapped) return { verdict: mapped, adjusted: true, original: raw };

  // Unknown word entirely. UNKNOWN is the only defensible answer: we have no
  // idea what the model meant, and guessing SUPPORTED is how a verifier becomes
  // a rubber stamp.
  return { verdict: "UNKNOWN", adjusted: true, original: raw };
}

/* ------------------------------------------------------------------ */
/* Failure 6 — empty reasoning                                        */
/* ------------------------------------------------------------------ */

export const EMPTY_REASONING_FALLBACK = "The model gave a verdict without explaining it.";

export function normalizeReasoning(raw: unknown): { reasoning: string; wasEmpty: boolean } {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length > 0) return { reasoning: trimmed, wasEmpty: false };
  }
  return { reasoning: EMPTY_REASONING_FALLBACK, wasEmpty: true };
}

/* ------------------------------------------------------------------ */
/* Failure 4 — zero abstraction confidence                            */
/* ------------------------------------------------------------------ */

/**
 * A confidence of exactly 0 is not a low score, it is a *failure to produce an
 * abstraction*. The distinction matters because the remedy differs: low
 * confidence means "the extraction was weak but present", zero means "the model
 * could not read the input at all", and the latter must escalate with the raw
 * inputs attached rather than proceed on nothing.
 */
export function isZeroConfidence(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value <= 0;
}

/**
 * Clamps a confidence into [0,1] and treats non-finite values as 0.
 *
 * Models occasionally emit `confidence: 85` on a 0–100 scale despite a 0–1
 * schema. Mapping 85 → 0.85 is a better inference than rejecting the response,
 * and a value above 100 is treated as unparseable rather than as 1.0 — 100 is
 * not a confidence, it is a mistake.
 */
export function normalizeConfidence(value: unknown): { confidence: number; adjusted: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { confidence: 0, adjusted: true };
  }
  if (value >= 0 && value <= 1) return { confidence: value, adjusted: false };
  if (value > 1 && value <= 100) return { confidence: value / 100, adjusted: true };
  return { confidence: 0, adjusted: true };
}
