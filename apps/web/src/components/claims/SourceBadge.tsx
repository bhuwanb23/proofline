import type { InferenceSourceValue } from "@proofline/shared-types";

/**
 * Where a stage actually ran.
 *
 * The value comes from `response.inferenceSource`, never from the requested
 * mode. `PREFER_ON_DEVICE` falls back silently, so a badge driven by the mode
 * would print "On-Device" over a cloud run — a factual lie in exactly the place
 * the submission's credibility lives.
 *
 * The spec settles a real ambiguity here: a card shows ONE source badge (the
 * extraction source), not two. The verdict is always cloud-generated, so a
 * second identical "cloud" chip on every row would be noise that trains the eye
 * to ignore the badge that actually varies.
 */
export function SourceBadge({
  source,
  stage,
  size = "md",
}: {
  source: InferenceSourceValue;
  stage?: string;
  size?: "sm" | "md";
}) {
  const onDevice = source === "on_device";

  return (
    <span
      title={
        onDevice
          ? "Stage 1 ran locally in your browser on Gemini Nano. The input never left this device."
          : "Stage 1 ran in Google's cloud because Gemini Nano was unavailable. It received your diff for this run; nothing is stored."
      }
      className={`inline-flex items-center gap-1.5 rounded-full font-medium ring-1 ${
        onDevice
          ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/25"
          : "bg-sky-500/10 text-sky-300 ring-sky-500/25"
      } ${size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"}`}
    >
      <span aria-hidden>{onDevice ? "🟢" : "☁️"}</span>
      {onDevice ? "On-Device" : "Cloud"}
      {stage ? <span className="opacity-60">· {stage}</span> : null}
    </span>
  );
}

/**
 * Provenance chips for the evidence drawer.
 *
 * Three badges for three layers. Showing them side by side is the clearest way
 * to make the layered architecture legible in a single glance: this number came
 * from Rust, this sentence came from the on-device model, this verdict came
 * from the cloud model.
 */
export function ProvenanceBadge({ kind }: { kind: "wasm" | "on_device" | "cloud" | "human" }) {
  const config = {
    wasm: {
      icon: "⚙️",
      text: "Rust/WASM",
      className: "bg-orange-500/10 text-orange-300 ring-orange-500/25",
    },
    on_device: {
      icon: "🟢",
      text: "On-Device",
      className: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/25",
    },
    cloud: { icon: "☁️", text: "Cloud", className: "bg-sky-500/10 text-sky-300 ring-sky-500/25" },
    human: {
      icon: "✏️",
      text: "Your override",
      className: "bg-violet-500/10 text-violet-300 ring-violet-500/25",
    },
  }[kind];

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ${config.className}`}
    >
      <span aria-hidden>{config.icon}</span>
      {config.text}
    </span>
  );
}
