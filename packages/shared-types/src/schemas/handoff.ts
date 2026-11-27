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
 * What the user pastes. The only shape that carries raw source, and it never
 * leaves the browser.
 */
export const HandoffInputSchema = z.object({
  title: z.string().min(1).max(200),
  rawHandoffText: z.string().min(10, "Handoff text is too short to contain a claim"),
  rawDiffText: z.string().min(1, "Paste a git diff"),
  rawTestOutput: z.string().min(1, "Paste the test output"),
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
