/**
 * App Check failure recovery (Phase 2.1.6).
 *
 * Four failure modes with four different recoveries. The whole file exists to
 * keep them apart, because the tempting shortcut — one `catch` that says "app
 * check failed, please refresh" — gives the wrong advice in three of the four
 * cases:
 *
 *   1. Misconfigured site key      → nothing the user can do. Deployment bug.
 *   2. Token expired / refresh failed → a forced refresh genuinely recovers it.
 *   3. Legitimate bot false positive → the user CAN act (disable the VPN).
 *   4. Token for the wrong app      → deployment bug, caught by a CI check.
 *
 * Collapsing (1) into (3) tells a user to disable their VPN to fix a broken
 * deployment, and no amount of trying will work. Collapsing (2) into (1) alarms
 * them about a transient hiccup that a retry fixes silently.
 */

import type { ErrorCode } from "@proofline/shared-types";
import { classifyThrown } from "@proofline/shared-types";
import type { AppCheck } from "firebase/app-check";
import { getToken } from "firebase/app-check";

/**
 * Errors that a forced token refresh plus one retry can plausibly fix.
 *
 * Deliberately narrow. `token-error` is here because it is usually a stale token
 * the SDK has not rotated; `fetch-status-error` and `network-error` are
 * transient by construction. `invalid-app-id` and `app-not-registered` are NOT
 * here — retrying a misconfiguration is just a slower way to fail.
 */
const REFRESHABLE = new Set([
  "appCheck/token-error",
  "app-check/token-error",
  "appCheck/fetch-status-error",
  "app-check/fetch-status-error",
  "appCheck/network-error",
  "app-check/network-error",
]);

export interface AppCheckRecoveryResult {
  /** True when the retry succeeded and the caller may continue. */
  recovered: boolean;
  /** The code to surface if it did not. */
  code: ErrorCode;
  /** Log-line detail. Never rendered to the user. */
  detail: string;
}

/**
 * Attempts recovery from an App Check failure.
 *
 * Shape: force a fresh token, then let the caller retry exactly once. No loops.
 * A retry loop against a rejected attestation is how you get rate-limited by
 * reCAPTCHA, which then looks like failure mode 3 and sends the user chasing a
 * ghost.
 *
 * `isTokenAutoRefreshEnabled: true` (set in app-check.ts) handles the ordinary
 * expiry case invisibly. This path is for when the auto-refresh itself failed —
 * which is exactly the case the SDK does not recover from on its own.
 */
export async function recoverAppCheck(
  err: unknown,
  appCheck: AppCheck | null
): Promise<AppCheckRecoveryResult> {
  const raw = err instanceof Error ? err.message : String(err ?? "");

  // Extract a Firebase-style code if one is embedded in the message. The SDK
  // does not always preserve `err.code` across the AI Logic boundary, so the
  // string is checked too.
  const codeMatch = raw.match(/\b(?:app-?check|appCheck)\/[a-z-]+/i);
  const sdkCode = codeMatch?.[0] ?? "";

  const classified = classifyThrown(err);
  const isRefreshable = REFRESHABLE.has(sdkCode) || classified === "infra_appcheck_refresh_failed";

  if (!isRefreshable || !appCheck) {
    return {
      recovered: false,
      code: classified,
      detail: `App Check failure not eligible for retry (code=${sdkCode || "none"}, classified=${classified})`,
    };
  }

  try {
    /*
     * `getToken(appCheck, true)` forces a network round-trip.
     *
     * The second argument matters: without `forceRefresh`, the SDK returns the
     * cached token — the same rejected one — and the retry cannot possibly
     * succeed. That silent no-op is the bug this file exists to prevent.
     */
    await getToken(appCheck, true);
    return {
      recovered: true,
      code: "infra_appcheck_refresh_failed",
      detail: "Forced App Check token refresh succeeded; retrying once.",
    };
  } catch (refreshErr) {
    const refreshMessage =
      refreshErr instanceof Error ? refreshErr.message : String(refreshErr ?? "");
    return {
      recovered: false,
      code: classifyThrown(refreshErr),
      detail: `Forced App Check token refresh failed: ${refreshMessage}`,
    };
  }
}

/**
 * CI/deploy-time guard (failure mode 4).
 *
 * A production build must never carry a debug token. This is checked in the
 * build, not at runtime, because by the time the app runs the damage is already
 * done: every judge's browser presents an unregistered debug token and gets a
 * 401 that looks exactly like an App Check outage.
 *
 * Returns the list of problems. Empty means clean.
 */
export function auditAppCheckBuildEnv(env: {
  production: boolean;
  debugToken: string | null;
  recaptchaSiteKey: string | null;
}): string[] {
  const problems: string[] = [];

  if (env.production && env.debugToken) {
    problems.push(
      "VITE_APPCHECK_DEBUG_TOKEN is set in a production build. Debug tokens are per-browser and unregistered ones are rejected — every user would fail attestation."
    );
  }
  if (env.production && !env.recaptchaSiteKey) {
    problems.push(
      "VITE_RECAPTCHA_SITE_KEY is missing in a production build. App Check cannot attest, so every AI Logic call will be rejected."
    );
  }
  if (!env.production && env.recaptchaSiteKey && !env.debugToken) {
    /*
     * Not an error — a dev build on a public URL legitimately wants reCAPTCHA.
     * Worth a note only because it is unusual and explains why debug logging is
     * not producing what someone expects.
     */
    problems.push(
      "info: development build supplies a reCAPTCHA site key and no debug token; attestation will use reCAPTCHA."
    );
  }

  return problems;
}
