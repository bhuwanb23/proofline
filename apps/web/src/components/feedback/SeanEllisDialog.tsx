import { SURVEY_OPTIONS, type SurveyOption } from "@proofline/beta-metrics";
import { useEffect, useRef, useState } from "react";

/**
 * 4.6.2 — the Sean Ellis modal.
 *
 * ── THE COPY IS THE INSTRUMENT ────────────────────────────────────────────
 *
 * The question is asked verbatim. Every softener that makes it friendlier — "How
 * useful is Proofline to you?", "Would you recommend it?" — measures something
 * else. The number this produces is only comparable to the published 40% bar if
 * the question is the one those numbers were measured with, so the wording is
 * fixed and any rewording is a new instrument needing a new tag.
 *
 * ── WHY THE OPTIONS ARE IN THIS ORDER ─────────────────────────────────────
 *
 * Very → Somewhat → Not → No longer use. The last option is deliberately
 * adjacent to "Not disappointed" rather than separated, because a user who has
 * drifted away should find their answer quickly instead of scrolling past three
 * options that do not describe them and picking the nearest one.
 *
 * ── WHY THERE IS NO CLOSE BUTTON, BUT Esc WORKS ───────────────────────────
 *
 * A modal with no escape at all gets answered carelessly to make it go away,
 * which is worse than no answer. Esc dismisses without recording anything, so
 * an unanswered dismissal is distinguishable from `no_longer_use` — the two
 * would otherwise both mean "did not say very disappointed", and the first is
 * not a data point at all.
 */
export function SeanEllisDialog({
  onAnswer,
  onDismiss,
}: {
  onAnswer: (answer: SurveyOption) => Promise<void> | void;
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [chosen, setChosen] = useState<SurveyOption | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
  }, []);

  /* Esc closes natively; the dialog must also record that it was dismissed. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handle = () => onDismiss();
    el.addEventListener("cancel", handle);
    return () => el.removeEventListener("cancel", handle);
  }, [onDismiss]);

  const submit = async () => {
    if (!chosen) return;
    setSaving(true);
    try {
      await onAnswer(chosen);
      ref.current?.close();
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={ref}
      data-testid="sean-ellis-dialog"
      aria-labelledby="sean-ellis-question"
      className="w-[min(30rem,92vw)] rounded-lg bg-slate-900 p-5 text-slate-200 ring-1 ring-white/10 backdrop:bg-black/60"
    >
      <h2 id="sean-ellis-question" className="text-base font-semibold leading-snug">
        How would you feel if you could no longer use Proofline?
      </h2>

      <fieldset className="mt-4 space-y-2 border-0 p-0">
        <legend className="sr-only">Choose one answer</legend>
        {SURVEY_OPTIONS.map((option) => (
          <label
            key={option.id}
            className="flex cursor-pointer items-start gap-2 rounded-md p-2 text-sm ring-1 ring-white/5 hover:bg-white/5 has-[:checked]:bg-white/10 has-[:checked]:ring-white/20"
          >
            <input
              type="radio"
              name="sean-ellis"
              value={option.id}
              checked={chosen === option.id}
              onChange={() => setChosen(option.id)}
              className="mt-0.5 accent-sky-400"
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            ref.current?.close();
            onDismiss();
          }}
          className="rounded-md px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!chosen || saving}
          className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40"
        >
          {saving ? "Sending…" : "Submit"}
        </button>
      </div>
    </dialog>
  );
}
