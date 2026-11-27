/**
 * Connectivity state (Phase 2.1.5).
 *
 * Determines what the app offers while offline. The rules below are the whole
 * spec; everything else in this file exists to make them testable.
 *
 * WHY TWO SOURCES OF TRUTH
 *
 * `navigator.onLine` is free and immediate, and it lies. It reports `true` for a
 * captive portal, a VPN that dropped its route, and a laptop whose Wi-Fi is
 * associated but not passing traffic. `false` is trustworthy; `true` means "an
 * interface is up", not "the network works".
 *
 * Firestore's connection state is authoritative for *Firestore*, but it says
 * nothing about whether the AI call will succeed, and it takes seconds to settle
 * after a network change.
 *
 * So neither is treated as truth. `navigator.onLine === false` is believed
 * immediately (it is the one direction that does not lie). `navigator.onLine ===
 * true` clears the banner only if Firestore agrees or the browser has been back
 * long enough that a Firestore state change should have arrived.
 *
 * WHY THE 5-SECOND DELAY
 *
 * A one-second blip — a train tunnel, a Wi-Fi handoff, a VPN reconnect — is
 * invisible to the user and should be invisible in the UI. Flipping a banner on
 * for 800 ms is worse than not showing it: the user notices the flicker, reads
 * the warning, and has to re-decide what they were doing. The spec's number is
 * five seconds and it is a reasonable line between "hiccup" and "offline".
 *
 * The delay is asymmetric on purpose. Going OFFLINE waits five seconds; coming
 * back ONLINE is immediate. An unnecessary banner for five extra seconds is
 * noise; an unnecessarily disabled button for five extra seconds is a bug the
 * user will report.
 */

export type ConnectionState = "online" | "offline" | "unstable";

/** How long the app must believe it is offline before saying so. */
export const OFFLINE_CONFIRM_MS = 5_000;

export interface ConnectivitySnapshot {
  /**
   * What the UI should show.
   *
   * `online`    — everything works.
   * `offline`   — confirmed offline; block network actions.
   * `unstable`  — the browser says online but Firestore disagrees. Treated as
   *               online for the purposes of BLOCKING nothing, because the write
   *               may well queue and sync; but the banner is shown, because
   *               something is wrong and pretending otherwise is how a user ends
   *               up staring at a spinner.
   */
  state: ConnectionState;
  /** True while the browser reports offline but the delay has not elapsed. */
  pending: boolean;
  /** Browser's own claim. Kept for diagnostics; not used for decisions. */
  browserOnline: boolean;
  /** Firestore's claim, when it has one. `null` before Firestore initialises. */
  firestoreConnected: boolean | null;
}

/**
 * Pure reducer for a connectivity change.
 *
 * Kept pure and separate from the store so the timing rules can be tested
 * without fake timers around a React component.
 */
export function deriveConnectionState(input: {
  browserOnline: boolean;
  firestoreConnected: boolean | null;
  /** How long the browser has reported offline. Ignored when online. */
  offlineForMs: number;
}): ConnectivitySnapshot {
  const { browserOnline, firestoreConnected, offlineForMs } = input;

  if (!browserOnline) {
    const confirmed = offlineForMs >= OFFLINE_CONFIRM_MS;
    return {
      // Still `online` while pending: the banner is driven by `state`, and the
      // whole point of the delay is that nothing changes during a blip.
      state: confirmed ? "offline" : "online",
      pending: !confirmed,
      browserOnline,
      firestoreConnected,
    };
  }

  /*
   * The browser says online. If Firestore explicitly says it is disconnected,
   * that is a real signal — a captive portal produces exactly this: the OS
   * reports a network, the WebSocket never opens.
   */
  if (firestoreConnected === false) {
    return {
      state: "unstable",
      pending: false,
      browserOnline,
      firestoreConnected,
    };
  }

  return {
    state: "online",
    pending: false,
    browserOnline,
    firestoreConnected,
  };
}

/**
 * What the UI may offer while offline.
 *
 * Separated from the banner logic because these are the decisions that can
 * silently break the product, and they deserve their own tests. Every entry here
 * is justified by a concrete failure:
 *
 *   canStartVerification  — a new run needs a Firestore write AND two AI calls.
 *                           All three need a network. Offering the button offline
 *                           produces a run that hangs, which is the single
 *                           worst state the app can be in.
 *   canOverride           — an override is a Firestore update. Those QUEUE
 *                           offline and sync on reconnect, so this is allowed:
 *                           blocking it would throw away work the user can
 *                           actually complete.
 *   canViewResults        — a real-time listener keeps serving from cache, so
 *                           previously loaded results are fully readable.
 *   canExport             — the export is a Cloud Function call over HTTPS.
 *                           Nothing queues; the button would fail every time.
 *                           Hidden rather than disabled, because a disabled
 *                           button implies "soon" and this is "not until you
 *                           reconnect".
 */
export function offlineCapabilities(state: ConnectionState): {
  canStartVerification: boolean;
  canOverride: boolean;
  canViewResults: boolean;
  canExport: boolean;
} {
  if (state === "offline") {
    return {
      canStartVerification: false,
      canOverride: true,
      canViewResults: true,
      canExport: false,
    };
  }

  /*
   * `unstable` allows everything. The writes may well go through, and every one
   * of them is queueable Firestore state; refusing work on a suspicion produces
   * a worse outcome than letting it queue and telling the user if it does not
   * land.
   */
  return {
    canStartVerification: true,
    canOverride: true,
    canViewResults: true,
    canExport: true,
  };
}

/**
 * True when a Firestore error is the write-queue overflow.
 *
 * Firestore reports this as `resource-exhausted` with a message about too many
 * pending writes. It is the one offline failure that loses data, which is why it
 * gets its own error code and its own message rather than being folded into the
 * generic "offline" banner.
 */
export function isWriteQueueOverflow(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /resource-exhausted|too many (?:pending|queued) writes|write(?:s)? (?:stream|queue) (?:is )?full/i.test(
    message
  );
}
