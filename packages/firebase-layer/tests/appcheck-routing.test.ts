import { describe, expect, it } from "vitest";
import { planAppCheck } from "../src/appcheck-routing";

/**
 * These tests protect the single most expensive mistake available in this
 * project: shipping a debug token to a hosted URL. It looks fine to the
 * developer (who has the token safelisted) and 401s for every judge.
 */

describe("local hosts use the debug provider", () => {
  for (const hostname of ["localhost", "127.0.0.1", "[::1]", "::1"]) {
    it(`${hostname} → debug`, () => {
      const plan = planAppCheck({ hostname });
      expect(plan.provider).toBe("debug");
      expect(plan.blocking).toBe(false);
    });
  }
});

describe("hosted builds use reCAPTCHA", () => {
  it("hosted with a site key → recaptcha", () => {
    const plan = planAppCheck({
      hostname: "proofline-hackathon.web.app",
      recaptchaSiteKey: "6Lc-example",
    });
    expect(plan.provider).toBe("recaptcha");
    expect(plan.recaptchaSiteKey).toBe("6Lc-example");
    expect(plan.blocking).toBe(false);
  });

  it("hosted WITHOUT a site key → blocking, never a silent debug fallback", () => {
    const plan = planAppCheck({ hostname: "proofline-hackathon.web.app" });
    expect(plan.provider).toBe("disabled");
    expect(plan.blocking).toBe(true);
    expect(plan.reason).toMatch(/recaptcha/i);
  });

  it("never selects the debug provider for a hosted host", () => {
    // Even when a debug token is available. This is the regression guard.
    const plan = planAppCheck({
      hostname: "proofline-hackathon.web.app",
      debugToken: "aaaa-bbbb-cccc",
    });
    expect(plan.provider).not.toBe("debug");
  });
});

describe("preview and custom domains behave like production", () => {
  for (const hostname of [
    "proofline-hackathon.firebaseapp.com",
    "localhost.evil.example.com", // must NOT be treated as localhost
    "5173-proofline.e2b.app",
  ]) {
    it(`${hostname} requires reCAPTCHA`, () => {
      const plan = planAppCheck({ hostname, recaptchaSiteKey: "key" });
      expect(plan.provider).toBe("recaptcha");
    });
  }
});

/* ------------------------------------------------------------------ */
/* reCAPTCHA product selection (Phase 2.5.1)                          */
/* ------------------------------------------------------------------ */

describe("reCAPTCHA product", () => {
  /**
   * The migration from v3 to Enterprise is a CODE change with a CONSOLE
   * dependency, and the two providers are not interchangeable.
   *
   * `new ReCaptchaV3Provider(key)` and `new ReCaptchaEnterpriseProvider(key)`
   * have identical signatures, so passing an Enterprise key to the v3 provider
   * compiles, runs, produces a token, and is then rejected by the project. The
   * failure surfaces as an App Check error that names neither reCAPTCHA nor the
   * mismatch. Explicit config is the only thing that prevents it.
   */

  it("defaults to Enterprise — the product Phase 2.5 deploys", () => {
    const plan = planAppCheck({ hostname: "proofline.web.app", recaptchaSiteKey: "k" });
    expect(plan.provider).toBe("recaptcha");
    expect(plan.recaptchaProduct).toBe("enterprise");
  });

  it("honours an explicit v3 selection", () => {
    // v3 stays available so a project without an Enterprise key yet can deploy
    // through the migration window instead of 401ing.
    const plan = planAppCheck({
      hostname: "proofline.web.app",
      recaptchaSiteKey: "k",
      recaptchaProduct: "v3",
    });
    expect(plan.recaptchaProduct).toBe("v3");
    expect(plan.reason).toMatch(/deprecated/i);
  });

  it("says where the score threshold lives", () => {
    /*
     * The spec asks for a 0.3 threshold, which is an app-level console setting:
     * `ReCaptchaEnterpriseProvider` takes only a site key and no SDK call reads
     * or writes the threshold. Pointing at the doc from the plan's own reason
     * means whoever is staring at App Check failures has one obvious next step.
     */
    const plan = planAppCheck({ hostname: "proofline.web.app", recaptchaSiteKey: "k" });
    expect(plan.reason).toMatch(/console setting/);
    expect(plan.reason).toMatch(/docs\/22/);
  });

  it("does not claim a product for the debug or disabled paths", () => {
    // A `recaptchaProduct` on a debug plan would suggest the local host attests
    // through reCAPTCHA. It does not, and somebody would spend an afternoon
    // wondering why their site key is ignored.
    const local = planAppCheck({ hostname: "localhost", debugToken: "t" });
    expect(local.recaptchaProduct).toBeUndefined();

    const missing = planAppCheck({ hostname: "proofline.web.app" });
    expect(missing.provider).toBe("disabled");
    expect(missing.recaptchaProduct).toBeUndefined();
  });
});
