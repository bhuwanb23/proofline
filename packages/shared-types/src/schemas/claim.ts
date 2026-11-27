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

  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type ClaimDoc = z.infer<typeof ClaimSchema>;
