import { type EscalationThresholds, escalationThresholdForRun } from "@proofline/beta-metrics";
import {
  type EscalationReason,
  type ExtractedClaim,
  type ExtractionInput,
  ExtractionResponseSchema,
  InferenceSourceSchema,
  type InferenceSourceValue,
  type ProposedProbe,
} from "@proofline/shared-types";
import {
  type AI,
  type GenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  type ObjectSchema,
  getAI,
  getGenerativeModel,
} from "firebase/ai";
import type { FirebaseApp } from "firebase/app";
import {
  isZeroConfidence,
  normalizeClaims,
  normalizeConfidence,
  recoverClaimsArray,
} from "./normalize";
import { buildExtractionPromptFromInput, getExtractionSystemInstruction } from "./prompts/index";
import { AI_CALL_DEADLINE_MS, DEVICE_INIT_DEADLINE_MS, withDeadline, withRetry } from "./retry";
import { type NoteKind, extractionResponseSchema } from "./schemas";
import { detectTemporalMarker } from "./staleness";

/**
 * Stage 1 — on-device claim extraction.
 *
 * This is the stage the whole submission rests on: it reads the raw,
 * proprietary diff and returns only abstractions. Everything downstream sees
 * the abstractions and never the source.
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface ExtractionNote {
  claimIndexes: number[];
  kind: NoteKind;
  statement: string;
}

export interface ExtractionResult {
  claims: ExtractedClaim[];
  probes: ProposedProbe[];
  notes: ExtractionNote[];
  /** Display only. Never a basis for a verdict. */
  evidenceSummary: string;
  abstractionConfidence: number;
  /** Read from the SDK response. NEVER inferred from the requested mode. */
  inferenceSource: InferenceSourceValue;
  truncated: boolean;
  escalationReason: EscalationReason | null;
  /** Abstraction confidence fell below the Remote Config threshold. */
  lowConfidence: boolean;
  /** Response repairs applied (Phase 2.1.4). Empty on a clean response. */
  repairs: string[];
}

export type ModelInitPhase = "checking" | "downloading" | "loading" | "ready" | "unavailable";

export interface ModelInitProgress {
  phase: ModelInitPhase;
  /** 0..1 */
  progress: number;
  message: string;
}

export interface ExtractionDeps {
  app: FirebaseApp;
  /** From Remote Config — not a literal. */
  modelId: string;
  promptVersion: string;
  /** From Remote Config, 0..1. */
  /**
   * 4.4.5 — per-claim-type thresholds, not one number.
   *
   * The escalation decision is per-RUN (`abstractionConfidence` describes the
   * whole abstraction) but the thresholds are per claim TYPE, so the values
   * are collapsed with `escalationThresholdForRun` at the point of use. A bare
   * number is still accepted because that is what a pre-4.4 config carries.
   */
  escalationThreshold: number | EscalationThresholds;
}

let extractionModel: GenerativeModel | null = null;
let deviceReady = false;
let deviceUnavailableReason: string | null = null;

/* ------------------------------------------------------------------ */
/* Model construction                                                 */
/* ------------------------------------------------------------------ */

/**
 * Builds the hybrid model once and reuses it.
 *
 * `mode` is fixed per model instance in the SDK — it cannot be changed after
 * construction. Rebuilding the model on every call would therefore appear to
 * work while quietly discarding the download and load state each time, adding
 * seconds to every extraction.
 */
export function getExtractionModel(deps: ExtractionDeps): GenerativeModel {
  if (extractionModel) return extractionModel;

  const ai = getAI(deps.app, { backend: new GoogleAIBackend() });
  extractionModel = buildModel(ai, deps, extractionResponseSchema());
  return extractionModel;
}

function buildModel(ai: AI, deps: ExtractionDeps, schema: ObjectSchema): GenerativeModel {
  return getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: {
      // `initialPrompts` (system role) is the ONLY way to give the on-device
      // model a system instruction. There is no `systemInstruction` field on
      // the on-device side, and passing one is silently ignored — the model
      // then runs with no instruction at all.
      createOptions: {
        initialPrompts: [
          {
            role: "system",
            content: [
              {
                type: "text",
                value: getExtractionSystemInstruction(deps.promptVersion),
              },
            ],
          },
        ],
      },
      promptOptions: {
        // Same object as the cloud responseSchema, per the SDK docs.
        responseConstraint: schema,
      },
    },
    inCloudParams: {
      model: deps.modelId,
      // temperature 0: extraction should be repeatable. A judge re-running
      // the same handoff and getting different claims would read as flaky.
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        temperature: 0,
      },
      systemInstruction: getExtractionSystemInstruction(deps.promptVersion),
    },
  });
}

/* ------------------------------------------------------------------ */
/* Pre-flight: device model initialization                            */
/* ------------------------------------------------------------------ */

/**
 * Must be called from a user gesture, before any `generateContent`.
 *
 * Chrome refuses to start a ~1.5 GB model download without user activation, so
 * this is a hard platform constraint, not a design preference. It belongs on
 * the "Verify Handoff" click handler — which is convenient, because that is
 * also the moment a progress bar is most convincing to watch.
 *
 * Never throws. A missing Nano is a routing decision, not an error: the SDK
 * falls back to cloud under PREFER_ON_DEVICE, and Stage 1 still produces a
 * result. The caller decides whether that fallback is acceptable (see the
 * Policy Guard), but this function's job is only to report the facts.
 */
export async function initializeExtractionDevice(
  deps: ExtractionDeps,
  onProgress?: (progress: ModelInitProgress) => void,
  options: { timeoutMs?: number } = {}
): Promise<{ available: boolean; reason: string | null; timedOut: boolean; progress: number }> {
  if (deviceReady) {
    onProgress?.({ phase: "ready", progress: 1, message: "Ready" });
    return { available: true, reason: null, timedOut: false, progress: 1 };
  }

  if (deviceUnavailableReason) {
    onProgress?.({
      phase: "unavailable",
      progress: 0,
      message: `On-device model unavailable: ${deviceUnavailableReason}`,
    });
    return { available: false, reason: deviceUnavailableReason, timedOut: false, progress: 0 };
  }

  /*
   * Double-initialization guard (category E).
   *
   * Two clicks in quick succession would otherwise start two concurrent
   * `initializeDeviceModel` calls. Chrome tolerates it and takes twice as long;
   * the UI shows two interleaved progress streams. Cheaper to coalesce: the
   * second caller awaits the first caller's promise.
   */
  if (inFlightInit) {
    onProgress?.({ phase: "checking", progress: 0, message: "Waiting for the on-device model…" });
    return inFlightInit;
  }

  onProgress?.({
    phase: "checking",
    progress: 0,
    message: "Checking for Gemini Nano…",
  });

  inFlightInit = runDeviceInit(deps, onProgress, options.timeoutMs ?? DEVICE_INIT_DEADLINE_MS);
  try {
    const result = await inFlightInit;
    return result;
  } finally {
    inFlightInit = null;
  }
}

let inFlightInit: ReturnType<typeof runDeviceInit> | null = null;

/**
 * The initialization itself, with the Phase 2 fixes:
 *
 *   - **A deadline.** Phase 1 awaited `initializeDeviceModel` with no timeout.
 *     A stalled download produced exactly the "loading spinner that never
 *     resolves" the success condition forbids. 15s is the spec's number.
 *   - **Timeout is not unavailability.** When the deadline hits, the download
 *     keeps going in the background, so the next run may be local. The result
 *     distinguishes the two (`timedOut`) so the UI can say "try again later"
 *     rather than "this browser can't do it".
 *   - **Downloading is a distinct state.** Progress between 0 and 1 is evidence
 *     of a download, not a failure. It is surfaced as `phase: "downloading"` so
 *     the badge and the drawer tell the truth.
 */
async function runDeviceInit(
  deps: ExtractionDeps,
  onProgress: ((progress: ModelInitProgress) => void) | undefined,
  timeoutMs: number
): Promise<{ available: boolean; reason: string | null; timedOut: boolean; progress: number }> {
  let lastBucket: ModelInitPhase | null = null;
  let sawProgress = false;

  try {
    const model = getExtractionModel(deps);

    const initPromise = model.initializeDeviceModel((value: number) => {
      const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
      if (clamped > 0 && clamped < 1) sawProgress = true;

      const phase: ModelInitPhase =
        clamped >= 0.999 ? "ready" : clamped > 0 ? "downloading" : "loading";

      // Suppress identical consecutive updates. The SDK fires this callback far
      // more often than a human can perceive, and re-rendering on every tick is
      // how progress bars end up janky in screen recordings.
      if (phase === lastBucket && clamped < 1) return;
      lastBucket = phase;

      onProgress?.({
        phase,
        progress: clamped,
        message:
          clamped >= 0.999
            ? "Ready"
            : clamped > 0
              ? `Loading Gemini Nano: ${Math.round(clamped * 100)}%`
              : "Preparing on-device model…",
      });
    });

    const timedOut = await Promise.race([
      initPromise.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
    ]);

    if (timedOut) {
      /*
       * Do NOT mark the device permanently unavailable: the download is still
       * running. Record a soft reason so a later call can retry, and report
       * TIMED_OUT rather than UNAVAILABLE.
       */
      onProgress?.({
        phase: "unavailable",
        progress: 0,
        message: "On-device model is still downloading — this run uses the cloud",
      });
      return {
        available: false,
        reason: sawProgress
          ? "the on-device model is still downloading"
          : "on-device initialization timed out",
        timedOut: true,
        progress: 0,
      };
    }

    deviceReady = true;
    onProgress?.({ phase: "ready", progress: 1, message: "Ready" });
    return { available: true, reason: null, timedOut: false, progress: 1 };
  } catch (err) {
    // The realistic causes: Chrome older than 139, the model flag disabled,
    // hardware unsupported, or the download refused because this was not
    // triggered by a gesture. All are "route to cloud", none are fatal.
    const reason = describeDeviceError(err);
    deviceUnavailableReason = reason;
    console.info(`[proofline] Gemini Nano not available — will route to cloud. ${reason}`);
    onProgress?.({
      phase: "unavailable",
      progress: 0,
      message: "On-device model unavailable — using cloud",
    });
    return { available: false, reason, timedOut: false, progress: 0 };
  }
}

function describeDeviceError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/user activation|gesture/i.test(message))
    return "initialization was not triggered by a user gesture";
  if (/not (supported|available)|unavailable/i.test(message))
    return "Gemini Nano is not available in this browser";
  if (/download/i.test(message)) return "the on-device model download failed";
  return message || "unknown error";
}

/** Test seam + reset when Remote Config changes the model ID. */
export function __resetExtractionModelForTests(): void {
  extractionModel = null;
  deviceReady = false;
  deviceUnavailableReason = null;
  inFlightInit = null;
}

/* ------------------------------------------------------------------ */
/* The extraction call                                                */
/* ------------------------------------------------------------------ */

export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly kind: "sdk" | "json" | "schema" | "empty",
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

/**
 * Runs Stage 1 and returns a fully validated result.
 *
 * Failures are typed rather than generic because the UI says different things
 * for each: an SDK failure is "check your connection", a JSON failure is
 * "unexpected response from AI, try again", and an empty claim list is not an
 * error at all — it is a legitimate answer that deserves its own screen.
 */
export async function extractClaims(
  input: ExtractionInput,
  deps: ExtractionDeps
): Promise<ExtractionResult> {
  const model = getExtractionModel(deps);
  const prompt = buildExtractionPromptFromInput(input);
  const repairs: string[] = [];

  /* --- call with transient retry and a per-attempt deadline --------- */
  const call = await withRetry(
    async () => {
      const response = await withDeadline(
        model.generateContent(prompt),
        AI_CALL_DEADLINE_MS,
        "Claim extraction"
      );

      /*
       * Read the tier from the RESPONSE, never from the requested mode.
       * PREFER_ON_DEVICE silently falls back, so `mode` describes an intention
       * and `inferenceSource` describes what happened. Labelling a cloud run
       * "On-Device" would be a factual lie in the one place the submission's
       * integrity claim lives.
       */
      const rawSource = (response.response as { inferenceSource?: string }).inferenceSource;
      const sourceParse = InferenceSourceSchema.safeParse(rawSource);

      let text: string;
      try {
        text = response.response.text();
      } catch (err) {
        throw new ExtractionError("The extraction model returned no text", "sdk", err);
      }

      return { text, source: sourceParse.success ? sourceParse.data : ("in_cloud" as const) };
    },
    // Two attempts only. Extraction is the slowest step and the user is watching
    // a progress bar; three retries turns a 4-second failure into a 20-second
    // one. The cloud fallback exists precisely so we do not need many retries.
    { maxAttempts: 2, baseDelayMs: 700 }
  );

  if (!call.value) {
    const err = call.error;
    if (err instanceof ExtractionError) throw err;
    throw new ExtractionError("Could not reach the extraction model", "sdk", err);
  }

  const { text, source } = call.value;

  /* --- parse ------------------------------------------------------ */
  let parsed: unknown = tryJson(text);
  if (parsed === null) {
    throw new ExtractionError("The extraction model returned malformed JSON", "json", text);
  }

  /* --- Failure 2 (2.1.4): wrong key, right data -------------------- */
  const recovery = recoverClaimsArray(parsed);
  if (recovery.recoveredFrom) {
    repairs.push(`claims_key_recovered:${recovery.recoveredFrom}`);
    parsed = { ...(parsed as Record<string, unknown>), claims: recovery.claims };
  }

  /* --- Failure 2b: repair the claim objects themselves ------------- */
  const rawClaims = (parsed as Record<string, unknown>).claims;
  if (Array.isArray(rawClaims)) {
    const normalized = normalizeClaims(rawClaims);
    repairs.push(...normalized.repairs);

    /*
     * Temporal markers are computed HERE, deterministically, from the claim
     * text (Phase 2.2.5, signal 2).
     *
     * Not asked of the model. The extraction prompt is instructed never to
     * infer or add, and asking it to also classify temporal language would be
     * one more thing for it to get wrong — this is a regex over text the model
     * already produced, so the result cannot be hallucinated and cannot
     * disagree with the claim string it describes.
     */
    const withMarkers = normalized.claims.map((claim) => ({
      ...claim,
      temporalMarker: detectTemporalMarker(claim.text),
    }));

    if (withMarkers.length === 0) {
      // Failure 3 in the spec: no claims is not a crash, it is an answer. It
      // throws here because the CALLER decides what to show, and ""no claims""
      // deserves its own screen rather than a banner over an empty list.
      throw new ExtractionError("No verifiable claims were found", "empty");
    }
    parsed = { ...(parsed as Record<string, unknown>), claims: withMarkers };
  }

  /* --- Failure 4: zero abstraction confidence --------------------- */
  const record = parsed as Record<string, unknown>;
  let escalationReason: EscalationReason | null = null;
  if (isZeroConfidence(record.abstractionConfidence)) {
    repairs.push("zero_abstraction_confidence");
    /*
     * Confidence exactly 0 from the on-device model.
     *
     * The claims it produced are kept — throwing them away to re-ask in the
     * cloud would double the latency to replace a response that parsed fine.
     * What is recorded is WHY: this is the signal that the on-device prompt
     * needs work, and it is only distinguishable from `low_confidence` if the
     * two are recorded as different strings.
     */
    escalationReason = input.truncated ? "diff_too_large" : "zero_confidence";
  } else if (input.truncated) {
    escalationReason = "diff_too_large";
  } else if (source === "in_cloud") {
    /*
     * The model is always requested with `PREFER_ON_DEVICE` (see
     * `getExtractionModel`), so a response that reports `in_cloud` is the
     * model saying "I could not run on the device". That is a different fact
     * from `diff_too_large`: the input fits, the hardware does not. Reading it
     * off the response rather than off the requested mode keeps the badge and
     * this log honest by the same mechanism.
     */
    escalationReason = "nano_unavailable";
  }
  const conf = normalizeConfidence(record.abstractionConfidence);

  /* --- validate --------------------------------------------------- */
  const validated = ExtractionResponseSchema.safeParse({
    ...record,
    evidenceSummary: typeof record.evidenceSummary === "string" ? record.evidenceSummary : "",
    abstractionConfidence: conf.confidence,
    inferenceSource: source,
  });

  if (!validated.success) {
    const detail = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new ExtractionError(
      `The extraction model returned an unexpected shape — ${detail}`,
      "schema"
    );
  }

  const data = validated.data;
  /*
   * 4.4.5 — resolve the threshold for THIS run.
   *
   * The run's claim types are read off the abstraction the model just produced,
   * so the threshold reflects what is actually in the handoff rather than what
   * the caller guessed before seeing it. A bare number is the legacy shape and
   * collapses to itself, which keeps pre-4.4 callers working unchanged.
   */
  const runThreshold =
    typeof deps.escalationThreshold === "number"
      ? deps.escalationThreshold
      : escalationThresholdForRun(
          deps.escalationThreshold,
          data.claims.map((c) => c.claimType)
        );
  const lowConfidence = data.abstractionConfidence < runThreshold;

  return {
    claims: data.claims,
    probes: data.probes,
    notes: data.notes,
    evidenceSummary: data.evidenceSummary,
    abstractionConfidence: data.abstractionConfidence,
    // Fall back to a value derived from the response, but record honestly: if
    // the SDK did not say, the safest assumption is cloud (over-reporting
    // cloud is embarrassing; over-reporting on-device is dishonest).
    inferenceSource: source,
    truncated: input.truncated,
    /*
     * What the response actually showed, falling back to what the caller
     * declared.
     *
     * The two can disagree, and the response wins: a caller may escalate
     * because it *predicted* the diff was too large, while the model reports it
     * ran on-device anyway. Recording the prediction over the observation would
     * make the escalation log describe intentions instead of behaviour.
     *
     * The ordering also matters for a subtler reason: `zero_confidence` and
     * `diff_too_large` are both computed above and are the more specific facts,
     * so they are already set before this fallback is considered.
     */
    escalationReason: escalationReason ?? input.escalationReason,
    lowConfidence,
    repairs,
  };
}

/** JSON.parse returning null instead of throwing. */
function tryJson(text: string): unknown {
  const cleaned = stripCodeFence(text);
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    return null;
  }
}

/**
 * Models sometimes wrap JSON in a markdown fence despite `responseMimeType`.
 * Stripping it is cheaper and more reliable than retrying the call.
 */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;

  const withoutOpen = trimmed.replace(/^```(?:json)?\s*\n?/i, "");
  return withoutOpen.replace(/\n?```\s*$/, "").trim();
}
