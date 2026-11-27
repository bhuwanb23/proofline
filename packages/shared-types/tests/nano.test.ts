import { describe, expect, it } from "vitest";
import {
  createNanoTracker,
  describeNano,
  forcesCloud,
  isUsableNow,
  reasonFromInitError,
  runSummary,
  shouldWait,
} from "../src/nano";

/**
 * Phase 2.1.1 — the five unavailability scenarios.
 *
 * Phase 1 had one boolean, so a user waiting for a download, a user on Chrome
 * 120, and a user behind an enterprise policy all saw "on-device model
 * unavailable". The scenarios produce genuinely different remedies — wait, use a
 * different browser, or call your administrator — so they must be distinguished.
 */

describe("the tracker walks through the documented states", () => {
  it("starts UNCHECKED", () => {
    const { get } = createNanoTracker();
    expect(get().state).toBe("UNCHECKED");
    expect(get().mayRecover).toBe(true);
  });

  it("goes INITIALIZING → AVAILABLE on success", () => {
    const { get, transitions } = createNanoTracker();
    expect(transitions.begin().state).toBe("INITIALIZING");
    expect(transitions.available().state).toBe("AVAILABLE");
    expect(get().progress).toBe(1);
    expect(isUsableNow(get())).toBe(true);
  });

  it("goes DOWNLOADING while progress is between 0 and 1", () => {
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.progress(0.42);
    expect(get().state).toBe("DOWNLOADING");
    expect(get().reason).toBe("download_incomplete");
    // The badge must carry the percentage, because that is the only thing that
    // tells the user the wait is finite.
    expect(get().label).toContain("42%");
  });

  it("reaches AVAILABLE when progress hits 1", () => {
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.progress(1);
    expect(get().state).toBe("AVAILABLE");
  });

  it("records a timeout WITHOUT declaring the machine incapable", () => {
    // Scenario 4. This is the distinction the whole file exists for: a timed-out
    // download usually completes, so the next run may well be local.
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.timedOut();
    expect(get().state).toBe("TIMED_OUT");
    expect(get().reason).toBe("init_timeout");
    expect(get().mayRecover).toBe(true);
    expect(get().detail).toMatch(/next run may be local/i);
  });

  it("records a generation failure without losing the model", () => {
    // Scenario 5: the device is fine, this call was not.
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.available();
    transitions.generateFailed("generate_failed");
    expect(get().state).toBe("ERROR");
    expect(get().mayRecover).toBe(true);
  });

  it("marks a policy block as unrecoverable", () => {
    // Scenario 3. Telling this user to "try again later" wastes their time —
    // only an administrator can change it.
    const { get, transitions } = createNanoTracker();
    transitions.unavailable("policy_disabled");
    expect(get().state).toBe("UNAVAILABLE");
    expect(get().mayRecover).toBe(false);
    expect(get().detail).toMatch(/administrator/i);
  });

  it("marks an old browser as unrecoverable and names the requirement", () => {
    // Scenario 1.
    const { get, transitions } = createNanoTracker();
    transitions.unavailable("not_supported");
    expect(get().mayRecover).toBe(false);
    expect(get().detail).toMatch(/Chrome 139/);
  });

  it("distinguishes cloud fallback by choice from unavailability", () => {
    // Scenario: Nano is ready, but the diff was too large. The badge must say
    // "using cloud for this run", not "on-device unavailable" — the machine is
    // perfectly capable.
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.available();
    transitions.cloudFallback("context_too_large");
    expect(get().state).toBe("CLOUD_FALLBACK");
    expect(get().label).toMatch(/cloud for this run/i);
    expect(get().mayRecover).toBe(true);
  });

  it("resets cleanly", () => {
    const { get, transitions } = createNanoTracker();
    transitions.begin();
    transitions.unavailable("policy_disabled");
    expect(transitions.reset().state).toBe("UNCHECKED");
    expect(get().reason).toBe("none");
  });
});

describe("reasonFromInitError", () => {
  it("classifies policy errors first", () => {
    // Chrome's "not available" text appears in the policy case too, so policy
    // must win or an administrator-managed machine is told to update Chrome.
    expect(reasonFromInitError(new Error("Not available: disabled by enterprise policy"))).toBe(
      "policy_disabled"
    );
  });

  it("classifies a missing gesture", () => {
    expect(reasonFromInitError(new Error("Requires user activation"))).toBe("gesture_required");
  });

  it("classifies an unsupported browser", () => {
    expect(reasonFromInitError(new Error("LanguageModel is not available"))).toBe("not_supported");
  });

  it("classifies a download failure", () => {
    expect(reasonFromInitError(new Error("model download failed"))).toBe("download_failed");
  });

  it("does not invent a reason for an unknown error", () => {
    expect(reasonFromInitError(new Error("weird"))).toBe("unknown");
    expect(reasonFromInitError(null)).toBe("unknown");
  });
});

describe("policy helpers", () => {
  it("waits only during INITIALIZING", () => {
    expect(shouldWait("INITIALIZING")).toBe(true);
    // A download can legitimately take ten minutes; waiting would be worse than
    // proceeding in the cloud while it finishes.
    expect(shouldWait("DOWNLOADING")).toBe(false);
    expect(shouldWait("AVAILABLE")).toBe(false);
  });

  it("forces cloud for every non-available state except INITIALIZING/UNCHECKED", () => {
    expect(forcesCloud("AVAILABLE")).toBe(false);
    expect(forcesCloud("DOWNLOADING")).toBe(true);
    expect(forcesCloud("TIMED_OUT")).toBe(true);
    expect(forcesCloud("UNAVAILABLE")).toBe(true);
    expect(forcesCloud("ERROR")).toBe(true);
  });
});

describe("runSummary tells the user what happened in THIS run", () => {
  it("confirms on-device use plainly", () => {
    expect(runSummary(describeNano("AVAILABLE", "none", 1), true)).toMatch(/on your device/);
  });

  it("explains a download-driven cloud run without blaming the browser", () => {
    const summary = runSummary(describeNano("DOWNLOADING", "download_incomplete", 0.3), false);
    expect(summary).toMatch(/still downloading/i);
    expect(summary).not.toMatch(/can't|cannot|unsupported/i);
  });

  it("names the browser limitation when there is one", () => {
    const summary = runSummary(describeNano("UNAVAILABLE", "not_supported", 0), false);
    expect(summary).toMatch(/can't run/i);
  });
});
