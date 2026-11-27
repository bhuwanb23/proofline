/**
 * Connectivity store (Phase 2.1.5).
 *
 * Holds the derived `ConnectivitySnapshot` and drives the two inputs that feed
 * it. Kept separate from `uiStore` because connectivity is a fact about the
 * environment, not a piece of UI state, and the two change for unrelated
 * reasons.
 */

import {
  type ConnectionState,
  type ConnectivitySnapshot,
  deriveConnectionState,
  offlineCapabilities,
} from "@proofline/firebase-layer";
import { create } from "zustand";

interface ConnectivityStore {
  snapshot: ConnectivitySnapshot;
  /** When the browser last started reporting offline. `null` while online. */
  offlineSince: number | null;
  /** Applies a change from either source and recomputes the snapshot. */
  setBrowserOnline: (online: boolean) => void;
  setFirestoreConnected: (connected: boolean) => void;
  /** Re-evaluates the delay. Called by a timer while offline is pending. */
  recheck: () => void;
  /** Test seam. */
  reset: () => void;
}

const INITIAL: ConnectivitySnapshot = {
  state: "online",
  pending: false,
  browserOnline: true,
  firestoreConnected: null,
};

export const useConnectivityStore = create<ConnectivityStore>((set, get) => {
  const recompute = () => {
    const { browserOnline, firestoreConnected } = get().snapshot;
    const since = get().offlineSince;
    const offlineForMs = since === null ? 0 : Date.now() - since;
    set({
      snapshot: deriveConnectionState({
        browserOnline,
        firestoreConnected,
        offlineForMs,
      }),
    });
  };

  return {
    snapshot: INITIAL,
    offlineSince: null,

    setBrowserOnline: (online) => {
      const prev = get().snapshot;
      if (online === prev.browserOnline) return;

      if (online) {
        // Coming back is immediate — see the asymmetry note in connectivity.ts.
        set({
          offlineSince: null,
          snapshot: deriveConnectionState({
            browserOnline: true,
            firestoreConnected: prev.firestoreConnected,
            offlineForMs: 0,
          }),
        });
      } else {
        set({
          offlineSince: Date.now(),
          snapshot: deriveConnectionState({
            browserOnline: false,
            firestoreConnected: prev.firestoreConnected,
            offlineForMs: 0,
          }),
        });
      }
    },

    setFirestoreConnected: (connected) => {
      const prev = get().snapshot;
      if (connected === prev.firestoreConnected) return;
      set({ snapshot: { ...prev, firestoreConnected: connected } });
      // Only a transition back to online needs the derived state revisited; a
      // disconnect while the browser claims online is `unstable` immediately.
      if (prev.browserOnline) recompute();
    },

    recheck: recompute,

    reset: () => set({ snapshot: INITIAL, offlineSince: null }),
  };
});

/** Convenience selector: what the UI may offer right now. */
export function useOfflineCapabilities(): {
  canStartVerification: boolean;
  canOverride: boolean;
  canViewResults: boolean;
  canExport: boolean;
} {
  const state: ConnectionState = useConnectivityStore((s) => s.snapshot.state);
  return offlineCapabilities(state);
}
