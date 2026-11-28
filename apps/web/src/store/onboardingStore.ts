import { create } from "zustand";
import {
  INITIAL_ONBOARDING_STATE,
  type OnboardingBeat,
  type OnboardingPath,
  type OnboardingState,
  advance,
  begin,
  choosePath,
  complete,
  deserialize,
  serialize,
  skip,
} from "../lib/onboarding/state";

/**
 * Onboarding progress, mirrored to localStorage.
 *
 * KEYED PER USER, not per browser. Two people sharing a machine, or one person
 * with a beta account and a personal account, must not inherit each other's
 * tour. The key is built from the uid, so signing out and in as someone else
 * starts that person where they actually are.
 *
 * WHY localStorage AND NOT FIRESTORE
 *
 * Onboarding progress is not worth a write, a rule, and a round trip on the
 * critical path of first paint. The cost of losing it is a repeated 60-second
 * tour; the cost of a Firestore read on the first screen is a spinner in front
 * of a brand-new user. It is the one piece of state in this app that is
 * genuinely fine to lose.
 */

const KEY_PREFIX = "proofline.onboarding.v1.";

function storageKey(uid: string): string {
  return `${KEY_PREFIX}${uid}`;
}

/**
 * localStorage can throw.
 *
 * Safari private mode historically threw on `setItem`; a quota-exceeded browser
 * throws too. Onboarding state is the last thing that should take down a login,
 * so every access is guarded and failure degrades to in-memory only.
 */
function readRaw(uid: string): string | null {
  try {
    return globalThis.localStorage?.getItem(storageKey(uid)) ?? null;
  } catch {
    return null;
  }
}

function writeRaw(uid: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(storageKey(uid), value);
  } catch {
    // In-memory state still works for this session.
  }
}

interface OnboardingStoreState {
  uid: string | null;
  state: OnboardingState;
  /** Load this user's stored progress. Called once when auth resolves. */
  hydrate: (uid: string) => void;
  start: () => void;
  pickPath: (path: OnboardingPath) => void;
  next: (available?: readonly OnboardingBeat[]) => void;
  skipNow: () => void;
  finish: () => void;
  /** Test hook and "replay the tour" affordance in Diagnostics. */
  reset: () => void;
}

export const useOnboardingStore = create<OnboardingStoreState>((set, get) => ({
  uid: null,
  state: INITIAL_ONBOARDING_STATE,

  hydrate: (uid) => {
    /*
     * Guard against re-hydrating the same user.
     *
     * `hydrate` is called from an effect that depends on the auth user. Without
     * this check, any re-render that changes the user object identity (which
     * Firebase does on token refresh) would discard in-progress tour state and
     * rewind the user to wherever localStorage last recorded — the tour would
     * jump backwards mid-run.
     */
    if (get().uid === uid) return;
    set({ uid, state: deserialize(readRaw(uid)) });
  },

  start: () => {
    const { uid, state } = get();
    const next = begin(state);
    set({ state: next });
    if (uid) writeRaw(uid, serialize(next));
  },

  pickPath: (path) => {
    const { uid, state } = get();
    const next = choosePath(state, path);
    set({ state: next });
    if (uid) writeRaw(uid, serialize(next));
  },

  next: (available) => {
    const { uid, state } = get();
    const next = advance(state, available);
    set({ state: next });
    if (uid) writeRaw(uid, serialize(next));
  },

  skipNow: () => {
    const { uid, state } = get();
    const next = skip(state);
    set({ state: next });
    if (uid) writeRaw(uid, serialize(next));
  },

  finish: () => {
    const { uid, state } = get();
    const next = complete(state);
    set({ state: next });
    if (uid) writeRaw(uid, serialize(next));
  },

  reset: () => {
    const { uid } = get();
    set({ state: { ...INITIAL_ONBOARDING_STATE } });
    if (uid) writeRaw(uid, serialize(INITIAL_ONBOARDING_STATE));
  },
}));
