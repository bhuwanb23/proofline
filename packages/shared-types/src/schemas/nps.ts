import { z } from "zod";

/**
 * 3.3.5 — the NPS response document.
 *
 * Stored at `users/{uid}/nps/{surveyId}` exactly as the spec asks. The scoring
 * itself already exists in `@proofline/beta-metrics` (`computeNps`) and is not
 * duplicated here; this schema is the CAPTURE side, which is what was missing:
 * without it there is no document shape for the rules to validate and no type
 * for the client to write.
 *
 * ── WHY THE FOLLOW-UP TEXT IS MODELLED AS TWO FIELDS ───────────────────────
 *
 * The spec asks a different question of detractors and promoters:
 *
 *   detractor (0–6): "What's the main thing that would need to change for you
 *                     to recommend Proofline?"
 *   promoter  (9–10): "What's the specific thing Proofline does that you'd tell
 *                     another team about?"
 *
 * These are not two phrasings of one question and they must not share a
 * timestamped column, because they are read by different people for different
 * reasons: the detractor answers become the roadmap, the promoter answers become
 * the marketing copy. Merging them into `followUpText` alone (as the spec's
 * field list implies) means every future reader has to re-derive which question
 * a sentence was answering, from a score that may not appear in the same view.
 *
 * So the text is still a single `followUpText` for the spec's compatibility, and
 * `followUpKind` records which question produced it. Passives (7–8) are asked
 * neither, which is why `followUpKind` is nullable.
 */

export const NPS_ROUNDS = ["mid", "final"] as const;
export type NpsRound = (typeof NPS_ROUNDS)[number];

export const NPS_FOLLOW_UP_KINDS = ["detractor", "promoter"] as const;
export type NpsFollowUpKind = (typeof NPS_FOLLOW_UP_KINDS)[number];

/** Max length of the follow-up sentence. One sentence, and long enough to be one. */
export const NPS_FOLLOW_UP_MAX = 1_000;

/**
 * A 0–10 integer.
 *
 * `z.number().int().min(0).max(10)` rather than a union of eleven literals: the
 * error message should say "outside 0–10", and the bound is what the rules also
 * enforce — this is the one field where a wrong value genuinely poisons the
 * metric, because NPS treats 6 and 7 as opposite sides of a boundary.
 */
export const NpsScoreSchema = z.number().int().min(0).max(10);

/**
 * The standard NPS banding, restated here so the client can choose the follow-up
 * question without importing the whole metrics package.
 *
 * 9–10 promoter, 7–8 passive, 0–6 detractor. The boundaries are load-bearing:
 * `computeNps` uses `>= 9` and `<= 6` and a drift test asserts these agree.
 */
export function npsBand(score: number): "promoter" | "passive" | "detractor" {
  if (score >= 9) return "promoter";
  if (score <= 6) return "detractor";
  return "passive";
}

export const NpsResponseSchema = z.object({
  /** 0–10. */
  score: NpsScoreSchema,
  /** Which round this answers. */
  surveyRound: z.enum(NPS_ROUNDS),
  /** The optional sentence. Null when the user skipped it or is a passive. */
  followUpText: z.string().max(NPS_FOLLOW_UP_MAX).nullable().default(null),
  /**
   * Which follow-up question the text answers. Null when there is no text.
   *
   * Kept separate from `score` so that a text can be read without re-deriving
   * its question, and validated for consistency in the rules: a promoter text
   * with a detractor score is a client bug, not a data point.
   */
  followUpKind: z.enum(NPS_FOLLOW_UP_KINDS).nullable().default(null),
  /**
   * Server timestamp, not client.
   *
   * Same reason as `feedback.createdAt`: this document feeds a weekly metric and
   * a client clock can be wrong by enough to move a response between rounds.
   */
  createdAt: z.string().datetime(),
});

export type NpsResponseDoc = z.infer<typeof NpsResponseSchema>;

/**
 * Whether a follow-up is expected for this score.
 *
 * Extracted as a function because the rule needs the same logic as the UI, and
 * two copies of "which band asks a question" is exactly how a survey ends up
 * asking passives a question nobody reads the answers to.
 */
export function expectsFollowUp(score: number): boolean {
  return npsBand(score) !== "passive";
}
