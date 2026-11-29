import { PARSER_VERSION } from "@proofline/evidence-parser";
import { initWasmParser, parseWithBestEngine } from "@proofline/evidence-parser/wasm";
import {
  type ClassificationOutcome,
  ExtractionError,
  type TimingCondition,
  TimingRecorder,
  buildVerdictRequests,
  claimIdFor,
  classifyAllClaims,
  createAnalyticsTimingSink,
  createClaimsBatch,
  createHandoff,
  emitTiming,
  extractClaims,
  getDb,
  getFirebaseApp,
  initializeExtractionDevice,
  logTimingReport,
  setHandoffAbstraction,
  setHandoffClaimCount,
  setHandoffEvidenceAtoms,
  updateClaimVerdict,
  updateHandoffRouting,
  updateHandoffStatus,
  updateHandoffVerdictTally,
} from "@proofline/firebase-layer";

import {
  createAnalyticsLayer,
  getEscalationThresholds,
  getRemoteConfigValues,
  initRemoteConfig,
} from "@proofline/firebase-layer";
import {
  type ClaimDoc,
  type HandoffInput,
  HandoffInputSchema,
  type InputIssue,
  classifyThrown,
  describeNano,
  messageFor,
  validateInputs,
} from "@proofline/shared-types";
import { useCallback } from "react";
import { type RunHandle, beginRun } from "../lib/runGuard";
import { previewBudget } from "../lib/truncation";
import { useAuthStore } from "../store/authStore";
import { useHandoffStore } from "../store/handoffStore";
import { buildAtomsFromEvidence } from "./atoms";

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
  /*
   * Captured as a primitive, not read through the closure.
   *
   * `user?.uid` inside the nested `runVerification` was invisible to the
   * exhaustive-deps analyzer, which then reported `user` as an unnecessary
   * dependency of the outer callback — the exact opposite of the truth. Binding
   * the value at hook scope makes the dependency real and removes the need for a
   * suppression, which is preferable to silencing a correct lint rule with a
   * comment that claims the linter is wrong.
   */
  const ownerUid = user?.uid ?? "offline";

  /*
   * A plain async function, not useCallback. The verification is a linear script
   * with no reactive dependencies except the store and the user; wrapping each
   * half in useCallback produced a temporal-dead-zone bug (the outer callback
   * referenced the inner one before its `const` was initialised) for no benefit.
   */
  const verify = useCallback(
    async (
      input: HandoffInput,
      /**
       * Which baseline condition this run is measured under (spec 2.4.1).
       *
       * Tri-state rather than a boolean because the budget only applies to
       * specific conditions: holding a cold-start run to the warm-Nano badge
       * target would send someone optimising a target that was never meant to
       * apply to it.
       */
      timingCondition?: TimingCondition
    ): Promise<VerifyOutcome> => {
      /*
       * Phase 2.1 concurrency guard. Claimed BEFORE any work, released in the
       * `finally` below. A second submit while one is live is refused rather
       * than run concurrently: two runs write two handoffs and two claim sets,
       * and the results screen renders whichever listener fired last.
       */
      const run: RunHandle | null = beginRun();
      if (!run) {
        const code = "input_duplicate_handoff_in_flight";
        store.setError(messageFor(code).message);
        throw new Error(messageFor(code).message);
      }

      try {
        return await runVerification(input, run, ownerUid, timingCondition);
      } finally {
        run.finish();
      }
    },
    [store, ownerUid]
  );

  /*
   * The dependency problem, and why the signature looks like this.
   *
   * The outer useCallback called this function and depended on `ownerUid`, which
   * is read three levels down — the analyzer cannot follow that, so it reported
   * `ownerUid` as an unnecessary dependency, then as an unused variable, then
   * again as unnecessary, depending on where the suppression sat. Four attempts
   * at a comment-based fix each produced a different warning.
   *
   * Passing `ownerUid` as an explicit parameter makes the data flow visible to
   * the analyzer instead of asserting it in a comment. The lint rule is right;
   * the closure shape was wrong.
   */
  async function runVerification(
    input: HandoffInput,
    run: RunHandle,
    ownerUid: string,
    timingCondition: TimingCondition = "unspecified"
  ): Promise<VerifyOutcome> {
    /*
     * Captured once, at the start of the run, and used as the handoff's
     * creation time for staleness comparison. Reading the clock later would
     * shift the delta by however long extraction and classification took —
     * small here, but the kind of drift that turns a 6.99-day gap into a
     * 7.01-day one and flips a verdict.
     */
    const startedAt = Date.now();

    const parsedInput = HandoffInputSchema.safeParse(input);
    if (!parsedInput.success) {
      const detail = parsedInput.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      store.setError(`The form is not valid — ${detail}`);
      throw new Error(detail);
    }

    /*
     * Phase 2.1 category A — refuse input that cannot work, BEFORE spending a
     * model download and a cloud call on it. `advisory` notes are recorded for
     * the evidence drawer; only `blocking` stops the run.
     */
    const validation = validateInputs({
      handoffText: input.rawHandoffText,
      diffText: input.rawDiffText,
      testOutputText: input.rawTestOutput,
    });

    if (validation.blocking.length > 0) {
      const first = validation.blocking[0] as InputIssue;
      const copy = messageFor(first.code);
      store.setError(copy.message);
      throw new Error(`${first.code}: ${copy.message}`);
    }

    store.reset();
    store.setParseAdvisory(validation.advisory);
    const app = getFirebaseApp();
    const db = getDb(app);

    /*
     * 3.6.3 — the activation funnel's middle step.
     *
     * `handoff_verification_started` has been in the catalog since 3.3.3 and had
     * ZERO emit sites: the event existed, the funnel it describes did not, and
     * the activation metric 3.6.3 gates on was therefore unmeasurable while
     * looking implemented. Found by grepping for emit sites rather than
     * trusting the catalog.
     *
     * Emitted AFTER validation, not at the top of the function. A run rejected
     * for empty input is not a user starting a verification — it is a user who
     * has not filled the form in yet. Counting it inflates the funnel's middle
     * step and makes activation look worse than it is, blaming the product for
     * a typo.
     *
     * `truncation_applied` is false here because truncation happens later; the
     * field records the state at START, which is what a funnel step means.
     * The completed event carries the post-truncation reality.
     *
     * Fire-and-forget, and wrapped: analytics must never fail a verification.
     */
    const analytics = createAnalyticsLayer(app);
    try {
      analytics.emit({
        name: "handoff_verification_started",
        params: {
          input_length_chars: input.rawHandoffText.length,
          diff_length_chars: input.rawDiffText.length,
          test_output_length: input.rawTestOutput.length,
          truncation_applied: false,
        },
      });
    } catch {
      // As above.
    }

    /*
     * T0 — the click. Captured before the first await, because everything the
     * budget says is measured FROM this instant: an idle tab left open for an
     * hour must not inflate time-to-first-badge.
     *
     * The recorder is a local, not store state. Marks are written from async
     * paths interleaved with `await`s; putting them in Zustand would trigger a
     * re-render per mark during the exact window where the UI must stay
     * responsive, and would make the measurement perturb the thing it measures.
     */
    const timing = new TimingRecorder({ condition: timingCondition });
    timing.mark("T0");

    /*
     * Optimization 6 — WASM load starts HERE, not at app startup and not at
     * the parse call.
     *
     * The parse itself (`parseWithBestEngine`) is synchronous and only uses the
     * WASM engine if a module is already resolved. Nothing in the app used to
     * call `initWasmParser` outside the diagnostics screen, so every real
     * verification silently ran the TypeScript parser: the WASM was downloaded,
     * listed in the build report, and never actually used. Starting the load at
     * T0 fixes that AND hides its latency: the fetch and the instantiation
     * overlap model initialisation and Stage 1 inference, which take seconds.
     *
     * Not awaited. A failed load is a legitimate outcome — `parseWithBestEngine`
     * falls back to TypeScript, and awaiting here would add the 3 s WASM timeout
     * to every run on a machine where it cannot load.
     */
    void initWasmParser();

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
          ownerUid,
          title: input.title,
          handoffChars: input.rawHandoffText.length,
          diffChars: input.rawDiffText.length,
          testOutputChars: input.rawTestOutput.length,
          diffTruncated: budget.truncated,
        },
        handoffId
      );
      store.setHandoffId(handoffId);
      timing.mark("T1");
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
    const remoteThresholds = getEscalationThresholds(app);
    const deps = {
      app,
      modelId: remote.extraction_model_id,
      promptVersion: remote.claim_extraction_prompt_version,
      /*
       * 4.4.5 — per claim type, not one number.
       *
       * The object goes in and `extraction.ts` collapses it against the claim
       * types the abstraction actually produced. The scalar on `remote` is the
       * deprecated key and is no longer read here.
       */
      escalationThreshold: remoteThresholds,
    };

    const device = await initializeExtractionDevice(deps, (progress) => {
      store.setModelProgress(progress.progress, progress.message);
    });
    store.setNanoAvailable(device.available);
    // T2 — device readiness is confirmed either way: "unavailable" is a result.
    timing.mark("T2");

    /*
     * Phase 2.1.1 — record WHY the device was unavailable, not just that it
     * was. "Timed out, the download continues, try again in a minute" and
     * "this browser will never support it" produce the same boolean and
     * completely different advice.
     */
    store.setNanoState(
      describeNano(
        device.available ? "AVAILABLE" : device.timedOut ? "TIMED_OUT" : "UNAVAILABLE",
        device.available ? "none" : device.timedOut ? "init_timeout" : "not_supported",
        device.available ? 1 : 0
      )
    );
    store.finishStep(
      "initializing_model",
      device.available ? "Gemini Nano ready" : "On-device model unavailable — using cloud"
    );

    /* ---------------------------------------------------------- */
    /* 3 + 4. Extract                                             */
    /* ---------------------------------------------------------- */
    store.beginStep("extracting", "Extracting claims");

    let extraction: Awaited<ReturnType<typeof extractClaims>>;
    timing.mark("T3");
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

    // T4 — Stage 1 returned AND passed Zod (extractClaims only resolves on a
    // validated response, so this mark cannot precede validation).
    timing.mark("T4");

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

    /*
     * 3.6.3's funnel step between "started" and "completed", and the only
     * evidence that extraction — not the form — is where people lose.
     *
     * `abstraction_confidence` is the extraction's own lowConfidence signal
     * inverted, so a low-confidence run is visible in the funnel rather than
     * only in a drawer the user may never open.
     */
    try {
      analytics.emit({
        name: "claims_extracted",
        params: {
          claim_count: extraction.claims.length,
          inference_source: extraction.inferenceSource,
          /*
           * `elapsed(mark)` is milliseconds from T0, not from another mark —
           * the delta is computed here explicitly. T2 is "model ready", T3 is
           * "extraction called", so this is the wait a user actually feels.
           */
          extraction_duration_ms: Math.round(
            (timing.elapsed("T3") ?? 0) - (timing.elapsed("T2") ?? 0)
          ),
          abstraction_confidence: extraction.lowConfidence ? 0.4 : 0.9,
        },
      });
    } catch {
      // Analytics must never break a verification.
    }

    /* ---------------------------------------------------------- */
    /* 5. Deterministic parse — independent of the model          */
    /* ---------------------------------------------------------- */
    store.beginStep("parsing_evidence", "Parsing evidence");

    /*
     * Parsed from the FULL raw input, not the budgeted slice. Truncation
     * exists to fit a context window; the parser has no such limit, and
     * counting a truncated diff would understate the evidence.
     *
     * `parseWithBestEngine` prefers the Rust/WASM module and falls back to the
     * TypeScript reference on any failure — a load error, a panic, or output
     * that fails a shape check. The two are asserted identical over 23
     * fixtures, so the fallback is not a degraded result; it is the same
     * answer, slower. `engine` is recorded so the drawer can say which ran.
     */
    /*
     * T5/T6 bracket the parse.
     *
     * `parseWithBestEngine` is synchronous, so the two marks are adjacent in
     * source and the interval is still meaningful: it includes whichever engine
     * ran. When the WASM module has not loaded yet, the TS reference runs inside
     * this window and the interval is the honest cost of that fallback — which is
     * exactly what optimisation 6's tradeoff has to be judged against.
     */
    timing.mark("T5");
    const parseOutcome = parseWithBestEngine(input.rawDiffText, input.rawTestOutput);
    timing.mark("T6");
    const evidence = parseOutcome.result;
    store.setParserEngine({
      engine: parseOutcome.engine,
      durationMs: parseOutcome.durationMs,
      fallbackReason: parseOutcome.fallbackReason,
    });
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
    // A superseded run must not write claims for a handoff nobody is looking
    // at any more. Checked here because extraction above is the first await
    // long enough for the user to have moved on.
    if (!run.isCurrent()) {
      console.info("[proofline] run superseded before claim write");
      return { handoffId };
    }

    store.beginStep("writing_claims", "Saving claims");
    const claimIds: string[] = [];

    try {
      /*
       * One batched write, not N sequential setDocs (optimisation 4).
       *
       * Each sequential write is a full round trip, and all of them land inside
       * the window between the click and the first badge. Batched, they cost one
       * round trip. The cost is that claims appear together rather than one by
       * one — accepted here, since verdicts still arrive progressively and that
       * is where the progression actually tells the user something.
       */
      const written = await createClaimsBatch(
        db,
        extraction.claims.map((claim) => ({
          handoffId,
          index: claim.index,
          text: claim.text,
          claimType: claim.claimType,
          extractionSource: extraction.inferenceSource,
          evidenceSummary: extraction.evidenceSummary,
          citedAtomIds: [] as string[],
        }))
      );
      claimIds.push(...written);
      timing.mark("T7");

      // Set the count LAST. If it were set first, a claim write landing after
      // it could make classifiedCount === claimCount fire while a claim was
      // still being created, marking the run complete with work outstanding.
      // Stage 1's abstraction is persisted alongside the atoms so the evidence
      // drawer can show the exact payload the cloud tier received.
      await setHandoffAbstraction(db, handoffId, {
        notes: extraction.notes,
        summary: extraction.evidenceSummary,
        confidence: extraction.abstractionConfidence,
      }).catch(() => undefined);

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
      /*
       * Staleness inputs (Phase 2.2.5). The Rust/TS parser produced these
       * timestamps from the diff headers; the comparison against the handoff's
       * creation time happens in `buildVerdictRequests`.
       *
       * `handoffCreatedAt` is the run's own start time. A handoff is created and
       * verified within seconds, so "when the handoff was written" and "when the
       * run started" are the same moment to any threshold measured in days —
       * and using the client clock here avoids a Firestore round-trip that would
       * return a server timestamp equal to now anyway.
       */
      latestCommitTimestamp: evidence.diffStats.latestCommitTimestamp,
      newestFileTimestamp: evidence.diffStats.newestFileTimestamp,
      handoffCreatedAt: new Date(startedAt).toISOString(),
    });

    /*
     * T8 — all classification promises are now in flight.
     *
     * `classifyAllClaims` fires every request before awaiting any of them, so
     * one mark here describes the whole fan-out. Marking per request would make
     * T8 fire N times, and first-wins would keep the first — which is right, but
     * only by accident.
     */
    timing.mark("T8");

    /*
     * Verdict marks come from the persistence callback, which is the only place
     * that knows a verdict has been received AND stored. T9 is "received from
     * cloud", T10 is "badge rendered" — they are marked separately even though
     * nothing in this callback can observe a paint, because conflating them
     * would hide render cost behind network jitter. T10/T12 are marked by the
     * store subscriber on the first frame after the first/all claims render;
     * see `markTimingFromStore` below.
     */
    let verdictsSeen = 0;
    /*
     * Verdict tallies for the completion event. Built from the classification
     * callback rather than by reading claims back out of the store: the store
     * is the render path, and a metric that reads it inherits its timing.
     */
    const tally = { SUPPORTED: 0, CONTRADICTED: 0, UNSUPPORTED: 0, STALE: 0, UNKNOWN: 0 };

    await classifyAllClaims(
      requests,
      atoms,
      { app, modelId: remote.judgement_model_id },
      async (index, outcome) => {
        verdictsSeen += 1;
        /*
         * `outcome.verdict` is the whole `GuardedVerdict`; the verdict STRING is
         * `outcome.verdict.verdict`. Nested, because the guard decorates the
         * response rather than replacing it. Typos here type-check as
         * `GuardedVerdict` and fail at the tally, which is how this was caught.
         */
        const v: keyof typeof tally = outcome.verdict.verdict;
        tally[v] += 1;
        if (verdictsSeen === 1) timing.mark("T9");
        if (verdictsSeen === requests.length) timing.mark("T11");

        /*
         * 4.2.1 — `verdict_received`, one per claim, with the verdict itself.
         *
         * This is the event the aha analysis is built on: the strongest
         * hypothesised predictor is "saw a CONTRADICTED verdict in the first
         * seven days", and until now the verdict was never in the payload, so
         * the analysis had no way to split on it.
         *
         * Emitted HERE rather than in the render path, for the same reason the
         * tally is built here: it fires once per classified claim, with the
         * guarded verdict after citation-stripping and the truncation rule have
         * already downgraded it. A badge that renders as UNKNOWN after the guard
         * must be recorded as UNKNOWN, not as the model's first opinion —
         * otherwise the aha analysis would credit contradictions the user never
         * actually saw.
         */
        try {
          analytics.emit({
            name: "verdict_received",
            params: {
              // `v` is the GUARDED verdict, already narrowed by the tally's key
              // type — so this is the label the user is about to see, not the
              // model's first opinion.
              verdict: v,
              claim_type: requests[index]?.claimType ?? "other",
              /*
               * The OUTCOME's source, not the verdict's: `GuardedVerdict` is the
               * model's response plus guard decorations, and the response schema
               * has no `source` field at all. Where inference actually ran is a
               * property of the classification attempt.
               */
              inference_source_stage1: outcome.inferenceSource,
              classification_duration_ms: Math.round(outcome.durationMs),
            },
          });
        } catch {
          // Analytics never fails a run.
        }

        await persistVerdict(
          db,
          handoffId,
          claimIds[index] ?? claimIdFor(handoffId, index),
          index,
          outcome
        );

        /*
         * T10/T12 — the badge is in the store and the DOM update is scheduled.
         *
         * `requestAnimationFrame` runs BEFORE the frame paints but AFTER React
         * has committed the DOM for it, so the callback's own timestamp is the
         * closest measurable approximation of "render complete" available to a
         * web page. This is stated as an approximation rather than sold as an
         * exact paint time.
         */
        scheduleRenderMark(
          timing,
          verdictsSeen === 1 ? "T10" : null,
          verdictsSeen === requests.length ? "T12" : null
        );
      }
    );

    store.finishStep("classifying", `${requests.length} claim(s) classified`);
    store.setStep("complete");
    await safeStatus(db, handoffId, "classified", null);

    /*
     * 4.2.4 / 4.2.5 — persist the tally the weekly summary and the history chart
     * read. Best-effort: a run whose claims all landed has succeeded, and
     * failing it now over a denormalised counter would be the tail wagging the
     * dog. The history page treats a missing tally as "not classified", which is
     * exactly what it is.
     */
    try {
      await updateHandoffVerdictTally(db, handoffId, tally, 0);
    } catch {
      // See above.
    }

    /*
     * The report is emitted here, after the last await, so total time is real.
     * A run that threw earlier never reaches this line and therefore never
     * reports — deliberate: a failed run's timings describe an aborted path and
     * would drag every percentile toward "fast" if they were emitted as normal
     * runs.
     */
    const report = timing.report();
    logTimingReport(report);
    emitTiming(report, createAnalyticsTimingSink(app));

    /*
     * 3.6.3's last funnel step, and the one activation is computed from.
     *
     * Same zero-emit-site problem as `handoff_verification_started`. Placed
     * after `setStep("complete")` and the status write, so it fires only for a
     * run that actually finished — a failed run must not count as activation,
     * which is the whole distinction the metric rests on.
     */
    try {
      analytics.emit({
        name: "verification_completed",
        params: {
          total_claims: requests.length,
          supported_count: tally.SUPPORTED,
          contradicted_count: tally.CONTRADICTED,
          unsupported_count: tally.UNSUPPORTED,
          stale_count: tally.STALE,
          unknown_count: tally.UNKNOWN,
          total_duration_ms: Math.round(Date.now() - startedAt),
        },
      });
    } catch {
      // As above.
    }

    return { handoffId };
  }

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

/**
 * Marks a render-time point on the next animation frame.
 *
 * Both marks may be requested in the same frame (a one-claim handoff reaches
 * T10 and T12 together). That is not a bug: with one claim, the first badge IS
 * the last badge, and forcing them apart would invent a distinction the user
 * does not experience.
 */
function scheduleRenderMark(timing: TimingRecorder, first: "T10" | null, last: "T12" | null): void {
  if (first === null && last === null) return;
  const run = () => {
    if (first) timing.mark(first);
    if (last) timing.mark(last);
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else run();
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
    originalReasoning: null,
    overrideReason: null,
    deterministicEvidence: null,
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
    /*
     * The extraction module's own kinds map onto taxonomy codes. This is the
     * join point between two vocabularies: the module knows HOW it failed, the
     * taxonomy knows what the user should be told and what they can do.
     */
    if (err.kind === "empty") return messageFor("ai_response_no_claims").message;
    if (err.kind === "json") return messageFor("ai_response_not_json").message;
    if (err.kind === "schema") return messageFor("ai_response_wrong_shape").message;
    if (err.kind === "sdk") return messageFor(classifyThrown(err)).message;
  }
  return messageFor(classifyThrown(err)).message;
}
