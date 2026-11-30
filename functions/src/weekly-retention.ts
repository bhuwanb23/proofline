import { type HandoffActivity, computeRetentionSnapshot } from "@proofline/beta-metrics";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";

/**
 * 4.6.3 — computeWeeklyRetention.
 *
 * ── THE QUERY IN THE SPEC IS WRONG, AND THE FIX IS NOT OBVIOUS ────────────
 *
 * 4.6.3 says "active this week" is:
 *
 *     Count distinct ownerUid in handoffs/ where status == 'complete'
 *     AND createdAt within last 7 days
 *
 * `createdAt` is when the handoff was CREATED. 4.6.3's own definition of
 * retained is "completed ≥1 verification", so a handoff created eight days ago
 * and completed this morning is a verification completed this week — and the
 * createdAt filter misses it entirely. The user reads as churned.
 *
 * The document has `createdAt` and `updatedAt` and no `completedAt`. For a
 * completed row, `updatedAt` is the completion instant: it is written on the
 * status transition, and `complete` is terminal for a handoff. So `updatedAt`
 * stands in, and the residual inaccuracy — a completed handoff that is later
 * edited counts as activity for the week of the edit — is recorded in
 * `pmf-measurement.ts` rather than papered over.
 *
 * ── WHY THIS READS TWO COLLECTIONS, NOT ONE ──────────────────────────────
 *
 * "Total activated users" has no date filter and therefore grows without bound.
 * Querying all of `handoffs` every Monday will not scale past a few thousand
 * documents, so the function walks by month: it fetches the current month, and
 * reads the previous months' PRE-AGGREGATED activation counts from
 * `analytics/retention/activated/{month}`, which an earlier run wrote. A month
 * whose aggregate is missing is re-queried and aggregated on the spot, so a
 * first run over historical data backfills itself.
 */

/** How far back to look for THIS week's activity. */
const WINDOW_DAYS = 8;

/** A month of handoffs at beta scale. The cap is a guard, not an estimate. */
const MAX_HANDOFFS = 10_000;

export const computeWeeklyRetention = onSchedule(
  {
    /*
     * Monday 09:00 UTC — the same slot as the weekly summary (4.2.4).
     *
     * Deliberately the same scheduler: the two reports describe the same week
     * and a reader comparing them must not have to ask which week each covers.
     * They are separate functions because a failure in one must not block the
     * other — a missing digest is annoying, a missing retention point is a gap
     * in the trend that cannot be reconstructed later.
     */
    schedule: "0 9 * * 1",
    timeZone: "Etc/UTC",
    region: "us-central1",
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 2,
  },
  async () => {
    const db = getFirestore();
    const runAt = new Date();
    logger.info("weekly retention: starting", { runAt: runAt.toISOString() });

    const windowStart = new Date(runAt.getTime() - WINDOW_DAYS * 86_400_000);

    /*
     * 1. This week's activity. The only query with a date range, and the only
     *    one that needs a composite index — see the note in firestore.indexes.json.
     */
    const recentSnap = await db
      .collection("handoffs")
      .where("status", "==", "complete")
      .where("updatedAt", ">=", windowStart.toISOString())
      .limit(MAX_HANDOFFS)
      .get();

    const rows: HandoffActivity[] = recentSnap.docs.map((doc) => {
      const d = doc.data();
      return {
        ownerUid: String(d.ownerUid ?? ""),
        status: String(d.status ?? ""),
        createdAt: String(d.createdAt ?? ""),
        updatedAt: String(d.updatedAt ?? ""),
      };
    });

    /*
     * 2. Every recent user's FULL history, so first-activation is known.
     *
     * A snapshot over only this week's handoffs would treat every active user
     * as newly activated, which makes the 28-day cohort meaningless. This is
     * one point-read per distinct active user — a handful at beta scale, and
     * strictly bounded by MAX_HANDOFFS.
     */
    const activeUids = [...new Set(rows.map((r) => r.ownerUid))].filter(Boolean);
    for (const uid of activeUids) {
      const history = await db
        .collection("handoffs")
        .where("ownerUid", "==", uid)
        .where("status", "==", "complete")
        .orderBy("updatedAt", "asc")
        .limit(1)
        .get();
      const first = history.docs[0];
      if (first) {
        const d = first.data();
        rows.push({
          ownerUid: uid,
          status: "complete",
          createdAt: String(d.createdAt ?? ""),
          updatedAt: String(d.updatedAt ?? ""),
        });
      }
    }

    /*
     * 3. Users who have not been active lately are still in the denominator.
     *
     * Without them the all-time rate is 100% by construction — the only rows in
     * the snapshot would be from the users who just showed up. Their COUNT is
     * read from the stored aggregate rather than by walking the collection.
     */
    const dormantActivated = await countDormantActivated(db, runAt, new Set(activeUids));

    const snapshot = computeRetentionSnapshot(rows, runAt);
    const totalActivated = snapshot.totalActivated + dormantActivated;
    const allTimeRate = totalActivated === 0 ? null : snapshot.activeThisWeek / totalActivated;

    const payload = {
      isoWeek: isoWeekLabel(runAt),
      computedAt: runAt.toISOString(),
      /**
       * 4.6.3's PRIMARY decision metric.
       *
       * The all-time rate is stored beside it and must not be the one a gate
       * reads: it falls every month as early users churn, so it cannot answer
       * "is retention improving".
       */
      cohortRate: snapshot.cohortRate,
      cohortSize: snapshot.cohortSize,
      cohortActive: snapshot.cohortActive,
      allTimeRate,
      totalActivated,
      activeThisWeek: snapshot.activeThisWeek,
    };

    await db.doc(`analytics/retention/weeks/${payload.isoWeek}`).set(payload, { merge: true });

    logger.info("weekly retention: stored", payload);

    /*
     * The all-time rate is stored but a reader who sees only it would draw the
     * wrong conclusion, so the log names the primary metric explicitly.
     */
    if (payload.cohortRate !== null) {
      logger.info(
        `28-day cohort retention ${(payload.cohortRate * 100).toFixed(1)}% ` +
          `(${payload.cohortActive}/${payload.cohortSize}) — the primary metric`
      );
    } else {
      logger.warn(
        "28-day cohort is empty: no user activated in the last 28 days. " +
          "The cohort rate is null, not 0% — those are different facts."
      );
    }
  }
);

/**
 * Counts activated users who were NOT in this week's snapshot.
 *
 * Reads the per-month aggregates written below. A month with no aggregate is
 * counted by querying it once and storing the result, so the cost is paid once
 * per month rather than every week.
 */
async function countDormantActivated(
  db: FirebaseFirestore.Firestore,
  runAt: Date,
  activeUids: Set<string>
): Promise<number> {
  const months = monthsBack(6, runAt);
  let dormant = 0;

  for (const month of months) {
    const ref = db.doc(`analytics/retention/activated/${month}`);
    const snap = await ref.get();

    if (snap.exists) {
      const data = snap.data() ?? {};
      const uids: string[] = Array.isArray(data.ownerUids) ? data.ownerUids : [];
      for (const uid of uids) if (!activeUids.has(uid)) dormant += 1;
      continue;
    }

    /*
     * No aggregate for this month. Query it, aggregate, store. Bounded by the
     * same MAX_HANDOFFS as everything else.
     */
    const start = monthStart(month);
    const end = monthEnd(month);
    const monthSnap = await db
      .collection("handoffs")
      .where("status", "==", "complete")
      .where("updatedAt", ">=", start.toISOString())
      .where("updatedAt", "<", end.toISOString())
      .limit(MAX_HANDOFFS)
      .get();

    const uids = [...new Set(monthSnap.docs.map((d) => String(d.data().ownerUid ?? "")))].filter(
      Boolean
    );
    await ref.set({ ownerUids: uids, computedAt: new Date().toISOString() });
    for (const uid of uids) if (!activeUids.has(uid)) dormant += 1;
  }

  return dormant;
}

/** `YYYY-MM` keys, most recent first, including the current month. */
function monthsBack(n: number, at: Date): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function monthStart(month: string): Date {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1));
}

function monthEnd(month: string): Date {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, m ?? 1, 1));
}

/**
 * `2026-W48`. ISO week numbering, so a week that spans a year boundary is
 * unambiguous — the same helper the weekly summary uses.
 */
function isoWeekLabel(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // ISO week: Thursday defines the week's year.
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
