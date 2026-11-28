import type { NegativeReason } from "@proofline/beta-metrics";
import {
  type ClaimTypeLabel,
  type FeedbackCategoryLabel,
  type InferenceSourceLabel,
  type VerdictLabel,
  createAnalyticsLayer,
  getDb,
  getFirebaseApp,
  setClaimFeedback,
  subscribeToClaims,
  subscribeToHandoff,
  updateClaimVerdict,
  updateHandoffStatus,
} from "@proofline/firebase-layer";
import type { ClaimDoc, HandoffDoc, Verdict } from "@proofline/shared-types";
import { messageFor } from "@proofline/shared-types";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ClaimCard } from "../components/claims/ClaimCard";
import { EvidenceDrawer } from "../components/claims/EvidenceDrawer";
import { PrivacyIndicator, ProcessingStatus } from "../components/handoff/ProcessingStatus";
import { AppShell } from "../components/layout/AppShell";
import { ProcessingHint } from "../components/onboarding/ProcessingHint";
import { TourCloser, TourOverlay } from "../components/onboarding/TourOverlay";
import { coverageFromCounts } from "../lib/onboarding/sample";
import { isTourBeat } from "../lib/onboarding/state";
import { resolveTourQueue } from "../lib/onboarding/tour";
import { useAuthStore } from "../store/authStore";
import { useOfflineCapabilities } from "../store/connectivityStore";
import { selectVerdictCounts, useHandoffStore } from "../store/handoffStore";
import { useOnboardingStore } from "../store/onboardingStore";
import { useUiStore } from "../store/uiStore";

/**
 * Processing and results share one route.
 *
 * Two separate screens would force a route transition at the most interesting
 * moment in the whole product — the instant the first verdict lands. Keeping
 * one screen lets claims appear while Stage 2 is still running, which is both
 * better to watch and more honest about what is happening.
 */
export function VerifyScreen() {
  const { handoffId } = useParams<{ handoffId: string }>();
  const navigate = useNavigate();

  const store = useHandoffStore();
  const setClaims = store.setClaims;
  const setStep = store.setStep;
  const [remoteClaims, setRemoteClaims] = useState<ClaimDoc[] | null>(null);
  const [handoff, setHandoff] = useState<HandoffDoc | null>(null);

  /*
   * Phase 2 diagnostics, read straight from the store rather than threaded
   * through props: these describe how *this run* behaved, and the store already
   * holds exactly that. Destructuring them here keeps the drawer's prop shape
   * flat and means a new diagnostic does not require touching every layer
   * between the hook and the panel.
   */
  const parserEngine = store.parserEngine;
  const nano = store.nano;
  const parseAdvisory = store.parseAdvisory;

  const { canExport } = useOfflineCapabilities();

  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const selectedClaimId = useUiStore((s) => s.selectedClaimId);
  const openDrawer = useUiStore((s) => s.openDrawer);

  const offlineDemo = useAuthStore((s) => s.offlineDemo);
  const app = useMemo(() => getFirebaseApp(), []);
  const db = useMemo(() => getDb(app), [app]);

  /**
   * 3.3.1 — a 👍/👎 on one claim.
   *
   * FIRE-AND-FORGET BY DESIGN. The widget has already shown its confirmation by
   * the time this can fail; a rejected feedback write must not produce an error
   * banner over a results screen full of correct verdicts. The failure is
   * swallowed here and logged, and the schema's `userFeedback` simply stays
   * absent — which is the truthful state.
   *
   * The optimistic path matters for a second reason: `subscribeToClaims` is
   * already streaming, so the doc update re-renders the card with the new
   * feedback without any local state to keep in sync.
   */
  const submitFeedback = useCallback(
    async (
      claim: ClaimDoc,
      input: {
        sentiment: "positive" | "negative";
        reason: NegativeReason | null;
        detail: string | null;
      }
    ) => {
      /*
       * Analytics goes FIRST and is fire-and-forget. The event records the
       * user's intent at the moment they clicked; the Firestore write records
       * whether it persisted. Correlating the two is how a 👎 that never saved
       * becomes visible instead of invisible.
       *
       * Routed through the 3.3.3 catalog rather than a bespoke logger, so there
       * is one place that knows what an event is called and what it carries.
       */
      const analytics = createAnalyticsLayer(offlineDemo ? null : app);
      const shared = {
        verdict: (claim.verdict ?? "UNKNOWN") as VerdictLabel,
        claim_type: claim.claimType as ClaimTypeLabel,
        inference_source: claim.extractionSource as InferenceSourceLabel,
      };
      if (input.sentiment === "positive") {
        analytics.emit({ name: "verdict_feedback_positive", params: shared });
      } else {
        analytics.emit({
          name: "verdict_feedback_negative",
          params: {
            ...shared,
            feedback_category: (input.reason ?? "other") as FeedbackCategoryLabel,
          },
        });
      }

      try {
        await setClaimFeedback(db, {
          handoffId: claim.handoffId,
          claimId: claim.id,
          feedback: {
            sentiment: input.sentiment,
            reason: input.reason,
            detail: input.detail,
            at: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn("[proofline] feedback not saved", err);
      }
    },
    [app, db, offlineDemo]
  );

  useEffect(() => {
    if (!handoffId || handoffId === "pending") return;

    const unsubscribeClaims = subscribeToClaims(
      db,
      handoffId,
      (claims) => {
        if (claims.length === 0) return;
        setRemoteClaims(claims);
        setClaims(claims);
        if (claims.every((c) => c.verdict !== null)) setStep("complete");
      },
      (err) => console.warn("[proofline] claim listener", err)
    );

    const unsubscribeHandoff = subscribeToHandoff(db, handoffId, setHandoff, (err) =>
      console.warn("[proofline] handoff listener", err)
    );

    return () => {
      unsubscribeClaims();
      unsubscribeHandoff();
    };
  }, [db, handoffId, setClaims, setStep]);

  const claims = remoteClaims && remoteClaims.length > 0 ? remoteClaims : store.claims;
  const selectedClaim = claims.find((c) => c.id === selectedClaimId) ?? null;

  const counts = selectVerdictCounts(claims);
  const allClassified = claims.length > 0 && claims.every((c) => c.verdict !== null);

  /*
   * Onboarding, step 2 and step 3.
   *
   * Read straight from the store — the tour is a property of this session, and
   * threading it through props from HomeScreen would tie two screens together
   * for the sake of four booleans.
   */
  const onboarding = useOnboardingStore((s) => s.state);
  const onboardingNext = useOnboardingStore((s) => s.next);
  const onboardingSkip = useOnboardingStore((s) => s.skipNow);
  const onboardingFinish = useOnboardingStore((s) => s.finish);
  /*
   * Anchors measured by the overlay on the previous frame. Held in local state,
   * not the store: it changes on every reflow and is meaningless outside this
   * screen.
   */
  const [anchors, setAnchors] = useState<Set<string>>(() => new Set());

  const tourActive =
    onboarding.status === "in_progress" &&
    onboarding.path === "sample" &&
    isTourBeat(onboarding.beat);

  const tourQueue = resolveTourQueue({
    present: anchors,
    verdicts: coverageFromCounts(counts as unknown as Record<string, number>),
    drawerOpen,
  });

  /*
   * The queue is authoritative, not the stored beat.
   *
   * A resumed session may be parked on `tour-override` from a previous run, and
   * the current screen may have no drawer open and no contradiction. Snapping to
   * the first resolvable beat — rather than trusting the stored one — is what
   * stops the overlay rendering a coach mark with no target.
   */
  const tourBeat = tourQueue.includes(onboarding.beat) ? onboarding.beat : (tourQueue[0] ?? null);
  const processing = !allClassified && store.step !== "error";
  const contradictions = counts.CONTRADICTED;

  const handleOverride = async (
    claimId: string,
    verdict: Verdict,
    reason: string
  ): Promise<void> => {
    if (!handoffId) return;
    const claim = claims.find((c) => c.id === claimId);
    if (!claim) return;

    /*
     * Only the verdict, its source, the reasoning, and the correction flag are
     * written. The claim text, the abstraction and the parser counts are
     * untouched — an override is a disagreement about interpretation, not an
     * edit of the evidence. Firestore rules enforce the same boundary
     * server-side for anything that bypasses this function.
     */
    await updateClaimVerdict(db, {
      handoffId,
      claimId,
      verdict,
      reasoning:
        reason.trim() ||
        `Set by you, overriding ${claim.verdict?.toLowerCase() ?? "unclassified"}.`,
      verdictSource: "human_override",
      citedAtomIds: claim.citedAtomIds,
      originalVerdict: claim.originalVerdict ?? claim.verdict,
      humanCorrected: true,
    });

    await updateHandoffStatus(db, handoffId, "reviewed").catch(() => undefined);
    store.mergeClaim({ ...claim, verdict, humanCorrected: true });
  };

  return (
    <AppShell>
      <AnimatePresence mode="wait">
        {processing ? (
          <motion.div
            key="processing"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.25 }}
          >
            <h1 data-testid="processing-heading" className="text-xl font-semibold tracking-tight">
              Verifying handoff
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Reading your diff, extracting claims, and checking each one against the evidence.
            </p>

            <div className="mt-6 rounded-xl border border-white/10 bg-slate-900/40 p-5">
              <ProcessingStatus
                steps={store.steps}
                modelProgress={store.modelInitProgress}
                modelMessage={store.modelInitMessage}
                currentStep={store.step}
              />

              <div className="mt-5 border-t border-white/5 pt-3">
                <PrivacyIndicator
                  extractionSource={store.extractionSource}
                  escalationReason={store.escalationReason}
                />
              </div>

              {/*
                Step 2 of 3 (3.2.1) — first-run only. The hint follows the
                pipeline step rather than appearing on a timer, so it is always
                describing what is on screen at that moment.
              */}
              <ProcessingHint
                currentStep={store.step}
                seen={onboarding.seen}
                onSeen={(beat) => {
                  /*
                   * Mark seen WITHOUT advancing the beat.
                   *
                   * The processing hints are informational overlays on a screen
                   * the user does not control; advancing the step-3 tour cursor
                   * from here would skip a coach mark they have not seen.
                   */
                  const current = useOnboardingStore.getState().state;
                  if (!current.seen.includes(beat)) {
                    useOnboardingStore.setState({
                      state: { ...current, seen: [...current.seen, beat] },
                    });
                  }
                }}
              />
            </div>

            {/* Claims appear as soon as Stage 1 finishes, before verdicts land. */}
            {claims.length > 0 ? (
              <div className="mt-6 space-y-2.5">
                {claims.map((claim, index) => (
                  <ClaimCard
                    key={claim.id}
                    claim={claim}
                    index={index}
                    onOpenEvidence={() => openDrawer(claim.id)}
                    onFeedback={(input) => submitFeedback(claim, input)}
                  />
                ))}
              </div>
            ) : null}
          </motion.div>
        ) : (
          <motion.div
            key="results"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <div
              data-testid="screen-verify"
              data-step={store.step}
              className="flex flex-wrap items-start justify-between gap-3"
            >
              <div>
                <h1 className="text-xl font-semibold tracking-tight">
                  {store.step === "error" ? "Verification failed" : "Verification complete"}
                </h1>
                <p className="mt-1 text-sm text-slate-400">
                  {claims.length} claim{claims.length === 1 ? "" : "s"} verified
                  {contradictions > 0 ? (
                    <span className="text-rose-300">
                      {" "}
                      · {contradictions} contradiction{contradictions === 1 ? "" : "s"} found
                    </span>
                  ) : null}
                </p>
              </div>

              {/*
                Export is HIDDEN, not disabled, while offline (Phase 2.1.5).
                A disabled button implies "not yet"; this is "not until you
                reconnect", and the banner above already says so. Showing a
                permanently disabled control next to a working one invites
                clicking it to find out why.
              */}
              {allClassified && canExport ? (
                <button
                  type="button"
                  data-testid="btn-export"
                  onClick={() => navigate(`/export/${handoffId}`)}
                  className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-400"
                >
                  Export handoff →
                </button>
              ) : null}
            </div>

            {store.step === "error" ? (
              <div className="mt-5 rounded-lg bg-rose-500/10 px-4 py-3 text-sm text-rose-200 ring-1 ring-rose-500/25">
                {store.error ?? "Something went wrong."}
                <button
                  type="button"
                  onClick={() => {
                    store.reset();
                    navigate("/", { replace: true });
                  }}
                  className="ml-3 underline decoration-dotted underline-offset-2"
                >
                  Start over
                </button>
              </div>
            ) : null}

            <div className="mt-5 flex flex-wrap gap-2">
              {(
                [
                  ["SUPPORTED", counts.SUPPORTED],
                  ["CONTRADICTED", counts.CONTRADICTED],
                  ["UNSUPPORTED", counts.UNSUPPORTED],
                  ["STALE", counts.STALE],
                  ["UNKNOWN", counts.UNKNOWN],
                ] as const
              )
                .filter(([, n]) => n > 0)
                .map(([verdict, count]) => (
                  <span
                    key={verdict}
                    className="rounded-full bg-white/5 px-2.5 py-1 text-[11px] text-slate-400 ring-1 ring-white/10"
                  >
                    {count} {verdict.toLowerCase()}
                  </span>
                ))}
            </div>

            {tourActive && tourBeat ? (
              <TourOverlay
                beat={tourBeat}
                onFoundAnchors={setAnchors}
                onNext={() => {
                  /*
                   * Advance against the RESOLVED queue. Passing it in means a
                   * beat whose target disappeared between measurement and click
                   * is skipped rather than pointing at nothing.
                   */
                  const remaining = tourQueue.filter((b) => !onboarding.seen.includes(b));
                  const after = remaining.indexOf(tourBeat);
                  const nextBeat = remaining[after + 1];
                  if (nextBeat === undefined) {
                    onboardingFinish();
                  } else {
                    onboardingNext(tourQueue);
                  }
                }}
                onSkip={onboardingSkip}
              />
            ) : null}

            {/*
              The closer (step 3's closing CTA) appears only once the tour is
              over. Rendering it underneath the last coach mark would put two
              competing calls to action on screen.
            */}
            {onboarding.status === "completed" && onboarding.path === "sample" ? (
              <TourCloser
                onStart={() => {
                  navigate("/", { replace: true });
                  useOnboardingStore.getState().reset();
                }}
              />
            ) : null}

            {claims.length === 0 ? (
              <div className="mt-5 rounded-xl border border-white/10 bg-slate-900/40 p-8 text-center">
                <p className="text-sm text-slate-300">No verifiable claims were found.</p>
                <p className="mt-1 text-xs text-slate-500">
                  The handoff contained no assertion about the state of the code. That is a valid
                  result.
                </p>
              </div>
            ) : (
              <div className="mt-5 space-y-2.5">
                {claims.map((claim, index) => (
                  <ClaimCard
                    key={claim.id}
                    claim={claim}
                    index={index}
                    onOpenEvidence={() => openDrawer(claim.id)}
                    onFeedback={(input) => submitFeedback(claim, input)}
                  />
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {drawerOpen && selectedClaim ? (
        <EvidenceDrawer
          claim={selectedClaim}
          atoms={handoff?.evidenceAtoms ?? []}
          abstraction={{
            notes: handoff?.abstractionNotes ?? [],
            summary: handoff?.abstractionSummary ?? "",
            confidence: handoff?.abstractionConfidence ?? 0,
          }}
          /*
           * Phase 2.1 — degradation is shown where the evidence is, not in a
           * toast that disappears. The drawer is the one place a judge is
           * already reading carefully.
           */
          diagnostics={{
            parserEngine: parserEngine ?? null,
            nano: nano ? { state: nano.state, label: nano.label, detail: nano.detail } : null,
            advisories: parseAdvisory.map((issue) => ({
              code: issue.code,
              ...messageFor(issue.code),
            })),
          }}
          onOverride={handleOverride}
        />
      ) : null}
    </AppShell>
  );
}
