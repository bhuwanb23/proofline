import { z } from "zod";
import { EscalationReasonSchema } from "./ai";

/**
 * On-device context budgeting.
 *
 * Budgeted in CHARACTERS, never tokens. `countTokens` is explicitly unusable in
 * hybrid mode — the docs state the count differs between the on-device and
 * cloud models, so there is no intuitive fallback and the number you compute
 * would be wrong for whichever tier actually ran. Characters are the only
 * honest unit available.
 *
 * Truncation happens in TypeScript, not Rust: it depends on Remote Config
 * values and product policy (what may be dropped, and what the user must be
 * told), neither of which a deterministic parser should know about.
 */

export const TRUNCATION_MARKER = "[DIFF TRUNCATED — {n} lines omitted]";

export const TruncationResultSchema = z.object({
  /** Text actually sent to the on-device model. */
  handoffText: z.string(),
  diffText: z.string(),
  testOutputText: z.string(),
  truncated: z.boolean(),
  /** How the budget was resolved, for the routing ledger. */
  strategy: z.enum([
    "none",
    "truncated_at_file_boundary",
    "truncated_test_output",
    "escalate_to_cloud",
  ]),
  /** Set when the whole extraction must run in the cloud instead. */
  escalationReason: EscalationReasonSchema.nullable(),
  /** Filled when strategy is escalate_to_cloud so the UI can explain itself. */
  message: z.string().nullable(),
  budgetChars: z.number().int().positive(),
  usedChars: z.number().int().nonnegative(),
  omittedLines: z.number().int().nonnegative(),
});

export type TruncationResult = z.infer<typeof TruncationResultSchema>;
