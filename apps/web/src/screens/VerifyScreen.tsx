import {
  getDb,
  getFirebaseApp,
  subscribeToClaims,
  subscribeToHandoff,
  updateClaimVerdict,
  updateHandoffStatus,
} from "@proofline/firebase-layer";
import type { ClaimDoc, HandoffDoc, Verdict } from "@proofline/shared-types";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ClaimCard } from "../components/claims/ClaimCard";
import { EvidenceDrawer } from "../components/claims/EvidenceDrawer";
import { ProcessingStatus } from "../components/handoff/ProcessingStatus";
import { AppShell } from "../components/layout/AppShell";
import { selectVerdictCounts, useHandoffStore } from "../store/handoffStore";
import { useUiStore } from "../store/uiStore";

/**
 * Verify screen — lives through the whole run.
 *
 * Deliberately ONE screen for processing and results rather than two. Claims
 * appear as soon as Stage 1 finishes and their badges fill in as Stage 2
 * resolves them, so the user watches the work happen instead of watching a
 * spinner and then a finished page. Two screens would force a meaningless
 * transition at the exact moment something interesting is on screen.
 */
export function VerifyScreen() {
  const { handoffId } = useParams<{ handoffId: string }>();
  const navigate = useNavigate();
  const store = useHandoffStore();
  const setClaims = store.setClaims;
  const setStep = store.setStep;

  const [remoteClaims, setRemoteClaims] = useState<ClaimDoc[] | null>(null);
  const [handoff, setHandoff] = useState<HandoffDoc | null>(null);
  const openDrawer = useUiStore((s) => s.openDrawer);
  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const selectedClaimId = useUiStore((s) => s.selectedClaimId);

  const app = useMemo(() => getFirebaseApp(), []);
  const db = useMemo(() => getDb(app), [app]);

  /* Remote claims are authoritative once they exist; the local store is a
     live mirror so the first badge appears without waiting for a round-trip. */
  useEffect(() => {
    if (!handoffId || handoffId === "pending") return;
    const unsubClaims = subscribeToClaims(
      db,
      handoffId,
      (claims) => {
        setRemoteClaims(claims);
        if (claims.length > 0) {
          setClaims(claims);
          if (claims.every((c) => c.verdict !== null)) {
            setStep("complete");
          }
        }
      },
      (err) => console.warn("[proofline] claim listener", err)
    );

    const unsubHandoff = subscribeToHandoff(
      db,
      handoffId,
      (doc) => setHandoff(doc),
      (err) => console.warn("[proofline] handoff listener", err)
    );

    return () => {
      unsubClaims();
      unsubHandoff();
    };
  }, [db, handoffId, setClaims, setStep]);

  const claims = remoteClaims && remoteClaims.length > 0 ? remoteClaims : store.claims;
  const selectedClaim = claims.find((c) => c.id === selectedClaimId) ?? null;
  const counts = selectVerdictCounts(claims);
  const allClassified = claims.length > 0 && claims.every((c) => c.verdict !== null);

  const handleOverride = async (claimId: string, verdict: Verdict) => {
    if (!handoffId) return;
    const claim = claims.find((c) => c.id === claimId);
    if (!claim) return;

    await updateClaimVerdict(db, {
      handoffId,
      claimId,
      verdict,
      reasoning: `Set by you from ${claim.verdict?.toLowerCase() ?? "unclassified"} after reviewing the evidence.`,
      verdictSource: "human_override",
      citedAtomIds: claim.citedAtomIds,
      originalVerdict: claim.originalVerdict ?? claim.verdict,
      humanCorrected: true,
    });

    await updateHandoffStatus(db, handoffId, "reviewed").catch(() => undefined);
    store.mergeClaim({ ...claim, verdict, humanCorrected: true });
  };

  // Atoms come from the handoff document, where the parser's output was
  // persisted. They are safe to store: counts, module names and fixed
  // statements, never source. Re-deriving them here would need the raw diff,
  // which is exactly what the product promises not to keep.
  const atoms = handoff?.evidenceAtoms ?? [];

  const processing = !allClassified && store.step !== "error";

  return (
    <AppShell>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {processing ? "Verifying handoff" : "Verification complete"}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {claims.length} claim{claims.length === 1 ? "" : "s"} found
            {store.extractionSource
              ? ` · extracted ${store.extractionSource === "on_device" ? "on-device" : "in cloud"}`
              : ""}
          </p>
        </div>

        {allClassified ? (
          <button
            type="button"
            onClick={() => navigate(`/export/${handoffId}`)}
            className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-400"
          >
            Export report →
          </button>
        ) : null}
      </div>

      {store.step === "error" ? (
        <div className="mb-5 rounded-lg bg-rose-500/10 px-4 py-3 text-sm text-rose-200 ring-1 ring-rose-500/25">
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

      {processing ? (
        <div className="mb-6 rounded-xl border border-white/10 bg-slate-900/40 p-5">
          <ProcessingStatus
            steps={store.steps}
            modelProgress={store.modelInitProgress}
            modelMessage={store.modelInitMessage}
            currentStep={store.step}
          />
        </div>
      ) : null}

      {claims.length === 0 && !processing ? (
        <div className="rounded-xl border border-white/10 bg-slate-900/40 p-8 text-center">
          <p className="text-sm text-slate-300">No verifiable claims were found in this handoff.</p>
          <p className="mt-1 text-xs text-slate-500">
            That is a valid result — the text contained no assertion about the state of the code.
          </p>
        </div>
      ) : null}

      {claims.length > 0 ? (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            {(
              [
                ["CONTRADICTED", counts.CONTRADICTED],
                ["UNSUPPORTED", counts.UNSUPPORTED],
                ["STALE", counts.STALE],
                ["UNKNOWN", counts.UNKNOWN],
                ["SUPPORTED", counts.SUPPORTED],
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

          <div className="space-y-2.5">
            {claims.map((claim, index) => (
              <ClaimCard
                key={claim.id}
                claim={claim}
                index={index}
                onOpenEvidence={() => openDrawer(claim.id)}
              />
            ))}
          </div>
        </>
      ) : null}

      {drawerOpen ? (
        <EvidenceDrawer claim={selectedClaim} atoms={atoms} onOverride={handleOverride} />
      ) : null}
    </AppShell>
  );
}
