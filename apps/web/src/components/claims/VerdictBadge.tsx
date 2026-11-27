import type { Verdict } from "@proofline/shared-types";

/**
 * Verdict badge.
 *
 * Two deviations from the spec's colour table, both deliberate:
 *
 * 1. **The app is dark.** The spec names `green-100` / `green-800` and friends,
 *    which assume a white page. On a dark surface those pairs invert into
 *    unreadable low-contrast chips. The same semantic mapping is expressed here
 *    with tinted backgrounds and light text, which keeps the palette identical
 *    in meaning while remaining legible.
 * 2. **Colour is never the only signal.** Every badge carries an icon and a
 *    word. Around 1 in 12 men has a colour vision deficiency, and a report where
 *    "supported" and "contradicted" differ only by hue is one some readers
 *    cannot use at all.
 */

const STYLES: Record<Verdict, { label: string; short: string; icon: string; className: string }> = {
  SUPPORTED: {
    label: "Supported",
    short: "Supported",
    icon: "✅",
    className: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  },
  CONTRADICTED: {
    label: "Contradicted",
    short: "Contradicted",
    icon: "❌",
    className: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  },
  STALE: {
    label: "Stale",
    short: "Stale",
    icon: "⏰",
    className: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  },
  UNSUPPORTED: {
    label: "Unsupported",
    short: "Unsupported",
    icon: "🟡",
    className: "bg-yellow-500/15 text-yellow-200 ring-yellow-500/30",
  },
  UNKNOWN: {
    label: "Unknown",
    short: "Unknown",
    icon: "⚪",
    className: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
  },
};

export function VerdictBadge({
  verdict,
  size = "md",
  corrected = false,
}: {
  verdict: Verdict;
  size?: "sm" | "md";
  /** Human-corrected claims get a distinguishing outline, per the spec. */
  corrected?: boolean;
}) {
  const style = STYLES[verdict];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-medium ring-1 ${style.className} ${
        size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
      } ${corrected ? "ring-2 ring-violet-400/60" : ""}`}
    >
      <span aria-hidden>{style.icon}</span>
      {style.label}
      {corrected ? (
        <span aria-hidden title="Corrected by a human">
          ✏️
        </span>
      ) : null}
    </span>
  );
}

/**
 * The spinner state.
 *
 * Carries the word "Classifying" rather than a bare spinner so the status is
 * available to a screen reader and to anyone watching the video on mute.
 */
export function ClassifyingBadge({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    <output
      aria-live="polite"
      className={`inline-flex items-center gap-1.5 rounded-full bg-sky-500/10 font-medium text-sky-300 ring-1 ring-sky-500/25 ${
        size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
      }`}
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" aria-hidden />
      Classifying…
    </output>
  );
}

export const VERDICT_STYLES = STYLES;
