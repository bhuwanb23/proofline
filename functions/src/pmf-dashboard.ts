import {
  type AttributionResponse,
  type AttributionSource,
  type PmfDashboardData,
  type SeanEllisResponse,
  type SurveyOption,
  classifySurveyResponses,
  computeRetentionSnapshot,
  computeSeanEllis,
  evaluatePhase4Gate,
  organicGrowthFromAttribution,
} from "@proofline/beta-metrics";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { HttpsError, onCall } from "firebase-functions/v2/https";

/**
 * 4.6.5 — the data behind `/admin/pmf`.
 *
 * ── WHY THIS IS A CALLABLE AND NOT A DIRECT FIRESTORE READ ────────────────
 *
 * 4.6.5 says the dashboard reads "directly from Firestore using existing
 * Firebase SDK… No separate analytics infrastructure". The second half is
 * honoured — there is no warehouse, no dbt, no export. The first half is not,
 * and the reason is in `firestore.rules`:
 *
 *   - `analytics/**` is `allow read, write: if false` for clients, because those
 *     documents aggregate across users. A per-user read grant on an aggregate is
 *     how an aggregate leaks.
 *   - `surveys/{uid}/responses` is readable by its owner only. A dashboard that
 *     read it directly would need to read EVERY user's subcollection, which
 *     means a rule that permits it, which means every user can read every
 *     other user's answers.
 *
 * So the aggregation runs here, with the Admin SDK, behind one admin check. The
 * "no separate analytics infrastructure" constraint is still met: this is a
 * function over the same Firestore, not a pipeline into somewhere else.
 *
 * ── THE ADMIN CHECK ───────────────────────────────────────────────────────
 *
 * A custom claim, `pmfAdmin == true`, set by an operator with the Admin SDK.
 * NOT an email allowlist in this file: a hardcoded address in a deployed
 * function is a credential in a repository, and it cannot be revoked without a
 * deploy. NOT a Firestore document that the client can read to decide whether
 * it is an admin — that is a UI hint, not an access control.
 *
 * The claim is checked before anything is read, and the error is `permission-
 * denied` rather than `not-found` so a non-admin learns nothing about whether
 * the collections exist.
 */

export const ADMIN_CLAIM = "pmfAdmin";

export const getPmfDashboard = onCall(
  {
    region: "us-central1",
    timeoutSeconds: 120,
    memory: "512MiB",
    /*
     * App Check is NOT enforced here.
     *
     * The dashboard is internal, called by an operator with a claim, and App
     * Check tokens for an internal tool are a maintenance burden for no security
     * gain — the claim is the control. Every OTHER callable enforces it because
     * every other callable is reachable by real users.
     */
  },
  async (request): Promise<PmfDashboardData> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in first.");
    }
    if (request.auth.token[ADMIN_CLAIM] !== true) {
      /*
       * Logged with the uid so an operator can see who tried, but the client
       * gets nothing beyond the denial — an error message that distinguishes
       * "not an admin" from "no such collection" leaks the existence of both.
       */
      logger.warn("pmf dashboard: denied", { uid: request.auth.uid });
      throw new HttpsError("permission-denied", "Not available.");
    }

    const db = getFirestore();
    const now = new Date();

    /* 1. Sean Ellis — every response, then the shared classifier. */
    const surveyAnswers = await collectSurveyAnswers(db);
    const classified = classifySurveyResponses(surveyAnswers);

    /*
     * `computeSeanEllis` in pmf-gate.ts excludes respondents with under seven
     * days in-product and non-ICP respondents, and it has no way to learn either
     * fact from a survey document. Both are filled in from the handoff history
     * here: first completion gives the days-since, and the ICP flag stays null
     * because Phase 4 never recorded one — which the score reports as a caveat
     * rather than silently including everyone.
     */
    const enriched = await enrichWithTimeInProduct(db, classified.scored, now);
    const seanEllis = computeSeanEllis(enriched);
    if (classified.noLongerUse.length > 0) {
      logger.info(
        `pmf: ${classified.noLongerUse.length} respondent(s) answered "no longer use" ` +
          `and are excluded from the score's denominator per the standard method. ` +
          `This is half of 4.6.6's "high Sean Ellis, low retention" diagnosis and ` +
          `is only visible because it is counted here.`
      );
    }

    /* 2. Retention — the stored weekly snapshots plus this week's live value. */
    const retentionTrend = await readRetentionTrend(db);
    const retention = await currentRetention(db, now);

    /* 3. Organic growth. */
    const attribution = await collectAttribution(db);
    const organic = organicGrowthFromAttribution(attribution);
    const organicTrend = monthlyOrganicTrend(attribution, now);

    /* 4. The gate. */
    const gate = evaluatePhase4Gate({
      seanEllis,
      /*
       * The gate reads cohort retention — 4.6.6 says the 28-day cohort is the
       * primary decision metric and the all-time rate is trend only. Passing
       * `allTimeRate` here would be a one-word change that makes the gate fail
       * for every early product, because the all-time denominator grows with
       * every churned user.
       */
      retention: {
        rate: retention.cohortRate,
        retained: retention.cohortActive,
        cohort: retention.cohortSize,
        passed: retention.cohortRate === null ? null : retention.cohortRate > 0.6,
      },
      /*
       * The gate consumes the FUNNEL shape, and this is the one conversion point
       * between the two definitions of "organic".
       *
       * `organic` is 4.6.4's metric: `colleague` over all responses. The gate's
       * `OrganicGrowthResult` is the nine-channel funnel. They are mapped
       * explicitly so the direction of the translation is visible and auditable
       * — an implicit cast here is how a viral launch satisfies a gate that
       * exists to detect a repeatable motion.
       */
      organic: {
        rate: organic.rate,
        organic: organic.wordOfMouth,
        attributable: organic.total,
        unattributed: 0,
        byChannel: organic.bySource,
        passed: organic.passed,
        caveat: organic.caveat,
      },
    });

    const seanEllisTrend = await readSeanEllisTrend(db);
    const overrideRate = await readOverrideRate(db);

    return {
      seanEllis,
      retention,
      organic,
      gate,
      retentionTrend,
      organicTrend,
      seanEllisTrend,
      overrideRate,
    };
  }
);

/* ------------------------------------------------------------------ */
/* Readers                                                             */
/* ------------------------------------------------------------------ */

const MAX_SURVEYS = 5_000;

/**
 * Every survey answer across all users.
 *
 * A collection-group query, which needs the index declared in
 * `firestore.indexes.json`. The `answer`/`answeredAt` shape is flattened from
 * the nested document because the classifier does not care who the parent is —
 * `ownerUid` comes from the document path, not from a field, so a client cannot
 * forge it.
 */
async function collectSurveyAnswers(
  db: FirebaseFirestore.Firestore
): Promise<{ ownerUid: string; answer: SurveyOption; answeredAt: string }[]> {
  const snap = await db.collectionGroup("responses").limit(MAX_SURVEYS).get();
  return snap.docs
    .filter((d) => d.data().question === "sean_ellis_v1")
    .map((d) => ({
      // `surveys/{ownerUid}/responses/{id}` — the owner is the parent's id, so
      // a client cannot forge it by writing an ownerUid field.
      ownerUid: d.ref.parent.parent?.id ?? "",
      answer: d.data().answer as SurveyOption,
      answeredAt: String(d.data().createdAt ?? ""),
    }))
    .filter((r) => r.ownerUid !== "");
}

async function enrichWithTimeInProduct(
  db: FirebaseFirestore.Firestore,
  scored: SeanEllisResponse[],
  now: Date
): Promise<SeanEllisResponse[]> {
  const out: SeanEllisResponse[] = [];
  for (const r of scored) {
    const first = await db
      .collection("handoffs")
      .where("ownerUid", "==", r.teamId)
      .where("status", "==", "complete")
      .orderBy("updatedAt", "asc")
      .limit(1)
      .get();
    const doc = first.docs[0];
    const days = doc
      ? Math.floor((now.getTime() - new Date(String(doc.data().updatedAt)).getTime()) / 86_400_000)
      : 0;
    out.push({ ...r, daysSinceFirstUse: Number.isFinite(days) ? days : 0 });
  }
  return out;
}

async function readRetentionTrend(
  db: FirebaseFirestore.Firestore
): Promise<{ isoWeek: string; cohortRate: number | null }[]> {
  const snap = await db
    .collection("analytics/retention/weeks")
    .orderBy("__name__", "desc")
    .limit(12)
    .get();
  return snap.docs
    .map((d) => ({
      isoWeek: d.id,
      cohortRate: typeof d.data().cohortRate === "number" ? (d.data().cohortRate as number) : null,
    }))
    .reverse();
}

async function currentRetention(db: FirebaseFirestore.Firestore, now: Date) {
  /*
   * The live value for THIS week, because the scheduled function writes on
   * Monday and an operator looking on Thursday must not see last week's number
   * labelled as this week's.
   */
  const since = new Date(now.getTime() - 8 * 86_400_000).toISOString();
  const snap = await db
    .collection("handoffs")
    .where("status", "==", "complete")
    .where("updatedAt", ">=", since)
    .limit(10_000)
    .get();
  return computeRetentionSnapshot(
    snap.docs.map((d) => ({
      ownerUid: String(d.data().ownerUid ?? ""),
      status: "complete",
      createdAt: String(d.data().createdAt ?? ""),
      updatedAt: String(d.data().updatedAt ?? ""),
    })),
    now
  );
}

async function collectAttribution(db: FirebaseFirestore.Firestore): Promise<AttributionResponse[]> {
  const snap = await db.collection("userAttribution").limit(10_000).get();
  return snap.docs.map((d) => ({
    ownerUid: d.id,
    source: d.data().source as AttributionSource,
    otherText: typeof d.data().otherText === "string" ? d.data().otherText : null,
    createdAt: String(d.data().createdAt ?? ""),
  }));
}

function monthlyOrganicTrend(
  responses: readonly AttributionResponse[],
  now: Date
): { month: string; rate: number | null }[] {
  const out: { month: string; rate: number | null }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ month, rate: organicGrowthFromAttribution(responses, month).rate });
  }
  return out;
}

async function readSeanEllisTrend(
  db: FirebaseFirestore.Firestore
): Promise<{ quarter: string; score: number | null; responses: number }[]> {
  /*
   * Computed from the raw responses rather than stored, because the score
   * depends on exclusions (time-in-product) that change as users age. A stored
   * quarterly score would freeze the exclusion decision of the day it ran.
   */
  const answers = await collectSurveyAnswers(db);
  const byQuarter = new Map<string, typeof answers>();
  for (const a of answers) {
    const d = new Date(a.answeredAt);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
    byQuarter.set(key, [...(byQuarter.get(key) ?? []), a]);
  }
  return [...byQuarter.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([quarter, list]) => {
      const classified = classifySurveyResponses(list);
      // Trend points skip the time-in-product enrichment: the exclusion is
      // applied to TODAY's score, and re-deriving it per historical quarter is
      // not possible without the history as it stood then.
      const result = computeSeanEllis(classified.scored);
      return {
        quarter,
        score: result.score,
        responses: classified.scored.length + classified.noLongerUse.length,
      };
    });
}

async function readOverrideRate(
  db: FirebaseFirestore.Firestore
): Promise<{ isoWeek: string; rate: number | null }[]> {
  /*
   * Phase 3's override exports, already written monthly by
   * `export-overrides` (4.4.3). The dashboard only needs the rate, so it reads
   * the stored aggregate rather than re-deriving it from claims.
   */
  const snap = await db
    .collection("analytics/override-rate/weeks")
    .orderBy("__name__", "desc")
    .limit(12)
    .get();
  return snap.docs
    .map((d) => ({
      isoWeek: d.id,
      rate: typeof d.data().rate === "number" ? (d.data().rate as number) : null,
    }))
    .reverse();
}
