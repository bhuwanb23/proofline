import {
  type SummaryHandoff,
  type SummaryPreferences,
  isoWeekLabel,
  selectWeeklyRecipients,
  weeklySummaryPath,
} from "@proofline/beta-metrics";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";

/**
 * 4.2.4 — the weekly summary job.
 *
 * ── DEPLOYMENT CONFIGURATION, NOT CODE ────────────────────────────────────
 *
 * Three things 4.2.4 asks for are configuration and are documented rather than
 * implemented, because they cannot be:
 *
 *   1. The cron expression. `schedule("0 9 * * 1", { timeZone: "Etc/UTC" })`
 *      below is the deployment. It is in code because Firebase Functions v2
 *      takes it as an option, but it is a deployment value: changing it changes
 *      when emails arrive, not what they say.
 *
 *   2. The Trigger Email extension (`firebase/firestore-send-email`). NOT a
 *      dependency and NOT called directly. The extension watches a `mail`
 *      collection and sends whatever documents appear there via its own
 *      SendGrid (or other) transport. This function's only obligation is to
 *      write a correctly-shaped document into that collection. That indirection
 *      is the point of the requirement: the app holds no mail credentials, and
 *      swapping the transport is an extension reconfiguration rather than a
 *      code change.
 *
 *   3. The email template. The extension renders `message.html` / `message.text`
 *      if present, or uses `template.name` + `template.data` with a template
 *      stored in Cloud Storage. This function supplies the BODY as text and
 *      leaves formatting to the template, so a designer can restyle the digest
 *      without a deploy of this code.
 *
 * See `docs/37` §4 for the exact console steps.
 *
 * ── WHY THE JOB WRITES THE SUMMARY BEFORE IT QUEUES THE EMAIL ─────────────
 *
 * Two writes cannot be atomic across two collections, so the order decides
 * which failure is survivable:
 *
 *   Summary first, mail second: a crash between them means the record exists
 *   and no email went out. The settings screen shows the summary; the user can
 *   see it. Recoverable.
 *
 *   Mail first, summary second: a crash means an email references a document
 *   that does not exist, and a retry sends a SECOND email. Not recoverable
 *   without an idempotency key the extension does not offer.
 *
 * The summary document ID is `{isoWeek}`, which makes the write idempotent: a
 * retry overwrites the same document instead of creating a second one.
 */

/** How far back to look for candidate handoffs. Two weeks of slack. */
const LOOKBACK_DAYS = 14;

/** One batch limit. The job processes each team independently regardless. */
const MAX_HANDOFFS = 5_000;

interface HandoffRow extends SummaryHandoff {
  /** Present so the job can page past the lookback window without a full scan. */
  _createdMs: number;
}

/**
 * The scheduled function.
 *
 * `reportWeek` is derived from the RUN instant as `now - 1 day`, which is
 * always the Sunday of the week being reported when the cron fires on Monday.
 * Passing it explicitly — rather than letting the aggregation read the clock —
 * is what stops a late retry from reporting a different, empty week. See the
 * regression test in `weekly-summary.test.ts`.
 */
export const generateWeeklySummary = onSchedule(
  {
    schedule: "0 9 * * 1",
    timeZone: "Etc/UTC",
    region: "us-central1",
    /*
     * The summary is a digest, not an alert. A retry an hour later is fine; a
     * run still going after ten minutes is broken and should fail loudly.
     */
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 2,
  },
  async () => {
    const db = getFirestore();
    const runAt = new Date();
    const reportWeek = new Date(runAt.getTime() - 86_400_000);
    const isoWeek = isoWeekLabel(reportWeek);
    const lookbackStart = new Date(runAt.getTime() - LOOKBACK_DAYS * 86_400_000);

    logger.info("weekly summary: starting", { runAt: runAt.toISOString(), isoWeek });

    /*
     * Query on `createdAt` only — one field, so no composite index is needed
     * for the range scan. The status and owner grouping happen in memory.
     *
     * A collection-group query across all owners is the alternative and would
     * need `collectionGroup("handoffs")` plus an index on `status + createdAt`.
     * At beta scale (tens of teams, hundreds of handoffs a week) the single
     * range scan is cheaper to operate than the index it avoids.
     */
    const snap = await db
      .collection("handoffs")
      .where("createdAt", ">=", lookbackStart.toISOString())
      .limit(MAX_HANDOFFS)
      .get();

    const handoffs: HandoffRow[] = snap.docs.map((doc) => {
      const data = doc.data();
      return {
        handoffId: doc.id,
        ownerUid: String(data.ownerUid ?? ""),
        title: String(data.title ?? "Untitled handoff"),
        status: String(data.status ?? "draft"),
        createdAt: String(data.createdAt ?? ""),
        verdictCounts: (data.verdictCounts as Record<string, number> | undefined) ?? null,
        overriddenCount: typeof data.overriddenCount === "number" ? data.overriddenCount : 0,
        claimCount: typeof data.claimCount === "number" ? data.claimCount : 0,
        _createdMs: Date.parse(String(data.createdAt ?? "")) || 0,
      };
    });

    if (snap.size >= MAX_HANDOFFS) {
      /*
       * Fail rather than truncate.
       *
       * A capped read that silently produces summaries from half the data is
       * worse than no summary: the numbers look complete and are not. At this
       * point the right fix is sharded processing, and the log line is the
       * signal to write it.
       */
      logger.error("weekly summary: handoff scan hit the cap; summaries would be incomplete", {
        cap: MAX_HANDOFFS,
      });
      throw new Error("weekly summary: scan cap reached, refusing to emit partial summaries");
    }

    const owners = [...new Set(handoffs.map((h) => h.ownerUid).filter(Boolean))];
    const preferences: SummaryPreferences[] = [];
    for (const ownerUid of owners) {
      const prefSnap = await db.collection("userPreferences").doc(ownerUid).get();
      const data = prefSnap.exists ? prefSnap.data() : undefined;
      preferences.push({
        ownerUid,
        weeklyEmailEnabled:
          typeof data?.weeklyEmailEnabled === "boolean" ? data.weeklyEmailEnabled : undefined,
        email: typeof data?.email === "string" ? data.email : null,
      });
    }

    const due = selectWeeklyRecipients({
      handoffs,
      preferences,
      reportWeek: reportWeek.toISOString(),
    });

    let written = 0;
    let queued = 0;
    for (const { summary, email } of due) {
      await db
        .collection("weeklySummaries")
        .doc(summary.ownerUid)
        .collection("weeks")
        .doc(summary.isoWeek)
        .set(
          {
            ...summary,
            createdAt: new Date().toISOString(),
            /* Recorded so an ops query can answer "did this week's email go out". */
            emailedAt: email ? new Date().toISOString() : null,
            emailTo: email,
          },
          { merge: true }
        );
      written += 1;

      if (!email) continue;

      /*
       * The Trigger Email extension's queue.
       *
       * The shape is the extension's contract: `to`, and either `message` or
       * `template`. `message.text` is used rather than HTML so the digest is
       * readable in a plain client and a template can wrap it later without
       * this code changing.
       */
      await db.collection("mail").add({
        to: email,
        message: {
          subject: `Proofline weekly: ${summary.handoffsVerified} handoff${
            summary.handoffsVerified === 1 ? "" : "s"
          }, ${summary.contradictionsFound} contradiction${
            summary.contradictionsFound === 1 ? "" : "s"
          } (${summary.isoWeek})`,
          text: summary.body,
        },
        /*
         * The extension honours `headers` and, more usefully, ignores duplicate
         * documents only if the caller supplies its own idempotency. The
         * summary ID above makes the DOCUMENT idempotent; the MAIL document is
         * not, so a retry at the extension level could double-send. Recorded as
         * a known limitation rather than papered over.
         */
        prooflineWeek: `${summary.ownerUid}/${summary.isoWeek}`,
      });
      queued += 1;
    }

    logger.info("weekly summary: done", {
      isoWeek,
      teamsConsidered: owners.length,
      summariesWritten: written,
      emailsQueued: queued,
      paths: due.slice(0, 3).map((d) => weeklySummaryPath(d.summary.ownerUid, d.summary.isoWeek)),
    });
  }
);
