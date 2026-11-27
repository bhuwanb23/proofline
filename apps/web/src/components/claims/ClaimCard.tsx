import type { ClaimDoc } from "@proofline/shared-types";
import { SourceBadge } from "./SourceBadge";
import { ClassifyingBadge, VerdictBadge } from "./VerdictBadge";

export function ClaimCard({
  claim,
  onOpenEvidence,
  index,
}: {
  claim: ClaimDoc;
  onOpenEvidence: () => void;
  index: number;
}) {
  return (
    <button
      type="button"
      onClick={onOpenEvidence}
      className="group w-full rounded-lg border border-white/10 bg-slate-900/40 p-4 text-left transition hover:border-white/20 hover:bg-slate-900/70"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="font-mono text-[11px] text-slate-600">#{index + 1}</span>
            <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-500">
              {claim.claimType.replace(/_/g, " ")}
            </span>
            {claim.humanCorrected ? (
              <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300 ring-1 ring-amber-500/25">
                corrected
              </span>
            ) : null}
          </div>

          <p className="text-sm leading-relaxed text-slate-200">&ldquo;{claim.text}&rdquo;</p>

          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-500">
            {claim.verdictReasoning}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          {claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : <ClassifyingBadge />}
          <SourceBadge source={claim.extractionSource} size="sm" stage="extract" />
        </div>
      </div>

      <span className="mt-2 inline-block text-[11px] text-slate-600 transition group-hover:text-sky-400">
        View evidence →
      </span>
    </button>
  );
}
