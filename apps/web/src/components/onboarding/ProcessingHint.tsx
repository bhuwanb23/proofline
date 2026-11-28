import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import type { OnboardingBeat } from "../../lib/onboarding/state";
import { type PROCESSING_HINTS, hintForStep } from "../../lib/onboarding/tour";

/**
 * Step 2 of 3 — the tooltips shown during the first run.
 *
 * WHY THESE EXIST AT ALL
 *
 * The product's two hardest claims to believe are "your code never leaves the
 * browser" and "the AI does not invent the test counts". Both are true, both are
 * architectural, and neither is visible on screen. A user watching an eleven-
 * second progress bar has exactly the attention to spare for those two facts and
 * no more.
 *
 * WHY THEY ARE NOT MODALS
 *
 * A modal during processing interrupts the thing being explained. These sit
 * under the stepper, dismissible, non-blocking, and they auto-clear when their
 * step ends — a tooltip about model loading that survives into classification is
 * a tooltip about the wrong thing.
 */
export function ProcessingHint({
  currentStep,
  seen,
  onSeen,
}: {
  currentStep: string;
  seen: readonly OnboardingBeat[];
  onSeen: (beat: OnboardingBeat) => void;
}) {
  const hint = hintForStep(currentStep, seen);
  const [dismissed, setDismissed] = useState<string | null>(null);

  /*
   * Reset the dismissal when the hint changes.
   *
   * Without this, dismissing the device hint would also suppress the parser hint
   * — the two are different facts and dismissing one is not consenting to miss
   * the other.
   */
  useEffect(() => {
    setDismissed(null);
  }, []);

  const visible = hint !== null && hint.beat !== dismissed;

  return (
    <AnimatePresence>
      {visible && hint ? (
        <motion.div
          key={hint.beat}
          data-testid={`onboarding-hint-${hint.beat}`}
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.22 }}
          className="mt-4 rounded-lg border border-sky-500/25 bg-sky-500/5 px-4 py-3"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-sky-200">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                >
                  <path
                    d="M8 1.5a4.4 4.4 0 00-2.6 8v1.6h5.2V9.5A4.4 4.4 0 008 1.5z"
                    className="stroke-sky-300"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M6.4 13.4h3.2"
                    className="stroke-sky-300"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
                {hint.title}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-slate-300">{hint.body}</p>
            </div>
            <button
              type="button"
              data-testid={`onboarding-hint-dismiss-${hint.beat}`}
              onClick={() => {
                setDismissed(hint.beat);
                /*
                 * Marking it seen on dismissal matters for a resumed session: a
                 * user who dismissed "your code stays local" should not be shown
                 * it again on run #2.
                 */
                onSeen(hint.beat);
              }}
              className="shrink-0 rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-400 transition hover:bg-white/5"
            >
              Got it
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Type re-export so the tour can type its hint map without importing the lib twice. */
export type ProcessingHintMap = typeof PROCESSING_HINTS;
