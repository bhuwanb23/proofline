import { create } from "zustand";

/**
 * Auth state.
 *
 * `loading` starts true and only becomes false once Firebase reports an
 * initial state. Without that, the first render sees `user: null` and
 * redirects a signed-in user to the login screen for a frame — which looks
 * like being logged out at random.
 */

export interface AuthUser {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}

interface AuthState {
  user: AuthUser | null;
  /** True until Firebase reports its first auth state. */
  loading: boolean;
  error: string | null;
  /** True when running without a configured Firebase project. */
  offlineDemo: boolean;
  setUser: (user: AuthUser | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setOfflineDemo: (offline: boolean) => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,
  error: null,
  offlineDemo: false,
  setUser: (user) => set({ user, loading: false }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  setOfflineDemo: (offlineDemo) => set({ offlineDemo }),
  reset: () => set({ user: null, loading: false, error: null }),
}));
