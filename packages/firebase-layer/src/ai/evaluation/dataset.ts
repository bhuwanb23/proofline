import { ClaimTypeSchema, VerdictSchema } from "@proofline/shared-types";
import { z } from "zod";

/**
 * Ground-truth dataset schema for prompt evaluation (Phase 2.3.1).
 *
 * One entry per handoff. The shape is deliberately the SAME shape the pipeline
 * consumes — raw handoff, raw diff, raw test output — rather than a
 * pre-digested summary. A dataset that stores an already-parsed
 * `EvidenceAtom[]` would drift from the parser and silently stop testing it.
 *
 * Annotation happens ONCE per entry against a pinned prompt version. Re-scoring
 * a new version means re-running extraction and classification over the same
 * raw inputs; it never means re-labelling, because re-labelling turns a
 * regression into a "we adjusted the truth" conversation.
 */

export const AnnotationClaimSchema = z.object({
  /** The human's expected claim text, copied from the handoff. */
  text: z.string().min(1),
  claimType: ClaimTypeSchema,
  /** Verdict a careful human reaches from the evidence. */
  expectedVerdict: VerdictSchema,
  /**
   * Free-text note on WHY, required for CONTRADICTED and STALE.
   *
   * Those two assert the handoff is wrong or outdated, which is a strong
   * accusation. An annotation that cannot say which atom refutes the claim is
   * itself an unverified claim, and would poison the metric that matters most.
   */
  rationale: z.string().optional(),
});

export const AnnotationEntrySchema = z.object({
  /** Stable slug, e.g. "oss-01-drizzle-migration". */
  id: z.string().min(1),
  /**
   * Where this handoff came from. Synthetic entries are labelled as such and
   * are capped at a share of the set — see `DATASET_DIVERSITY` below.
   */
  source: z.enum(["own_pr", "oss_pr", "synthetic"]),
  /** Primary language of the diff. */
  language: z.enum(["typescript", "javascript", "python", "go"]),
  /** Length bucket, so the set can be checked for coverage. */
  length: z.enum(["short", "medium", "long"]),
  /** How the author's confidence reads. Used to check the vague-claim coverage. */
  confidence: z.enum(["accurate", "inaccurate", "vague"]),
  /** Team context the handoff was written in. */
  team: z.enum(["solo", "pair", "3-6", "larger"]),
  /** Handoff genre. */
  format: z.enum(["pr_description", "standup", "transition_doc"]),
  rawHandoffText: z.string().min(1),
  rawDiffText: z.string(),
  rawTestOutput: z.string(),
  /** What the owner said about the codebase OUTSIDE the diff, when relevant. */
  teamContext: z.string().optional(),
  expectedClaims: z.array(AnnotationClaimSchema),
  /** True when the entry was written to exercise an edge case, not found. */
  synthetic: z.boolean(),
});

export type AnnotationClaim = z.infer<typeof AnnotationClaimSchema>;
export type AnnotationEntry = z.infer<typeof AnnotationEntrySchema>;

export const AnnotationDatasetSchema = z.object({
  datasetVersion: z.string().min(1),
  /** Prompt version the labels were produced against. */
  labelledAgainstPrompt: z.string().min(1),
  /** ISO date of annotation. */
  annotatedOn: z.string().min(1),
  entries: z.array(AnnotationEntrySchema).min(1),
});

export type AnnotationDataset = z.infer<typeof AnnotationDatasetSchema>;

/* ------------------------------------------------------------------ */
/* Coverage checks                                                    */
/* ------------------------------------------------------------------ */

export interface DiversityReport {
  total: number;
  byLanguage: Record<string, number>;
  byLength: Record<string, number>;
  byTeam: Record<string, number>;
  byFormat: Record<string, number>;
  byConfidence: Record<string, number>;
  /** How many entries carry at least one claim of each verdict. */
  byExpectedVerdict: Record<string, number>;
  /** Handoffs whose expected claims span all five claim types. */
  allFiveClaimTypes: number;
  syntheticShare: number;
  /** Unmet requirements from the spec. Empty means the set qualifies. */
  shortfalls: string[];
}

/**
 * Requirements the spec puts on the set. Kept in code, not in a doc, so the
 * harness can refuse to report accuracy over an unrepresentative sample — a
 * metric computed on 4 handoffs all in TypeScript would pass every gate and
 * mean nothing.
 */
export const DATASET_MINIMUMS = {
  entries: 20,
  languages: 3,
  expectedContradicted: 5,
  expectedUnsupported: 5,
  entriesWithAllFiveClaimTypes: 3,
  perLength: 3,
  perTeamSizeBracket: 2,
  maxSyntheticShare: 0.5,
} as const;

function tally(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

export function reportDiversity(dataset: AnnotationDataset): DiversityReport {
  const entries = dataset.entries;

  const byExpectedVerdict: Record<string, number> = {};
  let allFiveClaimTypes = 0;

  for (const e of entries) {
    const verdicts = new Set(e.expectedClaims.map((c) => c.expectedVerdict));
    for (const v of verdicts) byExpectedVerdict[v] = (byExpectedVerdict[v] ?? 0) + 1;
    if (new Set(e.expectedClaims.map((c) => c.claimType)).size === 5) allFiveClaimTypes += 1;
  }

  const syntheticShare =
    entries.length === 0 ? 0 : entries.filter((e) => e.synthetic).length / entries.length;

  const byLanguage = tally(entries.map((e) => e.language));
  const byLength = tally(entries.map((e) => e.length));
  const byTeam = tally(entries.map((e) => e.team));
  const byFormat = tally(entries.map((e) => e.format));
  const byConfidence = tally(entries.map((e) => e.confidence));

  const shortfalls: string[] = [];
  if (entries.length < DATASET_MINIMUMS.entries) {
    shortfalls.push(`${entries.length}/${DATASET_MINIMUMS.entries} handoffs`);
  }
  if (Object.keys(byLanguage).length < DATASET_MINIMUMS.languages) {
    shortfalls.push(`${Object.keys(byLanguage).length}/${DATASET_MINIMUMS.languages} languages`);
  }
  if ((byExpectedVerdict.CONTRADICTED ?? 0) < DATASET_MINIMUMS.expectedContradicted) {
    shortfalls.push(
      `${byExpectedVerdict.CONTRADICTED ?? 0}/${DATASET_MINIMUMS.expectedContradicted} CONTRADICTED`
    );
  }
  if ((byExpectedVerdict.UNSUPPORTED ?? 0) < DATASET_MINIMUMS.expectedUnsupported) {
    shortfalls.push(
      `${byExpectedVerdict.UNSUPPORTED ?? 0}/${DATASET_MINIMUMS.expectedUnsupported} UNSUPPORTED`
    );
  }
  if (allFiveClaimTypes < DATASET_MINIMUMS.entriesWithAllFiveClaimTypes) {
    shortfalls.push(
      `${allFiveClaimTypes}/${DATASET_MINIMUMS.entriesWithAllFiveClaimTypes} entries covering all 5 claim types`
    );
  }
  for (const bucket of ["short", "medium", "long"] as const) {
    if ((byLength[bucket] ?? 0) < DATASET_MINIMUMS.perLength) {
      shortfalls.push(`${byLength[bucket] ?? 0}/${DATASET_MINIMUMS.perLength} ${bucket} handoffs`);
    }
  }
  for (const bucket of ["solo", "pair", "3-6", "larger"] as const) {
    if ((byTeam[bucket] ?? 0) < DATASET_MINIMUMS.perTeamSizeBracket) {
      shortfalls.push(
        `${byTeam[bucket] ?? 0}/${DATASET_MINIMUMS.perTeamSizeBracket} ${bucket} handoffs`
      );
    }
  }
  if (syntheticShare > DATASET_MINIMUMS.maxSyntheticShare) {
    shortfalls.push(
      `${(syntheticShare * 100).toFixed(0)}% synthetic, max ${DATASET_MINIMUMS.maxSyntheticShare * 100}%`
    );
  }

  return {
    total: entries.length,
    byLanguage,
    byLength,
    byTeam,
    byFormat,
    byConfidence,
    byExpectedVerdict,
    allFiveClaimTypes,
    syntheticShare,
    shortfalls,
  };
}
