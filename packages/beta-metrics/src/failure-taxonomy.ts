import type { ClaimType } from "./verdict-feedback.js";

/**
 * 4.4.2 — the six ways Stage 1 and Stage 2 get a claim wrong.
 *
 * Every human override is evidence of exactly one of these, and the monthly
 * pipeline in 4.4.3 picks the most common one and fixes THAT. The taxonomy
 * exists to stop "improve the prompt" from being the whole plan: without a
 * category, every fix looks plausible and none can be measured.
 *
 * The codes are stable because they are persisted — the distribution in 4.4.3
 * is a count per code across months, and renaming F3 would silently split its
 * history in two.
 */
export const FAILURE_MODES = ["F1", "F2", "F3", "F4", "F5", "F6"] as const;
export type FailureMode = (typeof FAILURE_MODES)[number];

/** Which stage a mode is blamed on. This is what decides where the fix lands. */
export type FailureStage = "stage1_extraction" | "stage2_judgement";

export interface FailureModeDefinition {
  code: FailureMode;
  name: string;
  stage: FailureStage;
  /** One line. Used in the report and in the LLM classifier's prompt. */
  summary: string;
  /**
   * What a human sees in the claim+evidence pair. This is the discriminating
   * part: a classifier that only knows the name will confuse F1 and F2, which
   * are mirror images of each other.
   */
  signal: string;
  /** The spec's example, kept because it is the clearest statement of intent. */
  example: string;
  /** What a fix to this mode would change. Empty when the fix is not a prompt. */
  remedy: string;
}

export const FAILURE_MODE_DEFINITIONS: Record<FailureMode, FailureModeDefinition> = {
  F1: {
    code: "F1",
    name: "False positive contradiction",
    stage: "stage2_judgement",
    summary: "The system said CONTRADICTORY and the human said SUPPORTED.",
    signal:
      "The evidence is about something adjacent to the claim, not against it. Typically an " +
      "absence — a claim about logging, and the diff contains no console.log, so Stage 2 " +
      "read 'no logging evidence' as 'logging was denied'.",
    example:
      "Claim: 'Added error logging to the upload path.' Diff adds no console.log. " +
      "System: CONTRADICTORY. Human: SUPPORTED (the app logs through a wrapper).",
    remedy:
      "Stage 2 over-strict matching: absence of a literal token is not contradiction. " +
      "Prompt change in the judgement stage.",
  },
  F2: {
    code: "F2",
    name: "Missed contradiction",
    stage: "stage2_judgement",
    summary: "The system said SUPPORTED and the human said CONTRADICTORY.",
    signal:
      "Deterministic evidence in the bundle disagrees with the claim, and Stage 2 weighed " +
      "it below a plausible-looking narrative. 'All tests pass' next to 1 of 12 failing.",
    example:
      "Claim: 'All tests pass.' Tests: 11 passed, 1 failed. System: SUPPORTED. " +
      "Human: CONTRADICTORY.",
    remedy:
      "Stage 2 under-weights deterministic evidence: structured facts must outrank prose. " +
      "Prompt change in the judgement stage.",
  },
  F3: {
    code: "F3",
    name: "Extraction error",
    stage: "stage1_extraction",
    summary: "The claim text does not say what the handoff said.",
    signal:
      "The original handoff contains hedged, hypothetical or negative phrasing and the " +
      "extracted claim states it as fact — 'considered adding caching' became " +
      "'added caching'.",
    example: "Handoff: 'I considered adding a cache but didn't.' Claim: 'Added a cache.'",
    remedy:
      "Stage 1 prompt must preserve hypotheticals, negatives and conditionals verbatim. " +
      "Also possible: a text pre-process that drops these sentences entirely.",
  },
  F4: {
    code: "F4",
    name: "Wrong claim type",
    stage: "stage1_extraction",
    summary: "The claim was classified into the wrong type, so it was judged by the wrong rules.",
    signal:
      "The verdict is defensible for the type the system chose and indefensible for the type " +
      "it should have chosen. A deployment described as a completion.",
    example:
      "'Deployed the new endpoint to staging' classified as completion, then judged against " +
      "code-change evidence it does not need.",
    remedy:
      "Stage 1 type definitions: the five types need sharper boundaries, especially " +
      "completion vs deployment.",
  },
  F5: {
    code: "F5",
    name: "Abstraction loss",
    stage: "stage1_extraction",
    summary: "Detail present in the evidence was dropped from the abstraction Stage 2 sees.",
    signal:
      "The claim is about a specific item that the evidence summary generalises away — " +
      "'changed 3 files in auth/' with refresh-token.ts never named.",
    example:
      "Evidence names refresh-token.ts. Abstraction says '3 files in auth/'. The claim about " +
      "token refresh cannot be matched to anything.",
    remedy: "Stage 1 abstraction granularity: file and symbol names must survive summarisation.",
  },
  F6: {
    code: "F6",
    name: "Deterministic evidence ignored",
    stage: "stage2_judgement",
    summary:
      "The system returned UNSUPPORTED while structured evidence directly answered the claim.",
    signal:
      "A deterministic field IS the answer — filesChanged=5 for 'changed 5 files' — and the " +
      "system still reported nothing found.",
    example: "Claim: 'Touched 5 files.' Evidence: filesChanged=5. System: UNSUPPORTED.",
    remedy:
      "Stage 2 must check deterministic evidence before reading any prose. A short-circuit, " +
      "not a prompt tweak.",
  },
};

/**
 * F1 and F2 are the pair a classifier gets wrong.
 *
 * They have the same shape — system verdict, human verdict, two claim texts —
 * and differ only in direction. This is the single most useful function in the
 * module for the pipeline, because it catches a misclassification before it
 * reaches a distribution that a prompt change is based on.
 */
export function expectedModeForDirection(
  systemVerdict: string,
  humanVerdict: string
): FailureMode | null {
  /*
   * 4.4.2 writes "CONTRADICTORY"; this codebase's VERDICTS carry
   * "CONTRADICTED". A strict comparison against either spelling would return
   * null for every F1 and F2 — the two modes the spec spends the most words on
   * — and the distribution would come out empty while looking correct. Both
   * are normalised here, and the mismatch is recorded rather than silently
   * tolerated.
   */
  const norm = (v: string) => {
    const up = v.trim().toUpperCase();
    return up === "CONTRADICTORY" ? "CONTRADICTED" : up;
  };

  const system = norm(systemVerdict);
  const human = norm(humanVerdict);

  if (system === human) return null;
  if (system === "CONTRADICTED" && human === "SUPPORTED") return "F1";
  if (system === "SUPPORTED" && human === "CONTRADICTED") return "F2";
  // UNSUPPORTED -> a definite verdict is the deterministic short-circuit case,
  // which 4.4.2 names explicitly.
  if (system === "UNSUPPORTED" && (human === "SUPPORTED" || human === "CONTRADICTED")) {
    return "F6";
  }
  return null;
}

export interface FailureClassification {
  mode: FailureMode;
  /** Free-text justification. Required when a human overrides the classifier. */
  note?: string;
  /** True when a person confirmed the label, per 4.4.3 step 2. */
  humanValidated: boolean;
}

const MODE_SET = new Set<string>(FAILURE_MODES);

export function isFailureMode(value: unknown): value is FailureMode {
  return typeof value === "string" && MODE_SET.has(value);
}

/**
 * 4.4.3 step 2: "manual, or LLM-assisted with human validation".
 *
 * This validates the shape a classifier's output has to take. It does NOT
 * classify — a model call belongs in the pipeline, not in a package with no
 * dependencies. What it enforces is the rule the spec states and code usually
 * forgets: an LLM label with no human behind it is not allowed to drive a
 * prompt change, because the fix would be aimed at the classifier's bias
 * instead of the product's.
 */
export function validateClassification(raw: {
  mode?: unknown;
  note?: unknown;
  humanValidated?: unknown;
}): { ok: true; value: FailureClassification } | { ok: false; reason: string } {
  if (!isFailureMode(raw.mode)) {
    return { ok: false, reason: `mode must be one of ${FAILURE_MODES.join(", ")}` };
  }
  if (raw.humanValidated !== true) {
    return {
      ok: false,
      reason:
        "an LLM-authored label needs humanValidated: true before it can drive a prompt change " +
        "(4.4.3 step 2)",
    };
  }
  if (raw.note !== undefined && typeof raw.note !== "string") {
    return { ok: false, reason: "note must be a string when present" };
  }
  return {
    ok: true,
    value: {
      mode: raw.mode,
      humanValidated: true,
      ...(typeof raw.note === "string" ? { note: raw.note } : {}),
    },
  };
}

export interface ModeCount {
  mode: FailureMode;
  count: number;
  /** count / total, or 0 when total is 0. */
  share: number;
}

export interface FailureDistribution {
  total: number;
  counts: ModeCount[];
  /** The mode 4.4.3 step 4 says to fix this month. Null when nothing to fix. */
  topMode: FailureMode | null;
  /** Modes with equal, maximal counts. Fixing one of two is a coin flip. */
  tiedForTop: FailureMode[];
  /** True when the top mode's share is too small to justify a targeted fix. */
  flat: boolean;
}

/**
 * The distribution 4.4.3 step 3 asks for.
 *
 * Ordering is deliberate: by count descending, then by code, so two runs over
 * the same data produce byte-identical reports. A distribution that reorders
 * itself makes a month-over-month comparison look like a change when nothing
 * changed.
 */
export const MIN_MEANINGFUL_SHARE = 0.35;

export function failureDistribution(classes: readonly FailureMode[]): FailureDistribution {
  const counts = new Map<FailureMode, number>();
  for (const mode of classes) counts.set(mode, (counts.get(mode) ?? 0) + 1);

  const total = classes.length;
  const rows: ModeCount[] = FAILURE_MODES.map((mode) => ({
    mode,
    count: counts.get(mode) ?? 0,
    share: total === 0 ? 0 : (counts.get(mode) ?? 0) / total,
  })).sort((a, b) => (b.count - a.count !== 0 ? b.count - a.count : a.mode.localeCompare(b.mode)));

  if (total === 0) {
    return { total: 0, counts: rows, topMode: null, tiedForTop: [], flat: false };
  }

  const best = rows[0]?.count ?? 0;
  const tiedForTop = rows.filter((r) => r.count === best && best > 0).map((r) => r.mode);

  /*
   * A flat distribution is one where no mode stands out. 4.4.3 step 4 says to
   * revise the prompt "for the top failure mode" — but when the top mode is
   * 30% of a six-way split, revising the prompt for it is arbitrary. Reporting
   * `flat` is how that gets said out loud rather than acted on.
   *
   * A tie always counts: two modes at the same count cannot be told apart by
   * ordering, and picking the alphabetically-first one is not a decision.
   */
  const flat = tiedForTop.length > 1 || (rows[0]?.share ?? 0) < MIN_MEANINGFUL_SHARE;

  return {
    total,
    counts: rows,
    topMode: flat ? null : (rows[0]?.mode ?? null),
    tiedForTop,
    flat,
  };
}

/**
 * The remedy for a mode, phrased as where the change lands.
 *
 * 4.4.3 step 4 routes F1/F2/F6 to the judgement stage and F3/F4/F5 to
 * extraction — and step 5 ships the change through `claim_extraction_prompt_version`.
 * That version key covers both stages in this codebase, but the two prompts are
 * separate strings, so which one changed still matters for the report.
 */
export function stageForMode(mode: FailureMode): FailureStage {
  return FAILURE_MODE_DEFINITIONS[mode].stage;
}

export function modesByStage(stage: FailureStage): FailureMode[] {
  return FAILURE_MODES.filter((mode) => FAILURE_MODE_DEFINITIONS[mode].stage === stage);
}

/**
 * Whether a claim type shows up disproportionately in a mode's failures.
 *
 * Cheap, and it answers the question the distribution cannot: "F2 is 40% of
 * overrides" vs "F2 is 40% of overrides and every one of them was a
 * test_result claim". The second is a much more specific fix.
 */
export function claimTypeConcentration(
  pairs: readonly { mode: FailureMode; claimType: ClaimType | string }[],
  mode: FailureMode
): { claimType: string; count: number; share: number }[] {
  const inMode = pairs.filter((p) => p.mode === mode);
  const counts = new Map<string, number>();
  for (const p of inMode) counts.set(p.claimType, (counts.get(p.claimType) ?? 0) + 1);
  return [...counts.entries()]
    .map(([claimType, count]) => ({
      claimType,
      count,
      share: inMode.length === 0 ? 0 : count / inMode.length,
    }))
    .sort((a, b) =>
      b.count !== a.count ? b.count - a.count : a.claimType.localeCompare(b.claimType)
    );
}
