import {
  type AttributionSource,
  SURVEY_TAG,
  type SurveyOption,
  shouldSurveyNow,
} from "@proofline/beta-metrics";
import {
  type Firestore,
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
} from "firebase/firestore";

/**
 * 4.6 — the two PMF documents a client writes.
 *
 * Both are create-only by rule (`firestore.rules`, the 4.6 section), so this
 * module never updates either one. A second write is a permission error that
 * looks like a bug, which is the point: an answer given before anyone knew what
 * it would be is the only kind that measures anything.
 */

/* ------------------------------------------------------------------ */
/* 4.6.4 — attribution, asked once at signup                           */
/* ------------------------------------------------------------------ */

/**
 * Whether to show the attribution question.
 *
 * The gate is "the document does not exist", not an onboarding step index. 4.6.4
 * says the question comes "before first verification", and a step index can be
 * skipped or replayed; a document that either exists or does not cannot.
 */
export async function needsAttribution(db: Firestore, ownerUid: string): Promise<boolean> {
  const snap = await getDoc(doc(db, "userAttribution", ownerUid));
  return !snap.exists();
}

export async function saveAttribution(
  db: Firestore,
  ownerUid: string,
  source: AttributionSource,
  otherText: string | null
): Promise<void> {
  /*
   * `otherText` is stored as null for every non-`other` source rather than
   * omitted. The dashboard counts "chose Other and typed nothing", and an
   * absent field and an explicit null read the same in Firestore but differently
   * in the aggregate query — writing the null makes the schema uniform so that
   * count means what it says.
   */
  const trimmed = otherText === null ? null : otherText.trim().slice(0, 200);
  await setDoc(doc(db, "userAttribution", ownerUid), {
    source,
    otherText: source === "other" ? trimmed || null : null,
    createdAt: new Date().toISOString(),
  });
}

/* ------------------------------------------------------------------ */
/* 4.6.2 — the Sean Ellis survey                                       */
/* ------------------------------------------------------------------ */

/**
 * The number the trigger is compared against. A ceiling, not a target.
 *
 * `verificationCount` is stored on the response as evidence that the trigger was
 * met. A user past 200 gains nothing from an exact figure and the reads are not
 * free; the survey UI never shows this as a precise count.
 */
const SURVEY_LOOKUP_LIMIT = 200;

/**
 * Counts COMPLETED verifications for the survey trigger.
 *
 * 4.6.2's trigger is the `verification_completed` event count ≥ 5. That event
 * lives in Firebase Analytics, which a client cannot query for a count — so the
 * count is derived from the handoffs, which is the same fact by a different
 * route: a handoff that reached `complete` emitted the event when it did.
 *
 * `getCountFromServer` avoids downloading documents; the `limit` caps the read
 * so a heavy user does not pay for an exact number nobody displays.
 */
export async function countCompletedVerifications(
  db: Firestore,
  ownerUid: string
): Promise<number> {
  const snap = await getCountFromServer(
    query(
      collection(db, "handoffs"),
      where("ownerUid", "==", ownerUid),
      where("status", "==", "complete"),
      limit(SURVEY_LOOKUP_LIMIT)
    )
  );
  return snap.data().count;
}

/**
 * Whether to show the survey.
 *
 * The cooldown decision is NOT reimplemented here: `shouldSurveyNow` owns it,
 * and the review of 4.6.2's "90 days" — which allows two answers from one person
 * in one quarter, and therefore double-weights them in a formula that divides by
 * a response count — is recorded beside that function.
 */
export async function shouldShowSurvey(
  db: Firestore,
  ownerUid: string,
  now: Date = new Date()
): Promise<{ show: boolean; reason: string; verificationCount: number }> {
  const verificationCount = await countCompletedVerifications(db, ownerUid);

  /*
   * The last answer is only needed once the verification gate is passed, and
   * the common case is a user who has not passed it — so the second read is
   * skipped rather than issued and discarded.
   */
  if (verificationCount < 5) {
    const decision = shouldSurveyNow({ ownerUid, verificationCount, lastAnsweredAt: null }, now);
    return { show: decision.shouldSurvey, reason: decision.reason, verificationCount };
  }

  const lastAnsweredAt = await lastResponseAt(db, ownerUid);
  const decision = shouldSurveyNow({ ownerUid, verificationCount, lastAnsweredAt }, now);
  return { show: decision.shouldSurvey, reason: decision.reason, verificationCount };
}

async function lastResponseAt(db: Firestore, ownerUid: string): Promise<string | null> {
  const snap = await getDocs(
    query(collection(db, "surveys", ownerUid, "responses"), orderBy("createdAt", "desc"), limit(1))
  );
  const first = snap.docs[0];
  if (!first) return null;
  const createdAt = first.data().createdAt;
  return typeof createdAt === "string" ? createdAt : null;
}

/**
 * Records an answer.
 *
 * ── WHY A GENERATED ID, NOT A FIXED ONE ──────────────────────────────────
 *
 * The document is immutable, so a fixed id would let a user answer exactly once
 * ever — but the quarter cooldown intends one answer per QUARTER, and Phase 4
 * spans more than one. A generated id lets each quarter's answer exist; the
 * client decides whether to ask, and `classifySurveyResponses` keeps only the
 * latest per respondent so the score is never double-weighted.
 */
export async function saveSurveyResponse(
  db: Firestore,
  ownerUid: string,
  answer: SurveyOption,
  verificationCount: number
): Promise<string> {
  const ref = doc(collection(db, "surveys", ownerUid, "responses"));
  await setDoc(ref, {
    question: SURVEY_TAG,
    answer,
    verificationCount,
    createdAt: new Date().toISOString(),
  });
  return ref.id;
}

/**
 * The question, in one place, so a test can assert the wording.
 *
 * An instrument whose copy drifts silently produces a number that is not
 * comparable to the published bar it is checked against.
 */
export const SEAN_ELLIS_QUESTION = "How would you feel if you could no longer use Proofline?";
