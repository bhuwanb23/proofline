import {
  type ClaimDoc,
  ClaimSchema,
  type ClaimType,
  type EvidenceAtom,
  type HandoffDoc,
  HandoffSchema,
  type HandoffStatus,
  type InferenceSourceValue,
  type Verdict,
  type VerdictSource,
} from "@proofline/shared-types";
import { NPS_FOLLOW_UP_MAX, type NpsRound, npsBand } from "@proofline/shared-types";
import type { FirebaseApp } from "firebase/app";
import {
  type Firestore,
  type Query,
  type QuerySnapshot,
  type Timestamp,
  collection,
  doc,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

/**
 * Firestore access — the only module in the project that touches the database.
 *
 * Two rules govern everything here:
 *
 * 1. **No raw source is ever written.** `HandoffSchema.inputMeta` carries
 *    character counts, not text. The privacy claim is "your code stays in the
 *    browser", and writing the diff to a Google-operated database would make
 *    that statement false in the one document a judge could open in the
 *    Firebase console.
 *
 * 2. **Timestamps convert at this boundary only.** `shared-types` stores
 *    ISO-8601 strings because it has no Firebase dependency (D-27). Firestore
 *    stores `Timestamp`. Every read converts, every write converts, and no
 *    `Timestamp` object escapes this file.
 */

let cached: Firestore | null = null;

export function getDb(app: FirebaseApp): Firestore {
  if (cached) return cached;
  // Long-polling is forced OFF by default (better latency) but WebChannel
  // occasionally fails behind corporate proxies. Left at SDK default here;
  // the console note in docs/06 covers the fallback if a demo network is odd.
  cached = getFirestore(app);
  return cached;
}

export function __resetDbForTests(): void {
  cached = null;
}

/* ------------------------------------------------------------------ */
/* Conversions                                                        */
/* ------------------------------------------------------------------ */

/** Firestore may hand back either a Timestamp or an ISO string. Normalise. */
function toIso(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toDate" in value) {
    return (value as Timestamp).toDate().toISOString();
  }
  // `serverTimestamp()` resolves locally to null until the write lands. Any
  // consumer reading before that gets "now" rather than a crash.
  return new Date().toISOString();
}

const FEEDBACK_COLLECTION = "feedback";

/** 3.3.1 — the four report types the rules accept, and the UI offers. */
export const FEEDBACK_TYPES = ["bug", "feature_request", "verdict_accuracy", "other"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

/** The claim's `userFeedback` field. Mirrors `reasonableFeedback()` in the rules. */
export interface VerdictFeedbackDoc {
  sentiment: "positive" | "negative";
  reason: "verdict_incorrect" | "evidence_insufficient" | "claim_extraction" | "other" | null;
  detail: string | null;
  at: string;
}

const HANDOFF_COLLECTION = "handoffs";
const CLAIMS_SUBCOLLECTION = "claims";
const EXPORTS_SUBCOLLECTION = "exports";
const USERS_COLLECTION = "users";
const NPS_SUBCOLLECTION = "nps";

/* ------------------------------------------------------------------ */
/* Write                                                              */
/* ------------------------------------------------------------------ */

export interface CreateHandoffParams {
  ownerUid: string;
  title: string;
  handoffChars: number;
  diffChars: number;
  testOutputChars: number;
  diffTruncated: boolean;
}

/**
 * Creates the handoff document with a client-generated id.
 *
 * `addDoc` would work, but a caller-supplied id means the UI can navigate to
 * `/verify/:handoffId` immediately, before the write resolves. Waiting for a
 * server round-trip to learn an id you could have generated is a spinner the
 * user does not need to see.
 */
export async function createHandoff(
  db: Firestore,
  params: CreateHandoffParams,
  id: string
): Promise<string> {
  const now = new Date().toISOString();
  const payload = {
    ownerUid: params.ownerUid,
    title: params.title,
    inputMeta: {
      handoffChars: params.handoffChars,
      diffChars: params.diffChars,
      testOutputChars: params.testOutputChars,
      diffTruncated: params.diffTruncated,
    },
    status: "draft" satisfies HandoffStatus,
    errorMessage: null,
    claimCount: 0,
    classifiedCount: 0,
    routing: { extraction: "in_cloud", judgement: "in_cloud", escalated: 0 },
    createdAt: now,
    updatedAt: now,
    // Server time is authoritative for ordering; the ISO fields keep the
    // document readable and Zod-valid without converting on every read.
    createdAtServer: serverTimestamp(),
  };

  await setDoc(doc(db, HANDOFF_COLLECTION, id), payload);
  return id;
}

export async function updateHandoffStatus(
  db: Firestore,
  handoffId: string,
  status: HandoffStatus,
  errorMessage: string | null = null
): Promise<void> {
  await updateDoc(doc(db, HANDOFF_COLLECTION, handoffId), {
    status,
    errorMessage,
    updatedAt: new Date().toISOString(),
  });
}

export async function updateHandoffRouting(
  db: Firestore,
  handoffId: string,
  routing: { extraction: InferenceSourceValue; judgement: InferenceSourceValue }
): Promise<void> {
  await updateDoc(doc(db, HANDOFF_COLLECTION, handoffId), {
    routing,
    updatedAt: new Date().toISOString(),
  });
}

/** Persists parser atoms so the evidence drawer survives a reload. */
export async function setHandoffEvidenceAtoms(
  db: Firestore,
  handoffId: string,
  atoms: EvidenceAtom[]
): Promise<void> {
  // Atoms are counts and statements, never source — see HandoffSchema.
  await updateDoc(doc(db, HANDOFF_COLLECTION, handoffId), {
    evidenceAtoms: atoms,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Persists Stage 1's abstraction.
 *
 * This is what the evidence drawer's "Abstracted evidence" panel renders, and
 * it is the only place a judge can verify the privacy claim directly: the panel
 * shows exactly what the cloud tier was given, and it is never raw source.
 */
export async function setHandoffAbstraction(
  db: Firestore,
  handoffId: string,
  abstraction: {
    notes: { claimIndexes: number[]; kind: string; statement: string }[];
    summary: string;
    confidence: number;
  }
): Promise<void> {
  await updateDoc(doc(db, HANDOFF_COLLECTION, handoffId), {
    abstractionNotes: abstraction.notes,
    abstractionSummary: abstraction.summary,
    abstractionConfidence: abstraction.confidence,
    updatedAt: new Date().toISOString(),
  });
}

export async function setHandoffClaimCount(
  db: Firestore,
  handoffId: string,
  claimCount: number
): Promise<void> {
  await updateDoc(doc(db, HANDOFF_COLLECTION, handoffId), {
    claimCount,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Writes one claim, initially unclassified.
 *
 * Claim ids are derived from the handoff id plus the claim index, so a retried
 * run overwrites rather than duplicating. Duplicated claims would double
 * `claimCount` and make `classifiedCount === claimCount` unreachable, leaving
 * the handoff stuck in "draft" forever.
 */
export async function createClaim(
  db: Firestore,
  params: {
    handoffId: string;
    index: number;
    text: string;
    claimType: ClaimType;
    extractionSource: InferenceSourceValue;
    evidenceSummary: string;
    citedAtomIds: string[];
  }
): Promise<string> {
  const claimId = claimIdFor(params.handoffId, params.index);
  await setDoc(
    doc(db, HANDOFF_COLLECTION, params.handoffId, CLAIMS_SUBCOLLECTION, claimId),
    claimPayload(params)
  );
  return claimId;
}

/* ------------------------------------------------------------------ */
/* Batched claim creation (Phase 2.4.3, optimisation 4)               */
/* ------------------------------------------------------------------ */

export interface ClaimWritePayload {
  handoffId: string;
  index: number;
  text: string;
  claimType: ClaimType;
  extractionSource: InferenceSourceValue;
  evidenceSummary: string;
  citedAtomIds: string[];
}

/**
 * Builds the exact document payload for one claim.
 *
 * Extracted so the single-write path and the batched path cannot drift: a field
 * added to one and forgotten in the other produces claims that differ depending
 * on how they were written, which is the kind of bug that only shows up in a
 * bug report with the word "intermittently" in it.
 */
function claimPayload(params: ClaimWritePayload): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    handoffId: params.handoffId,
    index: params.index,
    text: params.text,
    claimType: params.claimType,
    extractionSource: params.extractionSource,
    evidenceSummary: params.evidenceSummary,
    citedAtomIds: params.citedAtomIds,
    verdict: null,
    verdictSource: null,
    verdictReasoning: null,
    humanCorrected: false,
    originalVerdict: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Writes every extracted claim in ONE round trip.
 *
 * N sequential `setDoc` calls cost N round trips; on a 5-claim handoff over a
 * 4G connection that is several hundred milliseconds of pure latency, all of it
 * inside the window between the user clicking Verify and the first badge.
 *
 * THE TRADEOFF, stated: a batch commits atomically, so claims appear together
 * rather than one at a time. The spec calls progressive appearance "demo value"
 * and chooses the batch here. Verdicts are NOT batched — those stay progressive,
 * because watching verdicts land one by one is the app demonstrating that it is
 * doing real work, and that part of the tradeoff the spec keeps.
 *
 * Returns the claim ids so the caller can address them without recomputing.
 */
export async function createClaimsBatch(
  db: Firestore,
  claims: ClaimWritePayload[]
): Promise<string[]> {
  if (claims.length === 0) return [];

  const batch = writeBatch(db);
  const ids: string[] = [];

  for (const claim of claims) {
    const claimId = claimIdFor(claim.handoffId, claim.index);
    batch.set(
      doc(db, HANDOFF_COLLECTION, claim.handoffId, CLAIMS_SUBCOLLECTION, claimId),
      claimPayload(claim)
    );
    ids.push(claimId);
  }

  await batch.commit();
  return ids;
}

export function claimIdFor(handoffId: string, index: number): string {
  return `${handoffId}_c${index}`;
}

/**
 * Writes a verdict as soon as one classification resolves.
 *
 * Called per-claim rather than in a batch at the end. The real-time listener
 * then paints each badge the moment its verdict exists, which is both better
 * to watch and more honest — a batch write makes the UI claim nothing happened
 * for the whole duration of the slowest call.
 */
export async function updateClaimVerdict(
  db: Firestore,
  params: {
    handoffId: string;
    claimId: string;
    verdict: Verdict;
    reasoning: string;
    verdictSource: VerdictSource;
    citedAtomIds: string[];
    /** Set only on a human override, to preserve the model's verdict. */
    originalVerdict?: Verdict | null;
    humanCorrected?: boolean;
  }
): Promise<void> {
  await updateDoc(
    doc(db, HANDOFF_COLLECTION, params.handoffId, CLAIMS_SUBCOLLECTION, params.claimId),
    {
      verdict: params.verdict,
      verdictReasoning: params.reasoning,
      verdictSource: params.verdictSource,
      citedAtomIds: params.citedAtomIds,
      humanCorrected: params.humanCorrected ?? false,
      originalVerdict: params.originalVerdict ?? null,
      updatedAt: new Date().toISOString(),
    }
  );
}

/**
 * 3.3.1 — writes a 👍/👎 onto the claim it is about.
 *
 * The rules permit exactly one key on this path (`userFeedback`) and validate its
 * four fields, so the object built here is the whole contract. In particular it
 * must NOT be sent as a merge of anything else: `updateDoc` with a single dotted
 * key is the only shape that satisfies `changedKeys().hasOnly(['userFeedback'])`.
 *
 * `at` is the client clock. That is acceptable here and would not be for the
 * `feedback/` collection: this timestamp is only ever read for ordering inside
 * one user's own document, whereas `feedback.createdAt` feeds the 48-hour
 * response SLA and is therefore server-set. The asymmetry is deliberate.
 */
export async function setClaimFeedback(
  db: Firestore,
  params: {
    handoffId: string;
    claimId: string;
    feedback: VerdictFeedbackDoc;
  }
): Promise<void> {
  await updateDoc(
    doc(db, HANDOFF_COLLECTION, params.handoffId, CLAIMS_SUBCOLLECTION, params.claimId),
    { userFeedback: params.feedback }
  );
}

/**
 * 3.3.1 — writes a report to the top-level `feedback` collection.
 *
 * `createdAt` MUST be `serverTimestamp()`. The rule asserts
 * `createdAt == request.time`, which only the sentinel satisfies — a client
 * `Date` is denied. That is what makes the 48-hour response SLA in
 * `packages/beta-metrics` measurable: a client-chosen timestamp would let a team
 * file a report dated last week.
 *
 * `status: "new"` and `triagedAt: null` are written explicitly rather than
 * omitted, because the rule names them. Omitting them would deny the write.
 */
export async function createFeedback(
  db: Firestore,
  params: {
    userId: string;
    type: FeedbackType;
    message: string;
    currentScreen: string;
    teamId?: string;
  }
): Promise<string> {
  const feedbackId = `fb_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  await setDoc(doc(db, FEEDBACK_COLLECTION, feedbackId), {
    userId: params.userId,
    type: params.type,
    message: params.message,
    currentScreen: params.currentScreen,
    createdAt: serverTimestamp(),
    status: "new",
    triagedAt: null,
    ...(params.teamId ? { teamId: params.teamId } : {}),
  });
  return feedbackId;
}

/* ------------------------------------------------------------------ */
/* 3.3.5 — NPS                                                         */
/* ------------------------------------------------------------------ */

/**
 * Writes one NPS response at `users/{uid}/nps/{round}`.
 *
 * ── THE DOC ID IS THE ROUND, AND THAT IS LOAD-BEARING ──────────────────────
 *
 * The survey is shown on sign-in, so a user who ignores it and comes back is
 * shown it again. With an auto-generated id each showing could become its own
 * response, and a user who answers 3, then 9, then 6 would end up with three
 * rows where the score depends on how many times they logged in — which is not
 * a measurement.
 *
 * Using the round as the id means the second write collides with the first and
 * the rules deny it (`allow update: false`). That is the intended behaviour, and
 * it puts a real obligation on the UI: DO NOT submit on the score tap. Show the
 * follow-up, and write on the second confirmation. The rules enforce the
 * invariant; the interface is responsible for the user never noticing it.
 *
 * `followUpKind` is derived from the score here rather than accepted from the
 * caller, so a client cannot file a 10 as a detractor answer even by mistake —
 * the rules would deny it anyway, but the type should not invite the bug.
 */
export async function submitNpsResponse(
  db: Firestore,
  params: {
    userId: string;
    score: number;
    round: NpsRound;
    followUpText?: string | null;
  }
): Promise<void> {
  if (!Number.isInteger(params.score) || params.score < 0 || params.score > 10) {
    throw new Error(`submitNpsResponse: score must be an integer 0–10, got ${params.score}`);
  }
  const band = npsBand(params.score);
  /*
   * Truncated HERE, not in the UI.
   *
   * The rules cap `followUpText` at 1,000 and a longer string is a
   * PERMISSION_DENIED, which the user experiences as their survey quietly not
   * saving after they wrote a paragraph. A length limit belongs on the path that
   * writes the document, because that is the only place it cannot be forgotten
   * by a second caller or a different textarea.
   */
  const text = (params.followUpText ?? "").trim().slice(0, NPS_FOLLOW_UP_MAX);
  await setDoc(doc(db, USERS_COLLECTION, params.userId, NPS_SUBCOLLECTION, params.round), {
    score: params.score,
    surveyRound: params.round,
    // A passive is asked neither question, so neither is stored. Absent rather
    // than null keeps the rule's `!('followUpKind' in ...)` branch simple.
    ...(band === "passive"
      ? {}
      : {
          ...(text.length > 0 ? { followUpText: text } : {}),
          followUpKind: band,
        }),
    createdAt: serverTimestamp(),
  });
}

export async function createExport(
  db: Firestore,
  params: { handoffId: string; markdown: string; claimCount: number }
): Promise<string> {
  const exportId = `exp_${Date.now()}`;
  await setDoc(doc(db, HANDOFF_COLLECTION, params.handoffId, EXPORTS_SUBCOLLECTION, exportId), {
    markdown: params.markdown,
    claimCount: params.claimCount,
    createdAt: new Date().toISOString(),
  });
  return exportId;
}

/* ------------------------------------------------------------------ */
/* Read                                                               */
/* ------------------------------------------------------------------ */

export async function getHandoff(db: Firestore, handoffId: string): Promise<HandoffDoc | null> {
  const snap = await getDocs(
    query(collection(db, HANDOFF_COLLECTION), where("__name__", "==", handoffId))
  );
  const first = snap.docs[0];
  return first ? parseHandoff(first.id, first.data()) : null;
}

export async function listHandoffs(db: Firestore, ownerUid: string): Promise<HandoffDoc[]> {
  const q = query(
    collection(db, HANDOFF_COLLECTION),
    where("ownerUid", "==", ownerUid),
    orderBy("createdAt", "desc"),
    limit(20)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => parseHandoff(d.id, d.data()));
}

export async function getClaims(db: Firestore, handoffId: string): Promise<ClaimDoc[]> {
  const snap = await getDocs(
    query(
      collection(db, HANDOFF_COLLECTION, handoffId, CLAIMS_SUBCOLLECTION),
      orderBy("index", "asc")
    )
  );
  return snap.docs.map((d) => parseClaim(d.id, d.data()));
}

/* ------------------------------------------------------------------ */
/* Real-time                                                          */
/* ------------------------------------------------------------------ */

/**
 * Subscribes to one handoff. Returns an unsubscribe function.
 *
 * Callers in React must call the returned function on unmount, or a StrictMode
 * double-mount leaves a second listener alive that keeps writing to a store
 * nobody is rendering.
 */
export function subscribeToHandoff(
  db: Firestore,
  handoffId: string,
  onChange: (handoff: HandoffDoc | null) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    doc(db, HANDOFF_COLLECTION, handoffId),
    (snap) => onChange(snap.exists() ? parseHandoff(snap.id, snap.data() ?? {}) : null),
    (err) => onError?.(err)
  );
}

export function subscribeToClaims(
  db: Firestore,
  handoffId: string,
  onChange: (claims: ClaimDoc[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(
    collection(db, HANDOFF_COLLECTION, handoffId, CLAIMS_SUBCOLLECTION),
    orderBy("index", "asc")
  ) as Query;

  return onSnapshot(
    q,
    (snap: QuerySnapshot) => onChange(snap.docs.map((d) => parseClaim(d.id, d.data()))),
    (err) => onError?.(err)
  );
}

/* ------------------------------------------------------------------ */
/* Parsing                                                            */
/* ------------------------------------------------------------------ */

/**
 * Validates a Firestore document against the shared schema.
 *
 * Deliberately tolerant of a malformed document rather than throwing: a single
 * bad field (a legacy doc from an earlier schema revision) must not blank the
 * results screen for a user who is mid-demo. Invalid fields fall back to a
 * safe default and the problem is logged.
 */
function parseHandoff(id: string, data: Record<string, unknown>): HandoffDoc {
  const candidate = {
    id,
    ownerUid: data.ownerUid ?? "",
    title: data.title ?? "Untitled handoff",
    inputMeta: data.inputMeta ?? {
      handoffChars: 0,
      diffChars: 0,
      testOutputChars: 0,
      diffTruncated: false,
    },
    status: data.status ?? "draft",
    errorMessage: data.errorMessage ?? null,
    claimCount: data.claimCount ?? 0,
    classifiedCount: data.classifiedCount ?? 0,
    routing: data.routing ?? { extraction: "in_cloud", judgement: "in_cloud", escalated: 0 },
    evidenceAtoms: Array.isArray(data.evidenceAtoms) ? data.evidenceAtoms : [],
    abstractionNotes: Array.isArray(data.abstractionNotes) ? data.abstractionNotes : [],
    abstractionSummary: typeof data.abstractionSummary === "string" ? data.abstractionSummary : "",
    abstractionConfidence:
      typeof data.abstractionConfidence === "number" ? data.abstractionConfidence : 0,
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };

  const parsed = HandoffSchema.safeParse(candidate);
  if (parsed.success) return parsed.data;

  console.warn(`[proofline] Handoff ${id} failed schema validation`, parsed.error.issues);
  return {
    ...(candidate as HandoffDoc),
    errorMessage: "This handoff could not be read correctly.",
  };
}

/**
 * Normalises the claim's `userFeedback` field on the way out of Firestore.
 *
 * Returns `null` for anything unrecognisable rather than throwing. A malformed
 * feedback object must not blank the results screen — the verdict is the
 * payload, the feedback is an annotation, and an annotation that fails to parse
 * gets dropped with the rest of the claim intact.
 */
function normalizeUserFeedback(raw: unknown): VerdictFeedbackDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const sentiment = value.sentiment;
  if (sentiment !== "positive" && sentiment !== "negative") return null;
  const reason =
    typeof value.reason === "string" &&
    ["verdict_incorrect", "evidence_insufficient", "claim_extraction", "other"].includes(
      value.reason
    )
      ? (value.reason as VerdictFeedbackDoc["reason"])
      : null;
  return {
    sentiment,
    reason,
    detail: typeof value.detail === "string" ? value.detail : null,
    at: typeof value.at === "string" ? value.at : toIso(value.at),
  };
}

function parseClaim(id: string, data: Record<string, unknown>): ClaimDoc {
  const candidate = {
    id,
    handoffId: data.handoffId ?? "",
    text: data.text ?? "",
    claimType: data.claimType ?? "other",
    extractionSource: data.extractionSource ?? "in_cloud",
    evidenceSummary: data.evidenceSummary ?? "",
    citedAtomIds: data.citedAtomIds ?? [],
    verdict: data.verdict ?? null,
    verdictSource: data.verdictSource ?? null,
    verdictReasoning: data.verdictReasoning ?? null,
    humanCorrected: data.humanCorrected ?? false,
    originalVerdict: data.originalVerdict ?? null,
    /*
     * 3.3.1. This parser is an explicit field whitelist, so a new claim field
     * that is not named here is DROPPED — the write succeeds, the read forgets,
     * and the widget re-renders as though the user never answered. There is no
     * error anywhere; the feedback simply never appears after a reload.
     */
    userFeedback: normalizeUserFeedback(data.userFeedback),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };

  const parsed = ClaimSchema.safeParse(candidate);
  if (parsed.success) return parsed.data;

  console.warn(`[proofline] Claim ${id} failed schema validation`, parsed.error.issues);
  return {
    ...(candidate as ClaimDoc),
    verdictReasoning:
      typeof data.verdictReasoning === "string" && data.verdictReasoning.trim()
        ? data.verdictReasoning
        : "No reasoning provided",
  };
}

export { HANDOFF_COLLECTION, CLAIMS_SUBCOLLECTION, EXPORTS_SUBCOLLECTION };
