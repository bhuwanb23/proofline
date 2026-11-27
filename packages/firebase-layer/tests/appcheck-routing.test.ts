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
