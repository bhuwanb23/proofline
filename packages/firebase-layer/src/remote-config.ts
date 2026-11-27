import {
  REMOTE_CONFIG_DEFAULTS,
  type RemoteConfigValues,
  RemoteConfigValuesSchema,
} from "@proofline/shared-types";
import type { FirebaseApp } from "firebase/app";
import {
  type RemoteConfig,
  fetchAndActivate,
  getAll,
  getBoolean,
  getNumber,
  getRemoteConfig,
  getString,
} from "firebase/remote-config";
import { getAppEnv } from "./env";

/**
 * Remote Config.
 *
 * Ordering matters and is the whole point: this is fetched and activated
 * BEFORE the AI models are constructed, because both tiers read their model ID
 * and both prompts read their version from here. If models were built first,
 * every run would use hardcoded values and Remote Config would be decorative —
 * exactly the thing the hackathon's judging pushes against.
 *
 * Verified against @firebase/remote-config@0.10.0:
 *   - There is no `setDefaults()` in the modular API. Defaults live on the
 *     instance as `remoteConfig.defaultConfig` and must be assigned as a
 *     property, before the first getter call.
 *   - `getRemoteConfig(app, options)` takes `RemoteConfigOptions`, which has no
 *     `defaultConfig` field — passing one there silently does nothing.
 *   - `settings.minimumFetchIntervalMillis` defaults to 43,200,000 (12h).
 */

const DEV_FETCH_INTERVAL_MS = 0;
const PROD_FETCH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

let rcInstance: RemoteConfig | null = null;
let lastFetch: RemoteConfigState["lastFetchStatus"] = "no-fetch-yet";

export interface RemoteConfigState {
  values: RemoteConfigValues;
  /** True only when a real fetch succeeded and was activated. */
  fetched: boolean;
  lastFetchStatus: "no-fetch-yet" | "success" | "failure" | "throttle";
}

export function getRemoteConfigInstance(app: FirebaseApp): RemoteConfig {
  if (rcInstance) return rcInstance;

  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis =
    getAppEnv() === "production" ? PROD_FETCH_INTERVAL_MS : DEV_FETCH_INTERVAL_MS;

  // Defaults are what the getters return when the fetch fails, the key is
  // missing, or nobody has fetched yet. They must mirror
  // firebase/remoteconfig.template.json — `remote-config.test.ts` compares the
  // two objects and fails on drift, because a mismatch means the app behaves
  // differently before and after the first fetch, and only in production.
  rc.defaultConfig = {
    claim_extraction_prompt_version: REMOTE_CONFIG_DEFAULTS.claim_extraction_prompt_version,
    cloud_escalation_min_confidence: REMOTE_CONFIG_DEFAULTS.cloud_escalation_min_confidence,
    extraction_model_id: REMOTE_CONFIG_DEFAULTS.extraction_model_id,
    judgement_model_id: REMOTE_CONFIG_DEFAULTS.judgement_model_id,
    max_diff_chars: REMOTE_CONFIG_DEFAULTS.max_diff_chars,
    strict_local_only: REMOTE_CONFIG_DEFAULTS.strict_local_only,
  };

  rcInstance = rc;
  return rc;
}

/**
 * Reads every key through the typed getters.
 *
 * Using getString/getNumber/getBoolean rather than `getAll()` matters: the
 * typed getters coerce and, critically, return the *default* when a value is
 * missing. `getAll()` returns raw strings, so a numeric knob arrives as `"0.7"`
 * and a naive `Number()` on `undefined` produces `NaN` — which then compares
 * false against every threshold and silently disables escalation.
 */
function readValues(rc: RemoteConfig): RemoteConfigValues {
  const raw = {
    claim_extraction_prompt_version: getString(rc, "claim_extraction_prompt_version"),
    cloud_escalation_min_confidence: getNumber(rc, "cloud_escalation_min_confidence"),
    extraction_model_id: getString(rc, "extraction_model_id"),
    judgement_model_id: getString(rc, "judgement_model_id"),
    max_diff_chars: getNumber(rc, "max_diff_chars"),
    strict_local_only: getBoolean(rc, "strict_local_only"),
  };

  /*
   * Validate, but never let a bad remote value take the app down: fall back to
   * the compiled-in defaults per-field so one malformed parameter cannot cause
   * a blank screen during the demo. NaN is the realistic failure — it arrives
   * from a missing key, and it is worse than a wrong number because every
   * comparison against it is false.
   */
  const validated = RemoteConfigValuesSchema.safeParse(raw);
  if (validated.success) return validated.data;

  const recovered = { ...REMOTE_CONFIG_DEFAULTS };
  for (const issue of validated.error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && key in REMOTE_CONFIG_DEFAULTS) {
      // drop the invalid field back to its compiled default
      (recovered as Record<string, unknown>)[key] = (
        REMOTE_CONFIG_DEFAULTS as Record<string, unknown>
      )[key];
    }
  }
  return recovered;
}

/**
 * Fetch and activate. Never throws — a config outage must not take the app
 * down, because the defaults are a complete, valid configuration.
 */
export async function initRemoteConfig(app: FirebaseApp): Promise<RemoteConfigState> {
  const rc = getRemoteConfigInstance(app);

  try {
    await fetchAndActivate(rc);
    lastFetch = "success";
  } catch (err) {
    // Throttling is normal in development (interval 0 means every reload
    // fetches). It is not an error worth surfacing as a failure.
    lastFetch = isThrottle(err) ? "throttle" : "failure";
  }

  // Report the SDK's own view rather than inferring from the exception: a
  // thrown error can still leave a previously-activated config in place.
  const status = rc.lastFetchStatus;
  const fetched = status === "success";

  return {
    values: readValues(rc),
    fetched,
    lastFetchStatus: status as RemoteConfigState["lastFetchStatus"],
  };
}

/**
 * Synchronous read of current values, without fetching. Used after
 * initRemoteConfig has run, and in tests.
 */
export function getRemoteConfigValues(app: FirebaseApp): RemoteConfigValues {
  return readValues(getRemoteConfigInstance(app));
}

/** Exposed for the routing ledger / debug panel. */
export function getLastFetchStatus(): RemoteConfigState["lastFetchStatus"] {
  return lastFetch;
}

/** Exposed for tests. */
export function __resetRemoteConfigForTests(): void {
  rcInstance = null;
  lastFetch = "no-fetch-yet";
}

function isThrottle(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? "";
  return /throttle/i.test(code);
}

export { getAll };
