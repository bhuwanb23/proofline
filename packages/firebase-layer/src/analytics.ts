import type { FirebaseApp } from "firebase/app";

/**
 * 3.3.3 — the whole Analytics event architecture.
 *
 * ── WHAT THIS MODULE IS, AND WHAT IT REFUSES TO BE ─────────────────────────
 *
 * It is a closed, typed catalog of every event the product logs, plus the
 * emitters that write them. The point of the catalog is the TYPE: `logEvent`
 * takes a name and a bag of numbers, and a typo in either is a silent no-op
 * that shows up as a chart that stops moving. Encoding the catalog as a
 * discriminated union means `analytics.emit({ name: "verdict_recieved", ... })`
 * is a compile error rather than a mystery three weeks later.
 *
 * It refuses to be a second Firebase initialisation path. `timing-sink.ts`
 * already owns the three hard parts — lazy SDK import, the `isSupported()`
 * probe, and a bounded queue that survives the probe — and got them right for
 * reasons documented there. This module wraps that sink rather than repeating
 * it. The one thing it adds is the subscription model: Analytics user
 * properties are session-wide, but the call sites that know them (the auth
 * store, the claim card) are scattered, so the properties are subscribed to at
 * their source and applied here.
 *
 * ── WHY NOT `getAnalytics()` FROM THE SPEC ─────────────────────────────────
 *
 * `getAnalytics(app)` throws `analytics/argument-error` when the app was
 * initialised without a `measurementId`, and this app deliberately does not
 * send one: `FirebaseEnv` has no such field and `getFirebaseEnv()` never reads
 * one. Initialising exactly as the spec says would therefore throw on every
 * page load in the current build. See `MEASUREMENT_ID` below for how the
 * module behaves when it is absent.
 */

/* ------------------------------------------------------------------ */
/* The event catalog                                                   */
/* ------------------------------------------------------------------ */

/**
 * Firebase limits an app to 500 distinct event types. This product uses far
 * fewer, and that is a feature: a small event set where each event answers one
 * named question is analysable, and a sprawling one is a log file nobody reads.
 */
export const ANALYTICS_EVENTS = [
  /* --- activation funnel --- */
  "handoff_verification_started",
  "device_model_initialized",
  "claims_extracted",
  "evidence_parsed",
  "verdict_received",
  "verification_completed",

  /* --- input sources (3.4) --- */
  "handoff_import_used",

  /* --- engagement --- */
  "evidence_drawer_opened",
  "verdict_overridden",
  "handoff_exported",
  "verdict_feedback_positive",
  "verdict_feedback_negative",

  /* --- retention --- */
  "session_start_with_prior_handoffs",
  "new_handoff_started",

  /* --- errors --- */
  "extraction_failed",
  "classification_failed",
  "wasm_parse_error",
] as const;

export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

/**
 * The import sources, as a closed vocabulary.
 *
 * `paste` is included even though it emits no event of its own: it is the
 * DENOMINATOR. "12% of handoffs came from a PR import" is the only sentence
 * this event can support, and it is not computable from import events alone —
 * Firebase reports counts, not the absence of a call. Paste is the baseline
 * the others are measured against, and the dashboard joins against
 * `handoff_verification_started` to get it.
 *
 * `slack` is here for the same reason it is in the spec as a label: a Slack
 * paste IS a paste, and the only way to know whether the label helped is to
 * count handoffs whose source the user said was Slack.
 */
export const IMPORT_METHODS = ["paste", "github_pr", "gitlab_mr", "slack", "linear"] as const;
export type ImportMethod = (typeof IMPORT_METHODS)[number];

/**
 * The verdict enum, restated here rather than imported.
 *
 * `@proofline/firebase-layer` does depend on shared-types, so this COULD be an
 * import. It is duplicated deliberately and narrowly: these strings are an
 * external contract with the Analytics dashboards, and pinning them in a
 * `const` that a test asserts against is what makes a rename in shared-types a
 * failing test rather than a dashboard that quietly reads zero. The drift test
 * in `tests/analytics.test.ts` is the other half of that arrangement.
 */
const VERDICT_LABELS = ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"] as const;
export type VerdictLabel = (typeof VERDICT_LABELS)[number];
/** Exported for the drift test only. */
export const VERDICT_LABELS_FOR_TEST = VERDICT_LABELS;

const CLAIM_TYPE_LABELS = [
  "completion",
  "test_result",
  "review_status",
  "deployment",
  "other",
] as const;
export type ClaimTypeLabel = (typeof CLAIM_TYPE_LABELS)[number];
/** Exported for the drift test only. */
export const CLAIM_TYPE_LABELS_FOR_TEST = CLAIM_TYPE_LABELS;

/** `on_device` / `in_cloud`, matching `INFERENCE_SOURCES` in shared-types. */
const INFERENCE_SOURCE_LABELS = ["on_device", "in_cloud"] as const;
export type InferenceSourceLabel = (typeof INFERENCE_SOURCE_LABELS)[number];
/** Exported for the drift test only. */
export const INFERENCE_SOURCE_LABELS_FOR_TEST = INFERENCE_SOURCE_LABELS;

/**
 * The four reasons a thumbs-down can carry, matching 3.3.1.
 *
 * Named `feedback_category` in the event params because that is the spec's name
 * and the dashboards will be built against it.
 */
/** Exported for the drift test only — not part of the public surface. */
export const FEEDBACK_CATEGORY_LABELS_FOR_TEST = [
  "verdict_incorrect",
  "evidence_insufficient",
  "claim_extraction",
  "other",
] as const;

export type FeedbackCategoryLabel =
  | "verdict_incorrect"
  | "evidence_insufficient"
  | "claim_extraction"
  | "other";

/* ------------------------------------------------------------------ */
/* Parameter types                                                     */
/* ------------------------------------------------------------------ */

/**
 * Analytics accepts string, number, and boolean params. Arrays and nulls are
 * NOT valid and throw at log time — which the sink would then swallow, losing
 * the event. Everything below is therefore already flattened to primitives.
 */
export type ParamValue = string | number | boolean;
export type EventParams = Record<string, ParamValue>;

export interface AnalyticsEventMap {
  handoff_verification_started: {
    input_length_chars: number;
    diff_length_chars: number;
    test_output_length: number;
    truncation_applied: boolean;
  };

  device_model_initialized: {
    nano_available: boolean;
    init_duration_ms: number;
    /** Null when nothing was escalated; flattened to "" by `flatten`. */
    escalation_reason: string | null;
  };

  claims_extracted: {
    claim_count: number;
    inference_source: InferenceSourceLabel;
    extraction_duration_ms: number;
    abstraction_confidence: number;
  };

  evidence_parsed: {
    files_changed: number;
    tests_total: number;
    tests_failed: number;
    parse_errors_count: number;
    parse_duration_ms: number;
  };

  verdict_received: {
    verdict: VerdictLabel;
    claim_type: ClaimTypeLabel;
    inference_source_stage1: InferenceSourceLabel;
    classification_duration_ms: number;
  };

  verification_completed: {
    total_claims: number;
    supported_count: number;
    contradicted_count: number;
    unsupported_count: number;
    stale_count: number;
    unknown_count: number;
    total_duration_ms: number;
  };

  evidence_drawer_opened: {
    verdict: VerdictLabel;
    claim_type: ClaimTypeLabel;
  };

  verdict_overridden: {
    original_verdict: VerdictLabel;
    new_verdict: VerdictLabel;
    claim_type: ClaimTypeLabel;
    had_reason: boolean;
  };

  handoff_exported: {
    claim_count: number;
    contradicted_count: number;
    overridden_count: number;
  };

  verdict_feedback_positive: {
    verdict: VerdictLabel;
    claim_type: ClaimTypeLabel;
    inference_source: InferenceSourceLabel;
  };

  verdict_feedback_negative: {
    verdict: VerdictLabel;
    claim_type: ClaimTypeLabel;
    inference_source: InferenceSourceLabel;
    feedback_category: FeedbackCategoryLabel;
  };

  session_start_with_prior_handoffs: {
    prior_handoff_count: number;
    days_since_last_verification: number;
  };

  new_handoff_started: {
    session_number: number;
    days_since_last: number;
  };

  extraction_failed: {
    failure_type: string;
    inference_source: InferenceSourceLabel;
    retry_attempted: boolean;
  };

  classification_failed: {
    failure_type: string;
    claim_type: ClaimTypeLabel;
  };

  /**
   * Which input source a handoff came from.
   *
   * `method` is the whole point of 3.4's analytics requirement: without it
   * there is no way to answer "did the import link change anything", which is
   * the question the feature exists to answer.
   *
   * `outcome` separates "tried" from "worked". A feature whose clicks are
   * counted but whose failures are not looks successful right up until someone
   * reads the support threads — and the rate limit is per IP, so failures will
   * cluster inside a single office rather than spread evenly, which is exactly
   * the pattern a success-only metric hides.
   *
   * No URL, no owner, no repo, no title. Those identify a private company's
   * internal repositories, and the spec's own boundary is that code data stays
   * the user's. The value of this event survives the loss entirely: "GitLab
   * imports fail 4x more often than GitHub" is answerable, and "which repos do
   * our users work on" is not askable, which is correct.
   */
  handoff_import_used: {
    method: ImportMethod;
    outcome: "success" | "rejected_url" | "fetch_failed" | "rate_limited";
  };

  wasm_parse_error: {
    /**
     * The spec asks for `string[]`. Analytics params cannot BE an array — it
     * throws, and the sink swallows the throw, so the event vanishes without a
     * trace. Sorted, deduped, comma-joined instead, by `encodeParseErrorTypes`.
     */
    error_types: string;
    diff_format: string;
    test_format: string;
  };
}

/* ------------------------------------------------------------------ */
/* The discriminated union                                             */
/* ------------------------------------------------------------------ */

/**
 * One event. The union is what makes the call sites exhaustive and typo-proof:
 * `{ name: "verdict_received" }` narrows `params` to that event's exact shape,
 * with no index signature to hide a misspelling behind.
 */
export type AnalyticsEvent = {
  [K in AnalyticsEventName]: { name: K; params: AnalyticsEventMap[K] };
}[AnalyticsEventName];

/* ------------------------------------------------------------------ */
/* Parse error severity                                                */
/* ------------------------------------------------------------------ */

/**
 * The parser reports `parseErrors` as free-form strings, and they are NOT all
 * failures. `ansi_escapes_stripped` and `github_actions_wrapper_stripped` are
 * the parser describing HOW it succeeded — counting those toward a "parse
 * failure rate" would make a healthy parser look broken on any CI log with
 * colour codes and a runner wrapper, which is most of them.
 *
 * ── THIS DELEGATES, IT DOES NOT JUDGE ──────────────────────────────────────
 *
 * The first version of this module kept its own failure/advisory table and
 * classified the literal strings by hand. That was wrong twice over: the parser
 * already exports `parseErrorsToCodes()`, which sorts the SAME tags into
 * `degraded` (the reading is affected) and `informational` (it is not), and it
 * is richer than a binary split — it distinguishes `junit_xml_malformed`, which
 * genuinely changes the counts, from `no_timestamp_in_diff`, which fires on
 * almost every real diff and is deliberately not a warning because a permanent
 * warning is indistinguishable from no warning.
 *
 * A hand-maintained second table drifts from that judgement on the first
 * change, and the drift is invisible: the dashboard keeps working and quietly
 * reports different numbers than the parser believes. So this module asks the
 * parser instead of guessing.
 */

export type ParseErrorKind = "failure" | "advisory" | "unknown";

/** The narrow slice of the parser adapter this module uses. */
export interface ParseErrorAdapter {
  parseErrorsToCodes: (errors: string[]) => {
    codes: string[];
    degraded: string[];
    informational: string[];
  };
}

/**
 * Classifies one parser tag.
 *
 * `submodule_changes:3` carries a count. The adapter already splits on the
 * colon, so every count collapses to one kind — which is what a group-by wants.
 */
export function classifyParseError(tag: string, adapter: ParseErrorAdapter): ParseErrorKind {
  const { degraded, informational } = adapter.parseErrorsToCodes([tag]);
  if (degraded.length > 0) return "failure";
  if (informational.length > 0) return "advisory";
  return "unknown";
}

/**
 * True when at least one tag means the evidence could not be fully read.
 *
 * This is the condition `wasm_parse_error` fires on. A run that stripped ANSI
 * codes parsed correctly and must not be filed as an error — that would inflate
 * the parser error rate with the single most common benign event in real CI.
 */
export function hasParseFailure(tags: readonly string[], adapter: ParseErrorAdapter): boolean {
  if (tags.length === 0) return false;
  return adapter.parseErrorsToCodes([...tags]).degraded.length > 0;
}

/**
 * Sorted, deduped, comma-joined.
 *
 * Deterministic because a group-by over an unordered set returns one row per
 * permutation, and comma-joined because Firebase params cannot be arrays — see
 * `wasm_parse_error.error_types`. The count is stripped so `submodule_changes:1`
 * and `submodule_changes:3` do not become two distinct values.
 */
export function encodeParseErrorTypes(tags: readonly string[]): string {
  const bases = tags.map((t) => (t.includes(":") ? t.slice(0, t.indexOf(":")) : t));
  return [...new Set(bases)].sort().join(",");
}

/* ------------------------------------------------------------------ */
/* User properties                                                     */
/* ------------------------------------------------------------------ */

/**
 * User properties segment the whole user base, so they are set once and updated
 * only when they change. Firebase caps these at 25 per project; five is well
 * inside it.
 *
 * ── THREE OF THE SPEC'S FIVE ARE ABSENT, ON PURPOSE ────────────────────────
 *
 * The spec asks for `team_size_range`, `beta_wave`, and `primary_language`.
 * None of them exist in the product:
 *
 *   - `team_size_range` and `beta_wave` are collected by the screening form in
 *     `packages/beta-metrics/src/screening.ts`, which runs BEFORE a team is let
 *     in. That data never reaches the browser; the app has no team concept at
 *     all — `teamId` appears on feedback as an optional client hint and nowhere
 *     else. Emitting them from the client would mean inventing a value.
 *   - `primary_language` is not known either. The parser reports file paths, so
 *     a language could be INFERRED from extensions, but Proofline is not a
 *     single-language tool and a per-user guess would be wrong for every
 *     polyglot repo — which is most of them.
 *
 * Emitting `"unknown"` for these would put a fifth of the user base in a bucket
 * that means "we did not implement this", and a dashboard grouped by it looks
 * like a finding about users rather than a gap in the instrument. So they are
 * omitted, and this comment is the record of why. If segmentation on team size
 * becomes important, the join belongs server-side against the screening data,
 * not in a client-side property.
 */
export const USER_PROPERTIES = [
  /** "true" / "false", as a STRING — see `applyUserProperties` for why. */
  "nano_available",
  /** One of the parser's `TestFormat` values, e.g. "jest-vitest". */
  "ci_system",
] as const;

export type UserPropertyName = (typeof USER_PROPERTIES)[number];

export type UserPropertyValues = Partial<Record<UserPropertyName, string>>;

/**
 * Normalises a value to the string Firebase stores.
 *
 * User property values are strings on the wire regardless of what you pass, and
 * Firebase silently stringifies numbers and booleans. Normalising here means
 * the dashboard groups on exactly the string this function produces, rather
 * than on whatever `String(true)` happens to be in the SDK version installed.
 */
export function encodeUserProperty(value: boolean | number | string): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/* ------------------------------------------------------------------ */
/* Param flattening                                                    */
/* ------------------------------------------------------------------ */

/**
 * `null` is not a valid Analytics param and throws.
 *
 * `device_model_initialized.escalation_reason` is legitimately null — nothing
 * was escalated — so it is mapped to the empty string. `""` is distinct from
 * absent in the console's group-by, which is what we want: "no escalation" is a
 * real, reportable state, not a missing one.
 */
export function flattenParams(params: EventParams): EventParams {
  const out: EventParams = {};
  for (const [key, value] of Object.entries(params)) {
    out[key] = value === null || value === undefined ? "" : value;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Initialisation                                                      */
/* ------------------------------------------------------------------ */

/**
 * The `measurementId` question, answered in one place.
 *
 * A Firebase web config carries `measurementId` (the `G-XXXXXXX` id) when the
 * project has Analytics enabled, and `getAnalytics()` requires it. This app's
 * `FirebaseEnv` has no such field, and deliberately so: Analytics is the only
 * Firebase product in use that sends data to a third party, and making it
 * opt-in by env var means a build without the id is a build that cannot phone
 * home, rather than one that merely chooses not to.
 *
 * When the id is absent the module is INERT, not broken: `createAnalyticsLayer`
 * returns an emitter that drops events and a property setter that does nothing.
 * Every call site can therefore be written unconditionally — there is no
 * `if (analytics)` at the call sites, which is the version of this design where
 * one of twenty sites eventually forgets.
 */
export function getMeasurementId(): string | null {
  const meta = import.meta as unknown as { env?: Record<string, string | boolean | undefined> };
  const raw = meta.env?.VITE_FIREBASE_MEASUREMENT_ID;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/**
 * The surface every call site uses.
 *
 * Declared as an interface rather than inferred from the factory so the inert
 * implementation can satisfy it without the two referencing each other — which
 * TypeScript rejects as a circular type alias.
 */
export interface AnalyticsLayer {
  /** Logs one catalogued event. A no-op when Analytics is unavailable. */
  emit: (event: AnalyticsEvent) => void;
  setUserProperties: (props: UserPropertyValues) => void;
  /** True when events are being dropped — for diagnostics only. */
  isInert: () => boolean;
}

/** The narrow slice of the Analytics SDK this module uses. */
interface AnalyticsSdk {
  isSupported: () => Promise<boolean>;
  getAnalytics: (app: FirebaseApp) => unknown;
  logEvent: (analytics: unknown, name: string, params: EventParams) => void;
  setUserProperties?: (analytics: unknown, props: UserPropertyValues) => void;
}

/**
 * Builds the event layer bound to one app instance.
 *
 * ── WHY THE QUEUE IS HERE AND ALSO IN timing-sink ──────────────────────────
 *
 * `createAnalyticsTimingSink` queues events until its own support probe
 * resolves, then drains through `logEvent`. Reusing it for these events would
 * be the obvious move, and it is wrong: the sink exposes `log(name, params)`
 * only. User properties need `setUserProperties`, which the `TimingSink`
 * interface does not have, and widening that interface to fit would make the
 * timing sink carry a concern it does not have.
 *
 * So this module owns one probe of its own — and both probes calling
 * `getAnalytics(app)` is safe because that function is idempotent per app.
 * The cost is one extra `isSupported()` per page load; the alternative was a
 * second interface on a module whose whole design is that it has exactly one
 * job.
 */
export function createAnalyticsLayer(app: FirebaseApp | null): AnalyticsLayer {
  if (!app) return inertAnalytics();

  const measurementId = getMeasurementId();
  if (!measurementId) return inertAnalytics();

  let analytics: unknown = null;
  let sdk: AnalyticsSdk | null = null;
  let dead = false;
  let probing = false;

  /** Events logged before the probe resolves. Bounded — see below. */
  const queue: { name: string; params: EventParams }[] = [];
  /** Properties set before the probe resolves. Last write per key wins. */
  const pendingProps: UserPropertyValues = {};

  const safeLog = (name: string, params: EventParams) => {
    if (!analytics || !sdk) return;
    try {
      sdk.logEvent(analytics, name, params);
    } catch {
      // Monitoring must never break the feature it monitors. An ad blocker
      // that intercepts the measurement request must not surface as a
      // failed verification.
    }
  };

  const applyProps = () => {
    if (!analytics || !sdk?.setUserProperties) return;
    try {
      sdk.setUserProperties(analytics, pendingProps);
    } catch {
      /* as above */
    }
  };

  const drain = () => {
    for (const item of queue.splice(0)) safeLog(item.name, item.params);
    applyProps();
  };

  const probe = () => {
    if (probing || analytics || dead) return;
    probing = true;
    void import("firebase/analytics")
      .then(async (mod) => {
        const s = mod as unknown as AnalyticsSdk;
        if (!(await s.isSupported())) {
          dead = true;
          queue.length = 0;
          return;
        }
        sdk = s;
        analytics = s.getAnalytics(app);
        drain();
      })
      .catch(() => {
        /*
         * Reached when `getAnalytics` rejects — most commonly
         * `analytics/argument-error` because the app was initialised without a
         * `measurementId`. That is checked above, so reaching here means the
         * id was present and something else went wrong. Either way: die quiet.
         */
        dead = true;
        queue.length = 0;
      })
      .finally(() => {
        probing = false;
      });
  };

  probe();

  return {
    /**
     * Logs one catalogued event. Excess-property checking makes a param that
     * is not in the map a compile error, and the union makes a misspelled
     * event name one too.
     */
    emit(event: AnalyticsEvent) {
      if (dead) return;
      const params = flattenParams(event.params as unknown as EventParams);
      if (analytics) {
        safeLog(event.name, params);
        return;
      }
      /*
       * Bounded at 64: one verification produces roughly a dozen events plus
       * one per claim, and a browser that never resolves the probe must not
       * grow this without end. Over the bound, the OLDEST is dropped — the
       * funnel-completion events at the end of a run are the ones worth
       * keeping, and they are the ones that arrive last.
       */
      if (queue.length >= 64) queue.shift();
      queue.push({ name: event.name, params });
    },

    setUserProperties(props: UserPropertyValues) {
      if (dead) return;
      Object.assign(pendingProps, props);
      applyProps();
    },

    /** True when events are being dropped — for diagnostics only. */
    isInert: () => dead || !measurementId,
  };
}

/**
 * The demo-mode / no-Firebase implementation.
 *
 * Returned rather than `null` so no call site ever needs a null check. Demo mode
 * is a first-class way to use this product (it is what runs in CI and in the
 * public demo), and it must not be a code path where event calls are written
 * differently from the real one.
 */
function inertAnalytics(): AnalyticsLayer {
  return {
    emit() {
      /* no-op by design */
    },
    setUserProperties() {
      /* no-op by design */
    },
    isInert: () => true,
  };
}
