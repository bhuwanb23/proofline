import { z } from "zod";

/**
 * Claim, verdict and tier vocabulary.
 *
 * NOTE ON VERDICT CASING (deviation D-18):
 * Phase 1's spec lists lowercase values ("supported", "contradictory", ...).
 * Phase 0 already shipped UPPERCASE (`SUPPORTED`, `CONTRADICTED`) through
 * shared-types, ui/VerdictBadge and the cloud response schema in
 * docs/03-hybrid-routing.md §3. Casing is arbitrary; consistency is not.
 * Changing it now means a coordinated edit across four surfaces plus every
 * Firestore document written so far, for zero behavioural gain. Keeping
 * UPPERCASE. `CONTRADICTED`, not `CONTRADICTORY`.
 */

export const VERDICTS = ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"] as const;

export const VerdictSchema = z.enum(VERDICTS);
export type Verdict = z.infer<typeof VerdictSchema>;

/**
 * What kind of assertion a claim makes. Drives which evidence can settle it.
 * Adopted from the Phase 1 spec — these five are better suited to handoff
 * prose than Phase 0's draft set (which guessed at "performance"/"security"
 * categories the model cannot reliably distinguish).
 */
export const CLAIM_TYPES = [
  "completion",
  "test_result",
  "review_status",
  "deployment",
  "other",
] as const;

export const ClaimTypeSchema = z.enum(CLAIM_TYPES);
export type ClaimType = z.infer<typeof ClaimTypeSchema>;

/**
 * Where inference actually ran. These string values MUST equal firebase/ai's
 * `InferenceSource` exactly; `tests/inference-source.test.ts` asserts that
 * against the installed SDK so a future SDK bump cannot drift silently.
 */
export const INFERENCE_SOURCES = ["on_device", "in_cloud"] as const;
export const InferenceSourceSchema = z.enum(INFERENCE_SOURCES);
export type InferenceSourceValue = z.infer<typeof InferenceSourceSchema>;

export const VerdictSourceSchema = z.enum(["cloud", "human_override"]);
export type VerdictSource = z.infer<typeof VerdictSourceSchema>;

/**
 * How the run behaved, which is not always what was requested.
 * `PREFER_ON_DEVICE` can fall back to cloud; uploading proprietary source
 * without consent is the exact failure this product exists to prevent, so the
 * four cloud variants are distinguished rather than collapsed.
 */
export const ROUTING_BADGES = [
  "on_device",
  "cloud",
  "cloud_redacted",
  "cloud_unredacted",
  "blocked",
] as const;
export const RoutingBadgeSchema = z.enum(ROUTING_BADGES);
export type RoutingBadge = z.infer<typeof RoutingBadgeSchema>;

/* ------------------------------------------------------------------ */
/* Claim (Firestore document shape)                                   */
/* ------------------------------------------------------------------ */

/**
 * Timestamps are ISO-8601 strings here, not Firestore `Timestamp` objects.
 * shared-types has zero dependencies by rule, so the conversion happens once,
 * in @proofline/firebase-layer, at the Firestore boundary (deviation D-27).
 */
const IsoDate = z.string().datetime();

/**
 * 3.3.1 — the per-verdict 👍/👎.
 *
 * Kept as its own object rather than four loose fields on the claim, because the
 * claim update rule permits exactly one top-level key on the feedback path
 * (`feedbackOnlyChange()`). Splitting them up would make the write two keys and
 * the rule would deny it — the shape is load-bearing, not cosmetic.
 *
 * `reason` is nullable because a 👍 has none. The rules enforce that pairing
 * (a 👍 may not carry a reason, a 👎 must); this schema accepts both and lets
 * the write path be the enforcer, since a document written before a client
 * update should still parse.
 */
export const VerdictFeedbackSchema = z.object({
  sentiment: z.enum(["positive", "negative"]),
  reason: z
    .enum(["verdict_incorrect", "evidence_insufficient", "claim_extraction", "other"])
    .nullable()
    .default(null),
  detail: z.string().max(1_000).nullable().default(null),
  at: IsoDate,
});

export type VerdictFeedbackDoc = z.infer<typeof VerdictFeedbackSchema>;

export const ClaimSchema = z.object({
  id: z.string().min(1),
  handoffId: z.string().min(1),
  text: z.string().min(1),
  claimType: ClaimTypeSchema,
  extractionSource: InferenceSourceSchema,

  evidenceSummary: z.string(),
  /** Atoms the cloud juror is allowed to cite. Never authored by a model. */
  citedAtomIds: z.array(z.string()).default([]),

  verdict: VerdictSchema.nullable(),
  verdictSource: VerdictSourceSchema.nullable(),
  /**
   * The spec says "substitute 'No reasoning provided' on empty". Done here as
   * a transform rather than at each consumer, so the rule cannot be forgotten
   * in one code path and applied in another.
   */
  verdictReasoning: z
    .string()
    .nullish()
    .transform((s) => (s && s.trim().length > 0 ? s.trim() : "No reasoning provided")),

  /** True when a human changed the verdict; the AI's original is preserved. */
  humanCorrected: z.boolean().default(false),
  /** The model's verdict before human correction, if corrected. */
  originalVerdict: VerdictSchema.nullable().default(null),

  /*
   * ── 4.4.1 FEEDBACK LOOP — the fields the override join needs ────────────
   *
   * 4.4.1 assumes the override record already carries the model's reasoning
   * and the human's reason as separate fields. It does not, and the reason is
   * worse than a missing field: the override path wrote the human's free-text
   * reason into `verdictReasoning`, which is where the model's reasoning lived.
   * Every override therefore DESTROYED the explanation of the verdict it was
   * correcting, keeping only the bare `originalVerdict` label.
   *
   * These three fields are the forward fix. All are nullable so that documents
   * written before 4.4 still parse — and so that "we have no original
   * reasoning for this one" is representable rather than invented.
   */
  /** The model's own reasoning, preserved verbatim when a human overrides. */
  originalReasoning: z.string().nullable().default(null),
  /**
   * The human's stated reason, as its own field.
   *
   * Kept separate from `verdictReasoning` so that field can keep meaning what
   * it says ("why this verdict is the verdict") without erasing the model's
   * account of the same question.
   */
  overrideReason: z.string().nullable().default(null),
  /**
   * Structured facts at override time: file counts, test counts, whatever the
   * deterministic layer had established.
   *
   * Free-form rather than a fixed schema, because the shape differs by claim
   * type and pinning it here would freeze the extractor's output format into
   * the storage layer. 4.4.1 names filesChanged / testsPassed / testsFailed as
   * the expected keys.
   */
  deterministicEvidence: z.record(z.string(), z.unknown()).nullable().default(null),

  /**
   * Absent until the user rates the verdict.
   *
   * `.nullish()` rather than `.optional()`: Firestore returns `null` for a
   * missing field on some paths and omits it on others, and a schema that only
   * accepts one of those turns a cosmetic difference into a parse failure that
   * blanks the whole results screen.
   */
  userFeedback: VerdictFeedbackSchema.nullish(),

  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type ClaimDoc = z.infer<typeof ClaimSchema>;
