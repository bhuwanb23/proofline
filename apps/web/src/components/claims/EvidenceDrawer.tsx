import type { ClaimDoc, Verdict } from "@proofline/shared-types";
import { VERDICTS } from "@proofline/shared-types";
import { useEffect, useRef } from "react";
import { useUiStore } from "../../store/uiStore";
import { SourceBadge } from "./SourceBadge";
import { VerdictBadge } from "./VerdictBadge";

/**
 * Evidence drawer.
 *
 * The claims list tells you what the model concluded. This panel is where the
 * conclusion is justified: the exact evidence statements the deterministic
 * parser produced, which of them the juror cited, and one click to disagree.
 *
 * The override sits here rather than on the card because a human should have to
 * look at the evidence before changing a verdict — the whole product exists to
 * stop verdicts being asserted without evidence.
 */
export function EvidenceDrawer({
  claim,
  atoms,
  onOverride,
}: {
  claim: ClaimDoc | null;
  atoms: { id: string; statement: string; kind: string }[];
  onOverride: (claimId: string, verdict: Verdict) => Promise<void> | void;
}) {
  const open = useUiStore((s) => s.drawerOpen);
  const closeDrawer = useUiStore((s) => s.closeDrawer);
  const ref = useRef<HTMLDialogElement>(null);

  /* Native <dialog>: Esc closes, focus is trapped, the page behind is inert. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && claim && !el.open) el.showModal();
    if ((!open || !claim) && el.open) el.close();
  }, [open, claim]);

  if (!claim) return null;

  const cited = new Set(claim.citedAtomIds);
  const relevant = atoms.filter(
    (atom) => cited.has(atom.id) || atom.kind.startsWith("test") || atom.kind.startsWith("diff")
  );

  return (
    <dialog
      ref={ref}
      aria-label="Evidence for this claim"
      onClose={closeDrawer}
      className="m-0 ml-auto h-full max-h-none w-full max-w-md overflow-y-auto border-l border-white/10 bg-slate-900 p-6 text-slate-300 backdrop:bg-slate-950/60 backdrop:backdrop-blur-sm"
    >
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-slate-500">Evidence</p>
          <h2 className="mt-1 text-sm leading-relaxed text-slate-200">
            &ldquo;{claim.text}&rdquo;
          </h2>
        </div>
        <button
          type="button"
          onClick={closeDrawer}
          aria-label="Close evidence panel"
          className="rounded-md px-2 py-1 text-slate-400 ring-1 ring-white/10 hover:bg-white/5"
        >
          ✕
        </button>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : null}
        <SourceBadge source={claim.extractionSource} stage="extraction" />
        <span className="rounded-full bg-white/5 px-2.5 py-1 text-xs text-slate-400 ring-1 ring-white/10">
          Judged in cloud
        </span>
      </div>

      <section className="mb-5">
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
          Why this verdict
        </h3>
        <p className="rounded-lg bg-white/5 p-3 text-sm leading-relaxed text-slate-300">
          {claim.verdictReasoning}
        </p>
        {claim.humanCorrected && claim.originalVerdict ? (
          <p className="mt-2 text-[11px] text-amber-300/80">
            Originally {claim.originalVerdict.toLowerCase()} — changed by you.
          </p>
        ) : null}
      </section>

      <section className="mb-6">
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
          Evidence from the parser
        </h3>
        <p className="mb-2 text-[11px] leading-relaxed text-slate-500">
          Every line below was produced by deterministic code reading your inputs. The model can
          cite these but cannot create them.
        </p>
        <ul className="space-y-1.5">
          {relevant.map((atom) => (
            <li
              key={atom.id}
              className={`rounded-md px-3 py-2 text-xs leading-relaxed ring-1 ${
                cited.has(atom.id)
                  ? "bg-sky-500/5 text-sky-100 ring-sky-500/25"
                  : "bg-white/[0.03] text-slate-400 ring-white/5"
              }`}
            >
              <span className="mr-1.5 font-mono text-[10px] text-slate-500">{atom.id}</span>
              {atom.statement}
              {cited.has(atom.id) ? (
                <span className="ml-1.5 text-[10px] text-sky-400">cited</span>
              ) : null}
            </li>
          ))}
          {relevant.length === 0 ? (
            <li className="rounded-md bg-white/[0.03] px-3 py-2 text-xs text-slate-500 ring-1 ring-white/5">
              No matching evidence was extracted from the provided diff or test output.
            </li>
          ) : null}
        </ul>
      </section>

      <section>
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
          Override this verdict
        </h3>
        <p className="mb-2 text-[11px] leading-relaxed text-slate-500">
          Your correction is recorded as a human override — the model&rsquo;s original verdict is
          kept, and the export notes both.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {VERDICTS.map((verdict) => (
            <button
              key={verdict}
              type="button"
              disabled={claim.verdict === verdict}
              onClick={() => void onOverride(claim.id, verdict)}
              className="rounded-md bg-white/5 px-3 py-2 text-xs text-slate-300 ring-1 ring-white/10 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {verdict.charAt(0) + verdict.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </section>
    </dialog>
  );
}
