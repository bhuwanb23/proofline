import type { InferenceSourceValue } from "@proofline/shared-types";

/**
 * Where a stage actually ran.
 *
 * The value is read from `response.inferenceSource`, never inferred from the
 * requested mode. `PREFER_ON_DEVICE` falls back silently, so a badge driven by
 * the mode would claim "On-Device" on a cloud run — a lie in exactly the place
 * the whole submission stakes its credibility.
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
          ? "This ran locally in your browser using Gemini Nano. The input never left this device."
          : "This ran in Google's cloud. It received only the abstracted claim and parser-minted evidence — never your source code."
      }
      className={`inline-flex items-center gap-1.5 rounded-full font-medium ring-1 ${
        onDevice
          ? "bg-sky-500/10 text-sky-300 ring-sky-500/30"
          : "bg-indigo-500/10 text-indigo-300 ring-indigo-500/30"
      } ${size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"}`}
    >
      <span aria-hidden>{onDevice ? "◆" : "☁"}</span>
      {onDevice ? "On-Device" : "Cloud"}
      {stage ? <span className="opacity-60">· {stage}</span> : null}
    </span>
  );
}
