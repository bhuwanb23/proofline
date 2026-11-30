import { describe, expect, it } from "vitest";
import {
  COHORT_DAYS,
  SURVEY_MIN_VERIFICATIONS,
  SURVEY_OPTIONS,
  classifySurveyResponses,
  computeRetentionSnapshot,
  gateRetentionRate,
  isWordOfMouth,
  organicGrowthFromAttribution,
  quarterKey,
  shouldSurveyNow,
  toAcquisitionChannel,
} from "../src/pmf-measurement.js";
import { computeSeanEllis } from "../src/pmf-gate.js";

/* ------------------------------------------------------------------ */
/* Sean Ellis: who gets asked                                           */
/* ------------------------------------------------------------------ */

describe("shouldSurveyNow", () => {
  const now = new Date("2026-11-27T12:00:00Z");

  it("does not ask before five verifications", () => {
    const d = shouldSurveyNow(
      { ownerUid: "u1", verificationCount: SURVEY_MIN_VERIFICATIONS - 1, lastAnsweredAt: null },
      now
    );
    expect(d.shouldSurvey).toBe(false);
    expect(d.reason).toMatch(/4 of 5 verifications/);
  });

  it("asks at exactly five verifications", () => {
    // 4.6.2 says ">= 5". The boundary is inclusive here, unlike the PMF
    // targets themselves which are all strictly greater.
    const d = shouldSurveyNow({ ownerUid: "u1", verificationCount: 5, lastAnsweredAt: null }, now);
    expect(d.shouldSurvey).toBe(true);
  });

  it("asks a never-asked user with enough history", () => {
    const d = shouldSurveyNow({ ownerUid: "u1", verificationCount: 12, lastAnsweredAt: null }, now);
    expect(d.shouldSurvey).toBe(true);
    expect(d.reason).toMatch(/never asked/);
  });

  it("does NOT re-ask inside the same quarter", () => {
    /*
     * 4.6.2 says "has not responded in the last 90 days". That is a rolling
     * window, and combined with a quarterly cadence it allows two answers from
     * one person inside one quarter — which then counts twice in a formula that
     * divides by a RESPONSE count. The cooldown is per quarter instead.
     */
    const d = shouldSurveyNow(
      { ownerUid: "u1", verificationCount: 20, lastAnsweredAt: "2026-10-05T00:00:00Z" },
      now
    );
    expect(d.shouldSurvey).toBe(false);
    expect(d.reason).toMatch(/2026-Q4/);
  });

  it("does not re-ask 20 days later, though 90 days is what the spec says", () => {
    // The concrete case the spec gets wrong: same quarter, 53 days apart, both
    // allowed by a 90-day cooldown.
    const d = shouldSurveyNow(
      { ownerUid: "u1", verificationCount: 20, lastAnsweredAt: "2026-11-07T00:00:00Z" },
      now
    );
    expect(d.shouldSurvey).toBe(false);
  });

  it("asks again in the NEXT quarter", () => {
    const d = shouldSurveyNow(
      { ownerUid: "u1", verificationCount: 20, lastAnsweredAt: "2026-09-30T23:59:59Z" },
      now
    );
    expect(d.shouldSurvey).toBe(true);
    expect(d.reason).toMatch(/2026-Q3/);
  });

  it("stays silent when the last answer has an unreadable date", () => {
    // Erring toward silence. The cost is one missed response; the alternative is
    // re-annoying someone who has already answered.
    const d = shouldSurveyNow(
      { ownerUid: "u1", verificationCount: 99, lastAnsweredAt: "last tuesday" },
      now
    );
    expect(d.shouldSurvey).toBe(false);
  });
});

describe("quarterKey", () => {
  it("maps months to quarters by UTC", () => {
    expect(quarterKey(new Date("2026-01-01T00:00:00Z"))).toBe("2026-Q1");
    expect(quarterKey(new Date("2026-03-31T23:59:59Z"))).toBe("2026-Q1");
    expect(quarterKey(new Date("2026-04-01T00:00:00Z"))).toBe("2026-Q2");
    expect(quarterKey(new Date("2026-12-31T00:00:00Z"))).toBe("2026-Q4");
  });
});

describe("classifySurveyResponses", () => {
  it("excludes `no longer use` from the score's inputs and reports it", () => {
    // 4.6.2's formula excludes them; that is correct, but a product where most
    // activated users churned could then post a high score from the remainder.
    // The count has to be visible for 4.6.6's diagnosis to work.
    const r = classifySurveyResponses([
      { ownerUid: "a", answer: "very_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
      { ownerUid: "b", answer: "no_longer_use", answeredAt: "2026-11-02T00:00:00Z" },
      { ownerUid: "c", answer: "not_disappointed", answeredAt: "2026-11-03T00:00:00Z" },
    ]);
    expect(r.scored).toHaveLength(2);
    expect(r.noLongerUse).toHaveLength(1);
    expect(r.noLongerUse[0]?.ownerUid).toBe("b");
  });

  it("keeps only the LATEST answer per respondent", () => {
    /*
     * The denominator in 4.6.2's formula is a count of RESPONSES. Two answers
     * from one person therefore weight them double, and one respondent in a
     * sample of forty carries 5% of the score on their own.
     */
    const r = classifySurveyResponses([
      { ownerUid: "a", answer: "not_disappointed", answeredAt: "2026-07-01T00:00:00Z" },
      { ownerUid: "a", answer: "very_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
    ]);
    expect(r.scored).toHaveLength(1);
    expect(r.scored[0]?.answer).toBe("very_disappointed");
    expect(r.duplicatesDropped).toBe(1);
  });

  it("drops a duplicate that arrives with an EARLIER date rather than reordering", () => {
    // Out-of-order writes are normal in a client that retries. The later
    // timestamp must win regardless of arrival order.
    const r = classifySurveyResponses([
      { ownerUid: "a", answer: "very_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
      { ownerUid: "a", answer: "not_disappointed", answeredAt: "2026-07-01T00:00:00Z" },
    ]);
    expect(r.scored).toHaveLength(1);
    expect(r.scored[0]?.answer).toBe("very_disappointed");
  });

  it("feeds computeSeanEllis without a null score on a real sample", () => {
    const { scored } = classifySurveyResponses([
      { ownerUid: "a", answer: "very_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
      { ownerUid: "b", answer: "very_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
      { ownerUid: "c", answer: "somewhat_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
      { ownerUid: "d", answer: "not_disappointed", answeredAt: "2026-11-01T00:00:00Z" },
    ]);
    const score = computeSeanEllis(scored);
    expect(score.score).toBeCloseTo(0.5);
    expect(score.passed).toBe(true);
  });

  it("offers exactly 4.6.2's four options", () => {
    expect(SURVEY_OPTIONS.map((o) => o.id)).toEqual([
      "very_disappointed",
      "somewhat_disappointed",
      "not_disappointed",
      "no_longer_use",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* Weekly active retention                                             */
/* ------------------------------------------------------------------ */

describe("computeRetentionSnapshot", () => {
  const now = new Date("2026-11-27T12:00:00Z");

  it("REGRESSION: a handoff created last week but completed this week counts", () => {
    /*
     * 4.6.3 queries `createdAt within the last 7 days`. A handoff created eight
     * days ago and completed this morning is a verification completed this week
     * — by 4.6.3's own definition of "active" — and the createdAt filter misses
     * it entirely, so an active user reads as churned.
     */
    const snap = computeRetentionSnapshot(
      [
        {
          ownerUid: "u1",
          status: "complete",
          createdAt: "2026-11-15T09:00:00Z", // 12 days ago
          updatedAt: "2026-11-26T09:00:00Z", // yesterday — completed this week
        },
      ],
      now
    );
    expect(snap.totalActivated).toBe(1);
    expect(snap.activeThisWeek).toBe(1);
    expect(snap.allTimeRate).toBe(1);
  });

  it("ignores handoffs that are not complete", () => {
    // `status == complete` is part of the activated/retained definition in
    // 4.6.3. A draft is not a verification.
    const snap = computeRetentionSnapshot(
      [
        {
          ownerUid: "u1",
          status: "draft",
          createdAt: "2026-11-26T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
        {
          ownerUid: "u1",
          status: "classifying",
          createdAt: "2026-11-26T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
      ],
      now
    );
    expect(snap.totalActivated).toBe(0);
    expect(snap.allTimeRate).toBeNull();
  });

  it("counts a user once even with many handoffs", () => {
    const snap = computeRetentionSnapshot(
      [
        {
          ownerUid: "u1",
          status: "complete",
          createdAt: "2026-11-26T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
        {
          ownerUid: "u1",
          status: "complete",
          createdAt: "2026-11-26T10:00:00Z",
          updatedAt: "2026-11-26T10:00:00Z",
        },
        {
          ownerUid: "u1",
          status: "complete",
          createdAt: "2026-11-26T11:00:00Z",
          updatedAt: "2026-11-26T11:00:00Z",
        },
      ],
      now
    );
    expect(snap.totalActivated).toBe(1);
    expect(snap.activeThisWeek).toBe(1);
  });

  it("computes all-time and cohort rates separately", () => {
    /*
     * ── WHY "old" HAS TWO HANDOFFS ───────────────────────────────────────
     *
     * A user who activated 60 days ago and is active this week must have TWO
     * completed handoffs: the first defines activation, the second is the
     * activity. Writing it as one row whose `updatedAt` is this week would make
     * activation read as this week — correct behaviour for the data, wrong
     * fixture for the test.
     */
    const snap = computeRetentionSnapshot(
      [
        // old: activated 60 days ago (outside the cohort), active again this week
        {
          ownerUid: "old",
          status: "complete",
          createdAt: "2026-09-28T09:00:00Z",
          updatedAt: "2026-09-28T10:00:00Z",
        },
        {
          ownerUid: "old",
          status: "complete",
          createdAt: "2026-11-25T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
        // churned: activated 60 days ago, silent since
        {
          ownerUid: "churned",
          status: "complete",
          createdAt: "2026-09-28T09:00:00Z",
          updatedAt: "2026-09-29T09:00:00Z",
        },
        // new1: activated 10 days ago (in cohort), active this week
        {
          ownerUid: "new1",
          status: "complete",
          createdAt: "2026-11-17T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
        // new2: activated 10 days ago (in cohort), silent since activation
        {
          ownerUid: "new2",
          status: "complete",
          createdAt: "2026-11-17T09:00:00Z",
          updatedAt: "2026-11-17T09:00:00Z",
        },
      ],
      now
    );
    expect(snap.totalActivated).toBe(4);
    // old and new1 were active in the last 7 days.
    expect(snap.activeThisWeek).toBe(2);
    expect(snap.allTimeRate).toBe(0.5);
    // Cohort is new1 + new2 only; "old" and "churned" activated before the window.
    expect(snap.cohortSize).toBe(2);
    expect(snap.cohortActive).toBe(1);
    expect(snap.cohortRate).toBe(0.5);
  });

  it("cohort rate can exceed all-time rate, which is why it is the primary metric", () => {
    // The structural point: all-time retention falls as the denominator grows
    // with churned users, so a product that is IMPROVING can show a declining
    // all-time number. A number that declines for arithmetic reasons cannot
    // answer "is retention getting better".
    const snap = computeRetentionSnapshot(
      [
        {
          ownerUid: "old1",
          status: "complete",
          createdAt: "2026-06-01T09:00:00Z",
          updatedAt: "2026-06-02T09:00:00Z",
        },
        {
          ownerUid: "old2",
          status: "complete",
          createdAt: "2026-06-01T09:00:00Z",
          updatedAt: "2026-06-02T09:00:00Z",
        },
        {
          ownerUid: "new1",
          status: "complete",
          createdAt: "2026-11-20T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
        {
          ownerUid: "new2",
          status: "complete",
          createdAt: "2026-11-20T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
      ],
      now
    );
    expect(snap.allTimeRate).toBe(0.5);
    expect(snap.cohortRate).toBe(1);
    expect(snap.cohortRate!).toBeGreaterThan(snap.allTimeRate!);
  });

  it("returns null rates rather than dividing by zero", () => {
    const snap = computeRetentionSnapshot([], now);
    expect(snap.totalActivated).toBe(0);
    expect(snap.allTimeRate).toBeNull();
    expect(snap.cohortRate).toBeNull();
    expect(snap.cohortSize).toBe(0);
  });

  it("gateRetentionRate reads the COHORT rate, not the all-time one", () => {
    /*
     * A one-word mistake here flips the exit gate for every early product,
     * because all-time retention is lower by construction: it divides by every
     * user who ever activated, including the ones who churned months ago.
     *
     * The fixture is built so the two rates DIFFER — otherwise the assertion
     * would pass whichever field the function read.
     */
    const snap = computeRetentionSnapshot(
      [
        // Two long-churned users drag the all-time rate down.
        {
          ownerUid: "churn1",
          status: "complete",
          createdAt: "2026-06-01T09:00:00Z",
          updatedAt: "2026-06-02T09:00:00Z",
        },
        {
          ownerUid: "churn2",
          status: "complete",
          createdAt: "2026-06-01T09:00:00Z",
          updatedAt: "2026-06-02T09:00:00Z",
        },
        // One recent user, active.
        {
          ownerUid: "fresh",
          status: "complete",
          createdAt: "2026-11-20T09:00:00Z",
          updatedAt: "2026-11-26T09:00:00Z",
        },
      ],
      now
    );
    expect(snap.allTimeRate).toBeCloseTo(1 / 3);
    expect(snap.cohortRate).toBe(1);
    expect(gateRetentionRate(snap)).toBe(1);
    expect(gateRetentionRate(snap)).not.toBe(snap.allTimeRate);
  });

  it("uses a 28-day cohort window", () => {
    expect(COHORT_DAYS).toBe(28);
  });

  it("treats an unparseable timestamp as absence, not as now", () => {
    // A malformed date coerced to "now" would read as activity on every week.
    const snap = computeRetentionSnapshot(
      [{ ownerUid: "u1", status: "complete", createdAt: "garbage", updatedAt: "garbage" }],
      now
    );
    expect(snap.totalActivated).toBe(1);
    expect(snap.activeThisWeek).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Organic growth                                                      */
/* ------------------------------------------------------------------ */

describe("isWordOfMouth", () => {
  it("is ONLY the colleague answer", () => {
    /*
     * 4.6.4: "Organic = responses where source == colleague". Narrower than the
     * funnel definition in pmf-gate.ts, which also counts content and search as
     * organic. The distinction matters: a viral Hacker News post is 100%
     * organic acquisition and 0% word-of-mouth.
     */
    expect(isWordOfMouth("colleague")).toBe(true);
    for (const other of ["twitter", "reddit", "search", "blog", "other"] as const) {
      expect(isWordOfMouth(other), other).toBe(false);
    }
  });
});

describe("organicGrowthFromAttribution", () => {
  const r = (
    ownerUid: string,
    source: "colleague" | "twitter" | "reddit" | "search" | "blog" | "other",
    createdAt = "2026-11-10T00:00:00Z",
    otherText: string | null = null
  ) => ({ ownerUid, source, otherText, createdAt });

  it("computes colleague / all responses", () => {
    const res = organicGrowthFromAttribution([
      r("a", "colleague"),
      r("b", "colleague"),
      r("c", "twitter"),
      r("d", "search"),
    ]);
    expect(res.wordOfMouth).toBe(2);
    expect(res.total).toBe(4);
    expect(res.rate).toBe(0.5);
    expect(res.passed).toBe(true);
  });

  it("keeps `other` in the denominator", () => {
    /*
     * pmf-gate.ts removes unattributed signups from ITS denominator because its
     * channels come from a CRM. This is different: `other` is a real answer from
     * a real user. Removing it would let the rate rise by users picking the last
     * option — an incentive to make that option attractive.
     */
    const res = organicGrowthFromAttribution([
      r("a", "colleague"),
      r("b", "other", "2026-11-10T00:00:00Z", "podcast"),
      r("c", "other", "2026-11-10T00:00:00Z", "conference"),
    ]);
    expect(res.total).toBe(3);
    expect(res.rate).toBeCloseTo(1 / 3);
  });

  it("counts an empty-text `other` and says what the rate could be", () => {
    const res = organicGrowthFromAttribution([
      r("a", "colleague"),
      r("b", "other", "2026-11-10T00:00:00Z", ""),
      r("c", "twitter"),
      r("d", "twitter"),
    ]);
    expect(res.emptyOther).toBe(1);
    expect(res.caveat).toMatch(/true rate is 50%/);
  });

  it("fails below 20%, and exactly 20% does NOT pass", () => {
    // 4.6.4 says "> 20%". One in five is 20%, which is not greater than 20%.
    const at = organicGrowthFromAttribution([
      r("a", "colleague"),
      r("b", "twitter"),
      r("c", "twitter"),
      r("d", "twitter"),
      r("e", "twitter"),
    ]);
    expect(at.rate).toBeCloseTo(0.2);
    expect(at.passed).toBe(false);
  });

  it("filters to a calendar month when asked", () => {
    const res = organicGrowthFromAttribution(
      [
        r("a", "colleague", "2026-10-10T00:00:00Z"),
        r("b", "twitter", "2026-11-10T00:00:00Z"),
        r("c", "colleague", "2026-11-11T00:00:00Z"),
      ],
      "2026-11"
    );
    expect(res.total).toBe(2);
    expect(res.wordOfMouth).toBe(1);
    expect(res.rate).toBe(0.5);
  });

  it("reports null with no responses rather than 0%", () => {
    // 0% means "we asked and nobody said colleague". No responses is a
    // different fact and must not be reported as a failed metric.
    const res = organicGrowthFromAttribution([]);
    expect(res.rate).toBeNull();
    expect(res.passed).toBeNull();
  });

  it("calls out a zero word-of-mouth month, naming the confound", () => {
    const res = organicGrowthFromAttribution([
      r("a", "twitter"),
      r("b", "twitter"),
      r("c", "reddit"),
    ]);
    expect(res.caveat).toMatch(/launch spike/i);
  });

  it("warns on a thin sample", () => {
    const res = organicGrowthFromAttribution([r("a", "colleague"), r("b", "search")]);
    expect(res.caveat).toMatch(/too few/);
  });

  it("counts per source for the diagnosis table", () => {
    const res = organicGrowthFromAttribution([
      r("a", "colleague"),
      r("b", "reddit"),
      r("c", "reddit"),
    ]);
    expect(res.bySource.reddit).toBe(2);
    expect(res.bySource.colleague).toBe(1);
  });
});

describe("toAcquisitionChannel", () => {
  it("maps the user-facing answer onto the funnel vocabulary", () => {
    expect(toAcquisitionChannel("colleague")).toBe("word_of_mouth");
    expect(toAcquisitionChannel("twitter")).toBe("content");
    expect(toAcquisitionChannel("search")).toBe("organic_search");
    expect(toAcquisitionChannel("other")).toBe("direct_unknown");
  });

  it("does not map every organic-for-the-funnel answer to word of mouth", () => {
    // The lossy direction that must stay lossy: `content` is organic for
    // acquisition and NOT word-of-mouth for the PMF metric.
    expect(toAcquisitionChannel("blog")).not.toBe("word_of_mouth");
    expect(toAcquisitionChannel("search")).not.toBe("word_of_mouth");
  });
});
