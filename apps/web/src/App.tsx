import { onAuthStateChangeForApp } from "@proofline/firebase-layer";
import { useEffect } from "react";
import { RouterProvider } from "react-router-dom";
import { router } from "./router";
import { useAuthStore } from "./store/authStore";

/**
 * Root.
 *
 * Firebase's auth observer is the only thing that may set `loading: false`.
 * Anything else — a timer, a try/catch, a default — reintroduces the
 * "signed-in user gets bounced to login" flash.
 */
export function App() {
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;

    try {
      unsubscribe = onAuthStateChangeForApp((user) => {
        const store = useAuthStore.getState();
        store.setUser(
          user
            ? {
                uid: user.uid,
                displayName: user.displayName,
                email: user.email,
                photoURL: user.photoURL,
              }
            : null
        );
      });
    } catch (err) {
      // Missing or invalid Firebase config in this environment. Drop to the
      // auth screen rather than hanging on "Connecting…" forever — a spinner
      // that never resolves is the worst failure state a demo can have.
      console.warn("[proofline] Firebase unavailable", err);
      const store = useAuthStore.getState();
      store.setError(err instanceof Error ? err.message : "Firebase is not configured");
      store.setUser(null);
    }

    return () => unsubscribe?.();
  }, []);

  return <RouterProvider router={router} />;
}
