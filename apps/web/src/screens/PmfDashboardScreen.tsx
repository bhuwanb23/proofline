import type { PmfDashboardData } from "@proofline/beta-metrics";
import type { MetricStatus } from "../lib/pmf-view.js";
import {
  barHeights,
  barIsGood,
  diagnose,
  gateHeadline,
  gateRows,
  thresholdPct as thresholdAt,
} from "../lib/pmf-view.js";

export type { PmfDashboardData };

/**
 * 4.6.5 — the internal PMF dashboard.
 *
 * ── THREE DECISIONS THAT DIFFER FROM THE SPEC ────────────────────────────
 *
 * 1. **Recharts is not used.** 4.6.5 says "same stack… React, Recharts". The
 *    dependency was measured and rejected in Phase 3: 1.99 MB, 920 files, for
 *    charts this page draws with divs. The budget note is in
 *    `apps/web/src/lib/history/chart-data.ts`. The history screen already
 *    renders its 8-week chart with CSS widths, and this page matches it so the
 *    two charts on one product look like one product.
 *
 * 2. **The data does not arrive by a direct Firestore read.** 4.6.5 says the
 *    page "reads directly from the analytics/ and surveys/ collections". The
 *    rules deny that, deliberately: `analytics/**` is client-unreadable because
 *    an aggregate read grant is how aggregates leak, and `surveys/` is
 *    per-user-readable only. The page therefore receives already-computed
 *    props from a route loader — the same shape the rest of the app uses — and
 *    the access check happens there, once, instead of being re-implemented in
 *    a screen.
 *
 * 3. **Every number prints its denominator.** 4.6.1 lists three targets in one
 *    table, which invites reading all three as a share of "users". They are
 *    not: Sean Ellis is a share of respondents, retention is a share of
 *    activated teams, organic growth is a share of signups. `pmf-gate.ts`
 *    already carries a per-metric `denominator` string and this page prints it
 *    under every figure rather than in a footnote.
 */

export function PmfDashboardScreen({ data }: { data: PmfDashboardData }) {
  const { gate } = data;
  const diagnosis = diagnose(data);

  return (
    <div data-testid="screen-pmf-dashboard" className="space-y-8 pb-16">
      <header>
        <h1 className="text-xl font-semibold text-slate-100">PMF gate</h1>
        <p className="mt-1 text-sm text-slate-400">
          Three metrics, measured on three different populations. A green row means that population
          cleared its bar — not that the product is ready.
        </p>
      </header>

      {/*
       * The gate verdict, stated before the numbers.
       *
       * INSUFFICIENT_DATA is a distinct state from CONTINUE and it must look
       * distinct: "we cannot tell yet" and "we measured and you are short" lead
       * to different actions, and a dashboard that renders both as red invites
       * the wrong one.
       */}
      <section
        data-testid="pmf-gate-status"
        className={`rounded-lg p-4 ring-1 ${
          gate.decision === "EXIT"
            ? "bg-emerald-500/10 ring-emerald-500/30"
            : gate.decision === "INSUFFICIENT_DATA"
              ? "bg-slate-500/10 ring-slate-500/30"
              : "bg-rose-500/10 ring-rose-500/30"
        }`}
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-400">
              {gateHeadline(gate)}
            </div>
            <div className="mt-1 text-sm text-slate-200">{gate.summary}</div>
            {/*
             * 4.6.6's diagnosis, when the gate has not passed.
             *
             * Printed here rather than left to the reader because the page's
             * job is to answer "what do we do about it", and the four failure
             * patterns lead to four different actions.
             */}
            {diagnosis ? (
              <p className="mt-2 border-l-2 border-sky-400/40 pl-2 text-xs text-sky-200/90">
                {diagnosis}
              </p>
            ) : null}
          </div>
          <div className="text-3xl font-semibold tabular-nums text-slate-100">{gate.met}/3</div>
        </div>
      </section>

      <div className="space-y-4">
        {gateRows(gate).map((row, i) => (
          <MetricRow
            key={row.id}
            label={row.label}
            value={row.value}
            threshold={gate.metrics[i]?.threshold ?? 0}
            status={row.status}
            denominator={row.denominator}
            caveat={row.caveat}
          />
        ))}
      </div>

      {/*
       * The trend is the decision input, not the point value.
       *
       * A single week's retention number is mostly noise: one team returning or
       * churning moves it by several points at beta scale. What 4.6.6 asks is
       * whether a repeatable motion exists, and that is a question about the
       * slope.
       */}
      <section>
        <h2 className="text-sm font-semibold text-slate-200">28-day cohort retention, 12 weeks</h2>
        <Sparkbars
          points={data.retentionTrend}
          keyOf={(p) => p.isoWeek}
          valueAt={(p) => p.cohortRate}
          threshold={0.6}
        />
      </section>

      <section>
        <h2 className="text-sm font-semibold text-slate-200">Organic, 6 months</h2>
        <Sparkbars
          points={data.organicTrend}
          keyOf={(p) => p.month}
          valueAt={(p) => p.rate}
          threshold={0.2}
        />
      </section>

      <section>
        <h2 className="text-sm font-semibold text-slate-200">Sean Ellis, by quarter</h2>
        <Sparkbars
          points={data.seanEllisTrend}
          keyOf={(p) => p.quarter}
          valueAt={(p) => p.score}
          threshold={0.4}
        />
        <p className="mt-2 text-xs text-slate-500">
          One response per respondent per quarter. The sample is the number of qualifying responses,
          printed above; below ~25 the score is directional only.
        </p>
      </section>

      {/*
       * The override rate sits here because it is the leading indicator: it
       * falls when the verdicts get better, weeks before any of the three PMF
       * metrics move. If accuracy is regressing, the PMF numbers lag it.
       */}
      <section>
        <h2 className="text-sm font-semibold text-slate-200">Override rate, weekly</h2>
        <Sparkbars
          points={data.overrideRate}
          keyOf={(p) => p.isoWeek}
          valueAt={(p) => p.rate}
          threshold={null}
          invert
        />
        <p className="mt-2 text-xs text-slate-500">
          Lower is better. This is the accuracy signal from Phase 3, tracked here because it moves
          first.
        </p>
      </section>
    </div>
  );
}

function MetricRow({
  label,
  value,
  threshold,
  status,
  denominator,
  caveat,
}: {
  label: string;
  /** Already formatted — `—` for unmeasured, never `0.0%`. See pmf-view.ts. */
  value: string;
  threshold: number;
  status: MetricStatus;
  denominator: string;
  caveat: string | null;
}) {
  return (
    <div
      className="rounded-lg bg-slate-900/60 p-4 ring-1 ring-white/10"
      data-testid={`pmf-metric-${label.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <div className="flex items-baseline justify-between gap-4">
        <div className="text-sm font-medium text-slate-200">{label}</div>
        <StatusBadge status={status} />
      </div>

      <div className="mt-2 flex items-baseline gap-3">
        <div className="text-2xl font-semibold tabular-nums text-slate-100">{value}</div>
        <div className="text-xs text-slate-500">target &gt; {(threshold * 100).toFixed(0)}%</div>
      </div>

      {/* The denominator, every time. See the note at the top of the file. */}
      <div className="mt-1 text-xs text-slate-400">{denominator}</div>

      {caveat ? (
        <p className="mt-2 border-l-2 border-amber-500/40 pl-2 text-xs text-amber-200/80">
          {caveat}
        </p>
      ) : null}
    </div>
  );
}

function StatusBadge({ status }: { status: MetricStatus }) {
  const cls =
    status === "met"
      ? "bg-emerald-500/20 text-emerald-300"
      : status === "short"
        ? "bg-rose-500/20 text-rose-300"
        : "bg-slate-700 text-slate-300";
  return (
    <span className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${cls}`}>
      {status}
    </span>
  );
}

/**
 * A bar chart in CSS.
 *
 * Bars are scaled against `max(threshold * 2, largest value)` so the threshold
 * line sits at a consistent height across charts — a chart whose y-axis
 * rescales to its own data makes a 10% month look as tall as a 60% one.
 */
function Sparkbars<T>({
  points,
  keyOf,
  valueAt,
  threshold,
  invert = false,
}: {
  points: T[];
  keyOf: (p: T) => string;
  valueAt: (p: T) => number | null;
  threshold: number | null;
  invert?: boolean;
}) {
  if (points.length === 0) {
    return <p className="mt-2 text-xs text-slate-500">No data yet.</p>;
  }
  const raw = points.map(valueAt);
  const bars = barHeights(raw, threshold);
  const thresholdPct = thresholdAt(raw, threshold);

  return (
    <div className="relative mt-3">
      {thresholdPct !== null ? (
        <div
          className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-500/50"
          style={{ bottom: `${thresholdPct}%`, height: 0 }}
          aria-hidden="true"
        />
      ) : null}
      <div className="flex h-24 items-end gap-1">
        {points.map((p, i) => {
          const v = valueAt(p);
          const bar = bars[i] ?? { heightPct: 0, hasData: false };
          const good = barIsGood(v, threshold, invert);
          return (
            <div
              key={keyOf(p)}
              className="group relative flex-1"
              title={v === null ? `${keyOf(p)}: no data` : `${keyOf(p)}: ${(v * 100).toFixed(1)}%`}
            >
              <div
                className={`w-full rounded-t ${
                  !bar.hasData ? "bg-slate-700/40" : good ? "bg-emerald-500/60" : "bg-rose-500/60"
                }`}
                style={{ height: `${Math.max(bar.heightPct, 2)}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-slate-500">
        <span>{keyOf(points[0] as T)}</span>
        <span>{keyOf(points[points.length - 1] as T)}</span>
      </div>
    </div>
  );
}
