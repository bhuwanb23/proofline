/**
 * Wires browser and Firestore connectivity into the store (Phase 2.1.5).
 *
 * Mounted once, at the top of the app. Everything here is about *when* to sample
 * two external signals, not about what to do with them — that logic lives in
 * `deriveConnectionState` and is tested without a browser.
 */

import { OFFLINE_CONFIRM_MS } from "@proofline/firebase-layer";
import { useEffect } from "react";
import { useConnectivityStore } from "../store/connectivityStore";

/**
 * @param firestoreConnected `null` until Firestore reports in. Passed as a
 *   parameter rather than read here so this hook has no dependency on a live
 *   Firestore instance and can run in the demo-mode build where there is none.
 */
export function useConnectivity(firestoreConnected: boolean | null): void {
  useEffect(() => {
    const store = useConnectivityStore.getState();

    // Seed from the browser. `navigator.onLine` is false-negative-prone but never
    // false-positive in the dangerous direction — see connectivity.ts.
    store.setBrowserOnline(navigator.onLine);

    const onOnline = () => useConnectivityStore.getState().setBrowserOnline(true);
    const onOffline = () => useConnectivityStore.getState().setBrowserOnline(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  /*
   * The confirmation timer.
   *
   * Runs only while offline and pending. A one-shot timer per offline period is
   * enough: `deriveConnectionState` is a pure function of elapsed time, so the
   * single re-evaluation at the threshold is what turns `pending` into
   * `offline`. A polling interval would achieve the same result with a hundred
   * more wake-ups and no benefit.
   */
  useEffect(() => {
    /*
     * A plain `setTimeout` armed and disarmed on each state change.
     *
     * The first version returned a cleanup function from inside the Zustand
     * subscriber, which is not how `subscribe` works — the return value is
     * ignored, so every state change leaked a timer and the delay could fire
     * repeatedly. Zustand's subscriber is fire-and-forget; the timer has to be
     * tracked here, in the effect's own scope, where the cleanup actually runs.
     */
    let timer: ReturnType<typeof setTimeout> | null = null;

    const arm = (pending: boolean, offlineSince: number | null) => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!pending || offlineSince === null) return;
      const remaining = Math.max(0, OFFLINE_CONFIRM_MS - (Date.now() - offlineSince));
      timer = setTimeout(() => {
        timer = null;
        useConnectivityStore.getState().recheck();
      }, remaining + 10);
    };

    const { snapshot, offlineSince } = useConnectivityStore.getState();
    arm(snapshot.pending, offlineSince);

    const unsub = useConnectivityStore.subscribe((state) => {
      arm(state.snapshot.pending, state.offlineSince);
    });

    return () => {
      unsub();
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  /*
   * Firestore's own signal. Pushed in from the caller because only the component
   * that owns the Firestore instance can subscribe to its metadata changes.
   */
  useEffect(() => {
    if (firestoreConnected === null) return;
    useConnectivityStore.getState().setFirestoreConnected(firestoreConnected);
  }, [firestoreConnected]);
}
