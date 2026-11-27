import type { FirebaseApp } from "firebase/app";
import type { TimingSink } from "./timing";

/**
 * Firebase Analytics sink for the Phase 2.4 timing reports.
 *
 * Lives here rather than in the web app because `firebase` is this package's
 * dependency and not the app's — the app reaches Firebase only through this
 * layer, so that there is exactly one place Firebase is configured and exactly
 * one place a build check has to look.
 *
 * Analytics is initialised LAZILY and is never allowed to block or fail a
 * verification. It is the third-most-important thing happening during a run,
 * behind the AI call and the Firestore write: a consent prompt, an ad blocker or
 * a browser without support must not become a failed handoff.
 *
 * `isSupported()` is not optional. Firefox and some privacy-hardened Chromium
 * builds reject Analytics init outright, and calling `getAnalytics` there throws
 * from inside a click handler — which the user sees as "verification failed"
 * with no explanation.
 */

type Analytics = unknown;
type Params = Record<string, string | number>;

/**
 * The Analytics SDK is imported DYNAMICALLY, on first use.
 *
 * A static import put ~3.7 kB gzipped of `firebase/analytics` into the chunk
 * that loads on first paint, for a module that is never needed until a
 * verification completes — several seconds after the user has clicked. That is a
 * direct cost against the 2.4.4 target of <3 s time-to-interactive on 4G, paid
 * on every page load to instrument a feature most sessions will never use.
 *
 * The dynamic import also means a browser without Analytics support never
 * downloads the SDK at all.
 */
async function loadAnalyticsSdk() {
  const mod = await import("firebase/analytics");
  return mod;
}

/**
 * Builds a sink bound to one app instance.
 *
 * Events are QUEUED until the support probe finishes rather than dropped. The
 * first run of a session is the cold-start run, which is precisely the one worth
 * measuring, so dropping its event would quietly bias the baseline toward warm
 * runs.
 */
export function createAnalyticsTimingSink(app: FirebaseApp): TimingSink {
  const queue: { name: string; params: Params }[] = [];
  let analytics: Analytics | null = null;
  let probing = false;
  let dead = false;

  let logEventFn: ((a: Analytics, n: string, p: Params) => void) | null = null;

  const safeLog = (name: string, params: Params) => {
    if (!analytics || !logEventFn) return;
    try {
      logEventFn(analytics, name, params);
    } catch {
      // Never let monitoring break the feature it monitors.
    }
  };

  const drain = () => {
    for (const item of queue.splice(0)) safeLog(item.name, item.params);
  };

  const probe = () => {
    if (probing || analytics || dead) return;
    probing = true;
    void loadAnalyticsSdk()
      .then(async (sdk) => {
        if (!(await sdk.isSupported())) {
          dead = true;
          queue.length = 0;
          return;
        }
        logEventFn = sdk.logEvent as unknown as (a: Analytics, n: string, p: Params) => void;
        analytics = sdk.getAnalytics(app);
        drain();
      })
      .catch(() => {
        dead = true;
        queue.length = 0;
      })
      .finally(() => {
        probing = false;
      });
  };

  probe();

  return {
    log(name, params) {
      if (dead) return;
      if (analytics) {
        safeLog(name, params);
        return;
      }
      /*
       * Bounded. A session whose support probe never resolves must not grow a
       * queue without end; runs are about one per verification, so 32 is
       * generous and finite.
       */
      if (queue.length < 32) queue.push({ name, params });
    },
  };
}
