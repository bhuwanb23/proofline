import { PARSER_VERSION, parseEvidence } from "@proofline/evidence-parser";
import {
  type ClassificationOutcome,
  ExtractionError,
  buildVerdictRequests,
  claimIdFor,
  classifyAllClaims,
  createClaim,
  createHandoff,
  extractClaims,
  getDb,
  getFirebaseApp,
  initializeExtractionDevice,
  setHandoffClaimCount,
  setHandoffEvidenceAtoms,
  updateClaimVerdict,
  updateHandoffRouting,
  updateHandoffStatus,
} from "@proofline/firebase-layer";
import { getRemoteConfigValues, initRemoteConfig } from "@proofline/firebase-layer";
import { type ClaimDoc, type HandoffInput, HandoffInputSchema } from "@proofline/shared-types";
import { useCallback } from "react";
import { previewBudget } from "../lib/truncation";
import { useAuthStore } from "../store/authStore";
import { useHandoffStore } from "../store/handoffStore";

/**
 * The orchestration hook — every layer wired in the one sequence that works.
 *
 *   1. write handoff        → a document exists, so a crash still leaves a trace
 *   2. init device model    → must run inside the click gesture
 *   3. budget the inputs    → decide what the on-device model is allowed to see
 *   4. extract (on-device)  → claims + probes, from raw source
 *   5. parse (deterministic)→ atoms, from the SAME raw source, never from the model
 *   6. write claims         → claimCount set last, so "complete" cannot fire early
 *   7. classify (cloud)     → one call per claim, written as each lands
 *
 * Steps 4 and 5 both read the raw input but never read each other. That
 * independence is what makes the two evidence sources checkable against one
 * another: the model cannot pre-agree with a parser it cannot see.
 */

export interface VerifyOutcome {
  handoffId: string;
}

export function useHandoffVerification() {
  const store = useHandoffStore();
  const user = useAuthStore((s) => s.user);

  const verify = useCallback(
    async (input: HandoffInput): Promise<VerifyOutcome> => {
      const parsedInput = HandoffInputSchema.safeParse(input);
      if (!parsedInput.success) {
        const detail = parsedInput.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; ");
        store.setError(`The form is not valid — ${detail}`);
        throw new Error(detail);
      }

      store.reset();
      const app = getFirebaseApp();
      const db = getDb(app);

      /* ---------------------------------------------------------- */
      /* 1. Handoff document                                        */
      /* ---------------------------------------------------------- */
      store.beginStep("creating_handoff", "Creating handoff");
      const handoffId = `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const budget = previewBudget({
        handoffText: input.rawHandoffText,
        diffText: input.rawDiffText,
        testOutputText: input.rawTestOutput,
      });

      try {
        await createHandoff(
          db,
          {
            ownerUid: user?.uid ?? "offline",
            title: input.title,
            handoffChars: input.rawHandoffText.length,
            diffChars: input.rawDiffText.length,
            testOutputChars: input.rawTestOutput.length,
            diffTruncated: budget.truncated,
          },
          handoffId
        );
        store.setHandoffId(handoffId);
        store.finishStep("creating_handoff");
      } catch (err) {
        store.failStep("creating_handoff", "Could not create handoff");
        store.setError("Could not create the handoff. Check your connection and try again.");
        throw err;
      }

      /* ---------------------------------------------------------- */
      /* 2. Device model — inside the gesture, before any generate  */
      /* ---------------------------------------------------------- */
      store.beginStep("initializing_model", "Preparing on-device model");

      const remote = await loadConfig(app);
      const deps = {
        app,
        modelId: remote.extraction_model_id,
        promptVersion: remote.claim_extraction_prompt_version,
        escalationThreshold: remote.cloud_escalation_min_confidence,
      };

      const device = await initializeExtractionDevice(deps, (progress) => {
        store.setModelProgress(progress.progress, progress.message);
      });
      store.setNanoAvailable(device.available);
      store.finishStep(
        "initializing_model",
        device.available ? "Gemini Nano ready" : "On-device model unavailable — using cloud"
      );

      /* ---------------------------------------------------------- */
      /* 3 + 4. Extract                                             */
      /* ---------------------------------------------------------- */
      store.beginStep("extracting", "Extracting claims");

      let extraction: Awaited<ReturnType<typeof extractClaims>>;
      try {
        extraction = await extractClaims(
          {
            rawHandoffText: input.rawHandoffText,
            rawDiffText: budget.diffText,
            rawTestOutput: budget.testOutputText,
            truncated: budget.truncated,
            escalationReason: budget.escalationReason,
          },
          deps
        );
      } catch (err) {
        store.failStep("extracting", describeExtractionError(err));
        store.setError(describeExtractionError(err));
        await safeStatus(db, handoffId, "error", describeExtractionError(err));
        throw err;
      }

      store.setExtraction({
        extractionSource: extraction.inferenceSource,
        truncated: extraction.truncated,
        escalationReason: extraction.escalationReason,
        lowConfidence: extraction.lowConfidence,
      });
      store.finishStep(
        "extracting",
        `${extraction.claims.length} claim(s) · ${extraction.inferenceSource === "on_device" ? "on-device" : "cloud"}`
      );

      /* ---------------------------------------------------------- */
      /* 5. Deterministic parse — independent of the model          */
      /* ---------------------------------------------------------- */
      store.beginStep("parsing_evidence", "Parsing evidence");

      // Parsed from the FULL raw input, not the budgeted slice. Truncation
      // exists to fit a context window; the parser has no such limit, and
      // counting a truncated diff would understate the evidence.
      const evidence = parseEvidence(input.rawDiffText, input.rawTestOutput);
      const atoms = buildAtomsFromEvidence(evidence, budget.truncated);
      // Persist before claims are written so the drawer has atoms the moment a
      // claim appears. Failure is non-fatal: the run continues without them.
      await setHandoffEvidenceAtoms(db, handoffId, atoms).catch(() => undefined);
      store.finishStep(
        "parsing_evidence",
        `${evidence.diffStats.filesChanged} file(s) · ${evidence.testStats.format} · v${PARSER_VERSION}`
      );

      /* ---------------------------------------------------------- */
      /* 6. Write claims                                            */
      /* ---------------------------------------------------------- */
      store.beginStep("writing_claims", "Saving claims");
      const claimIds: string[] = [];

      try {
        for (const claim of extraction.claims) {
          const claimId = await createClaim(db, {
            handoffId,
            index: claim.index,
            text: claim.text,
            claimType: claim.claimType,
            extractionSource: extraction.inferenceSource,
            evidenceSummary: extraction.evidenceSummary,
            citedAtomIds: [],
          });
          claimIds.push(claimId);
        }

        // Set the count LAST. If it were set first, a claim write landing after
        // it could make classifiedCount === claimCount fire while a claim was
        // still being created, marking the run complete with work outstanding.
        await setHandoffClaimCount(db, handoffId, extraction.claims.length);
        await updateHandoffRouting(db, handoffId, {
          extraction: extraction.inferenceSource,
          judgement: "in_cloud",
        });
        store.finishStep("writing_claims", `${extraction.claims.length} saved`);
      } catch (err) {
        store.failStep("writing_claims", "Could not save claims");
        store.setError("Could not save the claims. Try again.");
        throw err;
      }

      /* ---------------------------------------------------------- */
      /* 7. Classify — parallel, written one at a time              */
      /* ---------------------------------------------------------- */
      store.beginStep("classifying", "Classifying claims");

      const requests = buildVerdictRequests({
        claims: extraction.claims.map((c) => ({
          index: c.index,
          text: c.text,
          claimType: c.claimType,
        })),
        atoms,
        filesChanged: evidence.diffStats.filesChanged,
        testCounts: {
          passed: evidence.testStats.passed,
          failed: evidence.testStats.failed,
          total: evidence.testStats.total,
        },
        truncated: budget.truncated,
      });

      await classifyAllClaims(
        requests,
        atoms,
        { app, modelId: remote.judgement_model_id },
        async (index, outcome) => {
          await persistVerdict(
            db,
            handoffId,
            claimIds[index] ?? claimIdFor(handoffId, index),
            index,
            outcome
          );
        }
      );

      store.finishStep("classifying", `${requests.length} claim(s) classified`);
      store.setStep("complete");
      await safeStatus(db, handoffId, "classified", null);

      return { handoffId };
    },
    [store, user]
  );

  return { verify };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

async function loadConfig(app: ReturnType<typeof getFirebaseApp>) {
  try {
    const state = await initRemoteConfig(app);
    return state.values;
  } catch {
    // Defaults are a complete valid configuration. A config outage must not
    // stop a verification run.
    return getRemoteConfigValues(app);
  }
}

async function persistVerdict(
  db: ReturnType<typeof getDb>,
  handoffId: string,
  claimId: string,
  index: number,
  outcome: ClassificationOutcome
): Promise<void> {
  await updateClaimVerdict(db, {
    handoffId,
    claimId,
    verdict: outcome.verdict.verdict,
    reasoning: outcome.verdict.reasoning,
    verdictSource: "cloud",
    citedAtomIds: outcome.verdict.citedAtomIds,
  });

  // Local mirror so the UI has something to render even if the listener lags.
  const claim: ClaimDoc = {
    id: claimId,
    handoffId,
    text: "",
    claimType: "other",
    extractionSource: "in_cloud",
    evidenceSummary: "",
    citedAtomIds: outcome.verdict.citedAtomIds,
    verdict: outcome.verdict.verdict,
    verdictSource: "cloud",
    verdictReasoning: outcome.verdict.reasoning,
    humanCorrected: false,
    originalVerdict: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  void index;
  useHandoffStore.getState().mergeClaim(claim);
}

async function safeStatus(
  db: ReturnType<typeof getDb>,
  handoffId: string,
  status: "draft" | "classified" | "reviewed" | "exported" | "error",
  message: string | null
): Promise<void> {
  try {
    await updateHandoffStatus(db, handoffId, status, message);
  } catch (err) {
    // A failed status write must not mask the original result.
    console.warn("[proofline] status update failed", err);
  }
}

function describeExtractionError(err: unknown): string {
  if (err instanceof ExtractionError) {
    if (err.kind === "json" || err.kind === "schema") {
      return "The AI returned an unexpected response. Try again.";
    }
    if (err.kind === "sdk") {
      return "Could not reach the AI model. Check your connection and try again.";
    }
  }
  return "Could not extract claims. Check your handoff text and try again.";
}

import type { ParsedEvidence } from "@proofline/evidence-parser";
/**
 * Turns parser output into citable evidence atoms.
 *
 * Every atom is minted here, from parser output. The model may cite these ids
 * but never creates one — which is what lets the UI say "evidence is never
 * invented" and mean it literally.
 */
import type { EvidenceAtom } from "@proofline/shared-types";

export function buildAtomsFromEvidence(
  evidence: ParsedEvidence,
  truncated: boolean
): EvidenceAtom[] {
  const atoms: EvidenceAtom[] = [];
  const { diffStats, testStats } = evidence;

  atoms.push({
    id: "diff_files",
    kind: "file_modified",
    statement: `${diffStats.filesChanged} file(s) changed, +${diffStats.insertions} / −${diffStats.deletions} lines`,
    provenance: { source: "diff-parser" },
    decisive: false,
  });

  if (diffStats.modulesTouched.length > 0) {
    atoms.push({
      id: "diff_modules",
      kind: "file_modified",
      statement: `Modules touched: ${diffStats.modulesTouched.join(", ")}`,
      provenance: {
        source: "diff-parser",
        detail: { modules: diffStats.modulesTouched.join(",") },
      },
      decisive: false,
    });
  }

  if (testStats.total !== null) {
    atoms.push({
      id: "test_total",
      kind: "test_total",
      statement: `${testStats.total} test(s) reported by the ${testStats.format} parser`,
      provenance: { source: "test-parser", detail: { format: testStats.format } },
      decisive: false,
    });
  }

  if (testStats.passed !== null) {
    atoms.push({
      id: "test_passed",
      kind: "test_passed",
      statement: `${testStats.passed} test(s) passed`,
      provenance: { source: "test-parser" },
      decisive: testStats.passed > 0,
    });
  }

  if (testStats.failed !== null && testStats.failed > 0) {
    const names =
      testStats.failedTestNames.length > 0 ? ` (${testStats.failedTestNames.join(", ")})` : "";
    atoms.push({
      id: "test_failed",
      kind: "test_failed",
      statement: `${testStats.failed} of ${testStats.total ?? "?"} test(s) failing${names}`,
      provenance: { source: "test-parser" },
      decisive: true,
    });
  }

  if (truncated) {
    atoms.push({
      id: "diff_truncated",
      kind: "diff_truncated",
      statement: "The diff was truncated before on-device processing — absence cannot be proven.",
      provenance: { source: "budget" },
      decisive: false,
    });
  }

  if (diffStats.filesChanged === 0) {
    atoms.push({
      id: "diff_empty",
      kind: "diff_empty",
      statement: "No parseable diff was provided.",
      provenance: { source: "diff-parser" },
      decisive: false,
    });
  }

  for (const parseError of evidence.parseErrors) {
    atoms.push({
      id: `parse_${parseError}`,
      kind: "diff_empty",
      statement: `Parser note: ${parseError.replace(/_/g, " ")}`,
      provenance: { source: "parser", detail: { code: parseError } },
      decisive: false,
    });
  }

  return atoms;
}
