/**
 * @proofline/firebase-layer
 *
 * The ONLY package permitted to import from `firebase/*`.
 *
 * Phase 1 scope: app config, App Check, Authentication, Remote Config,
 * Firestore, and both AI Logic stages.
 *
 * The AI exports are organised so that the privacy boundary is visible in the
 * import graph:
 *   - `ai/extraction`  — reads raw source. On-device preferred. Never imported
 *                        by anything that talks to Firestore or the juror.
 *   - `ai/classification` — receives atoms only. Cloud only.
 *   - `ai/guard`       — the post-processing that makes "AI cannot invent
 *                        evidence" true rather than intended.
 */

export * from "./env";
export * from "./appcheck-routing";
export * from "./config";
export * from "./app-check";
export * from "./appcheck-recovery";
export * from "./connectivity";
export * from "./auth";
export * from "./remote-config";
export * from "./firestore";
export * from "./pmf";

/* --- AI: Stage 1 (on-device) --- */
export {
  extractClaims,
  getExtractionModel,
  initializeExtractionDevice,
  ExtractionError,
  stripCodeFence,
  __resetExtractionModelForTests,
} from "./ai/extraction";
export type {
  ExtractionDeps,
  ExtractionResult,
  ExtractionNote,
  ModelInitPhase,
  ModelInitProgress,
} from "./ai/extraction";

/* --- AI: Stage 2 (cloud) --- */
export {
  classifyClaim,
  classifyAllClaims,
  buildVerdictRequests,
  getJurorModel,
  __resetJurorModelForTests,
} from "./ai/classification";
export type {
  ClassificationDeps,
  ClassificationOutcome,
  BuildVerdictRequestsInput,
} from "./ai/classification";

/* --- Performance instrumentation (Phase 2.4) --- */
export {
  PERFORMANCE_BUDGET_MS,
  TIMING_INTERVALS,
  TIMING_MARKS,
  TimingRecorder,
  emitTiming,
  logTimingReport,
  timingEventParams,
  timingSummary,
  timingTable,
} from "./timing";
export type {
  NowFn,
  RecorderOptions,
  TimingCondition,
  TimingInterval,
  TimingMark,
  TimingReport,
  TimingRun,
  TimingSink,
} from "./timing";

export { createAnalyticsTimingSink } from "./timing-sink";

/* --- AI: guards + prompts + schemas --- */
export { guardVerdict, fallbackVerdict, validateCitations } from "./ai/guard";
export type { GuardedVerdict } from "./ai/guard";
export {
  DEFAULT_EXTRACTION_VERSION,
  EXTRACTION_PROMPTS,
  JUDGEMENT_SYSTEM_INSTRUCTION,
  JUDGEMENT_VERSION,
  buildExtractionPrompt,
  buildExtractionPromptFromInput,
  buildVerdictPrompt,
  getExtractionSystemInstruction,
  listPromptVersions,
  MAX_VERDICT_PROMPT_CHARS,
} from "./ai/prompts/index";
export type { ExtractionPromptParts } from "./ai/prompts/index";
export {
  EXTRACTION_RESPONSE_JSON_SCHEMA,
  VERDICT_RESPONSE_JSON_SCHEMA,
  extractionResponseSchema,
  verdictResponseSchema,
  NOTE_KINDS,
} from "./ai/schemas";
export type { NoteKind } from "./ai/schemas";

export const FIREBASE_LAYER_BOUNDARY = "Only this package may import firebase/*" as const;
export * from "./analytics.js";
export * from "./import-sources.js";
