/**
 * BETA ACCURACY: how often is Proofline right, measured on REAL handoffs?
 *
 * This is the fourth Phase 3 metric and the only one that cannot come from
 * analytics. A claim is right or wrong relative to human judgement, so accuracy is
 * collected by asking teams to mark verdicts — and then computing the usual
 * classification metrics from those marks.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM THE PHASE 2 EVALUATOR
 *
 * `packages/firebase-layer/src/ai/evaluation/` scores a fixed, annotated dataset
 * against a prompt version. That answers "is v1.2 better than v1.1". This answers
 * a different question: "on the handoffs real teams actually submitted, how often
 * did we tell them something false". The two numbers are allowed to differ, and if
 * they differ a lot the dataset is unrepresentative — which is itself a finding.
 *
 * The four verdicts are mutually exclusive, so this is multiclass with an
 * asymmetric cost. A false SUPPORTED means the tool blessed a lie; a false
 * UNSUPPORTED means it withheld a blessing. Those are not equally bad, which is why
 * per-class precision is reported and not only overall accuracy.
 */

export type Verdict = "SUPPORTED" | "UNSUPPORTED" | "CONTRADICTED" | "STALE" | "UNKNOWN";

/**
 * One human judgement of one verdict on one real claim.
 *
 * `humanVerdict` is what a person decided after reading the evidence. `null` means
 * they looked and could not decide — which is recorded, not discarded. Dropping
 * "undecidable" cases inflates accuracy by removing exactly the cases the model
 * finds hardest.
 */
export interface JudgedClaim {
  claimId: string;
  teamId: string;
  modelVerdict: Verdict;
  humanVerdict: Verdict | null;
  /** Optional free text: why the human disagreed. Feeds the failure-mode taxonomy. */
  note?: string;
}

export interface ClassScore {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  support: number;
}

export interface AccuracyResult {
  /** Claims a human judged with a verdict (excludes undecidable). */
  judged: number;
  /** Claims a human saw but could not decide. */
  undecidable: number;
  /** Correct / judged. */
  overall: number | null;
  perVerdict: Record<Verdict, ClassScore>;
  /**
   * The number the product actually lives or dies by: of all verdicts the model
   * called SUPPORTED, what fraction were right. A team that is told "supported"
   * and finds the opposite the next day does not come back.
   */
  supportedPrecision: number | null;
  contradictedPrecision: number | null;
}

const VERDICTS: Verdict[] = ["SUPPORTED", "UNSUPPORTED", "CONTRADICTED", "STALE", "UNKNOWN"];

/**
 * Computes multiclass precision/recall plus the two headline precisions.
 *
 * INFLATION NOTES:
 *
 * 1. **UNKNOWN is a class, not a skip.** It is tempting to exclude UNKNOWN from
 *    accuracy on the grounds that "the model didn't make a claim". But UNKNOWN is
 *    a claim — it says "I cannot verify this" — and a model that answers UNKNOWN
 *    constantly would score 100% on the remaining classes while being useless.
 *    Keeping it in costs accuracy points, which is correct.
 *
 * 2. **Undecidable claims are counted and excluded, never dropped.** They appear
 *    in `undecidable` so the exclusion is visible and auditable. A beta that
 *    quietly drops 30% of judgements as "unclear" is reporting on the easy 70%.
 *
 * 3. **Precision is `null`, not 1.0, when there are no predictions of a class.**
 *    A model that never says CONTRADICTED has undefined contradicted precision;
 *    reporting 1.0 (vacuously true) or 0.0 (it never tried) are both lies about a
 *    quantity that does not exist. The Phase 2 evaluator already made this choice
 *    and this must agree with it.
 */
export function computeAccuracy(claims: JudgedClaim[]): AccuracyResult {
  const judgedClaims = claims.filter(
    (c): c is JudgedClaim & { humanVerdict: Verdict } => c.humanVerdict !== null
  );
  const undecidable = claims.length - judgedClaims.length;

  const perVerdict = {} as Record<Verdict, ClassScore>;
  for (const v of VERDICTS) {
    perVerdict[v] = { tp: 0, fp: 0, fn: 0, precision: null, recall: null, support: 0 };
  }

  let correct = 0;
  for (const c of judgedClaims) {
    const predicted = c.modelVerdict;
    const actual = c.humanVerdict;

    perVerdict[actual].support += 1;

    if (predicted === actual) {
      correct += 1;
      perVerdict[actual].tp += 1;
    } else {
      perVerdict[actual].fn += 1; // Missed this class.
      perVerdict[predicted].fp += 1; // Wrongly claimed that class.
    }
  }

  for (const v of VERDICTS) {
    const s = perVerdict[v];
    const predictedCount = s.tp + s.fp;
    const actualCount = s.tp + s.fn;
    s.precision = predictedCount === 0 ? null : s.tp / predictedCount;
    s.recall = actualCount === 0 ? null : s.tp / actualCount;
  }

  return {
    judged: judgedClaims.length,
    undecidable,
    overall: judgedClaims.length === 0 ? null : correct / judgedClaims.length,
    perVerdict,
    supportedPrecision: perVerdict.SUPPORTED.precision,
    contradictedPrecision: perVerdict.CONTRADICTED.precision,
  };
}

/**
 * Groups claims by the model's verdict and finds disagreements.
 *
 * The output is the interview agenda: every row is a claim where the tool told a
 * team something and a human disagreed. Phase 3's whole purpose is learning where
 * it is wrong in the real world, and this is that list.
 */
export function disagreementsByVerdict(
  claims: JudgedClaim[]
): { modelVerdict: Verdict; count: number; examples: JudgedClaim[] }[] {
  const byModel = new Map<Verdict, JudgedClaim[]>();
  for (const c of claims) {
    if (c.humanVerdict === null) continue;
    if (c.modelVerdict === c.humanVerdict) continue;
    const list = byModel.get(c.modelVerdict) ?? [];
    list.push(c);
    byModel.set(c.modelVerdict, list);
  }
  return [...byModel.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([modelVerdict, examples]) => ({ modelVerdict, count: examples.length, examples }));
}
