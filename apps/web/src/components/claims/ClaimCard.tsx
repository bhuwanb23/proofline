import type { NegativeReason } from "@proofline/beta-metrics";
import type { ClaimDoc } from "@proofline/shared-types";
import { AnimatePresence, motion } from "motion/react";
import { VerdictFeedback } from "../feedback/VerdictFeedback";
import { SourceBadge } from "./SourceBadge";
import { ClassifyingBadge, VerdictBadge } from "./VerdictBadge";

/**
 * One claim, every state it can be in.
 *
 * The verdict badge animates from spinner to badge as its individual
 * classification promise resolves — scale 0.8 → 1.0, opacity 0 → 1, 200 ms.
 * That is not decoration: five badges arriving one at a time is what makes it
 * visibly true that five separate cloud calls are in flight, instead of one
 * batch operation that could be anything.
 */
export function ClaimCard({
  claim,
  index,
  onOpenEvidence,
  onFeedback,
  nudge = false,
}: {
  claim: ClaimDoc;
  index: number;
  onOpenEvidence: () => void;
  /**
   * 4.2.2 — this is the ONE claim the first-contradiction affordance points at.
   *
   * Decided by `pickContradictionNudge` in the screen, not computed here: it
   * depends on every claim in the handoff, and a card that decided it from its
   * own props would put the nudge on every contradiction.
   */
  nudge?: boolean;
  onFeedback: (input: {
    sentiment: "positive" | "negative";
    reason: NegativeReason | null;
    detail: string | null;
  }) => Promise<void> | void;
}) {
  const classifying = claim.verdict === null;
  /*
   * Feedback is only offered once a verdict exists.
   *
   * Deliberately NOT offered during classification: "was this verdict accurate"
   * under a spinner invites the one answer that is always wrong, and 3.3.1's
   * whole value is a signal about verdicts rather than about waiting.
   */
  const showFeedback = !classifying;

  return (
    <article
      /*
       * Phase 2.6.4 test hooks.
       *
       * `data-status` is the assertion target the spec names explicitly —
       * waiting for `[data-testid="claim-card"][data-status="classified"]` to
       * reach the expected count is how an E2E test waits for AI work WITHOUT a
       * fixed sleep. A `waitForTimeout(5000)` would either be too short on a slow
       * model call (flaky) or waste time on every run (slow), and it would not
       * tell anyone how long processing actually took.
       *
       * `data-claim-id` lets a test open a specific claim's drawer without
       * depending on render order.
       */
      data-testid="claim-card"
      data-claim-id={claim.id}
      data-status={classifying ? "classifying" : "classified"}
      data-verdict={claim.verdict ?? "pending"}
      className={`group rounded-xl border p-4 transition-colors ${
        classifying
          ? "border-white/5 bg-slate-900/30"
          : "border-white/10 bg-slate-900/50 hover:border-white/20"
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-slate-600">#{index + 1}</span>
            <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-500">
              {claim.claimType.replace(/_/g, " ")}
            </span>
          </div>

          <p className="text-sm leading-relaxed text-slate-100">&ldquo;{claim.text}&rdquo;</p>

          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={classifying ? "pending" : "done"}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className={`mt-2 text-xs leading-relaxed ${
                classifying ? "text-slate-600" : "text-slate-400"
              }`}
            >
              {classifying ? "Analyzing evidence…" : claim.verdictReasoning}
            </motion.p>
          </AnimatePresence>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={claim.verdict ?? "classifying"}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
            >
              {claim.verdict ? (
                /*
                 * Onboarding anchors (3.2.1 step 3).
                 *
                 * `verdict-contradicted` is the preferred target for the first
                 * coach mark — a red badge on a real claim is the most
                 * persuasive thing on the screen. `verdict-any` is the fallback
                 * used when this handoff produced no contradiction, so the
                 * overlay can still explain the colour language instead of
                 * pointing at nothing.
                 *
                 * Every matching card carries the anchor, and the tour resolves
                 * it with `querySelector`, which returns the first in DOM order —
                 * i.e. the first contradicted claim on the page, which is the
                 * right one to point at. Marking only index 0 would fail on a
                 * handoff whose only contradiction is claim four.
                 */
                <span
                  data-onboarding={
                    claim.verdict === "CONTRADICTED"
                      ? "verdict-contradicted"
                      : index === 0
                        ? "verdict-any"
                        : undefined
                  }
                  className={nudge ? "relative inline-flex" : undefined}
                >
                  {nudge ? (
                    /*
                     * The pulsing ring: 4.2.2's "make them look at the first
                     * contradiction", without the modal that fire.
                     *
                     * `absolute inset-0` + `animate-ping` on a bounded span
                     * rather than on the badge itself, so the badge's own colour
                     * transition is untouched. `pointer-events-none` because
                     * this is decoration over a click target.
                     */
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -inset-1 animate-ping rounded-md ring-2 ring-red-400/40"
                      style={{ animationDuration: "2.4s" }}
                    />
                  ) : null}
                  <VerdictBadge verdict={claim.verdict} corrected={claim.humanCorrected} />
                </span>
              ) : (
                <ClassifyingBadge />
              )}
            </motion.div>
          </AnimatePresence>

          {/* Onboarding anchor (3.2.1 overlay 3) — the "where did AI run" badge. */}
          <span data-onboarding={index === 0 ? "source-badges" : undefined}>
            <SourceBadge source={claim.extractionSource} size="sm" />
          </span>
        </div>
      </div>

      {claim.humanCorrected && claim.originalVerdict ? (
        <p className="mt-2.5 border-t border-white/5 pt-2 text-[11px] text-violet-300/80">
          ✏️ Manually reviewed — model originally said {claim.originalVerdict.toLowerCase()}.
        </p>
      ) : null}

      <button
        type="button"
        data-onboarding={index === 0 ? "view-evidence" : undefined}
        onClick={onOpenEvidence}
        disabled={classifying}
        className="mt-2.5 text-[11px] text-slate-500 transition enabled:hover:text-sky-400 disabled:opacity-40"
      >
        View evidence →
      </button>

      {showFeedback ? (
        <VerdictFeedback current={claim.userFeedback?.sentiment ?? null} onSubmit={onFeedback} />
      ) : null}
    </article>
  );
}
