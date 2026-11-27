import {
  type EvidenceAtom,
  type InferenceSourceValue,
  type Verdict,
  type VerdictRequest,
  VerdictResponseSchema,
} from "@proofline/shared-types";
import {
  type GenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  getAI,
  getGenerativeModel,
} from "firebase/ai";
import type { FirebaseApp } from "firebase/app";
import { type GuardedVerdict, fallbackVerdict, guardVerdict } from "./guard";
import { JUDGEMENT_SYSTEM_INSTRUCTION, buildVerdictPrompt } from "./prompts";
import { verdictResponseSchema } from "./schemas";

/**
 * Stage 2 — cloud judgement.
 *
 * ALWAYS cloud, never on-device. This is a product decision, not a limitation:
 * by this point the source code has already been abstracted away, so sending
 * the residue to the cloud carries no privacy cost — and the semantic
 * judgement genuinely needs the stronger model. Making this `ONLY_IN_CLOUD`
 * rather than prefer-cloud means the routing is honest and predictable.
 */

export interface ClassificationDeps {
  app: FirebaseApp;
  /** From Remote Config. */
  modelId: string;
}

let jurorModel: GenerativeModel | null = null;

export function getJurorModel(deps: ClassificationDeps): GenerativeModel {
  if (jurorModel) return jurorModel;

  const ai = getAI(deps.app, { backend: new GoogleAIBackend() });

  jurorModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: deps.modelId,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: verdictResponseSchema(),
        // temperature 0 makes the same evidence produce the same verdict. That
        // turns a reproducibility check into a 20-second demo beat: run twice,
        // show identical output, and the "it is not improvising" claim lands.
        temperature: 0,
      },
      systemInstruction: JUDGEMENT_SYSTEM_INSTRUCTION,
    },
  });

  return jurorModel;
}

export interface ClassificationOutcome {
  verdict: GuardedVerdict;
  inferenceSource: InferenceSourceValue;
  durationMs: number;
}

/**
 * Classifies one claim.
 *
 * Never throws. A single failed claim must not take down the other four —
 * the caller writes whatever comes back and the UI renders a spinner only for
 * claims still in flight, so one lost call degrades to one UNKNOWN badge.
 */
export async function classifyClaim(
  request: VerdictRequest,
  atoms: EvidenceAtom[],
  deps: ClassificationDeps
): Promise<ClassificationOutcome> {
  const started = performance.now();

  try {
    const model = getJurorModel(deps);
    const prompt = buildVerdictPrompt(request);
    const response = await model.generateContent(prompt);

    const rawSource = (response.response as { inferenceSource?: string }).inferenceSource;
    const inferenceSource: InferenceSourceValue =
      rawSource === "on_device" ? "on_device" : "in_cloud";

    const text = response.response.text();
    const parsed: unknown = JSON.parse(stripFence(text));
    const validated = VerdictResponseSchema.safeParse(parsed);

    if (!validated.success) {
      return {
        verdict: fallbackVerdict(
          `The model returned an unexpected shape: ${validated.error.issues
            .map((issue) => issue.path.join("."))
            .join(", ")}`
        ),
        inferenceSource,
        durationMs: performance.now() - started,
      };
    }

    return {
      verdict: guardVerdict(validated.data, atoms, {
        truncated: request.truncated,
        testCountsKnown: request.testCounts.total !== null,
      }),
      inferenceSource,
      durationMs: performance.now() - started,
    };
  } catch (err) {
    return {
      verdict: fallbackVerdict(err instanceof Error ? err.message : "unknown failure"),
      inferenceSource: "in_cloud",
      durationMs: performance.now() - started,
    };
  }
}

/**
 * Fire-and-callback classification of every claim, in parallel.
 *
 * Deliberately NOT `Promise.all` followed by a single batch write. Each claim
 * is persisted the moment it resolves, which produces two things:
 *
 *   1. Verdict badges appear one at a time in the UI instead of all at once
 *      after the slowest call. With 1–3s per call and five claims, that is the
 *      difference between a demo that looks alive and one that looks stuck.
 *   2. A closed tab loses at most the claims that were still in flight, not
 *      the whole run. The Cloud Function promotes the handoff to "complete"
 *      when the count matches, so a reopened tab sees finished work.
 *
 * Errors are counted, not thrown — the caller decides how to surface them.
 */
export async function classifyAllClaims(
  requests: VerdictRequest[],
  atoms: EvidenceAtom[],
  deps: ClassificationDeps,
  onResult: (index: number, outcome: ClassificationOutcome) => Promise<void> | void
): Promise<{ succeeded: number; failed: number }> {
  let succeeded = 0;
  let failed = 0;

  await Promise.all(
    requests.map(async (request, index) => {
      const outcome = await classifyClaim(request, atoms, deps);
      if (
        outcome.verdict.adjustmentReason &&
        outcome.verdict.citedAtomIds.length === 0 &&
        outcome.verdict.verdict === "UNKNOWN" &&
        outcome.verdict.confidence === 0
      ) {
        failed += 1;
      } else {
        succeeded += 1;
      }

      // A failing write must not reject this promise and cancel the others.
      try {
        await onResult(index, outcome);
      } catch (err) {
        console.error(`[proofline] Failed to persist verdict for claim ${index}`, err);
      }
    })
  );

  return { succeeded, failed };
}

export function __resetJurorModelForTests(): void {
  jurorModel = null;
}

function stripFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/, "")
    .trim();
}

/* ------------------------------------------------------------------ */
/* Request construction — the privacy boundary in practice            */
/* ------------------------------------------------------------------ */

export interface BuildVerdictRequestsInput {
  claims: {
    index: number;
    text: string;
    claimType: VerdictRequest["claimType"];
  }[];
  atoms: EvidenceAtom[];
  filesChanged: number;
  testCounts: {
    passed: number | null;
    failed: number | null;
    total: number | null;
  };
  truncated: boolean;
}

/**
 * Builds Stage 2 requests from validated Stage 1 output plus parser atoms.
 *
 * Only atoms relevant to the claim are included. Passing every atom to every
 * claim measurably degrades judgement — a juror handed 40 statements picks the
 * two that support a verdict it has already formed. A probe atom belongs to a
 * claim when its id encodes that claim's index, which is how the parser mints
 * probe ids.
 */
export function buildVerdictRequests(input: BuildVerdictRequestsInput): VerdictRequest[] {
  return input.claims.map((claim) => {
    const relevant = input.atoms.filter((atom) =>
      atom.kind !== "probe_hit" && atom.kind !== "probe_miss"
        ? true
        : atom.id.includes(`c${claim.index}`)
    );

    // Always give the juror at least one statement. An empty array is rejected
    // by VerdictRequestSchema, and "no evidence at all" is itself evidence for
    // UNSUPPORTED.
    const statements =
      relevant.length > 0
        ? relevant.map((atom) => `[${atom.id}] ${atom.statement}`)
        : ["No evidence was extracted from the provided diff or test output."];

    return {
      claimText: claim.text,
      claimType: claim.claimType,
      evidenceStatements: statements,
      allowedAtomIds: relevant.length > 0 ? relevant.map((atom) => atom.id) : ["none"],
      testCounts: input.testCounts,
      filesChanged: input.filesChanged,
      truncated: input.truncated,
    };
  });
}

export type { Verdict };
