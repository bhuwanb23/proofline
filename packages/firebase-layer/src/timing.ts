/**
 * Performance instrumentation (Phase 2.4).
 *
 * The spec names thirteen instants T0–T12. This module records them, computes
 * the derived intervals, and emits a report. It is deliberately the dumbest
 * possible thing that can do that job: a table of marks with a monotonic clock
 * and no cleverness about what a mark means.
 *
 * WHY A MODULE AND NOT `console.time`: the report has to travel. In development
 * it is a console table a human reads; in production it is an Analytics event
 * and it must be quotable months later. A `console.time` call cannot be
 * aggregated, cannot be compared across conditions, and disappears the moment
 * someone reloads. The spec wants a baseline and then a budget that holds — both
 * of which need measurements that outlive the tab that produced them.
 */

/* ------------------------------------------------------------------ */
/* The thirteen marks                                                 */
/* ------------------------------------------------------------------ */

/**
 * The T0–T12 marks, in the spec's own numbering.
 *
 * Kept as a string union rather than an enum so the values are the literal
 * names that appear in logs and Analytics — an enum's numeric values would make
 * every event unreadable in a dashboard.
 */
export const TIMING_MARKS = [
  "T0", // user clicks "Verify Handoff"
  "T1", // Firestore handoff document created (write confirmed)
  "T2", // initializeDeviceModel() resolves
  "T3", // generateContent() called for Stage 1
  "T4", // Stage 1 response received and Zod-validated
  "T5", // WASM parse_evidence() called
  "T6", // WASM parse_evidence() returns
  "T7", // first claim written to Firestore
  "T8", // first classification call fired
  "T9", // first verdict received from cloud
  "T10", // first verdict badge rendered
  "T11", // last verdict received from cloud
  "T12", // last verdict badge rendered
] as const;

export type TimingMark = (typeof TIMING_MARKS)[number];

/**
 * The intervals the spec asks for, as [from, to] pairs.
 *
 * `T0→T10` and `T0→T12` are the two that describe what a user experiences, so
 * they are the ones the budget checks and the ones that appear in Analytics.
 */
export const TIMING_INTERVALS: { id: string; from: TimingMark; to: TimingMark; label: string }[] = [
  { id: "model_init", from: "T0", to: "T2", label: "Model initialisation" },
  { id: "stage1_inference", from: "T2", to: "T4", label: "Stage 1 inference" },
  { id: "wasm_parse", from: "T4", to: "T6", label: "WASM parse" },
  { id: "first_verdict_latency", from: "T6", to: "T9", label: "First verdict (cloud)" },
  { id: "parallel_classification", from: "T8", to: "T11", label: "All classification" },
  { id: "first_badge_render", from: "T9", to: "T10", label: "First badge render" },
  { id: "time_to_first_badge", from: "T0", to: "T10", label: "TIME TO FIRST BADGE" },
  { id: "time_to_all_badges", from: "T0", to: "T12", label: "TIME TO ALL BADGES" },
  { id: "handoff_write", from: "T0", to: "T1", label: "Handoff write" },
];

/* ------------------------------------------------------------------ */
/* The recorder                                                       */
/* ------------------------------------------------------------------ */

/**
 * One recorded run.
 *
 * `marks` is a partial map because not every run visits every mark — a cloud
 * fallback never sets T2 from a device init, a run that fails at Stage 1 never
 * reaches T5. The report says which are missing rather than showing zeros,
 * because a zero here would read as "instantaneous".
 */
export interface TimingRun {
  /** Stable id, so a console report and an Analytics event can be joined. */
  runId: string;
  /** Which baseline condition this run was measured under, when known. */
  condition?: TimingCondition;
  /** Mark → milliseconds since `performance.now()` origin at T0, or the raw value when no T0 exists yet. */
  marks: Partial<Record<TimingMark, number>>;
  /** Insertion order, for a duplicate-mark warning. */
  order: TimingMark[];
}

export type TimingCondition = "A" | "B" | "C" | "D" | "unspecified";

/**
 * What the report computes for one interval.
 *
 * `null` rather than 0 when a mark is missing. This matters more than it looks:
 * a missing `T6` reported as `0 ms` would make WASM parse look instantaneous and
 * therefore "optimal", hiding the exact bug (a mark that was never recorded)
 * that the measurement exists to catch.
 */
export interface TimingInterval {
  id: string;
  label: string;
  from: TimingMark;
  to: TimingMark;
  ms: number | null;
}

export interface TimingReport {
  runId: string;
  condition: TimingCondition;
  /** Wall time from the earliest to the latest recorded mark. */
  totalMs: number | null;
  intervals: TimingInterval[];
  /** Marks never recorded. Never rendered as zeros. */
  missing: TimingMark[];
  /** Marks recorded more than once — always an instrumentation bug. */
  duplicated: TimingMark[];
  /** Budget breaches, empty when every measured interval is within target. */
  breaches: string[];
}

/* ------------------------------------------------------------------ */
/* Budget (spec 2.4.4)                                                */
/* ------------------------------------------------------------------ */

/**
 * Non-negotiable targets from 2.4.4, keyed by interval id.
 *
 * Only intervals with a stated numeric target appear here. Time-to-interactive
 * and per-claim cloud P95 are measured elsewhere (Lighthouse; the Analytics
 * histogram) and are not derived from a single run's marks.
 *
 * The spec states its badges targets for Condition A with Nano warm. Checking
 * them against any run would make a cold-start run "fail the budget" and send
 * someone optimising a target that was never meant to apply — so the budget
 * check takes the condition and only enforces what the spec applies to it.
 */
export const PERFORMANCE_BUDGET_MS: Record<string, number> = {
  wasm_parse: 10,
  handoff_write: 500,
  first_verdict_latency: 3_000,
  time_to_first_badge: 10_000,
  time_to_all_badges: 15_000,
};

/**
 * Which budget entries apply to which condition.
 *
 * Condition D (large input) is deliberately exempt from the badge targets: a
 * 2,000-line diff is the case where truncation kicks in, and holding it to the
 * warm-Nano-medium-input target would force an optimisation that sacrifices
 * correctness on the large case to hit a number that was never about the large
 * case.
 */
const BUDGET_SCOPE: Record<string, TimingCondition[]> = {
  wasm_parse: ["A", "B", "C", "D"],
  handoff_write: ["A", "B", "C", "D"],
  first_verdict_latency: ["A", "B", "C", "D"],
  time_to_first_badge: ["A", "C"],
  time_to_all_badges: ["A", "C"],
};

/* ------------------------------------------------------------------ */
/* Implementation                                                     */
/* ------------------------------------------------------------------ */

/** Monotonic clock. Injectable so tests do not depend on real time. */
export type NowFn = () => number;

export interface RecorderOptions {
  runId?: string;
  condition?: TimingCondition;
  now?: NowFn;
}

function defaultNow(): number {
  /*
   * `performance.now()` is monotonic and unaffected by wall-clock adjustments,
   * which matters on a device where a sync or an NTP correction mid-run would
   * otherwise produce a negative interval. It is also what the spec names.
   *
   * The fallback exists for Node test runs with a stubbed global, not for
   * production — `Date.now()` would be the wrong clock (non-monotonic), and it
   * is only reached when `performance` is entirely absent.
   */
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

/**
 * Records one verification run.
 *
 * A single recorder per run, created at T0. Marks are relative to the first mark
 * taken, not to page load, so every interval is about the verification and not
 * about how long the user left the tab open before clicking.
 */
export class TimingRecorder {
  readonly runId: string;
  readonly condition: TimingCondition;
  private readonly now: NowFn;
  private readonly raw: Partial<Record<TimingMark, number>> = {};
  private readonly order: TimingMark[] = [];
  private origin: number | null = null;

  constructor(options: RecorderOptions = {}) {
    this.runId = options.runId ?? `run-${Math.random().toString(36).slice(2, 10)}`;
    this.condition = options.condition ?? "unspecified";
    this.now = options.now ?? defaultNow;
  }

  /**
   * Records a mark. Idempotent per mark — a second call for the same mark is
   * kept as the FIRST value and the duplicate is recorded for the report.
   *
   * First-wins because these marks describe a moment ("the first verdict
   * arrived"), and a caller that accidentally marks twice — a retry, a
   * double-render — would otherwise overwrite the true instant with a later one
   * and silently make the run look slower.
   */
  mark(mark: TimingMark): number {
    const t = this.now();
    if (this.origin === null) this.origin = t;

    if (this.raw[mark] !== undefined) {
      this.order.push(mark);
      return this.raw[mark] as number;
    }

    this.raw[mark] = t - this.origin;
    this.order.push(mark);
    return this.raw[mark] as number;
  }

  /** Milliseconds from T0 (or the first mark) to `mark`, or null if never marked. */
  elapsed(mark: TimingMark): number | null {
    return this.raw[mark] ?? null;
  }

  has(mark: TimingMark): boolean {
    return this.raw[mark] !== undefined;
  }

  report(): TimingReport {
    const intervals = TIMING_INTERVALS.map(
      (spec): TimingInterval => ({
        id: spec.id,
        label: spec.label,
        from: spec.from,
        to: spec.to,
        ms: this.intervalMs(spec.from, spec.to),
      })
    );

    const missing = TIMING_MARKS.filter((m) => this.raw[m] === undefined);

    const seen = new Set<TimingMark>();
    const duplicated = new Set<TimingMark>();
    for (const m of this.order) {
      if (seen.has(m)) duplicated.add(m);
      seen.add(m);
    }

    const breaches: string[] = [];
    for (const interval of intervals) {
      if (interval.ms === null) continue;
      const budget = PERFORMANCE_BUDGET_MS[interval.id];
      if (budget === undefined) continue;
      const scope = BUDGET_SCOPE[interval.id];
      if (scope && !scope.includes(this.condition)) continue;
      if (interval.ms > budget) {
        breaches.push(
          `${interval.id}: ${interval.ms.toFixed(1)} ms exceeds ${budget} ms budget (condition ${this.condition})`
        );
      }
    }

    const recorded = TIMING_MARKS.map((m) => this.raw[m]).filter(
      (v): v is number => v !== undefined
    );

    return {
      runId: this.runId,
      condition: this.condition,
      totalMs: recorded.length > 0 ? Math.max(...recorded) - Math.min(...recorded) : null,
      intervals,
      missing,
      duplicated: [...duplicated],
      breaches,
    };
  }

  private intervalMs(from: TimingMark, to: TimingMark): number | null {
    const a = this.raw[from];
    const b = this.raw[to];
    if (a === undefined || b === undefined) return null;
    return b - a;
  }
}

/* ------------------------------------------------------------------ */
/* Reporting                                                          */
/* ------------------------------------------------------------------ */

/**
 * Human-readable report for `console.table`.
 *
 * Deliberately a flat array of rows rather than a nested object: `console.table`
 * renders arrays legibly in every browser, including on a phone, and this is the
 * artifact a human reads while deciding whether to optimise something.
 */
export function timingTable(report: TimingReport): Record<string, string>[] {
  const rows = report.intervals.map((i) => {
    const budget = PERFORMANCE_BUDGET_MS[i.id];
    const breached = budget !== undefined && i.ms !== null && i.ms > budget;
    return {
      interval: i.label,
      marks: `${i.from}→${i.to}`,
      ms: i.ms === null ? "not recorded" : i.ms.toFixed(1),
      budget: budget === undefined ? "" : `${budget}`,
      status: i.ms === null ? "—" : breached ? "OVER" : budget === undefined ? "" : "ok",
    };
  });

  return rows;
}

/** One-line summary for the log. */
export function timingSummary(report: TimingReport): string {
  const first = report.intervals.find((i) => i.id === "time_to_first_badge")?.ms;
  const all = report.intervals.find((i) => i.id === "time_to_all_badges")?.ms;
  const wasm = report.intervals.find((i) => i.id === "wasm_parse")?.ms;

  const fmt = (v: number | null | undefined) =>
    v === null || v === undefined ? "n/a" : `${Math.round(v)}ms`;

  const status =
    report.breaches.length === 0 ? "within budget" : `${report.breaches.length} over budget`;
  return `[timing ${report.runId}] first badge ${fmt(first)} · all badges ${fmt(all)} · wasm ${fmt(wasm)} · ${status}`;
}

/**
 * Flattens a report into Analytics event params.
 *
 * Analytics custom events take flat string/number maps. Unrecorded intervals are
 * omitted entirely rather than sent as 0 — a zero in an aggregate becomes a real
 * data point in someone's percentile, and a run that never reached a mark would
 * then pull the P50 down and make the system look faster than it is.
 */
export function timingEventParams(report: TimingReport): Record<string, string | number> {
  const params: Record<string, string | number> = {
    run_id: report.runId,
    condition: report.condition,
    missing_marks: report.missing.join(",") || "none",
    breach_count: report.breaches.length,
  };

  if (report.totalMs !== null) params.total_ms = Math.round(report.totalMs);

  for (const interval of report.intervals) {
    if (interval.ms === null) continue;
    // Analytics limits param names; the ids are already short and snake_case.
    params[interval.id] = Math.round(interval.ms);
  }

  return params;
}

/* ------------------------------------------------------------------ */
/* Production sink                                                    */
/* ------------------------------------------------------------------ */

/**
 * Where a finished report goes in production.
 *
 * An interface, not a direct `logEvent` import, so this module has no Firebase
 * Analytics dependency: the web app injects the real sink, tests inject a
 * recorder, and the module stays importable from Node. A `timing.ts` that
 * imported `firebase/analytics` would also drag the Analytics SDK into any
 * bundle that touches timing, including the worker — for a module whose whole
 * job is arithmetic on numbers already in memory.
 */
export interface TimingSink {
  /** Receives the flat params for one event. Must not throw. */
  log(eventName: string, params: Record<string, string | number>): void;
}

/**
 * Emits one run to the sink, swallowing sink failures.
 *
 * Instrumentation must never break the feature it measures. A rejected
 * `logEvent` — ad blocker, consent not granted, quota — would otherwise surface
 * as a failed verification with a stack trace pointing at performance code.
 */
export function emitTiming(
  report: TimingReport,
  sink: TimingSink | null,
  eventName = "handoff_verification_timing"
): void {
  if (!sink) return;
  try {
    sink.log(eventName, timingEventParams(report));
  } catch {
    // Deliberately silent: the caller is mid-verification and there is nothing
    // useful to do here. A dev-mode warning would fire on every run for users
    // with Analytics blocked, which is noise, not signal.
  }
}

/* ------------------------------------------------------------------ */
/* Development logging                                                */
/* ------------------------------------------------------------------ */

/**
 * Development-only console output, no-op in production.
 *
 * Separate from `report()` so that a caller can always compute a report (to send
 * to Analytics) without ever paying for or seeing the console output. The check
 * is `import.meta.env.DEV` where available and NODE_ENV otherwise, because this
 * module is imported by both the web app and Node tests.
 */
export function logTimingReport(report: TimingReport): void {
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  const isDev = env?.DEV === true || (env?.MODE as string | undefined) === "development";

  if (!isDev) return;

  console.table(timingTable(report));
  console.info(timingSummary(report));
  if (report.missing.length > 0) {
    console.info(`[timing] marks never recorded: ${report.missing.join(", ")}`);
  }
  for (const breach of report.breaches) {
    console.warn(`[timing] BUDGET ${breach}`);
  }
}
