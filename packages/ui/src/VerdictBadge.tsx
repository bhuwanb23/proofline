import type { Verdict } from "@proofline/shared-types";
import { color, radius, space } from "./tokens";

const META: Record<Verdict, { glyph: string; label: string; tone: string }> = {
  SUPPORTED: { glyph: "✓", label: "Supported", tone: color.supported },
  CONTRADICTED: { glyph: "✕", label: "Contradicted", tone: color.contradicted },
  STALE: { glyph: "◷", label: "Stale", tone: color.stale },
  UNSUPPORTED: { glyph: "○", label: "Unsupported", tone: color.unsupported },
  UNKNOWN: { glyph: "?", label: "Unknown", tone: color.unknown },
};

export interface VerdictBadgeProps {
  verdict: Verdict;
  /** Shown struck-through beside the verdict when a human disagreed. */
  overriddenFrom?: Verdict;
}

export function VerdictBadge({ verdict, overriddenFrom }: VerdictBadgeProps) {
  const meta = META[verdict];
  const sup = overriddenFrom ? META[overriddenFrom] : null;

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: space.sm,
        padding: `${space.xs}px ${space.md}px`,
        borderRadius: radius.pill,
        border: `1px solid ${meta.tone}55`,
        background: `${meta.tone}14`,
        color: meta.tone,
        fontSize: 13,
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
      title={sup ? `Originally classified ${sup.label}; corrected by a human.` : undefined}
    >
      <span aria-hidden="true">{meta.glyph}</span>
      {meta.label}
      {sup && (
        <span
          style={{
            color: color.muted,
            fontWeight: 400,
            textDecoration: "line-through",
            marginLeft: space.xs,
          }}
        >
          {sup.label}
        </span>
      )}
    </span>
  );
}
