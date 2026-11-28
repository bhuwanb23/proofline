import { describe, expect, it } from "vitest";
import type { BetaEvent, TeamStream } from "../src/events.js";
import {
  computeActivation,
  computeFeedback,
  computeNps,
  computeRetention,
  retentionByWave,
} from "../src/metrics.js";

/**
 * These tests are written against the INFLATION NOTES in `metrics.ts`.
 *
 * Every metric here has an obvious version that reports a bigger number and means
 * less. The tests below construct the exact input that the naive version would get
 * wrong, and assert the honest answer. A test that only checks the happy path would
 * pass against a dashboard that flatters the product.
 */

const T0 = Date.parse("2026-01-01T00:00:00Z");
const day = (n: number) => new Date(T0 + n * 86_400_000).toISOString();
const hour = (n: number) => new Date(T0 + n * 3_600_000).toISOString();

function team(teamId: string, wave: 1 | 2 | 3, events: BetaEvent[]): TeamStream {
  return { teamId, wave, events };
}

/* ------------------------------------------------------------------ */

describe("activation", () => {
  it("counts a team that verified, not one that merely opened the app", () => {
    /*
     * The demo mode is one click. "Opened the app" would put this team in the
     * activated column and inflate activation by however many people were merely
     * curious.
     */
    const teams = [
      team("a", 1, [
        { teamId: "a", kind: "invited", at: day(0) },
        { teamId: "a", kind: "opened", at: day(1) },
      ]),
      team("b", 1, [
        { teamId: "b", kind: "invited", at: day(0) },
        { teamId: "b", kind: "opened", at: day(1) },
        { teamId: "b", kind: "verified", at: day(1), firstVerification: true },
      ]),
    ];

    const r = computeActivation(teams);
    expect(r.activated).toBe(1);
    expect(r.invited).toBe(2);
    expect(r.rate).toBe(0.5);
    expect(r.openedOnly).toEqual(["a"]);
  });

  it("returns null rate when nobody was invited, not 0", () => {
    // "Nobody invited yet" and "everybody bounced" are different facts. A 0 here
    // reads as total failure and would be reported as one.
    const r = computeActivation([]);
    expect(r.rate).toBeNull();
    expect(r.invited).toBe(0);
  });

  it("excludes teams that were never invited from the denominator", () => {
    const teams = [
      team("ghost", 1, [{ teamId: "ghost", kind: "opened", at: day(0) }]),
      team("real", 1, [
        { teamId: "real", kind: "invited", at: day(0) },
        { teamId: "real", kind: "verified", at: day(0) },
      ]),
    ];
    const r = computeActivation(teams);
    expect(r.invited).toBe(1);
    expect(r.rate).toBe(1);
  });

  it("reports median hours to first value, not the mean", () => {
    /*
     * Constructed so the mean and the median disagree sharply. Two teams in the
     * first hour, one team three weeks later: the mean is ~169 h, the median is
     * 0.5 h. The median describes what a typical team experiences; the mean
     * describes one outlier's experience averaged against everyone else's.
     */
    const teams = [
      team("fast1", 1, [
        { teamId: "fast1", kind: "invited", at: hour(0) },
        { teamId: "fast1", kind: "verified", at: hour(0.5) },
      ]),
      team("fast2", 1, [
        { teamId: "fast2", kind: "invited", at: hour(0) },
        { teamId: "fast2", kind: "verified", at: hour(0.5) },
      ]),
      team("slow", 1, [
        { teamId: "slow", kind: "invited", at: hour(0) },
        { teamId: "slow", kind: "verified", at: hour(506) },
      ]),
    ];
    const r = computeActivation(teams);
    expect(r.medianHoursToFirstValue).toBe(0.5);
    const mean = (0.5 + 0.5 + 506) / 3;
    expect(mean).toBeGreaterThan(160);
  });

  it("ignores stream order and finds the FIRST verification", () => {
    // Events can arrive out of order from a retrying client. "First" must be
    // chronological, not positional.
    const teams = [
      team("x", 1, [
        { teamId: "x", kind: "verified", at: day(10) },
        { teamId: "x", kind: "invited", at: day(0) },
        { teamId: "x", kind: "verified", at: day(1) },
      ]),
    ];
    const r = computeActivation(teams);
    expect(r.medianHoursToFirstValue).toBe(24);
  });
});

/* ------------------------------------------------------------------ */

describe("retention", () => {
  function activated(teamId: string, wave: 1 | 2 | 3, then: BetaEvent[] = []): TeamStream {
    return team(teamId, wave, [
      { teamId, kind: "invited", at: day(0) },
      { teamId, kind: "verified", at: day(0), firstVerification: true },
      ...then,
    ]);
  }

  it("counts a return a week later as retained", () => {
    const r = computeRetention([
      activated("a", 1, [{ teamId: "a", kind: "verified", at: day(7) }]),
    ]);
    expect(r.retained).toBe(1);
    expect(r.rate).toBe(1);
  });

  it("does NOT count a second verification in the same sitting", () => {
    /*
     * The headline inflation. "Verified twice ever" is satisfied by someone who
     * liked the demo enough to click twice in one afternoon, and that is not a
     * habit. The window forces a return after a gap.
     */
    const r = computeRetention([
      activated("a", 1, [
        { teamId: "a", kind: "verified", at: hour(2) },
        { teamId: "a", kind: "verified", at: hour(4) },
      ]),
    ]);
    expect(r.retained).toBe(0);
  });

  it("does not count a return before the window opens", () => {
    // Day 2 is still the initial flurry, not a habit.
    const r = computeRetention([
      activated("a", 1, [{ teamId: "a", kind: "verified", at: day(2) }]),
    ]);
    expect(r.retained).toBe(0);
  });

  it("anchors the window to activation, not to invite", () => {
    /*
     * A team invited on day 0 that did nothing until day 10, then verified twice,
     * is a SLOW ACTIVATION, not a retained team. Anchoring to invite would count
     * them as retained (activity on day 10 falls in invite+7..invite+14) while
     * their activation was already a bad signal.
     */
    const t = team("slow", 1, [
      { teamId: "slow", kind: "invited", at: day(0) },
      { teamId: "slow", kind: "verified", at: day(10) },
      { teamId: "slow", kind: "verified", at: day(11) },
    ]);
    const r = computeRetention([t]);
    expect(r.cohort).toBe(1);
    expect(r.retained).toBe(0);
  });

  it("excludes never-activated teams from the cohort", () => {
    /*
     * Including them would mean retention falls when ACTIVATION fails — two
     * distinct problems averaged into one number that then explains neither.
     */
    const r = computeRetention([
      activated("good", 1, [{ teamId: "good", kind: "verified", at: day(7) }]),
      team("never", 1, [
        { teamId: "never", kind: "invited", at: day(0) },
        { teamId: "never", kind: "opened", at: day(1) },
      ]),
    ]);
    expect(r.cohort).toBe(1);
    expect(r.retained).toBe(1);
    expect(r.rate).toBe(1);
  });

  it("counts distinct active days so a single binge is visible as one", () => {
    const r = computeRetention([
      activated("a", 1, [
        { teamId: "a", kind: "verified", at: day(7) },
        { teamId: "a", kind: "verified", at: day(7.2) },
        { teamId: "a", kind: "verified", at: day(7.4) },
        { teamId: "a", kind: "verified", at: day(9) },
      ]),
    ]);
    expect(r.retained).toBe(1);
    expect(r.detail[0]?.activeDays).toBe(2);
  });

  it("splits by wave, and does not report a wave with an empty cohort", () => {
    /*
     * The most useful cut in the beta: warm Wave 1 versus cold Wave 3. An empty
     * Wave 3 must not appear as "0% retained" — it is not a measurement.
     */
    const teams = [
      activated("w1", 1, [{ teamId: "w1", kind: "verified", at: day(7) }]),
      activated("w3", 3, []),
    ];
    const byWave = retentionByWave(teams);
    expect(byWave.map((w) => w.wave)).toEqual([1, 3]);
    expect(byWave[0]?.rate).toBe(1);
    expect(byWave[1]?.rate).toBe(0);

    const onlyW1 = retentionByWave([activated("w1", 1, [])]);
    expect(onlyW1).toHaveLength(1);
  });

  it("returns null rather than NaN for an empty cohort", () => {
    const r = computeRetention([]);
    expect(r.rate).toBeNull();
    expect(r.cohort).toBe(0);
  });

  it("throws on an unparseable timestamp instead of producing NaN", () => {
    // NaN% is the failure this package must never produce: a number-shaped thing
    // that looks like a result.
    const bad = team("a", 1, [
      { teamId: "a", kind: "invited", at: "not a date" },
      { teamId: "a", kind: "verified", at: day(1) },
    ]);
    expect(() => computeRetention([bad])).toThrow(/unparseable timestamp/);
  });
});

/* ------------------------------------------------------------------ */

describe("NPS", () => {
  it("uses the standard 9-10 / 7-8 / 0-6 split", () => {
    const teams = [
      team("a", 1, [{ teamId: "a", kind: "nps", at: day(1), score: 10 }]),
      team("b", 1, [{ teamId: "b", kind: "nps", at: day(1), score: 9 }]),
      team("c", 1, [{ teamId: "c", kind: "nps", at: day(1), score: 8 }]),
      team("d", 1, [{ teamId: "d", kind: "nps", at: day(1), score: 6 }]),
    ];
    const r = computeNps(teams);
    expect(r.promoters).toBe(2);
    expect(r.passives).toBe(1);
    expect(r.detractors).toBe(1);
    expect(r.score).toBe(25); // (2-1)/4 * 100
  });

  it("reports the response rate alongside the score", () => {
    /*
     * The dishonesty this guards against is quoting "NPS 100" from two answers
     * out of fifty teams. Both numbers must travel together.
     */
    const teams = [0, 1, 2, 3, 4].map((i) =>
      team(
        `t${i}`,
        1,
        i < 2 ? [{ teamId: `t${i}`, kind: "nps" as const, at: day(1), score: 10 }] : []
      )
    );
    const r = computeNps(teams);
    expect(r.score).toBe(100);
    expect(r.responseRate).toBe(0.4);
    expect(r.responses).toBe(2);
  });

  it("returns null when nobody answered, not zero and not -100", () => {
    const r = computeNps([team("a", 1, [])]);
    expect(r.score).toBeNull();
    expect(r.responses).toBe(0);
    expect(r.responseRate).toBe(0);
  });

  it("is exactly 62.5 for the input that floating point gets wrong", () => {
    // (5/8)*100 - (0/8)*100 == 62.50000000000001 in naive float arithmetic.
    const scores = [10, 10, 10, 10, 10, 8, 8, 8];
    const teams = scores.map((s, i) =>
      team(`t${i}`, 1, [{ teamId: `t${i}`, kind: "nps" as const, at: day(1), score: s }])
    );
    expect(computeNps(teams).score).toBe(62.5);
  });

  it("rejects an out-of-range score rather than clamping it", () => {
    // A silent clamp turns a data-entry bug into a metric that is quietly wrong.
    const teams = [team("a", 1, [{ teamId: "a", kind: "nps", at: day(1), score: 11 }])];
    expect(() => computeNps(teams)).toThrow(/out of range/);
  });
});

/* ------------------------------------------------------------------ */

describe("feedback", () => {
  it("names the silent teams instead of counting them", () => {
    /*
     * Teams that never gave feedback are the interview list. A count says "we
     * heard from 40 of 50"; the names say who to call, which is what Principle 5
     * actually requires.
     */
    const teams = [
      team("talker", 1, [{ teamId: "talker", kind: "feedback", at: day(1), sentiment: "up" }]),
      team("quiet", 1, [{ teamId: "quiet", kind: "opened", at: day(1) }]),
    ];
    const r = computeFeedback(teams);
    expect(r.total).toBe(1);
    expect(r.up).toBe(1);
    expect(r.silentTeams).toEqual(["quiet"]);
  });
});
