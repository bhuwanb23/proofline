import { signInWithGoogleForApp } from "@proofline/firebase-layer";
import { useEffect } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuthStore } from "../store/authStore";

export function AuthScreen() {
  const user = useAuthStore((s) => s.user);
  const loading = useAuthStore((s) => s.loading);
  const error = useAuthStore((s) => s.error);
  const offlineDemo = useAuthStore((s) => s.offlineDemo);
  const navigate = useNavigate();

  useEffect(() => {
    if (user && !loading) navigate("/", { replace: true });
  }, [user, loading, navigate]);

  if (user && !loading) return <Navigate to="/" replace />;

  const handleSignIn = async () => {
    const store = useAuthStore.getState();
    store.setError(null);
    try {
      await signInWithGoogleForApp();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sign-in failed";
      // The realistic local failure is a missing Firebase config. Falling back
      // to a clearly-labelled demo mode keeps the product explorable instead of
      // dead-ending on a login screen that cannot work without a project.
      store.setError(message);
    }
  };

  const enterDemoMode = () => {
    const store = useAuthStore.getState();
    store.setOfflineDemo(true);
    store.setUser({ uid: "demo-user", displayName: "Demo User", email: null, photoURL: null });
    navigate("/", { replace: true });
  };

  return (
    <div
      data-testid="screen-auth"
      className="grid min-h-screen place-items-center bg-slate-950 px-5 text-slate-100"
    >
      <div className="w-full max-w-sm">
        <div className="mb-8">
          <div className="mb-4 grid h-11 w-11 place-items-center rounded-lg bg-sky-500/15 text-lg text-sky-300 ring-1 ring-sky-500/30">
            ⌁
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Proofline</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Fact-check a developer handoff against the code that actually changed.
          </p>
        </div>

        <button
          type="button"
          data-testid="btn-google-signin"
          onClick={handleSignIn}
          className="w-full rounded-lg bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition hover:bg-slate-200"
        >
          Continue with Google
        </button>

        <button
          type="button"
          data-testid="btn-demo-mode"
          onClick={enterDemoMode}
          className="mt-3 w-full rounded-lg px-4 py-2.5 text-sm text-slate-400 ring-1 ring-white/10 transition hover:bg-white/5"
        >
          Explore without an account
        </button>

        {error ? (
          <p className="mt-4 rounded-md bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-rose-500/20">
            {error}
          </p>
        ) : null}

        <p className="mt-8 text-[11px] leading-relaxed text-slate-600">
          Your diff and test output never leave this browser when Gemini Nano is available.
          {offlineDemo ? "" : " Sign-in is used only to save your verification runs."}
        </p>
      </div>
    </div>
  );
}
