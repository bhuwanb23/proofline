import type { FirebaseApp } from "firebase/app";
import {
  type Auth,
  GoogleAuthProvider,
  type User,
  type UserCredential,
  signOut as fbSignOut,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
} from "firebase/auth";

/**
 * Google sign-in only. No anonymous fallback, no email/password, no
 * multi-provider — those are Phase 3+ scope.
 */

let authInstance: Auth | null = null;

export function getFirebaseAuth(app: FirebaseApp): Auth {
  if (!authInstance) authInstance = getAuth(app);
  return authInstance;
}

/**
 * Resolves once Firebase Auth has settled its initial state.
 *
 * This exists because of the most common Firebase bug in hackathon apps:
 *
 *   render → getCurrentUser() returns null (Auth not ready) → redirect to login
 *          → Auth finishes → user IS signed in → but you're already on /login
 *
 * `onAuthStateChanged` fires at least once for every subscriber: with the user,
 * or with null once it has determined nobody is signed in. Awaiting the first
 * callback is therefore a complete readiness signal. The React root awaits this
 * before rendering any route; without it users appear to be randomly logged out
 * on reload.
 */
export function waitForAuthReady(auth: Auth): Promise<User | null> {
  return new Promise((resolve, reject) => {
    const unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        unsubscribe();
        resolve(user);
      },
      (err) => {
        unsubscribe();
        reject(err);
      }
    );
  });
}

export function onAuthStateChange(auth: Auth, cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, cb);
}

export function getCurrentUser(auth: Auth): User | null {
  return auth.currentUser;
}

export async function signInWithGoogle(auth: Auth): Promise<UserCredential> {
  const provider = new GoogleAuthProvider();
  // Force the account chooser: on a shared demo machine an already-signed-in
  // browser account can otherwise silently attach the wrong identity, which
  // then owns every Firestore document written during the demo.
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

export async function signOut(auth: Auth): Promise<void> {
  await fbSignOut(auth);
}

/* ------------------------------------------------------------------ */
/* App-bound conveniences                                             */
/* ------------------------------------------------------------------ */

/**
 * Zero-argument wrappers for UI call sites.
 *
 * The functions above take an explicit `Auth` so they stay testable without a
 * global app. The UI, however, has exactly one app and threading it through
 * every component would add a parameter to every call for no benefit. These
 * wrappers resolve the singleton and delegate — the explicit versions remain
 * the ones under test.
 */

import { getFirebaseApp } from "./config";

export function onAuthStateChangeForApp(cb: (user: User | null) => void): () => void {
  return onAuthStateChange(getFirebaseAuth(getFirebaseApp()), cb);
}

export async function signInWithGoogleForApp(): Promise<UserCredential> {
  return signInWithGoogle(getFirebaseAuth(getFirebaseApp()));
}

export async function signOutForApp(): Promise<void> {
  return signOut(getFirebaseAuth(getFirebaseApp()));
}

export async function waitForAuthReadyForApp(): Promise<User | null> {
  return waitForAuthReady(getFirebaseAuth(getFirebaseApp()));
}
