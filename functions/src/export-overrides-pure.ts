/**
 * 4.4.3 step 1 — the pieces of the monthly export that can be tested without
 * a database or a bucket.
 *
 * Pure and separate for the same reason as `github-app-pure.ts`: the
 * `functions` package is NodeNext and cannot import `@proofline/firebase-layer`,
 * and logic that only needs plain values should not need Firestore to be
 * exercised.
 */

/** One overridden claim, flattened for the analysis. */
export interface OverrideRecord {
  handoffId: string;
  claimId: string;
  ownerUid: string;
  claimText: string;
  claimType: string;
  evidenceSummary: string;
  /** The verdict the model produced, before the human changed it. */
  originalVerdict: string | null;
  /** The verdict that stands. */
  correctedVerdict: string;
  /** What the model said, if it was captured. Null before 4.4. */
  originalReasoning: string | null;
  /** What the human said. Null when they left the reason blank. */
  overrideReason: string | null;
  deterministicEvidence: Record<string, unknown> | null;
  createdAtIso: string | null;
  updatedAtIso: string | null;
}

/** The blob written to Cloud Storage, one file per month. */
export interface OverrideExport {
  schemaVersion: 1;
  /** `YYYY-MM`, the month the overrides were MADE in. */
  month: string;
  generatedAt: string;
  count: number;
  records: OverrideRecord[];
  /**
   * What this export can and cannot support.
   *
   * Written into the file because the file outlives the conversation that
   * produced it. Someone opening it in six months should not have to read the
   * source to learn that `originalReasoning` is null for everything older than
   * 4.4.
   */
  caveats: string[];
}

/** `YYYY-MM` for a date, in UTC. */
export function monthKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * The window [start, end) for the month BEFORE the given instant.
 *
 * 4.4.3 says "1st of each month, all overrides from the previous calendar
 * month". Computing the window from the run instant rather than from the wall
 * clock inside the aggregation is what makes a late retry export the same month
 * instead of an almost-empty new one — the same bug class as 4.2.4's
 * `reportWeek`.
 */
export function previousMonthWindow(runAt: Date): { month: string; start: Date; end: Date } {
  const start = new Date(Date.UTC(runAt.getUTCFullYear(), runAt.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(runAt.getUTCFullYear(), runAt.getUTCMonth(), 1));
  return { month: monthKey(start), start, end };
}

export function overridesPath(month: string): string {
  return `override-exports/${month}/overrides.json`;
}

/**
 * Decide whether a claim document belongs in the export.
 *
 * The filter is `humanCorrected === true`. Deliberately NOT `verdictSource ===
 * "human_override"`: the two are set together today, but `humanCorrected` is
 * the field the schema defines as "a human changed this verdict", and 4.4.1
 * names it. If they ever diverge, the schema's name wins.
 *
 * The date check is by `updatedAt`, not `createdAt`. An override can be made
 * long after the handoff was created — a claim written in September and
 * corrected in October belongs in October's export, because October is when the
 * information about the model's failure became available.
 */
export function isExportableOverride(
  claim: Record<string, unknown>,
  window: { start: Date; end: Date }
): boolean {
  if (claim.humanCorrected !== true) return false;
  const ts = claim.updatedAt;
  if (typeof ts !== "string") return false;
  const at = new Date(ts);
  if (Number.isNaN(at.getTime())) return false;
  return at >= window.start && at < window.end;
}

/** Flatten a Firestore claim document into an OverrideRecord. */
export function toOverrideRecord(
  handoffId: string,
  claimId: string,
  claim: Record<string, unknown>,
  ownerUid: string
): OverrideRecord {
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

  return {
    handoffId,
    claimId,
    ownerUid,
    claimText: str(claim.text),
    claimType: str(claim.claimType),
    evidenceSummary: str(claim.evidenceSummary),
    originalVerdict: strOrNull(claim.originalVerdict),
    correctedVerdict: str(claim.verdict),
    originalReasoning: strOrNull(claim.originalReasoning),
    overrideReason: strOrNull(claim.overrideReason),
    deterministicEvidence:
      claim.deterministicEvidence && typeof claim.deterministicEvidence === "object"
        ? (claim.deterministicEvidence as Record<string, unknown>)
        : null,
    createdAtIso: strOrNull(claim.createdAt),
    updatedAtIso: strOrNull(claim.updatedAt),
  };
}

/**
 * The caveats attached to every export.
 *
 * Three of the six fields 4.4.1 asks for did not exist before 4.4, and one of
 * them — the model's reasoning — was actively destroyed by the override write.
 * A file that silently contains nulls invites a later reader to compute a
 * "reasoning coverage" rate and conclude the pipeline is broken, when in fact
 * the historical data never existed.
 */
export function caveatsFor(records: readonly OverrideRecord[]): string[] {
  const caveats = [
    "The override write before 4.4 stored the human's reason in `verdictReasoning`, " +
      "overwriting the model's reasoning. `originalReasoning` is null for every override " +
      "made before that change and cannot be recovered.",
    "`deterministicEvidence` is captured at override time from 4.4 onward only.",
    "`overrideReason` is null when the human left the reason field blank; it is an " +
      "optional field in the UI.",
  ];
  const missingOriginal = records.filter((r) => r.originalReasoning === null).length;
  if (records.length > 0 && missingOriginal === records.length) {
    caveats.push(
      "EVERY record in this export is missing originalReasoning — classification of these " +
        "overrides has to be done from the claim text and evidence alone."
    );
  }
  return caveats;
}

/** Assemble the export payload. Records are sorted so two runs are identical. */
export function buildExport(
  month: string,
  records: readonly OverrideRecord[],
  generatedAt: Date
): OverrideExport {
  const sorted = [...records].sort((a, b) =>
    a.handoffId === b.handoffId
      ? a.claimId.localeCompare(b.claimId)
      : a.handoffId.localeCompare(b.handoffId)
  );
  return {
    schemaVersion: 1,
    month,
    generatedAt: generatedAt.toISOString(),
    count: sorted.length,
    records: sorted,
    caveats: caveatsFor(sorted),
  };
}

/**
 * One line summarising the export for the log and for the operator who reads it
 * a month later. 4.4.3 step 3 needs the distribution, but that needs the
 * taxonomy and a human; this is the part that can be stated immediately.
 */
export function summariseExport(exp: OverrideExport): string {
  if (exp.count === 0) {
    return `${exp.month}: 0 overrides — nothing to analyse`;
  }
  const byType = new Map<string, number>();
  for (const r of exp.records) byType.set(r.claimType, (byType.get(r.claimType) ?? 0) + 1);
  const parts = [...byType.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([type, n]) => `${type}=${n}`)
    .join(" ");
  const withReason = exp.records.filter((r) => r.overrideReason !== null).length;
  return `${exp.month}: ${exp.count} overrides (${parts}); ${withReason} with a stated reason`;
}
