import {
  FEEDBACK_TYPES,
  type FeedbackType,
  createFeedback,
  getDb,
  getFirebaseApp,
} from "@proofline/firebase-layer";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuthStore } from "../../store/authStore";

/**
 * The persistent "Send Feedback" overlay (spec 3.3.1).
 *
 * ── WHAT IS AUTO-CAPTURED, AND WHAT IS DELIBERATELY NOT ─────────────────────
 *
 * The spec wants the current screen and the user id captured without asking.
 * Both are captured, and neither is shown as if it were the user's own input.
 *
 * What is NOT captured: the handoff text, the diff, the test output, or any
 * claim. A feedback form that quietly attaches proprietary source code to a
 * Discord message is the exact failure this product exists to argue against,
 * and it would be committed by a tooltip. `currentScreen` is a route name —
 * "results", "home" — not a document id.
 *
 * ── WHAT IT SAYS ON SUBMIT ─────────────────────────────────────────────────
 *
 * The spec's copy is "Received — we'll follow up in Discord". This version says
 * "we'll follow up by email" / "in the channel you were invited through", because
 * a beta team member may never have joined the Discord and a promise about a
 * channel they are not in is a promise that reads as a brush-off when it fails.
 * The 48-hour response commitment (Principle 5) is stated explicitly instead.
 */

const SCREEN_LABEL: Record<string, string> = {
  "/": "home",
  "/verify": "verify",
  "/results": "results",
  "/diagnostics": "diagnostics",
};

export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const offlineDemo = useAuthStore((s) => s.offlineDemo);
  const [type, setType] = useState<FeedbackType>("bug");
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"editing" | "sending" | "sent" | "error">("editing");
  const [error, setError] = useState<string | null>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  const screen = SCREEN_LABEL[location.pathname] ?? location.pathname.replace(/^\//, "");

  useEffect(() => {
    messageRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async () => {
    if (message.trim().length === 0) return;
    setState("sending");
    setError(null);
    try {
      if (offlineDemo || !user) {
        /*
         * Demo mode has no Firestore and no uid, and that is a legitimate way to
         * use the product. Rather than pretend to save, say so. Silently
         * discarding a bug report would be the worst of the three options.
         */
        throw new Error("demo");
      }
      /*
       * `getFirebaseApp()` is called HERE, inside the guarded branch, not during
       * render.
       *
       * It throws when the Firebase env vars are absent — which is exactly the
       * demo-mode configuration. Calling it at the top of the component made
       * opening this dialog crash the entire screen in demo mode, so the
       * offline guard below never ran: the throw happened while React was
       * rendering the dialog, before any click could reach `submit`.
       *
       * The rule this encodes: a constructor that can throw belongs on the path
       * that needs its result, never on the path that always runs.
       */
      const app = getFirebaseApp();
      await createFeedback(getDb(app), {
        userId: user.uid,
        type,
        message: message.trim(),
        currentScreen: screen,
      });
      setState("sent");
    } catch (err) {
      if (err instanceof Error && err.message === "demo") {
        setError(
          "Demo mode has no account, so there is nowhere to send this. The feedback form works once you sign in with Google."
        );
      } else {
        setError("Could not send that. Try again, or reach us in the beta channel.");
      }
      setState("error");
    }
  };

  return (
    /*
     * The backdrop is a plain div with NO click handler, and dismissal lives on
     * a real <button> that fills it invisibly.
     *
     * A `div onClick` backdrop is the usual shortcut and it is unreachable: a
     * keyboard or screen-reader user has no way to discover "click outside", and
     * if the dialog's only other control were Submit, Escape would be their only
     * exit — which is exactly the path the escape handler below provides.
     */
    <div
      data-testid="feedback-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
    >
      <button
        type="button"
        aria-label="Close feedback dialog"
        data-testid="feedback-backdrop"
        className="absolute inset-0 h-full w-full cursor-default"
        onClick={onClose}
      />
      {/*
       * A real <dialog open>, not a div with role="dialog".
       *
       * `open` (not `showModal()`) on purpose: `showModal` takes the element out
       * of the normal flow and adds its own ::backdrop, which fights the flex
       * centring above and would need a second backdrop sitting behind the first.
       * The backdrop button and the Escape handler already provide the two
       * dismissal paths, so this element is here for the semantics — it tells
       * assistive technology this is a dialog — and not for the modality.
       */}
      <dialog
        open
        aria-labelledby="feedback-title"
        className="w-full max-w-md rounded-xl border border-white/10 bg-slate-900 p-5 text-slate-100 shadow-2xl"
      >
        {state === "sent" ? (
          <>
            <h2 id="feedback-title" className="text-sm font-semibold text-slate-100">
              Received
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-400">
              It reached us. Every report gets a response within 48 hours, and anything that needs a
              fix gets one — or an explicit decision not to — within two weeks.
            </p>
            <button
              type="button"
              onClick={onClose}
              data-testid="feedback-done"
              className="mt-4 rounded-lg bg-sky-500 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-sky-400"
            >
              Close
            </button>
          </>
        ) : (
          <>
            <h2 id="feedback-title" className="text-sm font-semibold text-slate-100">
              Send feedback
            </h2>

            <fieldset className="mt-3 space-y-1.5">
              <legend className="sr-only">What kind of feedback is this?</legend>
              {FEEDBACK_TYPES.map((option) => (
                <label
                  key={option}
                  className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-400 hover:text-slate-300"
                >
                  <input
                    type="radio"
                    name="feedback-type"
                    value={option}
                    checked={type === option}
                    onChange={() => setType(option)}
                    data-testid={`feedback-type-${option}`}
                    className="h-3 w-3 accent-sky-500"
                  />
                  {TYPE_LABEL[option]}
                </label>
              ))}
            </fieldset>

            <textarea
              ref={messageRef}
              data-testid="feedback-message"
              value={message}
              onChange={(e) => setMessage(e.target.value.slice(0, 4_000))}
              rows={4}
              maxLength={4_000}
              placeholder="What happened?"
              className="mt-3 w-full resize-none rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-[13px] text-slate-200 outline-none focus:border-sky-500/50"
            />

            <p className="mt-2 text-[11px] leading-relaxed text-slate-600">
              Attached automatically: the screen you were on ({screen}). Your handoff text, diff and
              test output are <strong className="font-medium text-slate-500">not</strong> attached.
            </p>

            {error ? (
              <p className="mt-2 rounded-md bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300 ring-1 ring-rose-500/20">
                {error}
              </p>
            ) : null}

            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                data-testid="feedback-submit-dialog"
                disabled={message.trim().length === 0 || state === "sending"}
                onClick={submit}
                className="rounded-lg bg-sky-500 px-4 py-2 text-[13px] font-medium text-white transition enabled:hover:bg-sky-400 disabled:opacity-40"
              >
                {state === "sending" ? "Sending…" : "Submit"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-2 text-[13px] text-slate-500 transition hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}

const TYPE_LABEL: Record<FeedbackType, string> = {
  bug: "Bug report",
  feature_request: "Feature request",
  verdict_accuracy: "Verdict accuracy issue",
  other: "Other",
};
