// @vitest-environment jsdom
import { initializeApp } from "firebase/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetAppCheckForTests, initAppCheck } from "../src/app-check";

/**
 * These tests exercise the real Firebase App Check SDK, not a mock of it.
 *
 * The behaviour under test is the one I got wrong while writing this file: that
 * `provider: null` is impossible, and that in debug mode a placeholder provider
 * is still required but is never called. Proving the placeholder is NOT
 * invoked is the whole point — if that ever changes, every local AI call breaks
 * with a thrown error instead of silently falling back to something worse.
 */

function withEnv(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) {
    vi.stubEnv(k, v);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = undefined;
  __resetAppCheckForTests();
});

describe("debug provider on localhost", () => {
  it("initializes, sets the debug global, and never invokes the placeholder provider", async () => {
    withEnv({
      VITE_APPCHECK_DEBUG_TOKEN: "11111111-2222-3333-4444-555555555555",
      VITE_APPCHECK_RECAPTCHA_SITE_KEY: "",
    });

    // jsdom's default hostname
    expect(window.location.hostname).toBe("localhost");

    const app = initializeApp({ projectId: "test-project", apiKey: "k" }, "debug-test-app");
    const appCheck = initAppCheck(app);

    expect(appCheck).toBeDefined();

    // The SDK reads this global itself; our code must have set it first.
    expect((self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN).toBe(
      "11111111-2222-3333-4444-555555555555"
    );

    // The invariant that matters, and it is network-independent: the placeholder
    // CustomProvider must never be reached. The debug path still performs a
    // network exchange to mint a real token, which fails in a sandbox with no
    // egress — so assert on the *kind* of failure rather than on success.
    const { getToken } = await import("firebase/app-check");
    let failure: unknown = null;
    try {
      const result = await getToken(appCheck, /* forceRefresh */ true);
      // Reaching here means a token was minted; that is fine and healthy.
      expect(result.token).toBeTypeOf("string");
      return;
    } catch (err) {
      failure = err;
    }

    const message = failure instanceof Error ? failure.message : String(failure);
    // A debug-exchange or network error is acceptable. Our own placeholder
    // guard firing is NOT — it would mean debug mode did not short-circuit.
    expect(message).not.toMatch(/debug provider was invoked/i);
  }, 30000);
});

describe("hosted build refuses to start without reCAPTCHA", () => {
  it("throws a descriptive error instead of silently 401-ing later", () => {
    // Simulate a non-local host without a site key.
    vi.spyOn(window, "location", "get").mockReturnValue({
      hostname: "proofline-hackathon.web.app",
    } as Location);

    const app = initializeApp({ projectId: "test-project-2", apiKey: "k" }, "hosted-test-app");

    expect(() => initAppCheck(app)).toThrow(/reCAPTCHA site key/i);
  });
});
