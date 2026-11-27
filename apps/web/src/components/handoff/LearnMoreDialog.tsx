import { useEffect, useRef } from "react";
import { DEFAULT_ON_DEVICE_BUDGET_CHARS } from "../../lib/truncation";
import { useUiStore } from "../../store/uiStore";

/**
 * Explains the on-device context limit and what happens at the boundary.
 *
 * Worth its own surface: the limit is a real product constraint, and stating
 * it plainly is more convincing than pretending the model has unlimited
 * context. A tool that says "here is exactly where I stop being able to see
 * your code" is more trustworthy than one that never mentions it.
 */
export function LearnMoreDialog() {
  const open = useUiStore((s) => s.learnMoreOpen);
  const setOpen = useUiStore((s) => s.setLearnMoreOpen);
  const ref = useRef<HTMLDialogElement>(null);

  /*
   * A native <dialog> gets Esc-to-close, focus trapping, and inertness of the
   * background for free. A div with a click handler gets none of that, and the
   * hand-rolled version fails keyboard users on all three counts.
   */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label="About on-device processing"
      onClose={() => setOpen(false)}
      className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl border border-white/10 bg-slate-900 p-6 text-sm leading-relaxed text-slate-300 backdrop:bg-slate-950/70 backdrop:backdrop-blur-sm"
    >
      <h2 className="text-base font-semibold text-slate-100">How the on-device limit works</h2>

      <p className="mt-3">
        Gemini Nano runs locally in Chrome and has a small context window — roughly{" "}
        {DEFAULT_ON_DEVICE_BUDGET_CHARS.toLocaleString()} characters of input. Exact token counts
        cannot be measured reliably in hybrid mode, because the on-device and cloud models tokenise
        differently, so Proofline budgets in characters and says so.
      </p>

      <h3 className="mt-5 font-medium text-slate-200">What gets trimmed first</h3>
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-slate-400">
        <li>The test log, keeping the summary counts and failure names.</li>
        <li>
          The diff, cut only at file boundaries — never mid-hunk, because a half-hunk reads as a
          complete change and produces confident nonsense.
        </li>
        <li>Your handoff text is the last thing shortened.</li>
      </ol>

      <h3 className="mt-5 font-medium text-slate-200">If it still does not fit</h3>
      <p className="mt-2">
        That run moves to the cloud and says so before it starts. The cloud tier receives only the
        extracted claim and evidence that deterministic code already minted — never your diff or
        test output.
      </p>

      <h3 className="mt-5 font-medium text-slate-200">Why truncation caps verdicts</h3>
      <p className="mt-2">
        A truncated diff can prove that something <em>is</em> present. It cannot prove something is
        absent, because absence might simply live in the part that was cut. Claims that depend on
        absence resolve to <span className="text-slate-200">UNKNOWN</span> rather than{" "}
        <span className="text-slate-200">UNSUPPORTED</span>.
      </p>

      <button
        type="button"
        onClick={() => setOpen(false)}
        className="mt-6 w-full rounded-lg bg-white/5 px-4 py-2 text-slate-200 ring-1 ring-white/10 hover:bg-white/10"
      >
        Close
      </button>
    </dialog>
  );
}
