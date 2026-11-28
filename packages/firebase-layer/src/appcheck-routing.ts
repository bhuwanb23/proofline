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

/**
 * Which reCAPTCHA product the site key belongs to.
 *
 * Phase 2.5.1 migrates from reCAPTCHA v3 to reCAPTCHA Enterprise. The two need
 * DIFFERENT provider classes with the SAME constructor signature
 * (`new XProvider(siteKey)`), so passing a v3 key to the Enterprise provider
 * does not throw — it silently produces tokens that the project rejects, and
 * every AI call 401s with an App Check error that mentions neither reCAPTCHA
 * nor the mismatch.
 *
 * The selector is therefore explicit config, defaulting to Enterprise because
 * that is what Phase 2.5 deploys. "v3" remains available so an existing v3
 * project can run without a code change during the migration window.
 */
export type RecaptchaProduct = "enterprise" | "v3";

export interface AppCheckPlan {
  provider: AppCheckProvider;
  /** Only meaningful when provider === "recaptcha". */
  recaptchaProduct?: RecaptchaProduct;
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
  recaptchaProduct?: RecaptchaProduct;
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

  const product: RecaptchaProduct = input.recaptchaProduct ?? "enterprise";

  return {
    provider: "recaptcha",
    recaptchaProduct: product,
    reason:
      product === "enterprise"
        ? "Hosted build: reCAPTCHA Enterprise attests every visitor, so the demo works in any browser. Score threshold is a console setting — see docs/22."
        : "Hosted build: reCAPTCHA v3 attests every visitor. This product is deprecated for new keys; migrate to Enterprise (docs/22).",
    recaptchaSiteKey: input.recaptchaSiteKey,
    blocking: false,
  };
}
