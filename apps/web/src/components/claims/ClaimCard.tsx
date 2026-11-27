import type { ClaimDoc } from "@proofline/shared-types";
import { AnimatePresence, motion } from "motion/react";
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
}: {
  claim: ClaimDoc;
  index: number;
  onOpenEvidence: () => void;
}) {
  const classifying = claim.verdict === null;

  return (
    <article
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
                <VerdictBadge verdict={claim.verdict} corrected={claim.humanCorrected} />
              ) : (
                <ClassifyingBadge />
              )}
            </motion.div>
          </AnimatePresence>

          <SourceBadge source={claim.extractionSource} size="sm" />
        </div>
      </div>

      {claim.humanCorrected && claim.originalVerdict ? (
        <p className="mt-2.5 border-t border-white/5 pt-2 text-[11px] text-violet-300/80">
          ✏️ Manually reviewed — model originally said {claim.originalVerdict.toLowerCase()}.
        </p>
      ) : null}

      <button
        type="button"
        onClick={onOpenEvidence}
        disabled={classifying}
        className="mt-2.5 text-[11px] text-slate-500 transition enabled:hover:text-sky-400 disabled:opacity-40"
      >
        View evidence →
      </button>
    </article>
  );
}
