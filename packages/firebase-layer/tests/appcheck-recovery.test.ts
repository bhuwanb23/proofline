import { describe, expect, it } from "vitest";
import { auditAppCheckBuildEnv } from "../src/appcheck-recovery";

/**
 * The four App Check failure modes (Phase 2.1.6) and their build-time guard.
 *
 * The runtime recovery path needs a live App Check instance and is exercised by
 * the classification tests instead; what is testable here is the CI check, which
 * is the part that prevents failure mode 4 from ever reaching a user.
 */
describe("auditAppCheckBuildEnv", () => {
  it("fails a production build carrying a debug token", () => {
    /*
     * Failure mode 4. A debug token is registered for ONE browser. Shipping it
     * means every judge presents an unregistered token and gets a 401 that looks
     * exactly like an App Check outage — which they will report as the app being
     * broken.
     */
    const problems = auditAppCheckBuildEnv({
      production: true,
      debugToken: "abc-123",
      recaptchaSiteKey: "site-key",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Debug tokens are per-browser");
  });

  it("fails a production build with no reCAPTCHA key", () => {
    // Failure mode 1. App Check cannot attest at all; every AI call is rejected.
    const problems = auditAppCheckBuildEnv({
      production: true,
      debugToken: null,
      recaptchaSiteKey: null,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("AI Logic call will be rejected");
  });

  it("passes a correctly configured production build", () => {
    expect(
      auditAppCheckBuildEnv({
        production: true,
        debugToken: null,
        recaptchaSiteKey: "site-key",
      })
    ).toEqual([]);
  });

  it("passes a development build using a debug token", () => {
    expect(
      auditAppCheckBuildEnv({
        production: false,
        debugToken: "abc-123",
        recaptchaSiteKey: null,
      })
    ).toEqual([]);
  });

  it("passes a development build using reCAPTCHA, noting it", () => {
    const problems = auditAppCheckBuildEnv({
      production: false,
      debugToken: null,
      recaptchaSiteKey: "site-key",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("info:");
  });
});
