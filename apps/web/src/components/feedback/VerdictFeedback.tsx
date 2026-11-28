import {
  MAX_FEEDBACK_DETAIL_CHARS,
  NEGATIVE_REASONS,
  type NegativeReason,
  normalizeVerdictFeedback,
} from "@proofline/beta-metrics";
import { useState } from "react";

/**
 * The 👍/👎 widget under a verdict (spec 3.3.1).
 *
 * ── WHY THIS COMPONENT OWNS NO STATE MACHINE ───────────────────────────────
 *
 * It is deliberately dumb: it renders, it calls back, and the parent decides
 * what a click means. The interesting logic — what a 👎 is allowed to mean, and
 * that it is NOT an accuracy label — lives in `@proofline/beta-metrics` where it
 * is unit-tested without a DOM. This file has no branching worth testing beyond
 * "does the follow-up appear".
 *
 * ── THE FRICTION ASYMMETRY ─────────────────────────────────────────────────
 *
 * 👍 is one click and no follow-up. 👎 opens four radio buttons and an optional
 * textarea, which is strictly more work at the exact moment the user is
 * annoyed. The spec asks for this and it is the right call, but it is worth
 * naming why: the four reasons are what turn "this felt wrong" into something
 * triageable, and a bare 👎 count is a number with no diagnosis. The textarea is
 * optional precisely so the extra cost stays at one click.
 */

export interface VerdictFeedbackProps {
  /** Already-submitted sentiment, if any. */
  current: "positive" | "negative" | null;
  onSubmit: (input: {
    sentiment: "positive" | "negative";
    reason: NegativeReason | null;
    detail: string | null;
  }) => Promise<void> | void;
}

const REASON_LABELS: Record<NegativeReason, string> = {
  verdict_incorrect: "Verdict was incorrect",
  evidence_insufficient: "The evidence didn't support this verdict",
  claim_extraction: "The claim was extracted incorrectly",
  other: "Something else",
};

export function VerdictFeedback({ current, onSubmit }: VerdictFeedbackProps) {
  const [stage, setStage] = useState<"idle" | "followup" | "sent">(current ? "sent" : "idle");
  const [reason, setReason] = useState<NegativeReason | null>(null);
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (input: Parameters<VerdictFeedbackProps["onSubmit"]>[0]) => {
    /*
     * NO LOCAL VALIDATION OF THE SENTIMENT is duplicated here — `normalize` in
     * the metrics package is the single definition, and it is the same function
     * the aggregation tests exercise. Calling it here keeps the widget and the
     * metric from disagreeing about what a valid 👎 is.
     */
    const normalized = normalizeVerdictFeedback(
      { sentiment: input.sentiment, reason: input.reason, detail: input.detail },
      new Date().toISOString()
    );
    if (!normalized.ok) return;
    setBusy(true);
    try {
      await onSubmit(input);
      setStage("sent");
    } finally {
      setBusy(false);
    }
  };

  if (stage === "sent") {
    return (
      <p
        data-testid="verdict-feedback-thanks"
        className="mt-2.5 border-t border-white/5 pt-2 text-[11px] text-slate-500"
      >
        {current === "negative" || reason
          ? "Noted — this helps us improve. Your correction has been saved."
          : "Thanks for the feedback"}
      </p>
    );
  }

  if (stage === "followup") {
    return (
      <div
        data-testid="verdict-feedback-followup"
        className="mt-2.5 border-t border-white/5 pt-2.5"
      >
        <p className="text-[11px] font-medium text-slate-400">What was wrong?</p>

        <fieldset className="mt-1.5 space-y-1">
          <legend className="sr-only">Why was this verdict wrong?</legend>
          {NEGATIVE_REASONS.map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400 hover:text-slate-300"
            >
              <input
                type="radio"
                name="feedback-reason"
                value={option}
                checked={reason === option}
                onChange={() => setReason(option)}
                data-testid={`feedback-reason-${option}`}
                className="h-3 w-3 accent-sky-500"
              />
              {REASON_LABELS[option]}
            </label>
          ))}
        </fieldset>

        <label htmlFor="feedback-detail" className="mt-2 block text-[11px] text-slate-500">
          Optional: tell us more
        </label>
        <textarea
          id="feedback-detail"
          data-testid="feedback-detail"
          value={detail}
          onChange={(e) => setDetail(e.target.value.slice(0, MAX_FEEDBACK_DETAIL_CHARS))}
          rows={2}
          maxLength={MAX_FEEDBACK_DETAIL_CHARS}
          className="mt-1 w-full resize-none rounded border border-white/10 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-sky-500/50"
        />

        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            data-testid="feedback-submit"
            disabled={!reason || busy}
            onClick={() => send({ sentiment: "negative", reason, detail: detail || null })}
            className="rounded bg-sky-500 px-2.5 py-1 text-[11px] font-medium text-white transition enabled:hover:bg-sky-400 disabled:opacity-40"
          >
            {busy ? "Saving…" : "Submit"}
          </button>
          <button
            type="button"
            onClick={() => setStage("idle")}
            className="text-[11px] text-slate-600 hover:text-slate-400"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2.5 flex items-center gap-2 border-t border-white/5 pt-2">
      <span className="text-[11px] text-slate-500">Was this verdict accurate?</span>
      <button
        type="button"
        data-testid="feedback-up"
        aria-label="This verdict was accurate"
        onClick={() => send({ sentiment: "positive", reason: null, detail: null })}
        className="rounded px-1.5 py-0.5 text-[12px] text-slate-500 transition hover:bg-emerald-500/10 hover:text-emerald-300"
      >
        <Thumb up />
      </button>
      <button
        type="button"
        data-testid="feedback-down"
        aria-label="This verdict was inaccurate"
        onClick={() => setStage("followup")}
        className="rounded px-1.5 py-0.5 text-[12px] text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-300"
      >
        <Thumb />
      </button>
    </div>
  );
}

/**
 * Inline SVG thumbs, never emoji.
 *
 * The container has no emoji font (`fc-list emoji` returns nothing), and this is
 * the same failure that made two onboarding steps unreadable in 3.2 — a 👍 that
 * renders as a hollow box in a feedback widget is worse than no icon, because
 * the user cannot tell which button they are pressing.
 */
function Thumb({ up = false }: { up?: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: up ? "none" : "rotate(180deg)" }}
    >
      <path d="M7 22V11l5-9a2.5 2.5 0 0 1 2.5 2.5V10h4.6a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.9 22H7z" />
      <path d="M7 11H4v11h3" />
    </svg>
  );
}
