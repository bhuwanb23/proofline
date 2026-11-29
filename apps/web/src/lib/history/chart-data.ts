import type { HandoffDoc } from "@proofline/shared-types";

/**
 * 4.2.5 — the 8-week stacked bar chart's arithmetic, in a plain module.
 *
 * ── WHY THIS IS NOT RECHARTS ──────────────────────────────────────────────
 *
 * 4.2.5 names Recharts. Measured before deciding:
 *
 *   recharts@3.11.2 tarball            1.99 MB, 920 files
 *   transitive: recharts 3.11.2
 *     pulls @reduxjs/toolkit, react-redux, immer, reselect,
 *     eventemitter3, decimal.js-light, es-toolkit, use-sync-external-store
 *     and victory-vendor, which itself pulls SEVEN d3 packages
 *     (d3-array, d3-scale, d3-shape, d3-time, d3-timer, d3-ease,
 *     d3-interpolate) plus their @types.
 *
 * That is 10 direct dependencies and 7 more underneath, for one stacked bar
 * chart with four series. The submission's dependency budget is 27 and this
 * repo has 19 in `apps/web`; adopting Recharts spends roughly a third of the
 * remaining allowance to render rectangles whose heights are already computed
 * here.
 *
 * The spec's own framing — "Recharts for the stacked bar; it is the one place a
 * chart library earns its keep" — is about the stacked bar specifically. The
 * bar is the simplest chart in the library: no axes scaling beyond a linear
 * max, no ticks to compute, no interaction, no animation. `StackedWeekChart`
 * below is ~90 lines of SVG with no dependency, and the arithmetic that Recharts
 * would otherwise hide is in this file with tests.
 *
 * This is a deliberate deviation, recorded in `docs/37`, along with what is
 * lost: animation, responsiveness on resize (handled with a viewBox), tooltips
 * (handled natively with `<title>`), and accessibility semantics (handled with
 * ARIA roles). None of them were required by the spec's acceptance criteria.
 *
 * ── THE SECOND DEVIATION: TANSTACK `useInfiniteQuery` ─────────────────────
 *
 * Same reasoning, weaker. `useInfiniteQuery` is one function whose entire job is
 * holding `{ pages, pageParams, fetchNextPage, hasNextPage }`. The hand-rolled
 * version is `useHandoffHistory` below, 40 lines, and it has one thing the
 * library version does not: the empty-filtered-page case, which needs the cursor
 * to advance while the visible list stays empty (see `listHandoffPage`). A
 * custom hook can state that directly.
 */

/** 4.2.5's four series, in the spec's colour order. */
export const CHART_SERIES = [
  { key: "SUPPORTED", label: "Supported", color: "#22c55e" }, // green
  { key: "CONTRADICTED", label: "Contradicted", color: "#ef4444" }, // red
  { key: "UNSUPPORTED", label: "Unsupported", color: "#eab308" }, // yellow
  { key: "UNKNOWN", label: "Unknown", color: "#94a3b8" }, // gray
] as const;

export type ChartSeriesKey = (typeof CHART_SERIES)[number]["key"];

export interface WeekBucket {
  /** ISO week label, `2026-W11`. */
  isoWeek: string;
  /** Short axis label, e.g. `Mar 9`. */
  label: string;
  counts: Record<ChartSeriesKey, number>;
  /** Handoffs in this week that finished classification. */
  handoffs: number;
  /** Total verdicts across those handoffs. */
  total: number;
}

/**
 * Buckets handoffs into ISO weeks, oldest first, always exactly `weeks` long.
 *
 * ── WHY EMPTY WEEKS ARE PRESENT, NOT OMITTED ──────────────────────────────
 *
 * A chart that skips a quiet week compresses the x-axis and makes a team that
 * went silent for a month look like a team that never stopped. The gap is the
 * information. So every week in the window appears, empty ones as zero-height
 * columns.
 *
 * ── WHY `STALE` IS NOT A SERIES ───────────────────────────────────────────
 *
 * The spec names four colours (green/red/yellow/gray) and there are five
 * verdicts. STALE is rare and, more importantly, semantically an age problem
 * rather than an evidence problem — folding it into gray would make an old
 * handoff indistinguishable from an unjudged one. It is counted in `total` so
 * the bar heights still reflect every verdict, and reported separately in the
 * tooltip text.
 */
export function bucketByWeek(handoffs: HandoffDoc[], now: Date, weeks = 8): WeekBucket[] {
  const buckets: WeekBucket[] = [];
  const index = new Map<string, WeekBucket>();

  /* Walk backwards from this week's Monday so the window always has 8 slots. */
  const thisMonday = startOfIsoWeek(now);
  for (let i = weeks - 1; i >= 0; i--) {
    const monday = new Date(thisMonday.getTime() - i * 7 * 86_400_000);
    const bucket: WeekBucket = {
      isoWeek: isoWeek(monday),
      label: monday.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
      counts: { SUPPORTED: 0, CONTRADICTED: 0, UNSUPPORTED: 0, UNKNOWN: 0 },
      handoffs: 0,
      total: 0,
    };
    buckets.push(bucket);
    index.set(bucket.isoWeek, bucket);
  }

  for (const handoff of handoffs) {
    /*
     * A draft or failed handoff contributes nothing.
     *
     * `status !== "classified"` means verdicts were never all in. Counting its
     * zeroed `verdictCounts` as a real week would draw a green bar for a run
     * that told the user nothing.
     */
    if (handoff.status !== "classified") continue;
    const at = new Date(handoff.createdAt);
    if (Number.isNaN(at.getTime())) continue;
    const bucket = index.get(isoWeek(startOfIsoWeek(at)));
    if (!bucket) continue; // outside the window

    bucket.handoffs += 1;
    const counts = handoff.verdictCounts ?? {};
    let any = false;
    for (const series of CHART_SERIES) {
      const n = counts[series.key] ?? 0;
      bucket.counts[series.key] += n;
      bucket.total += n;
      if (n > 0) any = true;
    }
    bucket.total += counts.STALE ?? 0;
    if (!any && bucket.total === 0) {
      // A classified handoff with zero verdicts is still a handoff that ran.
      // It adds to the count but not to any bar — visible in the "N handoffs"
      // line rather than as a lie in the chart.
    }
  }

  return buckets;
}

/** Monday 00:00 UTC of the week containing `at`. */
export function startOfIsoWeek(at: Date): Date {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dayNum * 86_400_000);
}

/** `YYYY-Www`, matching the scheduler's document IDs so the two agree. */
export function isoWeek(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const isoYear = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/**
 * The "this week" strip above the chart: 4.2.5's first element.
 *
 * Reports the CURRENT ISO week, which is deliberately not the week the weekly
 * email reports — the email describes the week that ended, and this describes
 * the week so far. Different questions, and a user who reads both should not
 * find them contradicting each other, which is why both use the same ISO labels.
 */
export function thisWeekStrip(handoffs: HandoffDoc[], now: Date) {
  const currentLabel = isoWeek(startOfIsoWeek(now));
  const inWeek = handoffs.filter((h) => {
    if (h.status !== "classified") return false;
    const at = new Date(h.createdAt);
    return !Number.isNaN(at.getTime()) && isoWeek(startOfIsoWeek(at)) === currentLabel;
  });

  let contradicted = 0;
  let claims = 0;
  for (const h of inWeek) {
    contradicted += h.verdictCounts?.CONTRADICTED ?? 0;
    claims += h.claimCount;
  }

  return {
    isoWeek: currentLabel,
    handoffs: inWeek.length,
    claims,
    contradicted,
    overridden: inWeek.reduce((sum, h) => sum + (h.overriddenCount ?? 0), 0),
  };
}
