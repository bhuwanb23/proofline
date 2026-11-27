import { type FirebaseApp, getApps, initializeApp } from "firebase/app";
import { type FirebaseEnv, getFirebaseEnv } from "./env";

/**
 * Singleton Firebase app.
 *
 * Why the singleton matters: `initializeApp` throws
 * `firebase/duplicate-app` on a second call with the same name. Under Vite HMR
 * — and under React StrictMode, which mounts effects twice in development — a
 * module-level `initializeApp(...)` runs more than once and the app dies with
 * an error that looks nothing like its cause. `getApps()` guards it.
 */
let cached: FirebaseApp | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (cached) return cached;

  const existing = getApps();
  if (existing.length > 0) {
    cached = existing[0] as FirebaseApp;
    return cached;
  }

  const cfg: FirebaseEnv = getFirebaseEnv();
  cached = initializeApp({
    apiKey: cfg.apiKey,
    authDomain: cfg.authDomain,
    projectId: cfg.projectId,
    storageBucket: cfg.storageBucket,
    messagingSenderId: cfg.messagingSenderId,
    appId: cfg.appId,
  });
  return cached;
}

/**
 * Region note: Firestore cannot set its region after creation — choose
 * `us-central1` when creating the database in the console. Mismatched regions
 * between Firestore and any future callable produce avoidable latency, and
 * Firestore rejects the query rather than degrading.
 */
export const FIRESTORE_REGION = "us-central1" as const;

/**
 * Callable wrapper for `generateExport`.
 *
 * Lives here because the web app is forbidden from importing `firebase/*`
 * directly — that rule is what keeps the whole stack portable behind one
 * package. The UI calls this and handles absence, rather than knowing which
 * submodule to reach for.
 *
 * Returns `null` when the function is unavailable (not deployed, Spark plan, or
 * offline) instead of throwing: the caller has a complete local fallback and
 * does not need to distinguish the reasons.
 */
export async function callGenerateExport(
  app: FirebaseApp,
  handoffId: string
): Promise<{ exportId: string; markdown: string } | null> {
  try {
    const { getFunctions, httpsCallable } = await import("firebase/functions");
    const functions = getFunctions(app, FIRESTORE_REGION);
    const callable = httpsCallable<{ handoffId: string }, { exportId: string; markdown: string }>(
      functions,
      "generateExport"
    );
    const result = await callable({ handoffId });
    return result.data;
  } catch {
    return null;
  }
}
