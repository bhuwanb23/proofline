import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useAuthStore } from "../../store/authStore";

/**
 * Blocks a route until Firebase has reported its initial auth state.
 *
 * The `loading` branch is the whole point. Without it, the first render sees
 * `user: null` while the SDK is still resolving the persisted session and
 * bounces a signed-in user to the login screen — which reads as "it logged me
 * out again" and is the single most common bug in Firebase SPAs.
 */
export function AuthGuard({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const loading = useAuthStore((s) => s.loading);
  const offlineDemo = useAuthStore((s) => s.offlineDemo);

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-950">
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" aria-hidden />
          Connecting…
        </div>
      </div>
    );
  }

  if (!user && !offlineDemo) {
    return <Navigate to="/auth" replace />;
  }

  return <>{children}</>;
}
