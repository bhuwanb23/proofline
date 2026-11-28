import { z } from "zod";
import { EvidenceAtomSchema } from "./evidence";

const IsoDate = z.string().datetime();

/**
 * Handoff lifecycle.
 *
 * Deviation D-25: the spec's enum includes transient states ("extracting",
 * "classifying") as *persisted* document status. Persisting a transient state
 * creates a second source of truth that goes stale whenever the tab closes
 * mid-run — the document then sits in "classifying" forever and the UI cannot
 * tell that from a live pipeline.
 *
 * Persisted status here is a pure function of the data: draft → classified →
 * reviewed → exported, or error. In-flight progress is ephemeral and belongs in
 * Zustand, never in Firestore.
 */
export const HANDOFF_STATUSES = ["draft", "classified", "reviewed", "exported", "error"] as const;

export const HandoffStatusSchema = z.enum(HANDOFF_STATUSES);
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;

/**
 * Input caps (Phase 2.5.4).
 *
 * The spec puts these in "the TypeScript form layer, not in Rust or Firebase
 * rules", and this schema IS that layer: `HandoffInputSchema.safeParse` is the
 * single gate every submission passes through, so a cap here cannot be bypassed
 * by a caller that skips the form. Putting them in a React handler instead would
 * leave the hook that actually does the work unguarded — and the hook is public.
 *
 * WHY THE NUMBERS, and what they do:
 *
 *   handoff 10,000 — a handoff is prose a human wrote. Ten thousand characters
 *     is about 1,500 words, several times the longest realistic handoff. Above
 *     this it is not a handoff, it is a document, and the extraction model reads
 *     it as context to be summarised rather than claims to be checked.
 *
 *   diff 500,000 — past this the payload is bigger than the model's context
 *     window and truncation is doing the real work anyway. The cap exists so the
 *     REFUSAL is explicit rather than a silent truncation the user cannot see;
 *     `previewBudget` truncates well below this, and a diff that reaches the cap
 *     has already been reported as truncated.
 *
 *   test output 50,000 — test logs are the one input that grows without bound
 *     (a CI log with retries is megabytes). The parser only needs the summary
 *     block and the failing cases, which are a few hundred lines.
 *
 * These are REFUSALS, not truncations. Truncating a diff inside a schema would
 * hide from the user that we only saw part of it; the budget layer truncates
 * explicitly and records `diffTruncated` so the guard can soften absence
 * verdicts. A cap that silently truncated here would produce a handoff whose
 * `diffTruncated` flag was false while half the diff was gone.
 */
export const MAX_HANDOFF_CHARS = 10_000;
export const MAX_DIFF_CHARS = 500_000;
export const MAX_TEST_OUTPUT_CHARS = 50_000;

/**
 * What the user pastes. The only shape that carries raw source, and it never
 * leaves the browser.
 */
export const HandoffInputSchema = z.object({
  title: z.string().min(1).max(200),
  rawHandoffText: z
    .string()
    .min(10, "Handoff text is too short to contain a claim")
    .max(
      MAX_HANDOFF_CHARS,
      `Handoff text exceeds ${MAX_HANDOFF_CHARS.toLocaleString()} characters`
    ),
  rawDiffText: z
    .string()
    .min(1, "Paste a git diff")
    .max(MAX_DIFF_CHARS, `Diff exceeds ${MAX_DIFF_CHARS.toLocaleString()} characters`),
  rawTestOutput: z
    .string()
    .min(1, "Paste the test output")
    .max(
      MAX_TEST_OUTPUT_CHARS,
      `Test output exceeds ${MAX_TEST_OUTPUT_CHARS.toLocaleString()} characters`
    ),
});

export type HandoffInput = z.infer<typeof HandoffInputSchema>;

/**
 * Deviation D-24: the spec's HandoffSchema persists `rawHandoffText`,
 * `rawDiffText` and `rawTestOutput` in Firestore.
 *
 * That contradicts the product. The entire premise is that proprietary source
 * never leaves the device — and then it gets written to a Google-operated
 * database, which is a far weaker privacy statement than "it stays in the
 * browser." Storing the diff server-side to make a history feature work would
 * invalidate the pitch the submission is built on.
 *
 * So the document stores *lengths and outcomes*, not source. If a "handoff
 * history" view is wanted later, it can store the corrected Markdown export,
 * which the user has already chosen to produce.
 */
export const HandoffSchema = z.object({
  id: z.string().min(1),
  ownerUid: z.string().min(1),
  title: z.string().min(1).max(200),

  /** Metadata only — never the raw text. */
  inputMeta: z.object({
    handoffChars: z.number().int().nonnegative(),
    diffChars: z.number().int().nonnegative(),
    testOutputChars: z.number().int().nonnegative(),
    diffTruncated: z.boolean(),
  }),

  status: HandoffStatusSchema,
  errorMessage: z.string().nullable().default(null),

  /**
   * Evidence atoms minted by the deterministic parser.
   *
   * Stored because they are NOT source: they are counts, module names, and
   * fixed statement templates. Persisting them lets the evidence drawer work
   * after a reload, when the raw diff is long gone — and the raw diff being
   * gone is the point of the product, not an accident of it.
   */
  evidenceAtoms: z.array(EvidenceAtomSchema).default([]),

  /**
   * Stage 1's abstraction — what the ON-DEVICE model concluded before anything
   * reached the cloud.
   *
   * Safe to persist because it is already the redacted form: these are the
   * conclusions, never the input. Storing them is what lets the evidence
   * drawer show "this is everything the cloud tier received", which is the
   * privacy boundary made inspectable rather than asserted.
   */
  abstractionNotes: z
    .array(
      z.object({
        claimIndexes: z.array(z.number().int().nonnegative()),
        kind: z.string(),
        statement: z.string(),
      })
    )
    .default([]),
  abstractionSummary: z.string().default(""),
  abstractionConfidence: z.number().min(0).max(1).default(0),

  claimCount: z.number().int().nonnegative().default(0),
  classifiedCount: z.number().int().nonnegative().default(0),

  routing: z.object({
    extraction: z.enum(["on_device", "in_cloud"]),
    judgement: z.enum(["on_device", "in_cloud"]),
    escalated: z.number().int().nonnegative().default(0),
  }),

  createdAt: IsoDate,
  updatedAt: IsoDate,
});

export type HandoffDoc = z.infer<typeof HandoffSchema>;

/** The classify-a-handoff job as one object, passed through the pipeline. */
export const PipelineInputSchema = z.object({
  handoff: HandoffInputSchema,
  /** Character budget for the on-device tier; measured in chars, not tokens. */
  maxDiffChars: z.number().int().positive(),
  /** Below this confidence, a claim is escalated to the cloud juror. */
  escalationMinConfidence: z.number().min(0).max(1),
  /** Refuse to run rather than send source to the cloud. */
  strictLocalOnly: z.boolean().default(false),
});

export type PipelineInput = z.infer<typeof PipelineInputSchema>;
