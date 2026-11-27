import { z } from "zod";
import { ClaimTypeSchema, InferenceSourceSchema, VerdictSchema } from "./claim";

/**
 * AI request/response contracts for both tiers.
 *
 * The privacy boundary lives here, in types: `VerdictRequestSchema` contains
 * no field capable of carrying source code. There is no `diffText`, no
 * `rawTestOutput`, no `sourceExcerpt`. That is deliberate — the cloud tier
 * physically cannot receive proprietary code through this interface, so the
 * privacy claim is enforced by the type system rather than by discipline.
 */

/* ------------------------------------------------------------------ */
/* Stage 1 — on-device extraction                                     */
/* ------------------------------------------------------------------ */

/**
 * Why a run was handed from the on-device tier to the cloud tier.
 *
 * `zero_confidence` is distinct from `low_confidence` and it matters that they
 * are separate values: the model returning confidence EXACTLY 0 is a
 * well-formed response that says "I could not do this at all", whereas
 * `low_confidence` says "I did it and I am unsure". Collapsing them would make
 * the diagnostics log unable to distinguish a broken extraction prompt from a
 * genuinely hard handoff — the two failures that need different fixes.
 */
export const ESCALATION_REASONS = [
  "diff_too_large",
  "nano_unavailable",
  "low_confidence",
  "zero_confidence",
] as const;

export const EscalationReasonSchema = z.enum(ESCALATION_REASONS);
export type EscalationReason = z.infer<typeof EscalationReasonSchema>;

/**
 * What the on-device model receives.
 *
 * `rawDiffText` and `rawTestOutput` are present here and ONLY here. This
 * object must never be handed to a cloud model, logged, or persisted.
 */
export const ExtractionInputSchema = z.object({
  rawHandoffText: z.string().min(10),
  rawDiffText: z.string().min(1),
  rawTestOutput: z.string().min(1),
  truncated: z.boolean(),
  escalationReason: EscalationReasonSchema.nullable().default(null),
});

export type ExtractionInput = z.infer<typeof ExtractionInputSchema>;

export const ExtractedClaimSchema = z.object({
  /** Index into the returned claims array; probes reference this. */
  index: z.number().int().nonnegative(),
  text: z.string().min(1),
  claimType: ClaimTypeSchema,
  /**
   * Relative-time language detected in the claim (Phase 2.2.5, signal 2).
   *
   * Derived DETERMINISTICALLY in TypeScript from the claim text, not asked of
   * the model. The extraction prompt is instructed to never infer or add, and
   * asking it to also classify temporal language would be one more thing for it
   * to get wrong — this is a regex over text the model already returned, so it
   * cannot be hallucinated.
   */
  temporalMarker: z
    .object({
      present: z.boolean(),
      marker: z.string().nullable(),
    })
    .default({ present: false, marker: null }),
});

export type ExtractedClaim = z.infer<typeof ExtractedClaimSchema>;

export const ProposedProbeSchema = z.object({
  claimIndex: z.number().int().nonnegative(),
  terms: z.array(z.string().min(1)).min(1).max(8),
  rationale: z.string(),
});

export type ProposedProbe = z.infer<typeof ProposedProbeSchema>;

/**
 * What the on-device model returns.
 *
 * Deviation D-23: the spec's `EvidenceResultSchema` names `evidenceSummary`
 * (a prose abstraction). Prose is exactly the artifact a judge cannot verify
 * and a juror can be talked into believing. Phase 0's design replaced it with
 * `probes[]` — literal search terms the deterministic layer executes — plus
 * optional qualitative `notes` for things a regex cannot see. `evidenceSummary`
 * is retained as an optional, non-authoritative field so the spec's UI text
 * still has something to render, but the juror's prompt is told to ignore it.
 */
export const ExtractionResponseSchema = z.object({
  claims: z.array(ExtractedClaimSchema).min(1, "Model extracted no claims"),
  probes: z.array(ProposedProbeSchema).default([]),
  notes: z
    .array(
      z.object({
        claimIndexes: z.array(z.number().int().nonnegative()),
        kind: z.enum(["presence", "absence", "scope", "quality"]),
        statement: z.string().min(1),
      })
    )
    .default([]),
  /** Retained for display only; never a basis for a verdict. */
  evidenceSummary: z.string().default(""),
  abstractionConfidence: z.number().min(0).max(1),
  inferenceSource: InferenceSourceSchema,
});

export type ExtractionResponse = z.infer<typeof ExtractionResponseSchema>;

/* ------------------------------------------------------------------ */
/* Stage 2 — cloud judgement                                          */
/* ------------------------------------------------------------------ */

/**
 * What the cloud model receives. Counts come from the deterministic parser,
 * not from the model. `testCounts` being nullable is load-bearing — see
 * ExhibitStats note in evidence.ts.
 */
export const VerdictRequestSchema = z.object({
  claimText: z.string().min(1),
  claimType: ClaimTypeSchema,
  /** Deterministic atoms, pre-formatted for the prompt. */
  evidenceStatements: z.array(z.string()).min(1),
  /** Ids the juror may cite. Anything outside this set is rejected. */
  allowedAtomIds: z.array(z.string()).min(1),
  testCounts: z.object({
    passed: z.number().int().nonnegative().nullable(),
    failed: z.number().int().nonnegative().nullable(),
    total: z.number().int().nonnegative().nullable(),
  }),
  filesChanged: z.number().int().nonnegative(),
  /** True when the diff was truncated: absence claims must soften to UNKNOWN. */
  truncated: z.boolean(),
  /**
   * When set, test names have been generalised before crossing into the cloud.
   *
   * Test names are the single strongest piece of evidence available — "refresh
   * token rotation › should rotate token on each request" settles a claim that
   * no count can. They are also the one place a source identifier can reach the
   * cloud, because a describe string like "should expire after
   * SESSION_DURATION" names a real constant.
   *
   * Default is to send them: they describe *behaviour*, which is what the juror
   * reasons about, and they carry far less implementation detail than the diff
   * they came from. Organisations that treat any identifier as sensitive can
   * turn on strict redaction, and the juror is told the names were generalised
   * so it does not read a redacted name as a literal one.
   */
  testNamesRedacted: z.boolean().default(false),
  /*
   * Staleness (Phase 2.2.5).
   *
   * Computed in TypeScript from timestamps the Rust parser produced. Sent to the
   * juror as an additional input because "this evidence is three weeks old" is a
   * fact the model cannot derive from the evidence statements — they carry no
   * dates.
   *
   * `deltaHours` is nullable and that null is load-bearing: it distinguishes
   * "measured N hours ago" (a number the juror can reason about) from "the
   * author said 'last week'" (a hint with no measurement behind it). Collapsing
   * them into `stale: boolean` would let the model report a specific age it was
   * never given.
   */
  staleness: z
    .object({
      detected: z.boolean(),
      reason: z.string().nullable(),
      deltaHours: z.number().nullable(),
      strong: z.boolean().default(false),
    })
    .default({ detected: false, reason: null, deltaHours: null, strong: false }),
});

export type VerdictRequest = z.infer<typeof VerdictRequestSchema>;

export const VerdictResponseSchema = z.object({
  verdict: VerdictSchema,
  /** One sentence. Schema-constrained; the prompt also caps it. */
  reasoning: z.string().min(1),
  citedAtomIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});

export type VerdictResponse = z.infer<typeof VerdictResponseSchema>;
