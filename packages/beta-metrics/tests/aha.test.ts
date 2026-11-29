import { describe, expect, it } from "vitest";
import {
  AHA_CANDIDATES,
  AHA_WINDOW_DAYS,
  type AhaObservation,
  MIN_COHORT_PER_SIDE,
  type TeamFirstUse,
  analyseAhaMoment,
} from "../src/aha.js";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-05T00:00:00Z");
const iso = (d: number) => new Date(T0 + d * DAY).toISOString();

/** Builds a cohort where `exposedIds` did `candidate` on day 1 and retained iff listed. */
function build(opts: {
  n: number;
  exposedIds: number[];
  retainedExposedIds: number[];
  retainedUnexposedIds: number[];
  candidate?: string;
  atDay?: number;
}): { cohort: TeamFirstUse[]; obs: AhaObservation[] } {
  const cohort: TeamFirstUse[] = [];
  const obs: AhaObservation[] = [];
  for (let i = 1; i <= opts.n; i++) {
    const exposed = opts.exposedIds.includes(i);
    const retained = exposed
      ? opts.retainedExposedIds.includes(i)
      : opts.retainedUnexposedIds.includes(i);
    cohort.push({ teamId: `t${i}`, firstUsedAt: iso(0), retained });
    if (exposed) {
      obs.push({
        teamId: `t${i}`,
        candidate: (opts.candidate ?? "first_evidence_drawer_opened") as never,
        at: iso(opts.atDay ?? 1),
      });
    }
  }
  return { cohort, obs };
}

describe("analyseAhaMoment", () => {
  it("reports the gap as exposed rate minus unexposed rate", () => {
    // 20 teams: t1..t10 exposed (8 retained = 80%), t11..t20 not (2 = 20%).
    const { cohort, obs } = build({
      n: 20,
      exposedIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      retainedExposedIds: [1, 2, 3, 4, 5, 6, 7, 8],
      retainedUnexposedIds: [11, 12],
    });
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_evidence_drawer_opened"
    )!;
    expect(r.exposed).toBe(10);
    expect(r.exposedRate).toBeCloseTo(0.8);
    expect(r.unexposed).toBe(10);
    expect(r.unexposedRate).toBeCloseTo(0.2);
    expect(r.gap).toBeCloseTo(0.6);
    expect(r.actionable).toBe(true);
  });

  it("refuses to call an undersized comparison actionable", () => {
    // The widest gap in the world, from 2 teams.
    const { cohort, obs } = build({
      n: 10,
      exposedIds: [1, 2],
      retainedExposedIds: [1, 2],
      retainedUnexposedIds: [],
    });
    const r = analyseAhaMoment(cohort, obs);
    expect(r.results.find((x) => x.candidate === "first_evidence_drawer_opened")!.gap).toBeCloseTo(
      1
    );
    expect(r.top).toBeNull();
    expect(r.summary).toMatch(/not actionable/);
  });

  it("needs BOTH sides at the minimum, not the exposed side alone", () => {
    const { cohort, obs } = build({
      n: 12,
      exposedIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      retainedExposedIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      retainedUnexposedIds: [12],
    });
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_evidence_drawer_opened"
    )!;
    expect(r.exposed).toBe(11);
    expect(r.unexposed).toBe(1);
    expect(r.actionable).toBe(false);
    expect(r.caveat).toMatch(/1 unexposed/);
  });

  it("counts an event BEFORE first use as exposed, not as never", () => {
    const { cohort } = build({
      n: 6,
      exposedIds: [],
      retainedExposedIds: [],
      retainedUnexposedIds: [],
    });
    const obs: AhaObservation[] = [
      { teamId: "t1", candidate: "first_evidence_drawer_opened", at: iso(-3) },
    ];
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_evidence_drawer_opened"
    )!;
    expect(r.exposed).toBe(1);
  });

  it("counts day 7 as inside and day 8 as outside", () => {
    const { cohort } = build({
      n: 4,
      exposedIds: [],
      retainedExposedIds: [],
      retainedUnexposedIds: [],
    });
    const obs: AhaObservation[] = [
      { teamId: "t1", candidate: "first_evidence_drawer_opened", at: iso(AHA_WINDOW_DAYS) },
      { teamId: "t2", candidate: "first_evidence_drawer_opened", at: iso(AHA_WINDOW_DAYS + 1) },
    ];
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_evidence_drawer_opened"
    )!;
    expect(r.exposed).toBe(1);
    expect(r.unexposed).toBe(3);
  });

  it("uses the FIRST occurrence of a repeated event", () => {
    const { cohort } = build({
      n: 3,
      exposedIds: [],
      retainedExposedIds: [],
      retainedUnexposedIds: [],
    });
    const obs: AhaObservation[] = [
      { teamId: "t1", candidate: "first_evidence_drawer_opened", at: iso(30) },
      { teamId: "t1", candidate: "first_evidence_drawer_opened", at: iso(2) },
    ];
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_evidence_drawer_opened"
    )!;
    expect(r.exposed).toBe(2 - 1); // t1 only
  });

  it("names a candidate that produced no observations at all", () => {
    const { cohort, obs } = build({
      n: 12,
      exposedIds: [1, 2, 3, 4, 5, 6],
      retainedExposedIds: [1, 2, 3],
      retainedUnexposedIds: [7],
    });
    const r = analyseAhaMoment(cohort, obs);
    expect(r.unobserved).toContain("first_contradicted_verdict");
    expect(r.unobserved).toContain("first_handoff_exported");
    expect(r.summary).toMatch(/missing instrumentation/);
    expect(r.results.map((x) => x.candidate)).not.toContain("first_contradicted_verdict");
  });

  it("sorts widest gap first and picks the largest actionable one", () => {
    const cohort: TeamFirstUse[] = [];
    const obs: AhaObservation[] = [];
    // 20 teams, all retained except t11..t20.
    for (let i = 1; i <= 20; i++) {
      cohort.push({ teamId: `t${i}`, firstUsedAt: iso(0), retained: i <= 10 });
    }
    // t1..t10 do both; drawer is perfectly predictive, override is anti-predictive.
    for (let i = 1; i <= 10; i++) {
      obs.push({ teamId: `t${i}`, candidate: "first_evidence_drawer_opened", at: iso(1) });
    }
    for (let i = 11; i <= 20; i++) {
      obs.push({ teamId: `t${i}`, candidate: "first_verdict_overridden", at: iso(1) });
    }
    const r = analyseAhaMoment(cohort, obs);
    expect(r.results[0]!.candidate).toBe("first_evidence_drawer_opened");
    expect(r.results[0]!.gap).toBeCloseTo(1);
    expect(r.top?.candidate).toBe("first_evidence_drawer_opened");
  });

  it("reports a strongly NEGATIVE gap rather than hiding it", () => {
    // Teams who overrode were LESS likely to retain.
    const { cohort, obs } = build({
      n: 20,
      exposedIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      retainedExposedIds: [],
      retainedUnexposedIds: [11, 12, 13, 14, 15, 16, 17, 18],
      candidate: "first_verdict_overridden",
    });
    const r = analyseAhaMoment(cohort, obs).results.find(
      (x) => x.candidate === "first_verdict_overridden"
    )!;
    expect(r.gap).toBeCloseTo(-0.8);
    expect(r.caveat).toMatch(/NEGATIVE gap is as informative/);
  });

  it("keeps a team out of the unexposed bucket when it is absent from the cohort", () => {
    const cohort: TeamFirstUse[] = [{ teamId: "t1", firstUsedAt: iso(0), retained: true }];
    const obs: AhaObservation[] = [
      { teamId: "ghost", candidate: "first_evidence_drawer_opened", at: iso(1) },
    ];
    const r = analyseAhaMoment(cohort, obs);
    expect(r.cohort).toBe(1);
    // No team in the cohort has the event, so the candidate has no result at
    // all — and the ghost must not have counted as an exposure either.
    expect(r.results.find((x) => x.candidate === "first_evidence_drawer_opened")).toBeUndefined();
    expect(r.unobserved).toContain("first_evidence_drawer_opened");
  });

  it("covers all five candidates with distinct caveats", () => {
    const caveats = new Set<string>();
    for (const c of AHA_CANDIDATES) {
      const { cohort, obs } = build({
        n: 20,
        exposedIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        retainedExposedIds: [1, 2],
        retainedUnexposedIds: [11],
        candidate: c,
      });
      const r = analyseAhaMoment(cohort, obs).results.find((x) => x.candidate === c)!;
      expect(r.caveat).toBeTruthy();
      caveats.add(r.caveat!);
    }
    expect(caveats.size).toBe(AHA_CANDIDATES.length);
  });

  it("handles an empty cohort without dividing by zero", () => {
    const r = analyseAhaMoment([], []);
    expect(r.cohort).toBe(0);
    expect(r.top).toBeNull();
    expect(r.results).toHaveLength(0);
    expect(r.summary).toMatch(/nothing to analyse/);
  });

  it("pins the minimum cohort at the documented value", () => {
    expect(MIN_COHORT_PER_SIDE).toBe(10);
  });
});
