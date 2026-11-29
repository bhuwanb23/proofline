import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { HandoffForm, type HandoffFormValues } from "../components/handoff/HandoffForm";
import { LearnMoreDialog } from "../components/handoff/LearnMoreDialog";
import { AppShell } from "../components/layout/AppShell";
import { WelcomeStep } from "../components/onboarding/WelcomeStep";
import { useHandoffVerification } from "../hooks/useHandoffVerification";
import { useShouldOnboard } from "../hooks/useOnboarding";
import { CURATED_SAMPLE } from "../lib/onboarding/curated-sample";
import { useHandoffStore } from "../store/handoffStore";
import { useOnboardingStore } from "../store/onboardingStore";

export function HomeScreen() {
  const { verify } = useHandoffVerification();
  const navigate = useNavigate();
  const { onboard } = useShouldOnboard();
  const pickPath = useOnboardingStore((s) => s.pickPath);
  const skipOnboarding = useOnboardingStore((s) => s.skipNow);
  /*
   * `preloaded` seeds the form for the sample run.
   *
   * Kept in component state rather than pushed into the onboarding store: the
   * sample text is form data, and putting a 1.4 kB diff into a store that is
   * mirrored to localStorage on every beat would write the whole fixture to
   * disk on each click.
   */
  const [preloaded, setPreloaded] = useState<HandoffFormValues | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** A failure that happened before the processing screen could show it. */
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleSubmit = async (values: HandoffFormValues) => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      // Navigate first so the processing screen is mounted and showing progress
      // before the first await resolves. The alternative — wait, then navigate —
      // leaves the user staring at a dead form during the model download, which
      // is the longest step in the whole flow.
      const promise = verify(values);
      navigate("/verify/pending");
      const { handoffId } = await promise;
      navigate(`/verify/${handoffId}`, { replace: true });
    } catch (err) {
      /*
       * DO NOT SWALLOW THIS (found by the Phase 2.6.4 E2E test).
       *
       * The original code was `catch { setSubmitting(false); navigate("/") }`.
       * The redirect is a no-op when you are already on "/", so a failed submit
       * produced NO visible change at all: the button stopped saying "Starting…"
       * and the user was left staring at a filled-in form, unsure whether the
       * click registered. In demo mode with no Firebase configured — the only
       * state a credential-free CI can run — every submit did exactly this.
       *
       * `verify()` has already classified the error and written a user-facing
       * message to the store (see `useHandoffVerification`'s catch: it calls
       * `setError` with text like "Could not create the handoff. Check your
       * connection and try again."). Rendering that message is the whole fix.
       */
      setSubmitting(false);
      const message =
        err instanceof Error && err.message
          ? err.message
          : (useHandoffStore.getState().error ?? "Verification could not start. Please try again.");
      setSubmitError(message);
      navigate("/", { replace: true });
    }
  };

  /*
   * Step 1 of 3 (3.2.1) — a brand-new user sees the welcome overlay INSTEAD of
   * the form, not above it.
   *
   * Rendering the welcome card above a fully populated three-textarea form
   * splits attention at exactly the wrong moment: the form is the thing they
   * have not yet been told the purpose of. Replacing the screen makes the choice
   * ("sample or my own") the only thing on it.
   */
  if (onboard) {
    return (
      <AppShell>
        <div data-testid="screen-onboarding">
          <WelcomeStep
            onChoose={(path) => {
              pickPath(path);
              if (path === "sample") {
                /*
                 * Pre-fill and hand them the form, but do NOT auto-submit.
                 *
                 * Auto-submitting would start an eleven-second model download
                 * without consent, and a user who wanted to read the sample
                 * first would have that taken away. Filling the form and
                 * highlighting submit is the smallest honest step: they see
                 * exactly what is about to be verified.
                 */
                /*
                 * 4.2.3 replaced the Phase 1 fixture here with the curated
                 * sample. The difference that matters: the Phase 1 fixture
                 * yields NO supported verdict at all (nothing in a +4/-0 diff
                 * can affirm a claim), so the tour's SUPPORTED step could never
                 * fire. The curated sample is built so all four evidence
                 * surfaces are exercised. See curated-sample.ts.
                 */
                setPreloaded({
                  title: CURATED_SAMPLE.title,
                  rawHandoffText: CURATED_SAMPLE.rawHandoffText,
                  rawDiffText: CURATED_SAMPLE.rawDiffText,
                  rawTestOutput: CURATED_SAMPLE.rawTestOutput,
                });
              }
              useOnboardingStore.getState().next();
            }}
            onSkip={skipOnboarding}
          />
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div data-testid="screen-home" className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight">Verify a developer handoff</h1>
        <p className="mt-1.5 text-sm text-slate-400">
          Fact-check claims against evidence extracted from the code itself.
        </p>
      </div>

      {submitError ? (
        /*
         * `role="alert"` rather than a coloured div: a screen reader user who
         * submitted and stayed on the same page needs to be TOLD that something
         * failed, and a visual-only message leaves them clicking repeatedly.
         */
        <div
          role="alert"
          data-testid="submit-error"
          className="mb-5 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-200 ring-1 ring-rose-500/25"
        >
          <p className="font-medium">Verification could not start</p>
          <p className="mt-1 text-rose-200/80">{submitError}</p>
          <button
            type="button"
            onClick={() => setSubmitError(null)}
            className="mt-2 text-xs underline decoration-dotted underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="rounded-xl border border-white/10 bg-slate-900/40 p-5 sm:p-7">
        <HandoffForm
          /*
           * Keyed on whether the sample is loaded, so choosing "sample data"
           * REMOUNTS the form with the fixture instead of mutating a mounted one.
           * A mutated form would keep its previous validation errors and
           * truncation banner state; a fresh one cannot.
           */
          key={preloaded ? "sample" : "empty"}
          onSubmit={handleSubmit}
          submitting={submitting}
          initialValues={preloaded ?? undefined}
        />
      </div>

      <LearnMoreDialog />
    </AppShell>
  );
}
