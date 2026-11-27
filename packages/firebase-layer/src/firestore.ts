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

const HANDOFF_COLLECTION = "handoffs";
const CLAIMS_SUBCOLLECTION = "claims";
const EXPORTS_SUBCOLLECTION = "exports";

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
