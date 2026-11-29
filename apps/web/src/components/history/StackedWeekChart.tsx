import { CHART_SERIES, type WeekBucket } from "../../lib/history/chart-data";

/**
 * 4.2.5 — the 8-week stacked bar, in SVG.
 *
 * ── WHAT THIS OWES THE READER ─────────────────────────────────────────────
 *
 * A stacked bar is the easiest chart to draw and one of the easiest to read
 * wrongly, so the rules the markup enforces are:
 *
 *   1. Every bar is measured against the SAME maximum. Per-bar normalisation
 *      makes a week of one handoff look as tall as a week of twelve, which is
 *      the single most common lie in this chart type.
 *
 *   2. Empty weeks keep their slot. A missing column reads as "no data"; a
 *      missing slot reads as "the product did not exist".
 *
 *   3. The total is written above each bar, so a reader who cannot compare
 *      segment heights exactly can still read the volume.
 *
 *   4. Colour is never the only signal. Each segment carries a `<title>` with
 *      its name and count — which is also the native tooltip, so the chart gets
 *      hover text without a library — and the legend labels each colour.
 *
 * ── WHY viewBox AND NOT RESPONSIVE MEASUREMENT ────────────────────────────
 *
 * `width="100%"` with a fixed `viewBox` scales the drawing to its container
 * without a ResizeObserver, a ref, or a re-render on resize. The trade is fixed
 * aspect ratio, which is correct for this chart: stretching the height would
 * change perceived bar magnitude at different widths, and two screenshots of
 * the same data would disagree.
 */

const HEIGHT = 200;
const AXIS_SPACE = 22;
const TOP_SPACE = 16;
const PLOT_HEIGHT = HEIGHT - AXIS_SPACE - TOP_SPACE;

export function StackedWeekChart({
  buckets,
  className = "",
}: {
  buckets: WeekBucket[];
  className?: string;
}) {
  const width = 100;
  const slot = width / Math.max(buckets.length, 1);
  const barWidth = slot * 0.56;

  /*
   * The shared maximum, with a floor of 1 so an all-empty chart has a valid
   * scale instead of dividing by zero.
   */
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));

  return (
    <figure className={`m-0 ${className}`}>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="h-[200px] w-full"
        /*
         * `img` with a label, not `figure`. A bar chart is one image; announcing
         * eight groups of four rectangles to a screen reader is noise. The
         * summary line below the chart carries the data in text.
         */
        role="img"
        aria-label={`Verdicts per week for the last ${buckets.length} weeks`}
      >
        {/* Baseline. */}
        <line
          x1={0}
          y1={TOP_SPACE + PLOT_HEIGHT}
          x2={width}
          y2={TOP_SPACE + PLOT_HEIGHT}
          stroke="currentColor"
          strokeOpacity={0.18}
          strokeWidth={0.3}
        />

        {buckets.map((bucket, i) => {
          const x = i * slot + (slot - barWidth) / 2;
          let yCursor = TOP_SPACE + PLOT_HEIGHT;

          return (
            <g key={bucket.isoWeek}>
              {CHART_SERIES.map((series) => {
                const value = bucket.counts[series.key];
                if (value === 0) return null;
                const h = (value / maxTotal) * PLOT_HEIGHT;
                yCursor -= h;
                return (
                  <rect
                    key={series.key}
                    x={x}
                    y={yCursor}
                    width={barWidth}
                    height={h}
                    fill={series.color}
                    /*
                     * A hairline gap between stacked segments. Without it, two
                     * adjacent segments of similar luminance merge into one
                     * rectangle and the reader sees a taller bar than exists.
                     */
                    stroke="#0f172a"
                    strokeWidth={0.15}
                  >
                    <title>{`${bucket.label} · ${series.label}: ${value}`}</title>
                  </rect>
                );
              })}

              {/*
               * Total above the bar. Skipped when zero — a "0" above eight empty
               * columns is eight pieces of noise saying the same thing, and the
               * empty column already says it.
               */}
              {bucket.total > 0 ? (
                <text
                  x={x + barWidth / 2}
                  y={TOP_SPACE + PLOT_HEIGHT - (bucket.total / maxTotal) * PLOT_HEIGHT - 3}
                  textAnchor="middle"
                  fontSize={4}
                  fill="currentColor"
                  fillOpacity={0.6}
                >
                  {bucket.total}
                </text>
              ) : null}

              {/* Week label under the axis. */}
              <text
                x={x + barWidth / 2}
                y={HEIGHT - 8}
                textAnchor="middle"
                fontSize={3.4}
                fill="currentColor"
                fillOpacity={0.5}
              >
                {bucket.label}
              </text>
            </g>
          );
        })}
      </svg>

      <figcaption className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {CHART_SERIES.map((series) => (
          <span
            key={series.key}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400"
          >
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: series.color }}
            />
            {series.label}
          </span>
        ))}
        <span className="ml-auto text-xs text-slate-500">
          {buckets.reduce((s, b) => s + b.handoffs, 0)} handoffs over {buckets.length} weeks
        </span>
      </figcaption>
    </figure>
  );
}
