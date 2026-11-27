/**
 * Design tokens. Deliberately plain objects with no CSS-in-JS dependency —
 * Phase 1 can map these onto Tailwind theme values or CSS custom properties
 * without rewriting components.
 */

export const color = {
  bg: "#0b0f19",
  panel: "#121826",
  line: "#1f2937",
  text: "#f4f6fb",
  muted: "#8b96ab",

  supported: "#3ddc97",
  contradicted: "#f2545b",
  stale: "#7c9cff",
  unsupported: "#f5a524",
  unknown: "#8b96ab",

  onDevice: "#3ddc97",
  cloud: "#f5a524",
  deterministic: "#7c9cff",
  blocked: "#f2545b",
} as const;

export const radius = { sm: 6, md: 10, pill: 999 } as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 18, xl: 28 } as const;
