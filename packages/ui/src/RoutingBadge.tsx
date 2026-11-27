import type { RoutingBadge as RoutingBadgeValue } from "@proofline/shared-types";
import { color, radius, space } from "./tokens";

/**
 * The badge that makes hybrid inference visible.
 *
 * Deliberately distinguishes four *cloud* variants rather than one, because
 * "we fell back to cloud and uploaded your source without asking" is a
 * materially different claim from "we fell back and redacted first". Collapsing
 * them would make the product's central privacy promise unfalsifiable — and an
 * unfalsifiable promise is worth nothing.
 */
const META: Record<RoutingBadgeValue, { label: string; tone: string; hint: string }> = {
  on_device: {
    label: "On-Device",
    tone: color.onDevice,
    hint: "Inference ran locally. Raw source never left this browser.",
  },
  cloud: {
    label: "Cloud",
    tone: color.cloud,
    hint: "Ran in the cloud. Received abstracted evidence only — no raw source.",
  },
  cloud_redacted: {
    label: "Cloud (redacted)",
    tone: color.cloud,
    hint: "No local model was available. Input was redacted before it was sent.",
  },
  cloud_unredacted: {
    label: "Cloud (unredacted)",
    tone: color.contradicted,
    hint: "No local model was available and raw source was sent on explicit consent.",
  },
  blocked: {
    label: "Blocked",
    tone: color.blocked,
    hint: "Strict mode: refused to run rather than send source to the cloud.",
  },
};

export interface RoutingBadgeProps {
  value: RoutingBadgeValue;
  /** Show the one-line explanation under the badge. */
  withHint?: boolean;
}

export function RoutingBadge({ value, withHint = false }: RoutingBadgeProps) {
  const meta = META[value];
  const isLocal = value === "on_device";

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 2 }} title={meta.hint}>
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
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: "0.02em",
          whiteSpace: "nowrap",
        }}
      >
        <span aria-hidden="true">{isLocal ? "◉" : "☁"}</span>
        {meta.label}
      </span>
      {withHint && (
        <span style={{ fontSize: 11, color: color.muted, maxWidth: 320 }}>{meta.hint}</span>
      )}
    </span>
  );
}
