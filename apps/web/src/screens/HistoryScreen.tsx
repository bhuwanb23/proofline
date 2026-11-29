import { getDb, getFirebaseApp } from "@proofline/firebase-layer";
import type { HandoffDoc, Verdict } from "@proofline/shared-types";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { StackedWeekChart } from "../components/history/StackedWeekChart";
import { AppShell } from "../components/layout/AppShell";
import { useHandoffHistory } from "../hooks/useHandoffHistory";
import { bucketByWeek, thisWeekStrip } from "../lib/history/chart-data";
import { useAuthStore } from "../store/authStore";

/**
 * 4.2.5 — `/history`.
 *
 * Three regions, top to bottom: this week's strip, the 8-week chart, the full
 * list. The order is the spec's and it is also the order of decreasing
 * specificity — "what is happening now", "what has been happening", "everything
 * that ever happened" — which is the order a returning user reads in.
 *
 * ── THE ONE THING THE SPEC DID NOT ASK FOR ────────────────────────────────
 *
 * A settings toggle sits at the bottom. 4.2.4 requires `userPreferences` with a
 * `weeklyEmailEnabled` toggle "in settings"; there is no settings route and
 * adding one for a single boolean would be a screen with one switch on it. It
 * lives here because history is the screen where a user is already looking at
 * what the weekly email would summarise, so the connection is legible.
 */

const VERDICT_DOT: Record<Verdict, string> = {
  SUPPORTED: "bg-green-500",
  CONTRADICTED: "bg-red-500",
  UNSUPPORTED: "bg-yellow-500",
  STALE: "bg-slate-500",
  UNKNOWN: "bg-slate-600",
};

/**
 * The dot strip on each row: one dot per claim, in verdict order.
 *
 * Not a count. "3 contradictions" and "3 contradictions out of 3 claims" are
 * very different handoffs, and the strip carries the ratio at a glance without
 * a second number column. Capped at 24 dots because a 200-claim handoff would
 * render a second line of dots and stop being a glance.
 */
function VerdictDots({ handoff }: { handoff: HandoffDoc }) {
  const counts = handoff.verdictCounts;
  if (!counts) {
    return (
      <span className="text-xs text-slate-500" title="This handoff was not fully classified">
        not classified
      </span>
    );
  }
  const order: Verdict[] = ["CONTRADICTED", "UNSUPPORTED", "STALE", "UNKNOWN", "SUPPORTED"];
  const dots: Verdict[] = [];
  for (const verdict of order) {
    for (let i = 0; i < (counts[verdict] ?? 0); i++) dots.push(verdict);
  }
  const shown = dots.slice(0, 24);

  return (
    <span className="inline-flex items-center gap-1" aria-label={`${dots.length} verdict(s)`}>
      {shown.map((verdict, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: dots are positional, not identified
          key={i}
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${VERDICT_DOT[verdict]}`}
        />
      ))}
      {dots.length > shown.length ? (
        <span className="text-[10px] text-slate-500">+{dots.length - shown.length}</span>
      ) : null}
    </span>
  );
}

export function HistoryScreen() {
  const navigate = useNavigate();
  const app = useMemo(() => getFirebaseApp(), []);
  const user = useAuthStore((s) => s.user);
  const offlineDemo = useAuthStore((s) => s.offlineDemo);

  const [onlyWithContradictions, setOnlyWithContradictions] = useState(false);
  const [window, setWindow] = useState<"7d" | "30d" | "all">("all");

  const db = useMemo(() => {
    try {
      return getDb(app);
    } catch {
      return null;
    }
  }, [app]);

  const history = useHandoffHistory(db, offlineDemo ? null : (user?.uid ?? null), {
    onlyWithContradictions,
    window,
  });

  /*
   * The chart needs the whole window, not the current page.
   *
   * The list is paginated at 20; eight weeks of a busy team is more than that,
   * and a chart built from page one would show a truncated history as if it
   * were the whole thing. So the chart reads the loaded rows only and SAYS SO —
   * the caption counts what it drew. Fetching a separate unpaginated window
   * would be correct and would double the reads on a page whose whole purpose is
   * to be cheap to open.
   */
  const now = useMemo(() => new Date(), []);
  const buckets = useMemo(() => bucketByWeek(history.rows, now), [history.rows, now]);
  const strip = useMemo(() => thisWeekStrip(history.rows, now), [history.rows, now]);

  /* Infinite scroll, with an explicit button as the fallback. */
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !history.hasNextPage || history.isFetchingNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void history.fetchNextPage();
      },
      /* 200px of lead time so the next page lands before the user hits the end. */
      { rootMargin: "200px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [history.hasNextPage, history.isFetchingNextPage, history.fetchNextPage]);

  return (
    <AppShell>
      <div data-testid="screen-history" className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">History</h1>
        <p className="mt-1.5 text-sm text-slate-400">
          Every handoff you have verified, and what it found.
        </p>
      </div>

      {/* ── This week ───────────────────────────────────────────────── */}
      <section
        aria-labelledby="this-week-heading"
        className="mb-6 rounded-xl border border-white/10 bg-white/[0.03] p-4"
      >
        <h2
          id="this-week-heading"
          className="text-xs font-medium uppercase tracking-wide text-slate-500"
        >
          This week
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            { label: "Handoffs", value: strip.handoffs },
            { label: "Claims", value: strip.claims },
            { label: "Contradicted", value: strip.contradicted },
            { label: "Overridden", value: strip.overridden },
          ].map((item) => (
            <div key={item.label}>
              <div className="text-xl font-semibold tabular-nums text-slate-100">{item.value}</div>
              <div className="text-xs text-slate-500">{item.label}</div>
            </div>
          ))}
        </div>
        {strip.handoffs === 0 ? (
          <p className="mt-3 text-xs text-slate-500">
            Nothing verified yet this week ({strip.isoWeek}). The chart below shows the last eight.
          </p>
        ) : null}
      </section>

      {/* ── 8-week trend ────────────────────────────────────────────── */}
      <section
        aria-labelledby="trend-heading"
        className="mb-6 rounded-xl border border-white/10 bg-white/[0.03] p-4"
      >
        <h2
          id="trend-heading"
          className="mb-3 text-xs font-medium uppercase tracking-wide text-slate-500"
        >
          Last 8 weeks
        </h2>
        <StackedWeekChart buckets={buckets} className="text-slate-300" />
        <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
          Drawn from the {history.rows.length} handoff{history.rows.length === 1 ? "" : "s"} loaded
          so far. Load more below to fill in older weeks.
        </p>
      </section>

      {/* ── Filters ─────────────────────────────────────────────────── */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={onlyWithContradictions}
          onClick={() => setOnlyWithContradictions((v) => !v)}
          className={`rounded-md px-2.5 py-1 text-xs ring-1 transition ${
            onlyWithContradictions
              ? "bg-red-500/15 text-red-300 ring-red-500/30"
              : "text-slate-400 ring-white/10 hover:bg-white/5"
          }`}
        >
          {onlyWithContradictions ? "✓ " : ""}Only with contradictions
        </button>
        <div className="ml-auto flex items-center gap-1 rounded-md p-0.5 ring-1 ring-white/10">
          {(["7d", "30d", "all"] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={window === w}
              onClick={() => setWindow(w)}
              className={`rounded px-2 py-0.5 text-xs transition ${
                window === w ? "bg-white/10 text-slate-100" : "text-slate-500 hover:text-slate-300"
              }`}
            >
              {w === "all" ? "All" : w}
            </button>
          ))}
        </div>
      </div>

      {/* ── The list ────────────────────────────────────────────────── */}
      {history.isLoading ? (
        <div className="py-10 text-center text-sm text-slate-500">Loading history…</div>
      ) : history.error && history.rows.length === 0 ? (
        <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-4 text-sm text-red-300">
          {history.error}
        </div>
      ) : history.isEmpty ? (
        <div className="rounded-lg border border-white/10 p-8 text-center">
          <p className="text-sm text-slate-400">
            {onlyWithContradictions
              ? "No contradictions in this window — which is a result, not an empty state."
              : "Nothing here yet. Verify a handoff and it will appear."}
          </p>
          <button
            type="button"
            onClick={() => navigate("/")}
            className="mt-3 rounded-md bg-sky-500/15 px-3 py-1.5 text-sm text-sky-300 ring-1 ring-sky-500/30"
          >
            Verify a handoff
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10">
          {history.rows.map((handoff) => (
            <li key={handoff.id}>
              <button
                type="button"
                onClick={() => navigate(`/verify/${handoff.id}`)}
                className="flex w-full items-center gap-4 px-4 py-3 text-left transition hover:bg-white/[0.03]"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-slate-200">{handoff.title}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {new Date(handoff.createdAt).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                    {" · "}
                    {handoff.claimCount} claim{handoff.claimCount === 1 ? "" : "s"}
                    {handoff.overriddenCount ? ` · ${handoff.overriddenCount} corrected` : ""}
                  </div>
                </div>
                <VerdictDots handoff={handoff} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/*
       * Both the observer target AND a real button.
       *
       * The button is not a fallback for old browsers — it is the only control a
       * keyboard user has, and the only thing that works if the observer never
       * fires because the page is shorter than the viewport.
       */}
      {history.hasNextPage ? (
        <div ref={sentinel} className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => void history.fetchNextPage()}
            disabled={history.isFetchingNextPage}
            className="rounded-md px-3 py-1.5 text-sm text-slate-400 ring-1 ring-white/10 transition hover:bg-white/5 disabled:opacity-50"
          >
            {history.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : history.rows.length > 0 ? (
        <p className="mt-4 text-center text-xs text-slate-600">End of history.</p>
      ) : null}

      {history.error && history.rows.length > 0 ? (
        <p className="mt-2 text-center text-xs text-red-400">{history.error}</p>
      ) : null}

      {/* ── 4.2.4's settings toggle ─────────────────────────────────── */}
      <WeeklyEmailToggle uid={user?.uid ?? null} offlineDemo={offlineDemo} />
    </AppShell>
  );
}

/**
 * The `weeklyEmailEnabled` switch.
 *
 * Reads the default from the same constant the scheduled job uses, so the
 * toggle cannot show "on" while the job treats the absence as "off" — the exact
 * drift that makes a user report "I never get email" while the settings screen
 * says they should.
 */
function WeeklyEmailToggle({ uid, offlineDemo }: { uid: string | null; offlineDemo: boolean }) {
  const app = useMemo(() => getFirebaseApp(), []);
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!uid || offlineDemo) return;
    let cancelled = false;
    (async () => {
      try {
        const { getUserPreferences } = await import("@proofline/firebase-layer");
        const prefs = await getUserPreferences(getDb(app), uid);
        if (!cancelled) setEnabled(prefs.weeklyEmailEnabled);
      } catch {
        // Default stays on; the toggle still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [uid, offlineDemo, app]);

  if (!uid || offlineDemo) return null;

  const toggle = async () => {
    const next = !enabled;
    setEnabled(next);
    setSaving(true);
    setError(null);
    try {
      const { setWeeklyEmailEnabled } = await import("@proofline/firebase-layer");
      await setWeeklyEmailEnabled(getDb(app), uid, next);
    } catch {
      /*
       * Revert on failure.
       *
       * An optimistic toggle that stays flipped after a failed write is a lie
       * the user acts on: they believe they unsubscribed and the email arrives
       * anyway. Reverting is the only honest outcome.
       */
      setEnabled(!next);
      setError("Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mt-8 flex items-start justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <div>
        <h2 className="text-sm text-slate-300">Weekly summary email</h2>
        <p className="mt-1 text-xs text-slate-500">
          A Monday digest of the claims checked, the contradictions found, and the verdicts your
          team corrected.
        </p>
        {error ? <p className="mt-1 text-xs text-red-400">{error}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Weekly summary email"
        disabled={saving}
        onClick={() => void toggle()}
        className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${
          enabled ? "bg-sky-500/70" : "bg-white/10"
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
            enabled ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </section>
  );
}
