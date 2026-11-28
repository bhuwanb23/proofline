#!/usr/bin/env node
/**
 * Phase 3 weekly / final report.
 *
 *   pnpm beta:report --cohort beta/cohort.json --judgements beta/judgements.json
 *
 * Reads the event log and the human judgements, computes the four metrics, prints
 * a table, and writes a decision record with the exact numbers that produced it.
 *
 * WHY A SCRIPT AND NOT A DASHBOARD
 *
 * A dashboard shows the current state of a mutable database. A decision record
 * shows the exact state the decision was made from, and can be attached to the
 * commit that shipped Phase 4. When someone asks in six months why Phase 4 happened,
 * the answer is a file in the repo rather than "check the analytics dashboard, if
 * the property still exists".
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  type JudgedClaim,
  computeAccuracy,
  disagreementsByVerdict,
} from "../packages/beta-metrics/src/accuracy.js";
import { RESPONSE_SLA_HOURS, betaHealth } from "../packages/beta-metrics/src/agreement.js";
import { decide } from "../packages/beta-metrics/src/decision.js";
import type { TeamStream } from "../packages/beta-metrics/src/events.js";
import {
  computeActivation,
  computeFeedback,
  computeNps,
  computeRetention,
  retentionByWave,
} from "../packages/beta-metrics/src/metrics.js";

const { values } = parseArgs({
  options: {
    cohort: { type: "string" },
    judgements: { type: "string" },
    out: { type: "string", default: "beta/decision-record.md" },
    label: { type: "string", default: "Final" },
    /*
     * A reference point for OPEN bug reports. Without it an unanswered report has no
     * duration and the SLA looks perfect while a report sits for a week. Defaults to
     * nothing — omission means "don't judge open reports", which is right for a
     * historical decision record and wrong for a Friday check.
     */
    now: { type: "string" },
  },
});

if (!values.cohort) {
  console.error(
    "usage: beta-report --cohort <file> [--judgements <file>] [--out <file>] [--label Final]"
  );
  process.exit(2);
}

const teams = JSON.parse(readFileSync(values.cohort, "utf8")) as TeamStream[];
const judgements = values.judgements
  ? (JSON.parse(readFileSync(values.judgements, "utf8")) as JudgedClaim[])
  : [];

const activation = computeActivation(teams);
const retention = computeRetention(teams);
const accuracy = computeAccuracy(judgements);
const nps = computeNps(teams);
const feedback = computeFeedback(teams);
const byWave = retentionByWave(teams);

const result = decide({ activation, retention, accuracy, nps });
const health = betaHealth(teams, values.now);

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null, digits = 1) => (v === null ? "n/a" : v.toFixed(digits));

const lines: string[] = [];
const p = (s = "") => lines.push(s);

p(`# Phase 3 ${values.label.toLowerCase()} review — decision record`);
p();
p(`Generated: ${new Date().toISOString()}`);
p(`Cohort file: \`${values.cohort}\` (${teams.length} team(s))`);
p(`Judgements: \`${values.judgements ?? "—"}\` (${judgements.length} claim(s))`);
p();
p(`## Decision: **${result.decision}**`);
p();
p(result.summary);
p();
p("## Criteria");
p();
p("| criterion | value | bar | blocking | passed |");
p("|---|---|---|---|---|");
/*
 * Three different units appear in this table and they must not share a formatter:
 *   - rates are fractions of one  ("48.6%")
 *   - cohort_size is a count      ("35")
 *   - NPS is points, −100..100    ("0", never "0.0%")
 *
 * The first version of this script used `pct` for everything and printed
 * "nps | 0.0% | 3000.0%", which is a category error that reads as a data problem.
 */
const fmtCriterion = (name: string, v: number | null): string => {
  if (v === null) return "n/a";
  if (name === "cohort_size") return String(v);
  if (name === "nps") return v.toFixed(0);
  return pct(v);
};

for (const c of result.criteria) {
  p(
    `| ${c.name} | ${fmtCriterion(c.name, c.value)} | ${fmtCriterion(c.name, c.threshold)} | ${c.blocking ? "yes" : "no"} | ${c.passed ? "yes" : "**no**"} |`
  );
}
p();
p("## The four metrics");
p();
p("| metric | value | detail |");
p("|---|---|---|");
p(
  `| Activation | ${pct(activation.rate)} | ${activation.activated}/${activation.invited} teams verified; ${activation.openedOnly.length} opened but never verified |`
);
p(
  `| Time to first value | ${num(activation.medianHoursToFirstValue)} h | median over activated teams |`
);
p(
  `| Week-2 retention | ${pct(retention.rate)} | ${retention.retained}/${retention.cohort} activated teams active in days 7–14 |`
);
p(
  `| Accuracy (overall) | ${pct(accuracy.overall)} | ${accuracy.judged} judged, ${accuracy.undecidable} undecidable |`
);
p(
  `| SUPPORTED precision | ${pct(accuracy.supportedPrecision)} | a wrong SUPPORTED blesses a false claim |`
);
p(`| CONTRADICTED precision | ${pct(accuracy.contradictedPrecision)} | |`);
p(
  `| NPS | ${nps.score === null ? "n/a" : nps.score.toFixed(0)} points | ${nps.responses} response(s), ${pct(nps.responseRate)} of teams |`
);
p();
p("### Retention by wave");
p();
p("| wave | retention | cohort |");
p("|---|---|---|");
for (const w of byWave) p(`| ${w.wave} | ${pct(w.rate)} | ${w.cohort} |`);
p();
p("> Wave 1 is warm contacts; Wave 3 is cold and self-serve. Divergence between");
p("> them is a distribution finding, not a retention one.");
p();
p("### Feedback (Principle 5)");
p();
p(`${feedback.total} piece(s): ${feedback.up} 👍 / ${feedback.down} 👎.`);
if (feedback.silentTeams.length > 0) {
  p(`Silent teams (interview list): ${feedback.silentTeams.join(", ")}`);
}
p();
p("> This counts feedback RECEIVED. Principle 5 is about feedback ACTED ON within");
p("> 48 h / 2 weeks; that half lives in the issue tracker and is not in this file.");
p();

if (judgements.length > 0) {
  const disagreements = disagreementsByVerdict(judgements);
  p("## Top disagreements — the interview agenda");
  p();
  if (disagreements.length === 0) {
    p("None.");
  } else {
    p("| model said | times | note |");
    p("|---|---|---|");
    for (const d of disagreements.slice(0, 8)) {
      p(
        `| ${d.modelVerdict} | ${d.count} | ${(d.examples[0]?.note ?? "").replace(/\|/g, "\\|").slice(0, 90)} |`
      );
    }
  }
  p();
}

p("## The Beta Agreement (3.1.4) — both columns");
p();
p(health.summary);
p();
p("### Their side");
p();
p("| team | weeks ≥3 handoffs | feedback coverage | interviews |");
p("|---|---|---|---|");
for (const [i, h] of health.user.handoffCompliance.entries()) {
  const fb = health.user.feedbackCoverage[i];
  const iv = health.user.interviews[i];
  const cov = fb?.rate === null || fb?.rate === undefined ? "n/a" : pct(fb.rate);
  /*
   * "1/0" is not a score, it is a bug in the display.
   *
   * A team three weeks into the beta has no interview obligation yet, so rendering
   * "1/0" reads as beating a bar that does not exist. When nothing is due the row
   * says so in words. (Seen in the first generated report and fixed here.)
   */
  const ivCell =
    iv === undefined
      ? "n/a"
      : iv.expected === 0
        ? `${iv.completed} done (none due yet)`
        : `${iv.completed}/${iv.expected}${iv.met ? "" : " **behind**"}`;
  p(
    `| ${h.teamId} | ${h.weeksMet}/${h.weeksObserved} | ${cov} (${fb?.claimsJudged ?? 0}/${fb?.claimsShown ?? 0}) | ${ivCell} |`
  );
}
p();
p("### Our side");
p();
p(
  `Bug reports: ${health.ours.reports.length}. Answered: ${health.ours.responded}. **Unanswered: ${health.ours.unanswered}**.`
);
p(`Median time to first reply: ${num(health.ours.medianHours)} h (SLA ${RESPONSE_SLA_HOURS} h).`);
p(`Replies past the SLA: ${health.ours.breaches}.`);
p();
if (!health.ours.slaMet) {
  p("> **We are the ones who missed.** Every report in the table below that took over");
  p(`> ${RESPONSE_SLA_HOURS} hours, or has no reply at all, is a commitment to a team that we did`);
  p("> not keep. Fix these before the next recruitment wave.");
  p();
  for (const r of health.ours.reports.filter(
    (x) => x.respondedAt === null || (x.hours ?? 0) > RESPONSE_SLA_HOURS
  )) {
    p(
      `- \`${r.caseId}\` (${r.teamId}) — ${r.hours === null ? "**no reply**" : `${r.hours.toFixed(1)} h`}`
    );
  }
  p();
}
p("---");
p();
p("Generated by `scripts/beta-report.mts` from the beta event log. Every number");
p("above is re-derivable: re-run the same command against the same cohort file and");
p("the output is identical.");
p();

const md = `${lines.join("\n")}\n`;
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, md, "utf8");

console.log(md);
console.error(`\nwrote ${values.out}`);
