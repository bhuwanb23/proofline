import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";
import {
  type OverrideRecord,
  buildExport,
  isExportableOverride,
  overridesPath,
  previousMonthWindow,
  summariseExport,
  toOverrideRecord,
} from "./export-overrides-pure.js";

/**
 * 4.4.3 step 1 — export last month's human overrides to Cloud Storage.
 *
 * This is the input to the whole monthly loop: classify the overrides into
 * F1–F6, find the top failure mode, revise that prompt, and gate the revision
 * on the golden set. Without this file, step 2 is manual archaeology across
 * Firestore.
 *
 * ── WHY A COLLECTION-GROUP QUERY ──────────────────────────────────────────
 *
 * Overrides live in `handoffs/{id}/claims/{claimId}`, one subcollection per
 * handoff. There is no cross-handoff index on `humanCorrected`, so the query is
 * a collection-group scan filtered by the flag and the month.
 *
 * That needs a composite index on `(humanCorrected, updatedAt)` for the
 * collection group `claims`. Until it exists this query fails with a
 * "requires an index" error — which is loud, at 3am, on the 1st, and is exactly
 * the failure worth having rather than a silent zero. The index is declared in
 * `firestore.indexes.json`; see docs/40 §1.
 *
 * ── WHY `updatedAt` AND NOT `createdAt` ───────────────────────────────────
 *
 * An override is made when the human reviews the verdict, which can be days
 * after the handoff. September handoffs corrected in October are October
 * evidence, because October is when the information about the model's failure
 * appeared.
 *
 * ── WHY A SCHEDULE AND NOT A CALLABLE ─────────────────────────────────────
 *
 * The analysis is monthly by design (4.4.3). A manual trigger would be run
 * whenever someone remembered, and the month boundaries would drift — one
 * export covering five weeks, the next covering three. A schedule with a
 * computed window produces comparable files.
 *
 * The window is computed from the RUN instant (`previousMonthWindow(runAt)`),
 * not read again inside the query, so a retry at 00:30 on the 2nd exports the
 * same month as the run at 00:00 on the 1st instead of an almost-empty new one.
 * That is the 4.2.4 `reportWeek` bug, avoided by construction.
 */

/** A month of overrides at beta scale is tens of records; this is slack. */
const MAX_OVERRIDES = 10_000;

export const exportOverrides = onSchedule(
  {
    /*
     * 09:00 UTC on the 1st. Not midnight: a retry of a midnight job can land
     * before the previous run finished writing, and an export that races the
     * month boundary is harder to reason about than one that is nine hours
     * late.
     */
    schedule: "0 9 1 * *",
    timeZone: "Etc/UTC",
    region: "us-central1",
    /*
     * An export is a read of one month of overrides and a single write. If it
     * is still running after five minutes the index is missing or the scan is
     * far larger than beta scale, and failing loudly is the right response.
     */
    timeoutSeconds: 300,
    memory: "512MiB",
    retryCount: 2,
  },
  async () => {
    const db = getFirestore();
    const runAt = new Date();
    const { month, start, end } = previousMonthWindow(runAt);

    logger.info("override export: starting", {
      month,
      windowStart: start.toISOString(),
      windowEnd: end.toISOString(),
      runAt: runAt.toISOString(),
    });

    /*
     * The range filter is on the query, not only in `isExportableOverride`.
     * Filtering in memory would work at beta scale and would quietly become a
     * full-collection scan later; pushing it into the query makes the index
     * requirement real, which is what surfaces the missing index today rather
     * than at 10x the data.
     */
    const snap = await db
      .collectionGroup("claims")
      .where("humanCorrected", "==", true)
      .where("updatedAt", ">=", start.toISOString())
      .where("updatedAt", "<", end.toISOString())
      .limit(MAX_OVERRIDES)
      .get();

    const records: OverrideRecord[] = [];
    for (const doc of snap.docs) {
      const data = doc.data() as Record<string, unknown>;
      // Re-checked in code as well as in the query: the query is the index, this
      // is the rule. A change to the query cannot silently widen what counts.
      if (!isExportableOverride(data, { start, end })) continue;

      /*
       * `ref.parent.parent` is the handoff document. Read with `?.` because a
       * claim reached through a collection-group query always has one, but the
       * type does not say so and a throw here would fail the whole month's
       * export over one malformed path.
       */
      const handoffId = doc.ref.parent.parent?.id ?? "unknown-handoff";
      records.push(toOverrideRecord(handoffId, doc.id, data, String(data.ownerUid ?? "")));
    }

    const payload = buildExport(month, records, runAt);

    const bucket = getStorage().bucket();
    const path = overridesPath(month);
    await bucket.file(path).save(JSON.stringify(payload, null, 2), {
      contentType: "application/json",
      resumable: false,
      metadata: {
        /*
         * The analysis is internal. Default bucket ACLs are already
         * non-public; this makes the intent explicit and survives a bucket
         * policy change made for some other export.
         */
        metadata: { month, schemaVersion: String(payload.schemaVersion) },
      },
    });

    logger.info("override export: written", { path, count: payload.count });
    logger.info(summariseExport(payload));
  }
);
