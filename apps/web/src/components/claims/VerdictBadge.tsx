import type { Verdict } from "@proofline/shared-types";

/**
 * Verdict badge.
 *
 * Colour is never the only signal — every badge carries an icon and a word.
 * Roughly 1 in 12 men has a colour vision deficiency, and a report where
 * "Supported" and "Contradicted" differ only by green versus red is a report
 * some readers cannot use at all.
 */

const STYLES: Record<Verdict, { label: string; icon: string; className: string }> = {
  SUPPORTED: {
    label: "Supported",
    icon: "✓",
    className: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/30",
  },
  CONTRADICTED: {
    label: "Contradicted",
    icon: "✕",
    className: "bg-rose-500/10 text-rose-300 ring-rose-500/30",
  },
  STALE: {
    label: "Stale",
    icon: "◷",
    className: "bg-amber-500/10 text-amber-300 ring-amber-500/30",
  },
  UNSUPPORTED: {
    label: "Unsupported",
    icon: "○",
    className: "bg-slate-500/10 text-slate-300 ring-slate-500/30",
  },
  UNKNOWN: {
    label: "Unknown",
    icon: "?",
    className: "bg-violet-500/10 text-violet-300 ring-violet-500/30",
  },
};

export function VerdictBadge({ verdict, size = "md" }: { verdict: Verdict; size?: "sm" | "md" }) {
  const style = STYLES[verdict];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full ring-1 font-medium ${style.className} ${
        size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
      }`}
    >
      <span aria-hidden>{style.icon}</span>
      {style.label}
    </span>
  );
}

export function ClassifyingBadge() {
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-white/5 px-2.5 py-1 text-xs text-slate-400 ring-1 ring-white/10">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-400" aria-hidden />
      Classifying
    </span>
  );
}
