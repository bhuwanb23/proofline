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
import { normalizeConfidence, normalizeReasoning, normalizeVerdict } from "./normalize";
import { JUDGEMENT_SYSTEM_INSTRUCTION, buildVerdictPrompt } from "./prompts/index";
import { AI_CALL_DEADLINE_MS, withDeadline, withRetry } from "./retry";
import { verdictResponseSchema } from "./schemas";
import { computeStaleness } from "./staleness";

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
  /** How many model calls this claim took, including the first. */
  attempts: number;
  /** Non-empty when the response needed repair (Phase 2.1.4). */
  repairs: string[];
  /** True when every attempt failed — the caller counts these. */
  lost: boolean;
}

/**
 * Classifies one claim.
 *
 * Never throws. Never returns SUPPORTED on a failure. Retries transient errors
 * with jittered backoff, repairs structural-but-wrong responses, and falls back
 * to a deterministic UNKNOWN that the UI renders as a normal (if disappointing)
 * verdict rather than an error state.
 *
 * The recovery ladder, in order:
 *   1. transient network/5xx/429  → retry with backoff (isTransientError)
 *   2. non-JSON response          → one immediate re-ask (the fix is cheap and
 *                                   the failure is stochastic, not systematic)
 *   3. JSON but wrong verdict     → normalizeVerdict (2.1.4 failure 5)
 *   4. JSON but empty reasoning   → normalizeReasoning (failure 6)
 *   5. confidence out of range    → normalizeConfidence (failure 4)
 *   6. still nothing              → fallbackVerdict → UNKNOWN
 */
export async function classifyClaim(
  request: VerdictRequest,
  atoms: EvidenceAtom[],
  deps: ClassificationDeps
): Promise<ClassificationOutcome> {
  const started = performance.now();
  const repairs: string[] = [];

  const model = getJurorModel(deps);
  const prompt = buildVerdictPrompt(request);

  let lastSource: InferenceSourceValue = "in_cloud";
  let jsonRetried = false;

  const attempt = async (
    currentPrompt: string
  ): Promise<{ text: string; source: InferenceSourceValue }> => {
    const response = await withDeadline(
      model.generateContent(currentPrompt),
      AI_CALL_DEADLINE_MS,
      "Claim classification"
    );

    const rawSource = (response.response as { inferenceSource?: string }).inferenceSource;
    lastSource = rawSource === "on_device" ? "on_device" : "in_cloud";

    return { text: response.response.text(), source: lastSource };
  };

  try {
    let text: string | null = null;

    /* --- attempt 1: plain, with transient retry --------------------- */
    const first = await withRetry(() => attempt(prompt), {
      maxAttempts: 2,
      baseDelayMs: 500,
    });

    if (first.value) {
      text = first.value.text;
    } else {
      throw first.error;
    }

    /* --- parse + repair --------------------------------------------- */
    let parsed = tryParseJson(text);

    if (parsed === null) {
      /*
       * Failure 1: not JSON at all. Ask once more with an explicit instruction
       * rather than replaying the identical prompt — the model already showed it
       * will not follow `responseMimeType` on this input, so repeating it is the
       * definition of hoping for a different result. `jsonRetried` bounds this
       * to a single extra call.
       */
      if (!jsonRetried) {
        jsonRetried = true;
        repairs.push("retried_for_json");
        const stricter = `${prompt}\n\nIMPORTANT: Reply with a single JSON object and nothing else. No prose, no markdown fence.`;
        const second = await withRetry(() => attempt(stricter), { maxAttempts: 1 });
        if (second.value) parsed = tryParseJson(second.value.text);
      }
      if (parsed === null) {
        return finish(
          fallbackVerdict("The model did not return JSON", repairs),
          lastSource,
          started,
          2,
          repairs,
          true
        );
      }
    }

    /* --- normalise each field --------------------------------------- */
    const record = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<
      string,
      unknown
    >;

    // Accept the reasoning under the aliases models actually use.
    const reasoningRaw = record.reasoning ?? record.explanation ?? record.justification ?? "";
    const { reasoning, wasEmpty } = normalizeReasoning(reasoningRaw);
    if (wasEmpty) repairs.push("empty_reasoning");

    const verdictNorm = normalizeVerdict(record.verdict);
    if (verdictNorm.adjusted) {
      repairs.push(`verdict_normalized:${verdictNorm.original ?? "null"}`);
    }

    const confidenceNorm = normalizeConfidence(record.confidence);
    if (confidenceNorm.adjusted) repairs.push("confidence_normalized");

    const citedRaw = Array.isArray(record.citedAtomIds) ? record.citedAtomIds : [];
    const citedAtomIds = citedRaw.filter((id): id is string => typeof id === "string");

    const candidate = {
      verdict: verdictNorm.verdict,
      reasoning,
      citedAtomIds,
      confidence: confidenceNorm.confidence,
    };

    // Zod is still the final arbiter — the normalisers are a repair path, not a
    // replacement for the contract.
    const validated = VerdictResponseSchema.safeParse(candidate);
    if (!validated.success) {
      repairs.push("schema_rejected_after_normalization");
      return finish(
        fallbackVerdict(
          `The model returned an unexpected shape: ${validated.error.issues
            .map((issue) => issue.path.join("."))
            .join(", ")}`,
          repairs
        ),
        lastSource,
        started,
        2,
        repairs,
        true
      );
    }

    const guarded = guardVerdict(validated.data, atoms, {
      truncated: request.truncated,
      testCountsKnown: request.testCounts.total !== null,
    });

    if (guarded.rejectedCitations.length > 0) repairs.push("citations_rejected");
    if (guarded.adjustmentReason) repairs.push("verdict_softened");

    return finish(guarded, lastSource, started, 1, repairs, false);
  } catch (err) {
    // Every retry exhausted, or a permanent error. Still never throws: one lost
    // claim becomes one UNKNOWN badge, not a dead run.
    return finish(
      fallbackVerdict(err instanceof Error ? err.message : "unknown failure", repairs),
      lastSource,
      started,
      2,
      repairs,
      true
    );
  }
}

function finish(
  verdict: GuardedVerdict,
  inferenceSource: InferenceSourceValue,
  startedAt: number,
  attempts: number,
  repairs: string[],
  lost: boolean
): ClassificationOutcome {
  return {
    verdict,
    inferenceSource,
    durationMs: performance.now() - startedAt,
    attempts,
    repairs,
    lost,
  };
}

/** JSON.parse that survives a markdown fence and returns null instead of throwing. */
export function tryParseJson(text: string): unknown {
  const cleaned = stripFence(text);
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    return null;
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
): Promise<{ succeeded: number; failed: number; lost: number }> {
  let succeeded = 0;
  let failed = 0;
  let lost = 0;

  await Promise.all(
    requests.map(async (request, index) => {
      const outcome = await classifyClaim(request, atoms, deps);

      /*
       * `outcome.lost` is the module's own verdict on whether this claim got an
       * answer. An earlier version inferred failure from a compound predicate
       * over the guard's output (no citations AND UNKNOWN AND confidence 0),
       * which mis-counted a legitimately evidence-free UNKNOWN as a failure and
       * would have made the run-complete function fire on a lost claim.
       */
      if (outcome.lost) lost += 1;
      else succeeded += 1;

      try {
        await onResult(index, outcome);
      } catch (err) {
        failed += 1;
        console.error(`[proofline] Failed to persist verdict for claim ${index}`, err);
      }
    })
  );

  return { succeeded, failed, lost };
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
  /** Generalise identifiers inside test names before they reach the cloud. */
  redactTestNames?: boolean;
  /*
   * Staleness inputs (Phase 2.2.5). All optional: a caller that has no
   * timestamps gets `staleness: detected=false`, which is the honest answer
   * rather than a synthesised one.
   */
  /** Unix seconds from the diff. */
  latestCommitTimestamp?: number | null;
  newestFileTimestamp?: number | null;
  /** ISO string. When absent, only the "diff vs now" signal can fire. */
  handoffCreatedAt?: string | null;
  /**
   * Injected for tests. Production callers omit it and get `Date.now()`.
   *
   * A function rather than a number so the request builder reads the clock at
   * the moment it runs, not at the moment the caller was constructed days ago in
   * a long-lived closure.
   */
  nowMs?: () => number;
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
    const redact = input.redactTestNames ?? false;
    const statements =
      relevant.length > 0
        ? relevant.map((atom) => {
            const statement = redact ? redactIdentifierNames(atom.statement) : atom.statement;
            return `[${atom.id}] ${statement}`;
          })
        : ["No evidence was extracted from the provided diff or test output."];

    /*
     * Staleness is computed PER CLAIM, not per handoff.
     *
     * The same diff can be fresh evidence for "tests pass" and stale evidence
     * for "the auth migration is complete" — because a claim carrying "last
     * week" is itself telling you the work predates the write-up, while a claim
     * about a test run describes the diff directly. One staleness signal shared
     * across all claims would destroy exactly that distinction.
     */
    const staleness = computeStaleness({
      latestCommitTimestamp: input.latestCommitTimestamp ?? null,
      newestFileTimestamp: input.newestFileTimestamp ?? null,
      handoffCreatedAt: input.handoffCreatedAt ?? null,
      claimText: claim.text,
      nowMs: (input.nowMs ?? Date.now)(),
    });

    return {
      claimText: claim.text,
      claimType: claim.claimType,
      evidenceStatements: statements,
      allowedAtomIds: relevant.length > 0 ? relevant.map((atom) => atom.id) : ["none"],
      testCounts: input.testCounts,
      filesChanged: input.filesChanged,
      truncated: input.truncated,
      testNamesRedacted: input.redactTestNames ?? false,
      staleness,
    };
  });
}

/**
 * Generalises SCREAMING_SNAKE identifiers inside a test name.
 *
 * `should expire after SESSION_DURATION` → `should expire after [constant]`.
 *
 * Deliberately conservative: it only touches upper-case identifier-shaped
 * tokens. Rewriting ordinary words would degrade the evidence for no privacy
 * gain, and the juror reasons about the prose, not the constant.
 */
export function redactIdentifierNames(text: string): string {
  return text.replace(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g, "[constant]");
}

export type { Verdict };
