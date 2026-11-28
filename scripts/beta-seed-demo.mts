#!/usr/bin/env node
/**
 * Generates a SYNTHETIC cohort so the reporting pipeline can be exercised before a
 * single real team exists.
 *
 *   pnpm beta:seed [--> beta/cohort.synthetic.json]
 *
 * THIS FILE PRODUCES FAKE DATA AND SAYS SO IN THE OUTPUT.
 *
 * The purpose is narrow and worth stating: to prove that `beta:report` runs end to
 * end and that the decision function responds correctly to inputs. It is NOT a
 * template for what real data will look like, and its numbers must never appear in
 * a decision record, a README, or a demo. The generated files are named
 * `.synthetic` and the report labels itself — a fake cohort that could be mistaken
 * for a real one is exactly the kind of thing that ends up quoted six months later.
 *
 * The scenario encoded is deliberately UNFLATTERING: retention clears, accuracy
 * does not. That is the case a team is most tempted to explain away ("the humans
 * were wrong about the verdicts"), so having the pipeline say ITERATE by default is
 * the more useful smoke test than one that says GO.
 */
import { writeFileSync } from "node:fs";
import type { JudgedClaim } from "../packages/beta-metrics/src/accuracy.js";
import type { BetaEvent, TeamStream } from "../packages/beta-metrics/src/events.js";

/**
 * Deterministic PRNG so repeated runs produce identical files (mulberry32).
 *
 * The state lives in a local, not in the parameter: mutating `seed` directly works
 * but reads as a bug, and `noParameterAssign` is right to say so.
 */
function rng(seed: number) {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = rng(20260101);
const BETA_START = Date.parse("2026-03-02T09:00:00Z");
const day = (n: number, jitterHours = 0) =>
  new Date(BETA_START + n * 86_400_000 + jitterHours * 3_600_000).toISOString();

/** Reference point for open bug reports, so the SLA can see an unanswered one. */
const AS_OF = day(56);

/*
 * Wave composition mirrors the spec: 10 warm, 20 mid, 20 cold. The cold wave is
 * given slightly worse activation on purpose, because that is what actually happens
 * and a smoke test whose cold wave looks identical to its warm wave is not testing
 * the thing the wave split exists to detect.
 */
const WAVES: { wave: 1 | 2 | 3; teams: number; activationRate: number; retentionRate: number }[] = [
  { wave: 1, teams: 10, activationRate: 0.9, retentionRate: 0.7 },
  { wave: 2, teams: 20, activationRate: 0.8, retentionRate: 0.5 },
  { wave: 3, teams: 20, activationRate: 0.65, retentionRate: 0.35 },
];

const teams: TeamStream[] = [];
let n = 0;

for (const spec of WAVES) {
  for (let i = 0; i < spec.teams; i++) {
    n += 1;
    const teamId = `synthetic-${String(n).padStart(2, "0")}`;
    const waveStart = (spec.wave - 1) * 14;
    const inviteDay = waveStart + Math.floor(rand() * 3);
    const events: BetaEvent[] = [{ teamId, kind: "invited", at: day(inviteDay), wave: spec.wave }];

    const opens = rand() < 0.95;
    if (opens) {
      events.push({ teamId, kind: "opened", at: day(inviteDay, 1 + rand() * 20) });
    }

    const activates = opens && rand() < spec.activationRate;
    if (!activates) {
      teams.push({ teamId, wave: spec.wave, events });
      continue;
    }

    const firstVerifyDay = inviteDay + rand() * 3;
    events.push({
      teamId,
      kind: "verified",
      at: day(firstVerifyDay, rand() * 8),
      firstVerification: true,
    });

    // 2-6 verifications in the first week, then the retention window.
    const early = 2 + Math.floor(rand() * 5);
    for (let k = 0; k < early; k++) {
      events.push({ teamId, kind: "verified", at: day(firstVerifyDay + rand() * 5, rand() * 10) });
    }

    const retained = rand() < spec.retentionRate;
    if (retained) {
      const returns = 1 + Math.floor(rand() * 4);
      for (let k = 0; k < returns; k++) {
        events.push({
          teamId,
          kind: "verified",
          at: day(firstVerifyDay + 7 + rand() * 6, rand() * 10),
        });
      }
    }

    /*
     * Feedback with CLAIM IDS so coverage can be measured.
     *
     * Coverage is distinct claims judged / claims shown, so the seed has to produce
     * both halves. Each team's runs expose 4-9 verdicts; whether they judge them is
     * drawn per claim, which is what makes coverage vary between teams instead of
     * every team landing on the same number.
     */
    const claimsPerRun = 4 + Math.floor(rand() * 6);
    const claimJudgementRate = spec.wave === 1 ? 0.72 : spec.wave === 2 ? 0.58 : 0.4;

    /*
     * CLAIM IDS ARE PER VERDICT INSTANCE, NOT PER CLAIM TEXT.
     *
     * The first version of this seed generated `${teamId}-c${c}` and judged each
     * id at most once, so a team with 8 runs showing 6 claims each appeared to have
     * been shown 48 verdicts while judging 4 — a 8% coverage that looked like a
     * product finding and was a generator bug. The same claim across two runs is
     * two verdicts, and the agreement's "half the verdicts you see" is per display.
     *
     * This is also a hard requirement on the real event schema, not just on the
     * seed — see beta/schema/events.md.
     */
    let runIndex = 0;
    const claimIds: string[] = [];
    for (const e of events) {
      if (e.kind !== "verified") continue;
      e.claimsShown = claimsPerRun;
      for (let c = 0; c < claimsPerRun; c++) claimIds.push(`${teamId}-r${runIndex}-c${c}`);
      runIndex += 1;
    }
    for (const claimId of claimIds) {
      if (rand() < claimJudgementRate) {
        events.push({
          teamId,
          kind: "feedback",
          at: day(firstVerifyDay + 1 + rand() * 6),
          claimId,
          sentiment: rand() < 0.68 ? "up" : "down",
        });
      }
    }

    // Interviews: roughly one per 30 days of participation (the agreement's rate).
    const monthsIn = spec.wave === 1 ? 1 : spec.wave === 2 ? 0.5 : 0.25;
    if (rand() < monthsIn) {
      events.push({ teamId, kind: "interview", at: day(firstVerifyDay + 14 + rand() * 10) });
    }

    // Bug reports, and our replies — including one team we drop the ball on.
    if (rand() < 0.45) {
      const caseId = `${teamId}-b1`;
      const reportedDay = firstVerifyDay + 3 + rand() * 8;
      events.push({ teamId, kind: "bug", at: day(reportedDay), caseId });
      /*
       * 90% get a reply inside the SLA; the rest either miss it or are never
       * answered. An empty `#triage` would make the pipeline look perfect and would
       * leave the failure path untested.
       */
      const draw = rand();
      if (draw < 0.75) {
        events.push({
          teamId,
          kind: "bugResponse",
          at: day(reportedDay + (1 + rand() * 1.5) / 24),
          caseId,
        });
      } else if (draw < 0.9) {
        events.push({
          teamId,
          kind: "bugResponse",
          at: day(reportedDay + (51 + rand() * 20) / 24),
          caseId,
        });
      }
    }

    if (rand() < 0.55) {
      const base = spec.wave === 1 ? 8 : spec.wave === 2 ? 7 : 6;
      const score = Math.max(0, Math.min(10, Math.round(base + (rand() - 0.5) * 6)));
      events.push({ teamId, kind: "nps", at: day(firstVerifyDay + 21, rand() * 12), score });
    }

    teams.push({ teamId, wave: spec.wave, events });
  }
}

/*
 * Judgements: SUPPORTED is mostly right, CONTRADICTED is noticeably over-called
 * (a realistic failure mode — the model is more willing to contradict than the
 * evidence supports), and a slice is undecidable.
 */
const VERDICTS = ["SUPPORTED", "UNSUPPORTED", "CONTRADICTED", "STALE", "UNKNOWN"] as const;
const CONFUSION: Record<
  (typeof VERDICTS)[number],
  Partial<Record<(typeof VERDICTS)[number], number>>
> = {
  SUPPORTED: { SUPPORTED: 0.88, UNSUPPORTED: 0.06, CONTRADICTED: 0.02, STALE: 0.01, UNKNOWN: 0.03 },
  UNSUPPORTED: {
    UNSUPPORTED: 0.74,
    SUPPORTED: 0.08,
    CONTRADICTED: 0.05,
    STALE: 0.02,
    UNKNOWN: 0.11,
  },
  CONTRADICTED: {
    CONTRADICTED: 0.66,
    UNSUPPORTED: 0.17,
    SUPPORTED: 0.06,
    STALE: 0.04,
    UNKNOWN: 0.07,
  },
  STALE: { STALE: 0.7, UNSUPPORTED: 0.12, UNKNOWN: 0.12, SUPPORTED: 0.03, CONTRADICTED: 0.03 },
  UNKNOWN: { UNKNOWN: 0.72, UNSUPPORTED: 0.18, SUPPORTED: 0.06, STALE: 0.03, CONTRADICTED: 0.01 },
};

const NOTES = [
  "Handoff said the module was complete; the diff only touched the test file.",
  "Human read the failing test names as decisive; model called it UNSUPPORTED.",
  "Model said CONTRADICTED on a claim that was merely vague, not false.",
  "Evidence was three weeks old — the reviewer knew, the model did not.",
  "Both agreed once the refresh handler was pointed out.",
];

/**
 * Deterministic pick from a non-empty array.
 *
 * `noUncheckedIndexedAccess` makes `arr[i]` `T | undefined`, and the honest fix is
 * to fail loudly on an empty array rather than sprinkle `!` everywhere. A generator
 * that silently produced `undefined` team ids would write a cohort file that looks
 * fine and is unusable.
 */
function pick<T>(arr: readonly T[], what: string): T {
  const item = arr[Math.floor(rand() * arr.length)];
  if (item === undefined) throw new Error(`beta-seed: no ${what} available to pick from`);
  return item;
}

const judgements: JudgedClaim[] = [];
const activatedTeams = teams.filter((t) => t.events.some((e) => e.kind === "verified"));
if (activatedTeams.length === 0)
  throw new Error("beta-seed: synthetic cohort produced no activated teams");

for (let i = 0; i < 240; i++) {
  const team = pick(activatedTeams, "activated team");
  const human = pick(VERDICTS, "verdict");
  const row = CONFUSION[human];
  let r = rand();
  let model: (typeof VERDICTS)[number] = "UNKNOWN";
  for (const v of VERDICTS) {
    r -= row[v] ?? 0;
    if (r <= 0) {
      model = v;
      break;
    }
  }

  const undecidable = rand() < 0.09;
  const note = model === human ? undefined : pick(NOTES, "note");
  judgements.push({
    claimId: `syn-${String(i).padStart(3, "0")}`,
    teamId: team.teamId,
    modelVerdict: model,
    humanVerdict: undecidable ? null : human,
    ...(note === undefined ? {} : { note }),
  });
}

writeFileSync("beta/cohort.synthetic.json", JSON.stringify(teams, null, 2));
writeFileSync("beta/judgements.synthetic.json", JSON.stringify(judgements, null, 2));

console.log(`SYNTHETIC cohort written: ${teams.length} teams`);
console.log(`  activated:   ${activatedTeams.length}`);
console.log(`SYNTHETIC judgements written: ${judgements.length} claims`);
console.log("");
console.log(`AS OF: ${AS_OF} (open bug reports are judged against this)`);
console.log("");
console.log("*** THIS IS NOT BETA DATA. ***");
console.log("Generated by scripts/beta-seed-demo.mts for pipeline testing only.");
console.log("Do not quote these numbers anywhere. Run beta:report against a real cohort file.");
