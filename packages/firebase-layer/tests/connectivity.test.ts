import { describe, expect, it } from "vitest";
import {
  OFFLINE_CONFIRM_MS,
  deriveConnectionState,
  isWriteQueueOverflow,
  offlineCapabilities,
} from "../src/connectivity";

/**
 * The offline state machine (Phase 2.1.5).
 *
 * Every assertion here corresponds to a decision a user will feel. The most
 * important ones are about TIME, because the fail modes are asymmetrical: a
 * banner that appears too eagerly is noise, and a button that stays disabled
 * too long is a bug someone files.
 */
describe("deriveConnectionState", () => {
  it("stays online for a blip shorter than the confirm window", () => {
    // A Wi-Fi handoff takes about a second. Flipping a banner on for that long
    // is worse than not showing it: the user notices the flicker and has to
    // re-decide what they were doing.
    const s = deriveConnectionState({
      browserOnline: false,
      firestoreConnected: null,
      offlineForMs: OFFLINE_CONFIRM_MS - 1,
    });
    expect(s.state).toBe("online");
    expect(s.pending).toBe(true);
  });

  it("goes offline exactly at the confirm window", () => {
    const s = deriveConnectionState({
      browserOnline: false,
      firestoreConnected: null,
      offlineForMs: OFFLINE_CONFIRM_MS,
    });
    expect(s.state).toBe("offline");
    expect(s.pending).toBe(false);
  });

  it("returns to online immediately, with no confirmation delay", () => {
    /*
     * The asymmetry. An extra five seconds of banner is noise; an extra five
     * seconds of a disabled submit button is a support ticket.
     */
    const s = deriveConnectionState({
      browserOnline: true,
      firestoreConnected: true,
      offlineForMs: 0,
    });
    expect(s.state).toBe("online");
    expect(s.pending).toBe(false);
  });

  it("reports unstable when the browser claims a network and Firestore disagrees", () => {
    // The captive-portal signature: the OS has an interface up, the WebSocket
    // never opens. `navigator.onLine` is true here, and it is lying.
    const s = deriveConnectionState({
      browserOnline: true,
      firestoreConnected: false,
      offlineForMs: 0,
    });
    expect(s.state).toBe("unstable");
  });

  it("does not call a missing Firestore signal unstable", () => {
    // `null` means "Firestore has not reported yet" — during init, or in demo
    // mode. Silence is not evidence of a problem.
    const s = deriveConnectionState({
      browserOnline: true,
      firestoreConnected: null,
      offlineForMs: 0,
    });
    expect(s.state).toBe("online");
  });

  it("believes the browser's offline claim before the timer fires", () => {
    // This asserts the pending flag carries information even while `state` is
    // still "online" — the diagnostics panel uses it.
    const s = deriveConnectionState({
      browserOnline: false,
      firestoreConnected: true,
      offlineForMs: 100,
    });
    expect(s.pending).toBe(true);
    expect(s.browserOnline).toBe(false);
  });
});

describe("offlineCapabilities", () => {
  it("blocks starting a run and exporting, allows reviewing and overriding", () => {
    const caps = offlineCapabilities("offline");
    // Needs a Firestore write AND two AI calls.
    expect(caps.canStartVerification).toBe(false);
    // The Cloud Function is HTTPS with nothing queued behind it.
    expect(caps.canExport).toBe(false);
    // A listener serves from cache, so results are fully readable.
    expect(caps.canViewResults).toBe(true);
    // A Firestore update QUEUES and syncs. Blocking it would throw away work
    // the user can actually complete.
    expect(caps.canOverride).toBe(true);
  });

  it("allows everything while merely unstable", () => {
    // Under a captive portal the writes may still queue and sync. Refusing work
    // on a suspicion produces a worse outcome than letting it queue.
    const caps = offlineCapabilities("unstable");
    expect(caps.canStartVerification).toBe(true);
    expect(caps.canExport).toBe(true);
    expect(caps.canOverride).toBe(true);
    expect(caps.canViewResults).toBe(true);
  });

  it("allows everything when online", () => {
    const caps = offlineCapabilities("online");
    expect(Object.values(caps).every(Boolean)).toBe(true);
  });

  it("never makes override depend on connectivity", () => {
    // A regression guard with a reason: the point of the product is that a human
    // can always correct the machine. If overriding ever becomes
    // connectivity-gated, the promise is broken in the one state where it
    // matters most.
    for (const state of ["online", "offline", "unstable"] as const) {
      expect(offlineCapabilities(state).canOverride).toBe(true);
    }
  });
});

describe("isWriteQueueOverflow", () => {
  it("recognises Firestore's queue-full error", () => {
    expect(isWriteQueueOverflow(new Error("resource-exhausted"))).toBe(true);
    expect(isWriteQueueOverflow(new Error("Too many pending writes"))).toBe(true);
    expect(isWriteQueueOverflow(new Error("The write stream is full"))).toBe(true);
  });

  it("does not confuse it with an ordinary write failure", () => {
    expect(isWriteQueueOverflow(new Error("permission-denied"))).toBe(false);
    expect(isWriteQueueOverflow(new Error("unavailable"))).toBe(false);
    expect(isWriteQueueOverflow(null)).toBe(false);
  });
});
