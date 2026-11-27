/**
 * App Check provider routing — the decision that quietly breaks hosted demos.
 *
 * Mechanics, verified against the Firebase docs:
 *
 *   - App Check is auto-enforced for Firebase AI Logic (since Nov 2, 2026).
 *   - The debug provider prints a token per *browser instance*. It is only
 *     accepted once that exact token is safelisted in the console.
 *   - Therefore a debug token works on the machine that registered it and
 *     fails everywhere else, including a judge opening your hosted URL.
 *
 * So the provider is chosen from the *host*, not from a build flag:
 *
 *   localhost / 127.0.0.1  → debug provider (no attestation possible locally)
 *   [::1]                  → debug provider
 *   anything else          → reCAPTCHA v3 (works in any browser, any machine)
 *
 * This function is pure so it can be unit-tested without a browser.
 */

export type AppCheckProvider = "debug" | "recaptcha" | "disabled";

export interface AppCheckPlan {
  provider: AppCheckProvider;
  /** Human-readable reason, surfaced in the debug panel and in logs. */
  reason: string;
  /** Non-null only when provider === "recaptcha". */
  recaptchaSiteKey?: string;
  /** Non-null only when provider === "debug". */
  debugToken?: string;
  /** Fatal misconfiguration: the app cannot make AI Logic calls at all. */
  blocking: boolean;
}

export function planAppCheck(input: {
  hostname: string;
  debugToken?: string;
  recaptchaSiteKey?: string;
}): AppCheckPlan {
  const isLocal =
    input.hostname === "localhost" ||
    input.hostname === "127.0.0.1" ||
    input.hostname === "[::1]" ||
    input.hostname === "::1";

  if (isLocal) {
    return {
      provider: "debug",
      reason:
        "Local development: attestation cannot run on localhost, so the App Check debug provider is used. The printed token must be safelisted in the Firebase console.",
      debugToken: input.debugToken,
      blocking: false,
    };
  }

  if (!input.recaptchaSiteKey) {
    // Hosted without reCAPTCHA is not a warning — it is a guaranteed 401 for
    // every visitor who is not the developer.
    return {
      provider: "disabled",
      reason:
        "Hosted build has no reCAPTCHA site key. App Check will reject requests from every browser except one holding a safelisted debug token. Set VITE_APPCHECK_RECAPTCHA_SITE_KEY before sharing this URL.",
      blocking: true,
    };
  }

  return {
    provider: "recaptcha",
    reason: "Hosted build: reCAPTCHA v3 attests every visitor, so the demo works in any browser.",
    recaptchaSiteKey: input.recaptchaSiteKey,
    blocking: false,
  };
}
