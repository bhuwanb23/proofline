/**
 * The offline banner (Phase 2.1.5).
 *
 * Two states, two very different messages:
 *
 *   `offline`  — "changes will sync when you reconnect". Reassuring, because
 *                that is what actually happens: Firestore queues the writes.
 *   `unstable` — the browser claims a network and Firestore disagrees. This is
 *                a captive portal, and the honest message is different, because
 *                "changes will sync" is not guaranteed when the connection is
 *                being intercepted.
 *
 * Never rendered for the first five seconds of an outage. See
 * `OFFLINE_CONFIRM_MS` for why that asymmetry exists.
 */

import { motion, useReducedMotion } from "motion/react";
import { useConnectivityStore } from "../../store/connectivityStore";

export function ConnectionBanner() {
  const snapshot = useConnectivityStore((s) => s.snapshot);
  const reduceMotion = useReducedMotion();

  const visible = snapshot.state === "offline" || snapshot.state === "unstable";
  const unstable = snapshot.state === "unstable";

  return (
    <output aria-live="polite" className="contents">
      {visible ? (
        <motion.div
          initial={reduceMotion ? false : { height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.18 }}
          className={
            unstable
              ? "overflow-hidden border-b border-amber-500/30 bg-amber-500/10"
              : "overflow-hidden border-b border-slate-500/30 bg-slate-500/10"
          }
        >
          <div className="mx-auto flex max-w-5xl items-start gap-2 px-5 py-2 text-xs">
            <span aria-hidden="true">{unstable ? "⚠️" : "⚡"}</span>
            <div className="min-w-0">
              <p className={unstable ? "text-amber-200" : "text-slate-200"}>
                {unstable
                  ? "Your network is connected but Firebase can't reach the server — a corporate proxy or public Wi-Fi login page can do this."
                  : "Offline — changes will sync when you reconnect."}
              </p>
              <p className="mt-0.5 text-slate-400">
                {unstable
                  ? "Verification needs a working connection. Try a different network."
                  : "You can still review results and correct verdicts. Starting a new verification needs a connection."}
              </p>
            </div>
          </div>
        </motion.div>
      ) : null}
    </output>
  );
}
