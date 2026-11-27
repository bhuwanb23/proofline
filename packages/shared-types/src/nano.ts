/**
 * The Gemini Nano state machine (Phase 2.1.1).
 *
 * Phase 1 had one boolean (`deviceReady`) and one reason string. That is enough
 * to decide "cloud or device", and not enough to tell the user the truth. The
 * six scenarios in the spec are genuinely different situations:
 *
 *   - Chrome too old           → permanent, this machine will never do it
 *   - Model downloading        → temporary, try again in two minutes
 *   - Enterprise policy        → permanent, and the user may not know why
 *   - Init timeout             → unknown, might work on the next run
 *   - Generate threw           → the device is fine, this call was not
 *
 * A boolean collapses all five into "unavailable", so the UI says
 * "on-device model unavailable" for a user who simply needs to wait for a
 * download. This module keeps them distinct and derives the badge text from the
 * state rather than from a hardcoded string at the call site.
 *
 * Pure logic: no Firebase, no DOM. The SDK call lives in extraction.ts and
 * reports into here.
 */

export const NANO_STATES = [
  /** Haven't tried. */
  "UNCHECKED",
  /** initializeDeviceModel in progress. */
  "INITIALIZING",
  /** Initialized and ready. */
  "AVAILABLE",
  /** Cannot work in this session — old Chrome, no hardware, policy. */
  "UNAVAILABLE",
  /** Model present but still downloading; may become AVAILABLE. */
  "DOWNLOADING",
  /** Initialization exceeded the deadline. */
  "TIMED_OUT",
  /** Initialized fine, but this call is going to the cloud by choice. */
  "CLOUD_FALLBACK",
  /** Initialized, then threw during generateContent. */
  "ERROR",
] as const;

export type NanoState = (typeof NANO_STATES)[number];

/** Why we ended up in a non-AVAILABLE state, in language the UI can show. */
export const NANO_REASONS = [
  "none",
  "chrome_too_old",
  "not_supported",
  "policy_disabled",
  "download_incomplete",
  "download_failed",
  "init_timeout",
  "gesture_required",
  "generate_failed",
  "context_too_large",
  "unknown",
] as const;

export type NanoReason = (typeof NANO_REASONS)[number];

export interface NanoSnapshot {
  state: NanoState;
  reason: NanoReason;
  /** 0..1 during DOWNLOADING. */
  progress: number;
  /** ms since INITIALIZING began, for the timeout display. */
  elapsedMs: number;
  /** Badge text — derived here so every surface says the same thing. */
  label: string;
  /** Tooltip / drawer copy. */
  detail: string | null;
  /** True when a later run could plausibly succeed. */
  mayRecover: boolean;
}

export interface NanoTransitions {
  begin: () => NanoSnapshot;
  progress: (value: number) => NanoSnapshot;
  available: () => NanoSnapshot;
  unavailable: (reason: NanoReason) => NanoSnapshot;
  downloading: (progress: number) => NanoSnapshot;
  timedOut: () => NanoSnapshot;
  generateFailed: (reason: NanoReason) => NanoSnapshot;
  cloudFallback: (reason: NanoReason) => NanoSnapshot;
  reset: () => NanoSnapshot;
}

/**
 * The default init deadline.
 *
 * 15s is the spec's number and it is the right order of magnitude for a model
 * that is already downloaded. It is *not* enough for a cold first download — a
 * 1.5 GB model does not arrive in fifteen seconds — which is why the timeout
 * produces TIMED_OUT, not UNAVAILABLE. The distinction matters: TIMED_OUT means
 * "this run goes to cloud, and the download continues in the background", so
 * the next run may be local. Reporting UNAVAILABLE would be a lie that
 * discourages a second attempt.
 */
export const DEFAULT_INIT_TIMEOUT_MS = 15_000;

const LABELS: Record<NanoState, { label: string; detail: string | null; mayRecover: boolean }> = {
  UNCHECKED: { label: "Not checked yet", detail: null, mayRecover: true },
  INITIALIZING: {
    label: "Starting on-device model",
    detail: "Chrome is loading Gemini Nano.",
    mayRecover: true,
  },
  AVAILABLE: { label: "On-device ready", detail: null, mayRecover: true },
  UNAVAILABLE: {
    label: "On-device unavailable",
    // Deliberately generic at the state level: the REASON knows whether the
    // cause is an old browser or an administrator policy, and those need
    // different sentences. `describeNano` prefers this string, so the reason
    // supplies the specific line below in `REASON_DETAIL`.
    detail: "This browser cannot run Gemini Nano. Everything still works, in the cloud.",
    mayRecover: false,
  },
  DOWNLOADING: {
    label: "Downloading model",
    detail: "Gemini Nano is downloading for first use. This run uses the cloud.",
    mayRecover: true,
  },
  TIMED_OUT: {
    label: "On-device took too long",
    detail:
      "Gemini Nano did not finish loading in time. The download continues in the background — the next run may be local.",
    mayRecover: true,
  },
  CLOUD_FALLBACK: {
    label: "Using cloud for this run",
    detail: "The on-device model is ready, but this input needs the cloud.",
    mayRecover: true,
  },
  ERROR: {
    label: "On-device failed",
    detail: "Gemini Nano threw an error on this input. The cloud handled it.",
    mayRecover: true,
  },
};

const REASON_DETAIL: Record<NanoReason, string | null> = {
  none: null,
  chrome_too_old: "On-device inference needs Chrome 139 or later on desktop.",
  not_supported:
    "This browser cannot run Gemini Nano — Chrome 139 or later on desktop is required.",
  policy_disabled: "On-device AI is disabled by this browser's administrator policy.",
  download_incomplete: "Gemini Nano is still downloading. It continues in the background.",
  download_failed: "The model download did not complete. It may retry later.",
  init_timeout: "Initialization did not finish in time. The download may still be running.",
  gesture_required: "The model must be started by a click, not automatically.",
  generate_failed: "Gemini Nano failed while generating. The cloud step handled this claim.",
  context_too_large: "The input exceeded the on-device context window.",
  unknown: "The on-device model reported an error we could not identify.",
};

/**
 * Which detail line to show.
 *
 * Two states need their own copy regardless of the reason (a timeout must mention
 * that the download continues); the rest are best explained by their reason (an
 * old browser and an administrator policy are both UNAVAILABLE but need
 * different sentences). Encoding the exception explicitly beats picking a global
 * precedence order and hoping it suits every state.
 */
function detailFor(
  state: NanoState,
  reason: NanoReason,
  stateDetail: string | null
): string | null {
  const STATE_OWNS_COPY: ReadonlySet<NanoState> = new Set<NanoState>(["TIMED_OUT", "DOWNLOADING"]);
  if (STATE_OWNS_COPY.has(state)) return stateDetail;
  return REASON_DETAIL[reason] ?? stateDetail;
}

/** Human-readable snapshot for the current state. */
export function describeNano(state: NanoState, reason: NanoReason, progress: number): NanoSnapshot {
  const base = LABELS[state];
  const downloading = state === "DOWNLOADING" || (state === "INITIALIZING" && progress > 0);
  const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);

  /*
   * Detail precedence — the state's copy wins over the reason's.
   *
   * This was backwards, and a test caught it. `TIMED_OUT` exists precisely to
   * say something the generic `init_timeout` reason cannot ("the download
   * continues, the next run may be local"), and `UNAVAILABLE` from an old
   * browser needs to name the version requirement. Letting the reason shadow the
   * state threw away the only sentence that distinguished scenario 4 from
   * scenario 1 — which is the entire reason the state machine exists.
   *
   * The reason is still used, but only to ADD a line when the state has none.
   */
  return {
    state,
    reason,
    progress: Math.min(1, Math.max(0, progress)),
    elapsedMs: 0,
    label: downloading && state === "DOWNLOADING" ? `Downloading model ${pct}%` : base.label,
    detail: detailFor(state, reason, base.detail),
    mayRecover: base.mayRecover,
  };
}

/**
 * Classifies a thrown initialization error into a reason.
 *
 * Ordered, because the messages overlap: Chrome's "not available" text appears
 * in the policy case too. Policy is checked first because it is the only one
 * where telling the user to "try again later" wastes their time.
 */
export function reasonFromInitError(err: unknown): NanoReason {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const name = err instanceof Error ? err.name : "";
  const all = `${name} ${message}`;

  if (/polic|enterprise|admin/i.test(all)) return "policy_disabled";
  if (/user activation|gesture|user gesture/i.test(all)) return "gesture_required";
  if (/policy|not allowed/i.test(all)) return "policy_disabled";
  if (/download/i.test(all)) return "download_failed";
  if (/context|too large|token/i.test(all)) return "context_too_large";
  if (/not (supported|available)|unavailable|not implemented|undefined is not/i.test(all))
    return "not_supported";
  return "unknown";
}

/**
 * A stateful tracker.
 *
 * Kept as a factory rather than module-level singletons so a test can run
 * scenarios in isolation, and so the browser can hold one instance per session
 * while a second tab holds its own. (Chrome's model state is per-profile, but
 * our knowledge of it is per-tab — the timings differ, and a shared singleton
 * would report one tab's timeout in the other.)
 */
export function createNanoTracker(): {
  get: () => NanoSnapshot;
  transitions: NanoTransitions;
} {
  let snapshot = describeNano("UNCHECKED", "none", 0);
  let startedAt = 0;

  const set = (state: NanoState, reason: NanoReason, progress = 0): NanoSnapshot => {
    snapshot = {
      ...describeNano(state, reason, progress),
      elapsedMs: state === "INITIALIZING" && startedAt ? Date.now() - startedAt : 0,
    };
    return snapshot;
  };

  const transitions: NanoTransitions = {
    begin: () => {
      startedAt = Date.now();
      return set("INITIALIZING", "none", 0);
    },
    progress: (value) => {
      // A progress event is the only hard evidence that a download is under way
      // rather than a load from disk. 0 < v < 1 means downloading; v === 1 is
      // handled by `available`.
      const state: NanoState =
        value >= 1 ? "AVAILABLE" : value > 0 ? "DOWNLOADING" : "INITIALIZING";
      const reason: NanoReason = state === "DOWNLOADING" ? "download_incomplete" : "none";
      return set(state, reason, value);
    },
    available: () => set("AVAILABLE", "none", 1),
    unavailable: (reason) => set("UNAVAILABLE", reason, 0),
    downloading: (progress) => set("DOWNLOADING", "download_incomplete", progress),
    timedOut: () => set("TIMED_OUT", "init_timeout", 0),
    generateFailed: (reason) => set("ERROR", reason, 0),
    cloudFallback: (reason) => set("CLOUD_FALLBACK", reason, 0),
    reset: () => {
      startedAt = 0;
      return set("UNCHECKED", "none", 0);
    },
  };

  return { get: () => snapshot, transitions };
}

/**
 * Per-state timing policy, so the caller never guesses a deadline.
 *
 * `DOWNLOADING` gets no deadline at all: a first-time 1.5 GB download can
 * legitimately take ten minutes, and killing it at fifteen seconds would throw
 * away exactly the users who are about to have the best experience. The run
 * proceeds in the cloud and the download keeps going.
 */
export function shouldWait(state: NanoState): boolean {
  return state === "INITIALIZING";
}

/** Whether the current run must use the cloud, regardless of availability. */
export function forcesCloud(state: NanoState): boolean {
  return (
    state === "UNAVAILABLE" ||
    state === "DOWNLOADING" ||
    state === "TIMED_OUT" ||
    state === "ERROR" ||
    state === "CLOUD_FALLBACK"
  );
}

/**
 * The boolean the Phase 1 code expects, derived rather than stored.
 *
 * Existing call sites (`store.setNanoAvailable`) keep working; the extra
 * information lives in the snapshot for the surfaces that want it.
 */
export function isUsableNow(snapshot: NanoSnapshot): boolean {
  return snapshot.state === "AVAILABLE";
}

/**
 * Folds the tracker into the six-state vocabulary the diagnostics screen and
 * the evidence drawer display. Kept separate from `describeNano` because the
 * drawer wants a sentence about *this run*, while diagnostics wants a sentence
 * about *this machine*.
 */
export function runSummary(snapshot: NanoSnapshot, usedOnDevice: boolean): string {
  if (usedOnDevice) return "This claim's extraction ran on your device.";
  switch (snapshot.state) {
    case "AVAILABLE":
      return "The on-device model is ready; this run used the cloud.";
    case "DOWNLOADING":
      return "Gemini Nano is still downloading, so this run used the cloud.";
    case "TIMED_OUT":
      return "Gemini Nano didn't finish loading in time, so this run used the cloud.";
    case "UNAVAILABLE":
      return "This browser can't run Gemini Nano, so this run used the cloud.";
    case "ERROR":
      return "Gemini Nano failed on this input, so this run used the cloud.";
    case "INITIALIZING":
      return "Gemini Nano was still starting when this run needed it.";
    case "CLOUD_FALLBACK":
      return "The on-device model is ready, but this input was sent to the cloud.";
    case "UNCHECKED":
      return "On-device inference was not attempted for this run.";
  }
}
