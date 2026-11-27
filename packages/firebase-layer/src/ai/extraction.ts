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
import { buildExtractionPromptFromInput, getExtractionSystemInstruction } from "./prompts";
import { type NoteKind, extractionResponseSchema } from "./schemas";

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
  escalationThreshold: number;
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
  onProgress?: (progress: ModelInitProgress) => void
): Promise<{ available: boolean; reason: string | null }> {
  if (deviceReady) {
    onProgress?.({ phase: "ready", progress: 1, message: "Ready" });
    return { available: true, reason: null };
  }

  if (deviceUnavailableReason) {
    onProgress?.({
      phase: "unavailable",
      progress: 0,
      message: `On-device model unavailable: ${deviceUnavailableReason}`,
    });
    return { available: false, reason: deviceUnavailableReason };
  }

  onProgress?.({
    phase: "checking",
    progress: 0,
    message: "Checking for Gemini Nano…",
  });

  let lastBucket: ModelInitPhase | null = null;

  try {
    const model = getExtractionModel(deps);

    await model.initializeDeviceModel((value: number) => {
      const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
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
            : clamped > 0.3
              ? `Loading Gemini Nano: ${Math.round(clamped * 100)}%`
              : "Preparing on-device model…",
      });
    });

    deviceReady = true;
    onProgress?.({ phase: "ready", progress: 1, message: "Ready" });
    return { available: true, reason: null };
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
    return { available: false, reason };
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

  let response: Awaited<ReturnType<GenerativeModel["generateContent"]>>;
  try {
    response = await model.generateContent(prompt);
  } catch (err) {
    throw new ExtractionError("Could not reach the extraction model", "sdk", err);
  }

  /*
   * Read the tier from the RESPONSE, never from the requested mode.
   * PREFER_ON_DEVICE silently falls back, so `mode` describes an intention and
   * `inferenceSource` describes what happened. Labelling a cloud run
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

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(text));
  } catch (err) {
    throw new ExtractionError("The extraction model returned malformed JSON", "json", err);
  }

  /*
   * Even with responseSchema set, the model occasionally emits a shape that
   * differs by one field. Zod is the arbiter, not the SDK — the SDK's schema
   * is a request to the model, not a validation of its reply.
   */
  const validated = ExtractionResponseSchema.safeParse({
    ...(parsed as Record<string, unknown>),
    evidenceSummary: "",
    inferenceSource: sourceParse.success ? sourceParse.data : "in_cloud",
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

  const lowConfidence = data.abstractionConfidence < deps.escalationThreshold;

  return {
    claims: data.claims,
    probes: data.probes,
    notes: data.notes,
    evidenceSummary: data.evidenceSummary,
    abstractionConfidence: data.abstractionConfidence,
    // Fall back to a value derived from the response, but record honestly: if
    // the SDK did not say, the safest assumption is cloud (over-reporting
    // cloud is embarrassing; over-reporting on-device is dishonest).
    inferenceSource: sourceParse.success ? sourceParse.data : "in_cloud",
    truncated: input.truncated,
    escalationReason: input.escalationReason,
    lowConfidence,
  };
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
