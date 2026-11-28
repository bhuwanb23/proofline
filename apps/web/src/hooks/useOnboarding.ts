import { getDb, getFirebaseApp, listHandoffs } from "@proofline/firebase-layer";
import { useEffect, useMemo, useState } from "react";
import { shouldOnboard } from "../lib/onboarding/state";
import { useAuthStore } from "../store/authStore";
import { useOnboardingStore } from "../store/onboardingStore";

/**
 * Track whether this user has any handoffs yet.
 *
 * THE ONE QUESTION THIS FILE EXISTS TO ASK
 *
 * "New user" is defined in 3.2.1 as "first sign-in, no handoffs in Firestore".
 * The second half of that sentence is a network call, which means the answer is
 * UNKNOWN for the first few hundred milliseconds of a session — and the naive
 * implementation treats unknown as false and greets every returning user with
 * the welcome tour.
 *
 * That is not a hypothetical. It is the same class of bug the E2E suite already
 * caught in `AuthGuard` ("a direct hit on a protected route never renders the
 * protected UI first"), and the fix is the same: render nothing decisive until
 * the question is answered.
 */
export function useWorkspaceIsNew(): { isNew: boolean; loading: boolean } {
  const user = useAuthStore((s) => s.user);
  const offlineDemo = useAuthStore((s) => s.offlineDemo);
  const [loading, setLoading] = useState(true);
  const [hasHandoffs, setHasHandoffs] = useState(false);

  useEffect(() => {
    if (!user) {
      setHasHandoffs(false);
      setLoading(false);
      return;
    }

    /*
     * Demo mode has no Firestore, so there is nothing to query. Treating it as
     * "new" is correct and also honest: a demo session genuinely has no
     * handoffs. It is the only mode in which a credential-free environment can
     * show the onboarding flow at all, which is what makes the Playwright test
     * possible.
     */
    if (offlineDemo) {
      setHasHandoffs(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    void (async () => {
      try {
        /*
         * `listHandoffs` is reused rather than a dedicated count query.
         *
         * It is already limited to 20 documents ordered by creation date, which
         * is exactly the shape needed: the question is "does this user have any
         * handoffs", not "how many". A new `count()` aggregate would be a
         * cleaner query and a second code path to keep in sync with the rules —
         * for a boolean that a single-page fetch already answers.
         *
         * WHY THIS IMPORT IS STATIC (it was dynamic, and that was a bug)
         *
         * The first version used `await import("@proofline/firebase-layer")`
         * inside this effect, reasoning that it kept the Firestore SDK out of
         * the demo build. Two things were wrong with that:
         *
         *   1. Eight other modules already import the same package statically,
         *      so the code was in the bundle either way. The dynamic import
         *      bought nothing.
         *   2. A dynamic import of a module exposes its whole NAMESPACE object,
         *      and Rollup cannot tree-shake a namespace. `verify-production-build`
         *      caught the consequence: the App Check debug-token guard string
         *      from `appcheck-recovery.ts` survived into a new 6.5 kB
         *      `src-*.js` chunk. It was a string, not a token — but the check
         *      exists precisely because "the source is innocent" is not the same
         *      claim as "the artifact is innocent", and it should not be taught
         *      to tolerate that string.
         */
        const db = getDb(getFirebaseApp());
        const handoffs = await listHandoffs(db, user.uid);
        if (!cancelled) {
          setHasHandoffs(handoffs.length > 0);
          setLoading(false);
        }
      } catch (err) {
        /*
         * A failed count must not block the app.
         *
         * Falling back to "has handoffs" is deliberate and asymmetric: it means
         * a network failure shows the normal home screen rather than a welcome
         * tour to an existing user. The wrong guess in this direction costs an
         * onboarding that a returning user can still replay from Diagnostics;
         * the wrong guess in the other direction costs every returning user a
         * welcome screen in front of their own work.
         */
        console.warn("[proofline] handoff count failed, assuming existing user", err);
        if (!cancelled) {
          setHasHandoffs(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, offlineDemo]);

  return { isNew: !loading && !hasHandoffs, loading };
}

/**
 * Should the WELCOME SCREEN replace HomeScreen right now?
 *
 * NOT the same question as "is onboarding running".
 *
 * The first version returned `shouldOnboard(...)` directly, which is true for the
 * whole flow — welcome, both processing hints, and all four tour overlays. But
 * HomeScreen only ever owns the FIRST beat; steps 2 and 3 happen on the
 * verification screen. So after choosing a path the welcome screen stayed up
 * forever, because the user was still "onboarding" by that definition, and the
 * form they had just been promised never appeared.
 *
 * The gate is therefore a SCREEN question: show the welcome screen only while
 * the flow is active AND the current beat is still `welcome`.
 */
export function useShouldOnboard(): { onboard: boolean; loading: boolean } {
  const user = useAuthStore((s) => s.user);
  const hydrate = useOnboardingStore((s) => s.hydrate);
  const state = useOnboardingStore((s) => s.state);
  const { isNew, loading } = useWorkspaceIsNew();

  useEffect(() => {
    if (user) hydrate(user.uid);
  }, [user, hydrate]);

  /*
   * Hydration is the second unknown. `useOnboardingStore` starts at
   * `not_started`, so a user whose stored progress says "completed" would be
   * briefly indistinguishable from a brand-new one — and the overlay would
   * flash. `shouldOnboard` receives the loading flag and returns false until
   * both questions are settled.
   */
  const running = useMemo(
    () => shouldOnboard({ state, hasHandoffs: !isNew, loading }),
    [state, isNew, loading]
  );

  return { onboard: running && state.beat === "welcome", loading };
}
