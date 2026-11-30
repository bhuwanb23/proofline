import type { FirebaseApp } from "firebase/app";
import {
  type AppCheck,
  CustomProvider,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
  initializeAppCheck,
} from "firebase/app-check";
import { type AppCheckPlan, planAppCheck } from "./appcheck-routing";
import { getDebugToken, getRecaptchaProduct, getRecaptchaSiteKey } from "./env";

/**
 * App Check initialization.
 *
 * Two things here differ from the Phase 1 spec. Both were verified by reading
 * the installed @firebase/app-check source, not from memory — an earlier draft
 * of this file contained a claim that turned out to be wrong and is recorded in
 * docs/07-phase1-execution.md so the same mistake isn't repeated.
 *
 * 1. **The provider is chosen by host, not by `VITE_APP_ENV`.**
 *    The spec gates on `import.meta.env.VITE_APP_ENV === "development"`. That is
 *    the wrong signal. What matters is whether attestation can run at all, which
 *    depends on the host: a production build served on localhost still needs the
 *    debug provider, and a dev build on a public URL still needs reCAPTCHA.
 *    Worse, a debug token is per-browser and an unregistered one is rejected —
 *    shipping it to a hosted URL makes every judge's browser 401.
 *    `planAppCheck()` reads the hostname; see appcheck-routing.ts.
 *
 * 2. **The debug path passes a placeholder `CustomProvider`, not `null`.**
 *    `AppCheckOptions.provider` is a required field of type
 *    `CustomProvider | ReCaptchaV3Provider | ReCaptchaEnterpriseProvider`, so
 *    `provider: null` does not compile.
 *
 *    It does not matter at runtime, and the mechanism is worth knowing:
 *    `initializeAppCheck()` calls `initializeDebugMode()` first. If
 *    `self.FIREBASE_APPCHECK_DEBUG_TOKEN` is set, debug mode is enabled, and
 *    `getToken()` short-circuits into a debug-exchange branch *before* ever
 *    touching `state.provider.getToken()`. The placeholder provider is therefore
 *    never invoked. Its `getToken` throws anyway, so if a future SDK refactor
 *    ever does call it, the failure is loud instead of silent.
 */

let appCheckInstance: AppCheck | null = null;
let lastPlan: AppCheckPlan | null = null;

/** Exposed so the debug panel and the routing ledger can show what was chosen. */
export function getAppCheckPlan(): AppCheckPlan | null {
  return lastPlan;
}

/** Test seam: allows a fresh initialization per test without module reloads. */
export function __resetAppCheckForTests(): void {
  appCheckInstance = null;
  lastPlan = null;
}

export function initAppCheck(app: FirebaseApp): AppCheck {
  if (appCheckInstance) return appCheckInstance;

  // Vite replaces this at build time; the package typecheck does not load
  // Vite's ambient ImportMeta declarations.
  // @ts-expect-error DEV is provided by Vite in the web build.
  const isDevelopmentBuild = import.meta.env.DEV === true;
  const hostname = typeof window !== "undefined" ? window.location.hostname : "localhost";
  const isLocalHost = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);

  const plan = planAppCheck({
    // A production preview served on localhost must use the hosted provider
    // when a production reCAPTCHA key is present.
    hostname: !isDevelopmentBuild && isLocalHost ? "production.local" : hostname,
    debugToken: getDebugToken(),
    recaptchaSiteKey: getRecaptchaSiteKey(),
    recaptchaProduct: getRecaptchaProduct(),
  });
  lastPlan = plan;

  if (plan.provider === "disabled") {
    // Fail at startup rather than 401 on the first AI call, which surfaces as an
    // opaque permission error twenty screens later.
    throw new Error(`App Check misconfigured: ${plan.reason}`);
  }

  if (isDevelopmentBuild && plan.provider === "debug") {
    // Must be assigned BEFORE initializeAppCheck: the SDK reads this global
    // inside initializeDebugMode(), which initializeAppCheck calls first.
    (
      self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }
    ).FIREBASE_APPCHECK_DEBUG_TOKEN = plan.debugToken ?? true;

    appCheckInstance = initializeAppCheck(app, {
      // Never invoked while debug mode is enabled — see note 2 above.
      provider: new CustomProvider({
        getToken: () => {
          throw new Error(
            "App Check debug provider was invoked. Debug mode should have short-circuited before this point; FIREBASE_APPCHECK_DEBUG_TOKEN was probably not set before initializeAppCheck()."
          );
        },
      }),
      isTokenAutoRefreshEnabled: true,
    });
    return appCheckInstance;
  }

  /*
   * Phase 2.5.1 — reCAPTCHA Enterprise, not v3.
   *
   * The two providers have identical constructor signatures and are not
   * interchangeable: an Enterprise site key with the v3 provider (or vice versa)
   * produces tokens the project rejects, and the resulting error names neither
   * reCAPTCHA nor the mismatch. The product therefore comes from explicit config
   * rather than from a guess.
   *
   * THE SCORE THRESHOLD IS NOT SET HERE, and cannot be. `ReCaptchaEnterpriseProvider`
   * accepts only a site key; the 0.3 minimum score the spec asks for is an
   * app-level setting in the Firebase console (Security → App Check → app →
   * app risk threshold). Code cannot read it, set it, or verify it. docs/22
   * records the exact click path and the value, because it is the one part of
   * 2.5.1 that lives outside the repository.
   */
  const provider =
    plan.recaptchaProduct === "v3"
      ? new ReCaptchaV3Provider(plan.recaptchaSiteKey as string)
      : new ReCaptchaEnterpriseProvider(plan.recaptchaSiteKey as string);

  appCheckInstance = initializeAppCheck(app, {
    provider,
    // Required: without it the token expires during a long session and AI Logic
    // calls start failing with no obvious cause.
    isTokenAutoRefreshEnabled: true,
  });

  return appCheckInstance;
}
