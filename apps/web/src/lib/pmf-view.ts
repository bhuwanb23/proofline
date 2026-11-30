import type { Phase4GateResult, PmfDashboardData } from "@proofline/beta-metrics";

/**
 * The presentation decisions behind `/admin/pmf`, as pure functions.
 *
 * ── WHY THESE ARE NOT INSIDE THE COMPONENT ────────────────────────────────
 *
 * The dashboard's job is not to compute — `pmf-gate.ts` and `pmf-measurement.ts`
 * do that and are tested there. Its job is to not MISREPRESENT what was
 * computed, and every way it could misrepresent is a formatting decision:
 * a null rendered as 0%, "unmeasured" rendered as "short", a bare percentage
 * with no denominator. Those are exactly the decisions worth asserting, and
 * asserting them does not need a DOM — this app has no DOM test infrastructure,
 * and adding one to check three string functions would be a poor trade.
 *
 * The component calls these; the tests call these.
 */

/** How a metric's value is displayed. `null` is never a percentage. */
export function formatRate(value: number | null): string {
  /*
   * "Nobody answered" and "everybody answered not disappointed" are opposite
   * facts, and both render as 0.0% if a null is coerced. The gate treats a null
   * as unmeasured (`passed: null`); the display must agree with the gate, or the
   * page contradicts itself in a way nobody notices.
   */
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

export type MetricStatus = "met" | "short" | "unmeasured";

/**
 * The three-state badge.
 *
 * Three states, not two. A two-state `passed ? green : red` treats "we have no
 * data" as a failure, which is a different claim and one the numbers do not
 * support — and it pushes an operator toward acting on a verdict that has not
 * been reached.
 */
export function metricStatus(passed: boolean | null): MetricStatus {
  if (passed === null) return "unmeasured";
  return passed ? "met" : "short";
}

/** The gate's headline. INSUFFICIENT_DATA is a distinct state from CONTINUE. */
export function gateHeadline(gate: Phase4GateResult): string {
  switch (gate.decision) {
    case "EXIT":
      return "All three met";
    case "INSUFFICIENT_DATA":
      return "Not enough data";
    case "CONTINUE":
      return `${gate.met} of 3 met`;
  }
}

/** The label 4.6.5 gives each metric. */
export function metricLabel(id: Phase4GateResult["metrics"][number]["id"]): string {
  switch (id) {
    case "sean_ellis":
      return "Sean Ellis";
    case "retention":
      return "28-day cohort retention";
    case "organic_growth":
      return "Organic (word-of-mouth)";
  }
}

/**
 * Bar heights for a trend chart, as percentages.
 *
 * ── SHARED Y-AXIS, NOT PER-CHART AUTOSCALE ────────────────────────────────
 *
 * Each chart scales against `max(largest value, threshold * 2)` so the target
 * line sits at the same height on every chart. A chart that rescales to its own
 * data makes a 10% month look as tall as a 60% one, and three charts side by
 * side on one page are read comparatively whether or not that was intended.
 *
 * `null` is 0 here and NOT because it means zero: it renders as an empty,
 * differently-coloured track. The chart says "no data" through colour, and the
 * height is only there so the column does not collapse the axis.
 */
export function barHeights(
  values: (number | null)[],
  threshold: number | null
): { heightPct: number; hasData: boolean }[] {
  const present = values.filter((v): v is number => v !== null);
  const peak = Math.max(...present, threshold === null ? 0 : threshold * 2, 0.01);
  return values.map((v) => ({
    heightPct: v === null ? 0 : Math.max(2, (v / peak) * 100),
    hasData: v !== null,
  }));
}

/** Where the dashed target line sits, as a percentage from the bottom. */
export function thresholdPct(values: (number | null)[], threshold: number | null): number | null {
  if (threshold === null) return null;
  const present = values.filter((v): v is number => v !== null);
  const peak = Math.max(...present, threshold * 2, 0.01);
  return (threshold / peak) * 100;
}

/**
 * Whether a bar reads as good.
 *
 * `invert` exists for the override rate, where lower is better: a page that
 * coloured it by the same rule as retention would paint every good week red.
 */
export function barIsGood(
  value: number | null,
  threshold: number | null,
  invert: boolean
): boolean {
  if (value === null) return false;
  if (invert) return true;
  if (threshold === null) return true;
  return value > threshold;
}

/**
 * Everything the page needs about the three gate rows, in one pass.
 *
 * Returning a view model rather than computing inside JSX means the component
 * cannot format a number one way and its test another.
 */
export function gateRows(gate: Phase4GateResult): {
  id: string;
  label: string;
  value: string;
  status: MetricStatus;
  denominator: string;
  caveat: string | null;
}[] {
  return gate.metrics.map((m) => ({
    id: m.id,
    label: metricLabel(m.id),
    value: formatRate(m.value),
    status: metricStatus(m.passed),
    denominator: m.denominator,
    caveat: m.caveat,
  }));
}

/**
 * The one sentence an operator should read first.
 *
 * 4.6.6 gives four failure patterns. This returns the diagnosis when the gate
 * has NOT passed, so the page answers the question the numbers are for — "what
 * do we do about it" — rather than leaving it to the reader to infer.
 */
export function diagnose(
  data: Pick<PmfDashboardData, "seanEllis" | "retention" | "organic">
): string | null {
  const se = data.seanEllis.passed === true;
  const ret = data.retention.cohortRate !== null && data.retention.cohortRate > 0.6;
  const org = data.organic.passed === true;

  if (se && ret && org) return null;

  /*
   * 4.6.6's four cases, in its own order. The pairwise cases are checked before
   * the all-low case because they are actionable and it is not: "revisit the
   * ICP" is the diagnosis of last resort, and reaching it while a specific
   * failure pattern fits would waste a quarter.
   */
  if (!se && ret) {
    return (
      "Sean Ellis is low while retention holds: the people who stay do not need it enough. " +
      "Deepen the aha — double down on the CONTRADICTORY verdict, which is the moment " +
      "Proofline tells someone something they did not know."
    );
  }
  if (se && !ret) {
    return (
      "Sean Ellis is high while retention is low: the people who use it love it and the rest " +
      "stop. Shorten time-to-verify, add integrations, and improve the weekly summary — " +
      "the problem is the second week, not the first."
    );
  }
  if (!org && (se || ret)) {
    return (
      "Organic growth is low while the other metrics hold: the product works and nobody " +
      'tells anyone. Add a share mechanism — the "Verified by Proofline" footer on exports.'
    );
  }
  return (
    "All three are short. This is the hardest diagnosis and the one that permits a pivot: " +
    "revisit the ICP before touching the product."
  );
}
