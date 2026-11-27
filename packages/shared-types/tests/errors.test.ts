import { describe, expect, it } from "vitest";
import {
  ALL_ERROR_CODES,
  ProoflineError,
  classifyThrown,
  descriptorFor,
  isProoflineError,
  messageFor,
} from "../src/errors";

/**
 * Phase 2.1 — the error taxonomy.
 *
 * The important assertions are the structural ones: every code has a complete
 * descriptor, no message is empty, and every code has a recovery path. Those are
 * what turn Principle 1 from a sentence in a document into a property of the
 * build.
 */

describe("taxonomy completeness", () => {
  it("covers every code", () => {
    expect(ALL_ERROR_CODES.length).toBeGreaterThan(30);
  });

  it("gives every code a full descriptor", () => {
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      expect(d.code).toBe(code);
      expect(d.category).toBeTruthy();
      expect(d.severity).toBeTruthy();
      expect(d.surface).toBeTruthy();
      expect(d.recovery).toBeTruthy();
    }
  });

  it("gives every code a non-empty user-facing message", () => {
    for (const code of ALL_ERROR_CODES) {
      const { message } = messageFor(code);
      expect(message.length).toBeGreaterThan(8);
      // A message that ends up in the UI must not leak the internal code.
      expect(message).not.toContain("undefined");
      expect(message).not.toMatch(/^[a-z_]+$/);
    }
  });

  it("gives every fatal code a recovery action other than none", () => {
    // Principle 1: every failure has a path. A fatal error with recovery "none"
    // is a dead end, which is exactly what the principle forbids.
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      if (d.severity === "fatal") expect(d.recovery).not.toBe("none");
    }
  });

  it("names a field whenever it asks the user to edit one", () => {
    // The rule is one-directional. `recovery: edit_input` may not say "go fix
    // something" without saying what. The converse does NOT hold: a code can
    // legitimately name the field it is *about* while asking for no action —
    // `input_diff_too_large` is about the diff but there is nothing to edit,
    // because the parse already succeeded on what it could read.
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      if (d.recovery === "edit_input") expect(d.field).not.toBeNull();
    }
  });

  it("uses a string field name for every field it names", () => {
    const valid = new Set(["handoff", "diff", "testOutput"]);
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      if (d.field !== null) expect(valid.has(d.field)).toBe(true);
    }
  });

  it("marks degraded/info as recoverable and fatal as not", () => {
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      const keepsGoing = d.severity === "info" || d.severity === "degraded";
      expect(d.recoverable).toBe(keepsGoing);
    }
  });

  it("routes degraded errors away from the top-level banner", () => {
    // Degraded means the run continues. Blocking the screen for it would be
    // worse than the degradation itself.
    for (const code of ALL_ERROR_CODES) {
      const d = descriptorFor(code);
      if (d.severity === "degraded") {
        expect(["drawer_note", "banner", "silent"]).toContain(d.surface);
      }
    }
  });
});

describe("ProoflineError", () => {
  it("carries its code and descriptor", () => {
    const err = new ProoflineError("input_diff_not_a_diff", { stage: "parse" });
    expect(err.code).toBe("input_diff_not_a_diff");
    expect(err.descriptor.category).toBe("input");
    expect(err.stage).toBe("parse");
    expect(err.message).toBe(messageFor("input_diff_not_a_diff").message);
  });

  it("is recognisable across a module boundary", () => {
    const err: unknown = new ProoflineError("infra_network_offline");
    expect(isProoflineError(err)).toBe(true);
    expect(isProoflineError(new Error("network offline"))).toBe(false);
  });

  it("reports whether the run can continue", () => {
    expect(new ProoflineError("input_diff_context_format").isDegraded).toBe(true);
    expect(new ProoflineError("infra_auth_required").isDegraded).toBe(false);
  });

  it("preserves a cause without rendering it", () => {
    const cause = new Error("underlying SDK detail");
    const err = new ProoflineError("ai_device_unavailable", { cause });
    expect(err.cause).toBe(cause);
    expect(err.message).not.toContain("underlying SDK detail");
  });
});

describe("classifyThrown", () => {
  it("passes a ProoflineError's code straight through", () => {
    expect(classifyThrown(new ProoflineError("wasm_panic"))).toBe("wasm_panic");
  });

  it("recognises auth failures", () => {
    expect(classifyThrown(new Error("auth/id-token-expired"))).toBe("infra_auth_required");
  });

  it("distinguishes permission denial from auth failure", () => {
    expect(classifyThrown(new Error("Missing or insufficient permissions"))).toBe(
      "infra_permission_denied"
    );
  });

  it("recognises App Check rejections before permission errors", () => {
    // Ordering matters: App Check failures also mention permissions. Reporting
    // them as an auth problem sends the user to sign in again, which will not
    // help.
    expect(classifyThrown(new Error("App Check token rejected: PERMISSION_DENIED"))).toBe(
      "infra_appcheck_rejected"
    );
  });

  it("recognises network failures", () => {
    expect(classifyThrown(new Error("Failed to fetch"))).toBe("infra_network_offline");
    expect(classifyThrown(new Error("ECONNREFUSED"))).toBe("infra_network_offline");
  });

  it("recognises rate limits", () => {
    expect(classifyThrown(new Error("RESOURCE_EXHAUSTED: quota exceeded"))).toBe(
      "ai_cloud_rate_limited"
    );
  });

  it("falls back to unknown rather than mislabelling", () => {
    // An unknown error must stay unknown. Defaulting it to "infrastructure"
    // would hide a real software bug behind "check your connection".
    expect(classifyThrown(new Error("something entirely novel"))).toBe("unknown_error");
    expect(classifyThrown(undefined)).toBe("unknown_error");
    expect(classifyThrown(null)).toBe("unknown_error");
  });
});

describe("App Check failure modes are distinguished (Phase 2.1.6)", () => {
  /*
   * The four modes have incompatible recoveries, so classification has to keep
   * them apart. The general `appcheck` pattern sits LAST in the ladder; these
   * tests pin that ordering, because a reordering would silently route a
   * deployment bug to "try disabling your VPN".
   */
  it("classifies a misconfigured site key as a deployment error", () => {
    for (const message of [
      "FirebaseError: App Check: invalid-app-id (appCheck/invalid-app-id).",
      "appCheck/app-not-registered",
      "App Check: recaptcha-not-configured",
      "Firebase App Check is not registered for this app",
    ]) {
      expect(classifyThrown(new Error(message))).toBe("infra_appcheck_misconfigured");
    }
  });

  it("classifies an unrecoverable token exchange as refreshable", () => {
    // `token-error` usually means a stale token the SDK has not rotated.
    for (const message of [
      "appCheck/token-error",
      "app-check/fetch-status-error",
      "App Check: could not refresh token",
    ]) {
      expect(classifyThrown(new Error(message))).toBe("infra_appcheck_refresh_failed");
    }
  });

  it("classifies a low reCAPTCHA score as a user-actionable false positive", () => {
    // The only App Check outcome where the user has a remedy.
    for (const message of [
      "App Check: recaptcha score too low",
      "appCheck: request blocked as suspicious",
      "recaptcha denied",
    ]) {
      expect(classifyThrown(new Error(message))).toBe("infra_appcheck_bot_flagged");
    }
  });

  it("falls back to the generic code for an unrecognised App Check error", () => {
    expect(classifyThrown(new Error("appCheck/unknown-failure"))).toBe("infra_appcheck_rejected");
  });

  it("gives every App Check code a message and a recovery that fits it", () => {
    // A deployment bug must not tell the user to try again: no retry fixes it.
    const misconfigured = descriptorFor("infra_appcheck_misconfigured");
    expect(misconfigured.recovery).not.toBe("retry_stage");
    expect(messageFor("infra_appcheck_misconfigured").message).not.toMatch(/app.?check|recaptcha/i);

    const bot = messageFor("infra_appcheck_bot_flagged");
    // The only one where specific advice is honest.
    expect(bot.detail).toMatch(/VPN|privacy/i);

    // Transient: must be silent, not a banner over the user's work.
    expect(descriptorFor("infra_appcheck_refresh_failed").surface).toBe("silent");
  });
});

describe("offline codes (Phase 2.1.5)", () => {
  it("separates 'blocked action' from 'losing data'", () => {
    /*
     * Two situations that pull opposite ways. The queue-full case is the only
     * offline failure that loses work, so it must not read like the nudge shown
     * for a blocked button.
     */
    const blocked = messageFor("infra_offline_blocked");
    const queueFull = messageFor("infra_write_queue_full");

    expect(blocked.message).toMatch(/offline/i);
    expect(queueFull.message).not.toMatch(/^you're offline/i);
    expect(queueFull.message).toMatch(/couldn't be saved/i);
    // It must reassure, because a frightened user abandons the tab.
    expect(queueFull.detail).toMatch(/nothing already saved is lost/i);
  });

  it("never makes an offline code fatal", () => {
    // Connectivity loss is always survivable: Firestore queues, listeners serve
    // from cache. A fatal classification would offer a dead end.
    for (const code of ["infra_offline_blocked", "infra_write_queue_full"] as const) {
      expect(descriptorFor(code).severity).not.toBe("fatal");
      expect(descriptorFor(code).recovery).toBe("wait_and_retry");
    }
  });
});
