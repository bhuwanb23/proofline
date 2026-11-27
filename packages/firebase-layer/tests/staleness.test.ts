import { describe, expect, it } from "vitest";
import {
  NO_STALENESS,
  STALE_THRESHOLD_DAYS,
  computeStaleness,
  detectTemporalMarker,
  stalenessPromptNote,
} from "../src/ai/staleness";

/**
 * Staleness detection (Phase 2.2.5).
 *
 * The governing rule, asserted from several angles: a signal is either MEASURED
 * from two real timestamps, or it is a HINT with `deltaHours: null`. It is never
 * a number the code made up. The juror is told "this evidence is 21 days old"
 * and has no way to check — so a fabricated delta is indistinguishable from a
 * real one downstream, which makes it the most dangerous thing this module could
 * do.
 */

const DAY = 86_400;
const NOW = 1_795_800_000_000; // ms — arbitrary fixed instant
const NOW_S = NOW / 1000;

function daysAgo(days: number): number {
  return Math.floor(NOW_S - days * DAY);
}

describe("detectTemporalMarker", () => {
  it("flags the relative-time phrases the spec names", () => {
    const claims = [
      "Last week I completed the auth module.",
      "On Friday we deployed to staging.",
      "Yesterday's tests all passed.",
      "We finished the migration last sprint.",
      "Three days ago the suite was green.",
      "Earlier this week the build broke.",
    ];
    for (const claim of claims) {
      expect(detectTemporalMarker(claim).present, claim).toBe(true);
    }
  });

  it("does NOT flag 'today' or 'this morning'", () => {
    /*
     * Deliberate exclusion. A handoff written the same day as the work is the
     * HEALTHY case, and flagging it would mark the majority of good handoffs as
     * stale candidates — which is how a signal becomes noise everyone ignores.
     */
    for (const claim of ["Today I finished the auth module.", "This morning's test run passed."]) {
      expect(detectTemporalMarker(claim).present, claim).toBe(false);
    }
  });

  it("does NOT flag forward-looking language", () => {
    // An intention is not a claim about completed work; extraction filters
    // those out, and flagging them here would be noise on a discarded claim.
    for (const claim of ["Next week I'll refactor the parser.", "Soon the auth work lands."]) {
      expect(detectTemporalMarker(claim).present, claim).toBe(false);
    }
  });

  it("does not flag 'recently', which is too vague to mean anything", () => {
    // Appears in handoffs an hour old as often as ones a month old.
    expect(detectTemporalMarker("Recently I reworked the session store.").present).toBe(false);
  });

  it("returns which marker matched, for the log", () => {
    expect(detectTemporalMarker("Last week I did this.").marker).toBe("last week/sprint");
    expect(detectTemporalMarker("Yesterday I did this.").marker).toBe("yesterday");
  });
});

describe("computeStaleness — signal 1, handoff vs diff", () => {
  it("is not stale under the threshold", () => {
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(3),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "The auth module is complete.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(false);
    expect(s).toEqual(NO_STALENESS);
  });

  it("is stale just over the threshold", () => {
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(STALE_THRESHOLD_DAYS + 1),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "The auth module is complete.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.deltaHours).toBeGreaterThan(STALE_THRESHOLD_DAYS * 24);
    expect(s.strong).toBe(false);
  });

  it("is strongly stale past 30 days", () => {
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(45),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "The auth module is complete.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.strong).toBe(true);
  });

  it("reports a negative delta as clean, not as staleness", () => {
    /*
     * A diff NEWER than the handoff that describes it is a data-ordering
     * oddity — handoff drafted, diff regenerated. It is not staleness, and a
     * negative "staleness delta" in the prompt would be nonsense the model
     * cannot interpret.
     */
    const s = computeStaleness({
      latestCommitTimestamp: Math.floor(NOW_S + 5 * DAY),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "Done.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(false);
    expect(s.deltaHours).toBeNull();
  });

  it("uses the OLDER of commit and file timestamps", () => {
    // The older timestamp is the honest floor on how long ago the evidence was
    // produced. Taking the newer would understate staleness in exactly the case
    // it matters — a commit three weeks old with a file touched today.
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(40),
      newestFileTimestamp: daysAgo(1),
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "Done.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.strong).toBe(true);
  });
});

describe("computeStaleness — signal 3, diff vs now", () => {
  it("falls back to now-comparison when there is no handoff timestamp", () => {
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(20),
      newestFileTimestamp: null,
      handoffCreatedAt: null,
      claimText: "The migration is complete.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.reason).toMatch(/no handoff timestamp/i);
  });

  it("returns nulls when there is no timestamp at all", () => {
    // The common case: a plain `git diff` has no dates. Nothing is invented.
    const s = computeStaleness({
      latestCommitTimestamp: null,
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "The auth module is complete.",
      nowMs: NOW,
    });
    expect(s).toEqual(NO_STALENESS);
  });

  it("does not double-count when signal 1 already measured", () => {
    // A handoff written today about a 40-day-old diff is stale by signal 1; the
    // diff is ALSO 40 days old, but that is one fact, not two.
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(40),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "Done.",
      nowMs: NOW,
    });
    const matches = s.reason?.match(/days/g) ?? [];
    expect(matches).toHaveLength(1);
  });
});

describe("computeStaleness — signal 2, relative language alone", () => {
  it("flags a candidate with a NULL delta", () => {
    /*
     * The critical distinction. There is no measurement here — the author said
     * "last week" and that is all. `deltaHours: null` is what tells the prompt
     * to say "may be stale" rather than "is 168 hours old".
     */
    const s = computeStaleness({
      latestCommitTimestamp: null,
      newestFileTimestamp: null,
      handoffCreatedAt: null,
      claimText: "Last week I finished the auth module.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.deltaHours).toBeNull();
    expect(s.strong).toBe(false);
  });

  it("adds the marker when a measurement already fired", () => {
    /*
     * "last sprint" against a 40-day-old diff: the measurement fires AND the
     * author's own words agree with it. The copy should say "also", because
     * there IS a prior finding.
     */
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(40),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "Last sprint I completed the auth module.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.reason).toMatch(/also refers to past time/i);
    expect(s.deltaHours).not.toBeNull();
  });

  it("does NOT say 'also' when no measurement fired", () => {
    /*
     * The bug this guards: "last sprint" against a two-day-old diff is BELOW
     * the threshold, so no delta is computed. The copy previously still said
     * "the claim also refers to past time", asserting a prior finding that did
     * not exist. Wording that overclaims in a prompt is not cosmetic — the
     * juror reads it as evidence.
     */
    const s = computeStaleness({
      latestCommitTimestamp: daysAgo(2),
      newestFileTimestamp: null,
      handoffCreatedAt: new Date(NOW).toISOString(),
      claimText: "Last sprint I completed the auth module.",
      nowMs: NOW,
    });
    expect(s.detected).toBe(true);
    expect(s.reason).not.toMatch(/also/i);
    // The 48 h measurement is real and is reported, not discarded and not
    // padded up to the threshold.
    expect(s.deltaHours).toBe(48);
    expect(s.reason).toMatch(/the two disagree/i);
  });
});

describe("stalenessPromptNote", () => {
  it("says nothing when there is nothing to say", () => {
    expect(stalenessPromptNote(NO_STALENESS)).toBeNull();
  });

  it("tells the juror to distinguish STALE from UNSUPPORTED", () => {
    /*
     * The distinction the whole feature hangs on. Staleness says "real evidence,
     * too old". A model that reads "this is old" and returns STALE for evidence
     * that never supported the claim has turned a staleness hint into a false
     * accusation.
     */
    const note = stalenessPromptNote({
      detected: true,
      reason: "The evidence is 21 days older than this handoff.",
      deltaHours: 21 * 24,
      strong: false,
    });
    expect(note).toMatch(/only return STALE if the evidence itself is real/i);
    expect(note).toMatch(/UNSUPPORTED/);
  });

  it("escalates the wording for a strong signal", () => {
    const weak = stalenessPromptNote({
      detected: true,
      reason: "old",
      deltaHours: 10 * 24,
      strong: false,
    });
    const strong = stalenessPromptNote({
      detected: true,
      reason: "old",
      deltaHours: 40 * 24,
      strong: true,
    });
    expect(weak).not.toMatch(/weigh it heavily/i);
    expect(strong).toMatch(/weigh it heavily/i);
  });

  it("says 'may be stale' when there is no measurement behind it", () => {
    const note = stalenessPromptNote({
      detected: true,
      reason: 'The claim refers to past time ("last week").',
      deltaHours: null,
      strong: false,
    });
    // No fabricated age anywhere in the instruction.
    expect(note).not.toMatch(/\d+\s+days/);
    expect(note).toMatch(/prefer STALE over SUPPORTED/);
  });
});
