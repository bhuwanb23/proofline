/**
 * Staleness detection (Phase 2.2.5).
 *
 * A claim is STALE when the evidence is real but outdated: the diff and tests
 * supported the claim at the time they were produced, and enough time has passed
 * that the claim may no longer hold. "The auth module is complete" against a diff
 * from three weeks ago is a different assertion from the same words against a
 * diff from ten minutes ago.
 *
 * WHY THIS LIVES IN TYPESCRIPT, NOT RUST
 *
 * Rust extracts raw timestamps; it has no idea what a handoff is and should not.
 * The staleness decision compares those timestamps against thresholds and against
 * the handoff's own creation time — business logic, not parsing. Keeping it here
 * also means a threshold change is a Remote Config update, not a WASM rebuild.
 *
 * The three signals
 *
 *   1. Diff timestamp vs handoff creation time. The strongest signal, because
 *      both ends are known facts: this diff was produced at T1, this handoff was
 *      written at T2, and the gap is arithmetic.
 *   2. Relative time language in the claim itself ("last week", "yesterday").
 *      Weaker on its own — it is a hint about intent, not a measurement — but it
 *      catches the case where timestamps are absent, which is the common case.
 *   3. Diff timestamp vs now. Used only when the handoff creation time is
 *      unavailable, and it answers a different question: not "was this stale
 *      when written" but "is this still true now".
 *
 * WHAT THIS MUST NOT DO
 *
 * It must never manufacture a delta. Every signal degrades to "not detected"
 * rather than to a synthesised number, because a fabricated staleness delta is
 * indistinguishable from a real one downstream — the model is told "this evidence
 * is 21 days old" and has no way to check. A confident STALE verdict built on an
 * invented delta is worse than no staleness detection at all.
 */

export interface StalenessSignal {
  detected: boolean;
  /** Human-readable reason, shown to the model and the drawer. `null` if clean. */
  reason: string | null;
  /** Hours between the evidence and the reference point. `null` when unknown. */
  deltaHours: number | null;
  /** True when the gap crossed the strong threshold (30 days by default). */
  strong: boolean;
}

export const NO_STALENESS: StalenessSignal = {
  detected: false,
  reason: null,
  deltaHours: null,
  strong: false,
};

/** Defaults. Overridable from Remote Config; these are the Phase 2 values. */
export const STALE_THRESHOLD_DAYS = 7;
export const STRONG_STALE_THRESHOLD_DAYS = 30;

const HOURS_PER_DAY = 24;

export interface StalenessInput {
  /** Unix seconds from the diff, or null. */
  latestCommitTimestamp: number | null;
  newestFileTimestamp: number | null;
  /** ISO string for the handoff's creation time, or null. */
  handoffCreatedAt: string | null;
  /** Claim text, for relative-time markers. */
  claimText: string;
  /** `Date.now()` in ms. Injected so tests are not time-dependent. */
  nowMs: number;
  /** Remote Config overrides. */
  staleThresholdDays?: number;
  strongThresholdDays?: number;
}

/**
 * Relative-time language that marks a claim as a staleness candidate.
 *
 * Deliberately conservative. Each pattern must refer to a time in the PAST
 * relative to the writing of the handoff, because that is the shape of the
 * problem: "the work I am telling you about happened a while ago".
 *
 * Excluded on purpose:
 *   - Bare "today" / "this morning". Recent by definition, and a handoff written
 *     the same day is the healthy case. Including it would flag the majority of
 *     good handoffs.
 *   - Bare "soon" / "next week". Forward-looking, which is an intention, not a
 *     claim about completed work — those are filtered at extraction.
 *   - "recently" alone. Too vague to mean anything; it appears in handoffs that
 *     are one hour old as often as ones a month old.
 */
const RELATIVE_TIME_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /\blast\s+(?:week|sprint|month|quarter|cycle|iteration)\b/i, label: "last week/sprint" },
  { re: /\b(?:a|one)\s+(?:week|month|sprint|while)\s+ago\b/i, label: "a week ago" },
  {
    re: /\b(?:two|three|four|five|six|seven|\d+)\s+(?:days?|weeks?|months?)\s+ago\b/i,
    label: "N days ago",
  },
  { re: /\b(?:yester|the\s+other)\s*day\b/i, label: "yesterday" },
  { re: /\b(?:on|over|during)\s+(?:the\s+)?(?:weekend|holiday|break)\b/i, label: "the weekend" },
  // "On Friday we deployed" — a weekday name without ANY other date reference is
  // almost always a past day within the current week, and in a handoff about
  // finished work it reads as up to a week old.
  {
    re: /\b(?:on|last)\s+(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?\b/i,
    label: "on a weekday",
  },
  { re: /\b(?:previously|earlier\s+this\s+(?:week|month))\b/i, label: "earlier this week" },
];

export interface TemporalMarker {
  present: boolean;
  /** Which pattern matched, for the log and the drawer. */
  marker: string | null;
}

/**
 * Detects relative-time language in a claim.
 *
 * Exported separately because extraction (Phase 2.3) wants this as a per-claim
 * field, independent of whether any timestamp comparison is possible.
 */
export function detectTemporalMarker(claimText: string): TemporalMarker {
  for (const { re, label } of RELATIVE_TIME_PATTERNS) {
    if (re.test(claimText)) return { present: true, marker: label };
  }
  return { present: false, marker: null };
}

function hoursBetween(earlierMs: number, laterMs: number): number {
  return Math.round(((laterMs - earlierMs) / 3_600_000) * 10) / 10;
}

function daysOf(hours: number): number {
  return Math.round((hours / HOURS_PER_DAY) * 10) / 10;
}

/**
 * Computes the staleness signal for one claim.
 *
 * Signals are tried in priority order and the first one that produces a real
 * measurement wins. The remaining ones are still checked for the `reason` text,
 * because "this diff is 21 days old AND the claim says 'last week'" is more
 * useful to the juror than either fact alone.
 */
export function computeStaleness(input: StalenessInput): StalenessSignal {
  const staleDays = input.staleThresholdDays ?? STALE_THRESHOLD_DAYS;
  const strongDays = input.strongThresholdDays ?? STRONG_STALE_THRESHOLD_DAYS;

  const reasons: string[] = [];
  let deltaHours: number | null = null;
  let detected = false;
  let strong = false;
  /*
   * True once a timestamp comparison has actually crossed the threshold.
   *
   * Distinct from `deltaHours !== null`, which only means a comparison was
   * possible. A two-day-old diff measures 48 h and is NOT stale; the marker
   * branch still needs to know that case apart from "no timestamp at all".
   */
  let measurementFired = false;

  /*
   * Signal 1 — diff timestamp vs handoff creation time.
   *
   * `latestCommitTimestamp` is preferred over `newestFileTimestamp` only when
   * both exist and the commit is OLDER. That ordering looks backwards until you
   * remember what staleness means here: we are measuring how long ago the
   * evidence was produced. A commit from three weeks ago with a file mtime from
   * today would be contradictory input, and the older of the two is the honest
   * floor on the evidence's age.
   */
  const evidenceTs = pickEvidenceTimestamp(input.latestCommitTimestamp, input.newestFileTimestamp);

  if (evidenceTs !== null && input.handoffCreatedAt) {
    const createdMs = Date.parse(input.handoffCreatedAt);
    if (Number.isFinite(createdMs)) {
      const evidenceMs = evidenceTs * 1000;
      /*
       * A negative delta means the diff is NEWER than the handoff that describes
       * it. That is not staleness — it is a data-ordering oddity (possible when a
       * handoff is drafted, then the diff regenerated). Report it as clean rather
       * than as a negative "staleness", which would be nonsense in the prompt.
       */
      if (createdMs > evidenceMs) {
        deltaHours = hoursBetween(evidenceMs, createdMs);
        const days = daysOf(deltaHours);
        if (days > staleDays) {
          detected = true;
          measurementFired = true;
          strong = days > strongDays;
          reasons.push(`The evidence is ${formatDays(days)} older than this handoff.`);
        }
      }
    }
  }

  /*
   * Signal 3 — diff timestamp vs now.
   *
   * Only used when signal 1 could not measure. It answers a different question
   * and mixing them would double-count: a handoff written today about a
   * three-week-old diff is stale by signal 1, and its diff is ALSO three weeks
   * old by signal 3, but that is one fact, not two.
   */
  if (deltaHours === null && evidenceTs !== null) {
    const evidenceMs = evidenceTs * 1000;
    if (input.nowMs > evidenceMs) {
      deltaHours = hoursBetween(evidenceMs, input.nowMs);
      const days = daysOf(deltaHours);
      if (days > staleDays) {
        detected = true;
        measurementFired = true;
        strong = days > strongDays;
        reasons.push(`The evidence is ${formatDays(days)} old (no handoff timestamp to compare).`);
      }
    }
  }

  /*
   * Signal 2 — relative-time language.
   *
   * Checked even when a timestamp comparison already fired, because it adds a
   * different kind of information: the AUTHOR said this happened a while ago.
   * That is not redundant with a measured delta — a claim reading "last sprint"
   * against a two-day-old diff is a discrepancy worth the juror's attention.
   */
  const temporal = detectTemporalMarker(input.claimText);
  if (temporal.present) {
    /*
     * Three cases, three sentences — because they are three different findings
     * and a single wording would overclaim in two of them.
     */
    if (measurementFired) {
      // A measured gap AND the author's own words agree. The copy says "also"
      // because there genuinely is a prior finding.
      reasons.push(`The claim also refers to past time ("${temporal.marker}").`);
    } else if (deltaHours !== null) {
      /*
       * Measured, but under the threshold — e.g. "last sprint" over a two-day-old
       * diff. The measurement is real, so it is reported (never discarded and
       * never padded up); the DISAGREEMENT is the finding. The author says a
       * sprint ago, the evidence says two days.
       */
      detected = true;
      reasons.push(
        `The claim refers to past time ("${temporal.marker}") but the evidence is only ${formatDays(daysOf(deltaHours))} old — the two disagree.`
      );
    } else {
      /*
       * No measurement behind it. `deltaHours` stays null, which is what tells
       * the prompt to say "may be stale" rather than "is N days old".
       */
      detected = true;
      reasons.push(
        `The claim refers to past time ("${temporal.marker}"), so this evidence may predate it.`
      );
    }
  }

  if (!detected) return NO_STALENESS;

  return {
    detected: true,
    reason: reasons.join(" "),
    deltaHours,
    strong,
  };
}

/** Older of the two evidence timestamps — the honest floor on evidence age. */
function pickEvidenceTimestamp(commit: number | null, file: number | null): number | null {
  if (commit === null) return file;
  if (file === null) return commit;
  return Math.min(commit, file);
}

function formatDays(days: number): string {
  if (days >= 2) return `${Math.round(days)} days`;
  return `${Math.max(1, Math.round(days * 24))} hours`;
}

/**
 * The sentence handed to the cloud juror.
 *
 * Written as an instruction rather than a data field on purpose. A bare
 * `stale: true` invites the model to treat staleness as a verdict; this phrasing
 * tells it what to DO with the fact while leaving the verdict to the model.
 *
 * Returns `null` when there is nothing to say, so the prompt builder can filter
 * it out rather than emitting an empty section.
 */
export function stalenessPromptNote(signal: StalenessSignal | undefined | null): string | null {
  /*
   * Accepts `undefined` on purpose. `VerdictRequestSchema.staleness` has a Zod
   * `.default()`, but a default only fires when the schema PARSES — a caller
   * that hand-builds a `VerdictRequest` object (the prompt tests do exactly
   * this, and so does any future caller that skips validation) arrives with the
   * field absent. Throwing there would turn a missing optional input into a
   * crash in the one function that must never be the reason a verdict fails.
   */
  if (!signal || !signal.detected) return null;

  if (signal.deltaHours !== null) {
    const force = signal.strong ? " This is a long gap, so weigh it heavily." : "";
    return `Staleness: ${signal.reason} Consider whether the claim might no longer hold — but only return STALE if the evidence itself is real and merely outdated. Do not return STALE for evidence that does not support the claim at all; that is UNSUPPORTED.${force}`;
  }

  return `Staleness: ${signal.reason} If the evidence would otherwise SUPPORT the claim, prefer STALE over SUPPORTED — the evidence may simply predate the claim. If the evidence does not support the claim at all, return UNSUPPORTED as usual.`;
}
