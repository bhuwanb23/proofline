/**
 * The onboarding state machine.
 *
 * Pure functions only. No localStorage, no React, no clock. The UI layer wraps
 * this; the tests drive it directly.
 *
 * WHY A STATE MACHINE AND NOT A FEW BOOLEANS
 *
 * "Show onboarding if the user is new" is one line of code and produces four
 * distinct bugs in the first week:
 *
 *   1. A user who finishes onboarding, then deletes their only handoff, is
 *      "new" again by the `hasHandoffs` test and gets the tour a second time.
 *   2. A user who closes the tab mid-tour restarts from the welcome screen and
 *      re-reads a screen they already dismissed.
 *   3. A user who has handoffs from a different device never sees onboarding at
 *      all — correct here, but only by accident.
 *   4. Shipping onboarding v2 leaves every existing user permanently on v1,
 *      because "completed" is a boolean with no version.
 *
 * All four are ordering and persistence questions, which is what a state machine
 * with an explicit `status` and `version` exists to answer.
 */

/**
 * The beats a first-time user can pass through.
 *
 * Named for what they SHOW rather than for a step number, because step numbers
 * are the thing that breaks when a beat is inserted. The spec's "Step 2 of 3"
 * labels are derived for display (see `beatLabel`), not stored.
 */
export type OnboardingBeat =
  /** Step 1: what Proofline is, plus the sample/own-data choice. */
  | "welcome"
  /** Step 2a: tooltip over the on-device model download. */
  | "hint-device"
  /** Step 2b: tooltip over the deterministic parser step. */
  | "hint-parser"
  /** Step 3, overlay 1: the verdict badges. */
  | "tour-verdict"
  /** Step 3, overlay 2: the evidence drawer. */
  | "tour-drawer"
  /** Step 3, overlay 3: the source badges. */
  | "tour-source"
  /** Step 3, overlay 4: the override control. */
  | "tour-override";

export type OnboardingStatus = "not_started" | "in_progress" | "completed" | "skipped";

/** Which route the user took out of the welcome screen. Recorded for the beta report. */
export type OnboardingPath = "sample" | "own_data";

export interface OnboardingState {
  /**
   * Bumped when the flow changes materially. A user whose stored version is
   * behind sees the new flow — once. Without this, every onboarding change is
   * invisible to the entire existing user base, which is the normal outcome of
   * boolean flags.
   */
  version: number;
  status: OnboardingStatus;
  /** The beat the user is on. Meaningful only while `in_progress`. */
  beat: OnboardingBeat;
  /** Beats already shown, so a resumed session never repeats one. */
  seen: OnboardingBeat[];
  path: OnboardingPath | null;
  /** Where a skip happened. The single most useful number in the whole flow. */
  skippedAt: OnboardingBeat | null;
  /** Whether the user chose to run the sample or their own handoff. */
  startedSampleRun: boolean;
}

export const ONBOARDING_VERSION = 1;

export const INITIAL_ONBOARDING_STATE: OnboardingState = {
  version: ONBOARDING_VERSION,
  status: "not_started",
  beat: "welcome",
  seen: [],
  path: null,
  skippedAt: null,
  startedSampleRun: false,
};

/** The full ordered queue, as written in the spec. Filtered at runtime by `resolveQueue`. */
export const FULL_QUEUE: readonly OnboardingBeat[] = [
  "welcome",
  "hint-device",
  "hint-parser",
  "tour-verdict",
  "tour-drawer",
  "tour-source",
  "tour-override",
] as const;

/**
 * Should this user see onboarding at all?
 *
 * The order of these checks is the whole function. `hasHandoffs` is checked
 * LAST, after status, because status is the durable record and handoff count is
 * a momentary fact about a database that a user can change by deleting things.
 */
export function shouldOnboard(params: {
  state: OnboardingState;
  hasHandoffs: boolean;
  /** True while the handoff query is still in flight. */
  loading: boolean;
}): boolean {
  const { state, hasHandoffs, loading } = params;

  /*
   * Never decide while the count is unknown.
   *
   * `hasHandoffs` defaults to false before the query returns, so rendering the
   * welcome overlay on load means every returning user is greeted as new for
   * one frame — a flash of "👋 Welcome to Proofline" over their own dashboard.
   * The E2E suite caught exactly this class of bug in the auth guard ("a direct
   * hit on a protected route never renders the protected UI first"); same
   * failure, different screen.
   */
  if (loading) return false;

  // A newer flow exists and this user is not mid-way through the old one.
  if (state.version < ONBOARDING_VERSION && state.status !== "in_progress") return true;

  if (state.status === "completed" || state.status === "skipped") return false;
  if (state.status === "in_progress") return true;

  // status === "not_started": only genuinely new users.
  return !hasHandoffs;
}

/** Begin the flow from the welcome screen. */
export function begin(state: OnboardingState, version = ONBOARDING_VERSION): OnboardingState {
  return { ...state, version, status: "in_progress", beat: "welcome" };
}

/** The user chose a path and left the welcome screen. */
export function choosePath(state: OnboardingState, path: OnboardingPath): OnboardingState {
  const next: OnboardingBeat = path === "sample" ? "hint-device" : "hint-device";
  return {
    ...state,
    status: "in_progress",
    path,
    beat: next,
    seen: state.seen.includes("welcome") ? state.seen : [...state.seen, "welcome"],
    startedSampleRun: path === "sample",
  };
}

/**
 * Mark a beat as shown and move to the next one that will actually render.
 *
 * `available` is the set of beats whose target elements exist RIGHT NOW. Passing
 * it in, rather than assuming the full queue, is what stops the tour pointing at
 * a CONTRADICTED badge when the model returned none — see `tour.ts`.
 */
export function advance(
  state: OnboardingState,
  available: readonly OnboardingBeat[] = FULL_QUEUE
): OnboardingState {
  const seen = state.seen.includes(state.beat) ? state.seen : [...state.seen, state.beat];
  const queue = available.filter((b) => !seen.includes(b));

  if (queue.length === 0) {
    return { ...state, status: "completed", seen, beat: "tour-override" };
  }
  /* The next beat is the first unshown one that is also available. If the queue
     is empty but beats remain unseen, they are unreachable in this session —
     completing is correct, and `seen` records that they were never shown. */
  return { ...state, status: "in_progress", seen, beat: queue[0] as OnboardingBeat };
}

/** Skip. Terminal, and it records where. */
export function skip(state: OnboardingState): OnboardingState {
  return { ...state, status: "skipped", skippedAt: state.beat };
}

/** Completed all beats. */
export function complete(state: OnboardingState): OnboardingState {
  const seen = state.seen.includes(state.beat) ? state.seen : [...state.seen, state.beat];
  return { ...state, status: "completed", seen, beat: "tour-override" };
}

/**
 * What a resumed session should show.
 *
 * A user who closed the tab during the tour comes back to the beat they left,
 * not to the welcome screen. The distinction matters more than it sounds: the
 * welcome screen is a pitch, and showing a pitch twice to someone who already
 * said yes reads as not being listened to.
 */
export function resume(state: OnboardingState): OnboardingState {
  if (state.status !== "in_progress") return state;
  return { ...state, beat: state.seen.includes(state.beat) ? state.beat : state.beat };
}

/** Is this beat a step-3 tour beat (as opposed to welcome or a processing hint)? */
export function isTourBeat(beat: OnboardingBeat): boolean {
  return beat.startsWith("tour-");
}

/**
 * Display label, derived from the CURRENT queue rather than hardcoded.
 *
 * The spec says "Step 2 of 3" and "Step 3 of 3", which are counts of the three
 * NAMED steps, not of the seven beats. Deriving the label from the queue means
 * inserting a beat later does not silently relabel everything.
 */
export function beatLabel(
  beat: OnboardingBeat,
  available: readonly OnboardingBeat[] = FULL_QUEUE
): { step: number; of: number; title: string } {
  const stepOf = (b: OnboardingBeat): number => {
    if (b === "welcome") return 1;
    if (b.startsWith("hint-")) return 2;
    return 3;
  };
  const steps = new Set(available.map(stepOf));
  return {
    step: stepOf(beat),
    of: steps.size === 0 ? 3 : Math.max(...steps),
    title:
      beat === "welcome"
        ? "What is Proofline?"
        : beat.startsWith("hint-")
          ? "Watching the processing"
          : "Exploring your first results",
  };
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

/**
 * Serialize for storage.
 *
 * Includes `version` so a future flow can migrate or re-run, and `skippedAt` so
 * the beta report can answer "where do people give up" — which is the only
 * question about onboarding with an actionable answer.
 */
export function serialize(state: OnboardingState): string {
  return JSON.stringify(state);
}

/**
 * Parse from storage, defensively.
 *
 * Corrupt storage, an older shape, or a `seen` array containing beats that no
 * longer exist must all degrade to "not started" rather than throw. Onboarding
 * is the first screen a new user sees; a crash here is the worst possible
 * introduction, and the failure mode of a version check is a repeat tour, not
 * data loss.
 */
export function deserialize(raw: string | null): OnboardingState {
  if (!raw) return INITIAL_ONBOARDING_STATE;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return INITIAL_ONBOARDING_STATE;
    const obj = parsed as Record<string, unknown>;

    const status = obj.status;
    if (
      status !== "not_started" &&
      status !== "in_progress" &&
      status !== "completed" &&
      status !== "skipped"
    ) {
      return INITIAL_ONBOARDING_STATE;
    }

    const validBeats = new Set<string>(FULL_QUEUE);
    const seen = Array.isArray(obj.seen)
      ? obj.seen.filter((b): b is OnboardingBeat => typeof b === "string" && validBeats.has(b))
      : [];

    const beat =
      typeof obj.beat === "string" && validBeats.has(obj.beat)
        ? (obj.beat as OnboardingBeat)
        : "welcome";
    const version =
      typeof obj.version === "number" && Number.isFinite(obj.version) ? obj.version : 0;
    const path = obj.path === "sample" || obj.path === "own_data" ? obj.path : null;
    const skippedAt =
      typeof obj.skippedAt === "string" && validBeats.has(obj.skippedAt)
        ? (obj.skippedAt as OnboardingBeat)
        : null;

    return {
      version,
      status,
      beat,
      seen,
      path,
      skippedAt,
      startedSampleRun: obj.startedSampleRun === true,
    };
  } catch {
    return INITIAL_ONBOARDING_STATE;
  }
}
