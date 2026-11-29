import type { Verdict } from "./accuracy.js";
import { CLAIM_TYPES, type ClaimType } from "./verdict-feedback.js";

/*
 * `Verdict` comes from `accuracy.ts`, which has scored the eval set since 3.x.
 * A second copy here would be a second definition of the five verdicts, and the
 * two would drift the moment one of them gained a case.
 */
export const VERDICTS = [
  "SUPPORTED",
  "CONTRADICTED",
  "STALE",
  "UNSUPPORTED",
  "UNKNOWN",
] as const satisfies readonly Verdict[];

/* The compiler checks that this list covers `Verdict` exhaustively: dropping a
 * verdict from REQUIRED_COMPOSITION below is then a type error, not a silent
 * gap in the gate. */
const _exhaustive: Record<Verdict, number> = {
  SUPPORTED: 0,
  CONTRADICTED: 0,
  STALE: 0,
  UNSUPPORTED: 0,
  UNKNOWN: 0,
};
void _exhaustive;

export interface GoldenPair {
  id: string;
  claimText: string;
  claimType: ClaimType;
  evidenceSummary: string;
  deterministicEvidence: Record<string, unknown>;
  correctVerdict: Verdict;
  correctReasoning: string;
  source: string;
  dateAdded: string;
  /** Optional: the failure mode this pair would expose if the system got it wrong. */
  failureModeIfWrong?: string;
}

export interface GoldenSet {
  version: string;
  createdAt: string;
  pairs: GoldenPair[];
}

/**
 * 4.4.4's composition, as a hard requirement rather than a suggestion.
 *
 *   15 SUPPORTED / 15 CONTRADICTED / 5 STALE / 10 UNSUPPORTED / 5 UNKNOWN
 *
 * Why this is checked and not just documented: an accuracy number is only
 * meaningful against the mix it was measured on. A set that drifted to 40
 * SUPPORTED and 10 CONTRADICTED would report a healthy score while the system
 * got worse at exactly the case that matters — a confident claim that is
 * actually wrong.
 */
export const REQUIRED_COMPOSITION: Record<Verdict, number> = {
  SUPPORTED: 15,
  CONTRADICTED: 15,
  STALE: 5,
  UNSUPPORTED: 10,
  UNKNOWN: 5,
};

export const REQUIRED_SIZE = 50;

/** 4.4.4: grow by this many each month, target 100 by the end of Phase 4. */
export const MONTHLY_GROWTH_TARGET = 10;
export const PHASE_4_TARGET = 100;

export interface GoldenSetProblem {
  pairId: string | null;
  problem: string;
}

const VERDICT_SET = new Set<string>(VERDICTS);
const TYPE_SET = new Set<string>(CLAIM_TYPES);

/**
 * Validates the SHAPE and the COMPOSITION.
 *
 * Deliberately strict about a few things that look pedantic until you need the
 * set to be trustworthy:
 *
 *  - duplicate ids, because the gate reports failures by id;
 *  - an empty `correctReasoning`, because a label with no reasoning cannot be
 *    audited later when someone disputes it;
 *  - a verdict outside the five, which would otherwise count as a permanent
 *    mismatch and quietly lower every version's accuracy by the same amount.
 */
export function validateGoldenSet(raw: unknown): {
  ok: boolean;
  problems: GoldenSetProblem[];
  set: GoldenSet | null;
} {
  const problems: GoldenSetProblem[] = [];
  const push = (pairId: string | null, problem: string) => problems.push({ pairId, problem });

  if (typeof raw !== "object" || raw === null) {
    return { ok: false, problems: [{ pairId: null, problem: "not an object" }], set: null };
  }

  const obj = raw as Record<string, unknown>;
  const pairsRaw = obj.pairs;
  if (!Array.isArray(pairsRaw)) {
    return { ok: false, problems: [{ pairId: null, problem: "pairs is not an array" }], set: null };
  }

  const seen = new Set<string>();
  const pairs: GoldenPair[] = [];

  for (const [i, entry] of pairsRaw.entries()) {
    if (typeof entry !== "object" || entry === null) {
      push(null, `entry ${i} is not an object`);
      continue;
    }
    const p = entry as Record<string, unknown>;
    const id = typeof p.id === "string" ? p.id : null;

    if (!id) {
      push(null, `entry ${i} has no id`);
      continue;
    }
    if (seen.has(id)) {
      push(id, "duplicate id");
      continue;
    }
    seen.add(id);

    for (const field of [
      "claimText",
      "evidenceSummary",
      "correctReasoning",
      "source",
      "dateAdded",
    ] as const) {
      if (typeof p[field] !== "string" || (p[field] as string).trim() === "") {
        push(id, `${field} must be a non-empty string`);
      }
    }
    if (typeof p.claimType !== "string" || !TYPE_SET.has(p.claimType)) {
      push(id, `claimType must be one of ${CLAIM_TYPES.join(", ")}`);
    }
    if (typeof p.correctVerdict !== "string" || !VERDICT_SET.has(p.correctVerdict)) {
      push(id, `correctVerdict must be one of ${VERDICTS.join(", ")}`);
    }
    if (typeof p.deterministicEvidence !== "object" || p.deterministicEvidence === null) {
      push(id, "deterministicEvidence must be an object (may be empty)");
    }
    pairs.push(p as unknown as GoldenPair);
  }

  // Composition, only checked once the entries themselves are sound — otherwise
  // a single malformed pair reports as a composition error too, which is noise.
  const counts = new Map<string, number>();
  for (const p of pairs) counts.set(p.correctVerdict, (counts.get(p.correctVerdict) ?? 0) + 1);
  for (const verdict of VERDICTS) {
    const want = REQUIRED_COMPOSITION[verdict];
    const got = counts.get(verdict) ?? 0;
    if (got !== want) {
      push(null, `composition: expected ${want} ${verdict}, found ${got}`);
    }
  }

  const set: GoldenSet = {
    version: typeof obj.version === "string" ? obj.version : "unknown",
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "unknown",
    pairs,
  };

  return { ok: problems.length === 0, problems, set };
}

export interface EvaluationResult {
  /** One line per pair, in set order. */
  outcomes: { id: string; expected: Verdict; actual: Verdict | null; match: boolean }[];
  /** matches / total. */
  accuracy: number;
  total: number;
  matches: number;
}

/**
 * Score a version against the golden set.
 *
 * `actual: null` means the system produced no verdict (a crash, a timeout, an
 * unparseable response). It is scored as a miss rather than skipped: dropping
 * the pairs a version failed to answer would let a version that only handles
 * the easy half report a perfect score.
 */
export function evaluateGoldenSet(
  set: GoldenSet,
  verdicts: ReadonlyMap<string, Verdict | null>
): EvaluationResult {
  const outcomes = set.pairs.map((pair) => {
    const actual = verdicts.get(pair.id) ?? null;
    return {
      id: pair.id,
      expected: pair.correctVerdict,
      actual,
      match: actual === pair.correctVerdict,
    };
  });
  const matches = outcomes.filter((o) => o.match).length;
  const total = outcomes.length;
  return {
    outcomes,
    total,
    matches,
    accuracy: total === 0 ? 0 : matches / total,
  };
}

export interface GateDecision {
  allowed: boolean;
  reason: string;
  delta: number;
}

/**
 * 4.4.4's regression gate: block any revision that drops accuracy below the
 * previous version.
 *
 * Two decisions worth stating:
 *
 *  - **Strictly below blocks; equal passes.** A revision that holds accuracy
 *    flat while fixing the targeted failure mode is the expected outcome of a
 *    narrow prompt tweak, not a failure. Requiring improvement would block
 *    every honest revision.
 *  - **No baseline means no gate.** The first version measured has nothing to
 *    regress from. This returns `allowed: true` and says so, rather than
 *    inventing a baseline — a made-up threshold is worse than none, because it
 *    would be cited later.
 */
export function regressionGate(
  next: { version: string; accuracy: number },
  previous: { version: string; accuracy: number } | null
): GateDecision {
  if (!previous) {
    return {
      allowed: true,
      delta: 0,
      reason: `first measured version (${next.version}) — no baseline to regress from`,
    };
  }
  const delta = next.accuracy - previous.accuracy;
  if (delta < 0) {
    return {
      allowed: false,
      delta,
      reason:
        `${next.version} scored ${pct(next.accuracy)} against ${pct(previous.accuracy)} for ` +
        `${previous.version} — BLOCKED by 4.4.4's no-regression gate`,
    };
  }
  return {
    allowed: true,
    delta,
    reason:
      `${next.version} scored ${pct(next.accuracy)} against ${pct(previous.accuracy)} for ` +
      `${previous.version} (${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)} pts)`,
  };
}

/** 4.4.3 step 5: the override dataset's own acceptance bar. */
export const OVERRIDE_ACCEPTANCE_THRESHOLD = 0.8;

export interface RevisionAcceptance {
  accepted: boolean;
  reason: string;
  overrideAccuracy: number;
  goldenGate: GateDecision;
}

/**
 * 4.4.3 step 5, both halves.
 *
 * "Accept if revision_accuracy >= 80% on the override dataset AND no regression
 * on the 50-pair golden set." The two conditions are separate because they fail
 * differently: the override dataset says the fix worked on the cases that
 * prompted it, the golden set says it did not break everything else. A revision
 * that clears 80% by overfitting to twelve overrides is exactly what the second
 * condition exists to catch.
 *
 * Note the direction of the second test: it is not "the golden set improved",
 * it is "the golden set did not get worse".
 */
export function evaluateRevision(input: {
  overrideAccuracy: number;
  goldenAccuracy: number;
  previousGolden: { version: string; accuracy: number } | null;
  version: string;
}): RevisionAcceptance {
  const gate = regressionGate(
    { version: input.version, accuracy: input.goldenAccuracy },
    input.previousGolden
  );

  const clearsOverrideBar = input.overrideAccuracy >= OVERRIDE_ACCEPTANCE_THRESHOLD;

  if (!gate.allowed) {
    return {
      accepted: false,
      overrideAccuracy: input.overrideAccuracy,
      goldenGate: gate,
      reason: `golden set regressed, regardless of the override score — ${gate.reason}`,
    };
  }
  if (!clearsOverrideBar) {
    return {
      accepted: false,
      overrideAccuracy: input.overrideAccuracy,
      goldenGate: gate,
      reason:
        `override accuracy ${pct(input.overrideAccuracy)} is below the ` +
        `${pct(OVERRIDE_ACCEPTANCE_THRESHOLD)} bar`,
    };
  }
  return {
    accepted: true,
    overrideAccuracy: input.overrideAccuracy,
    goldenGate: gate,
    reason: `override accuracy ${pct(input.overrideAccuracy)} clears the bar and the golden set holds — ${gate.reason}`,
  };
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}
