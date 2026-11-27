import type { StepLog } from "../../store/handoffStore";

const ICONS: Record<StepLog["status"], string> = {
  pending: "○",
  active: "◐",
  done: "●",
  failed: "✕",
  skipped: "—",
};

const COLORS: Record<StepLog["status"], string> = {
  pending: "text-slate-600",
  active: "text-sky-400 animate-pulse",
  done: "text-emerald-400",
  failed: "text-rose-400",
  skipped: "text-slate-600",
};

/**
 * Step-by-step progress.
 *
 * Every step is listed from the start, including ones not yet reached, so the
 * user can see the shape of the work instead of watching an indeterminate
 * spinner. A spinner that resolves into "done" tells the user nothing about
 * what happened; this tells them the model loaded, the parser ran, and which
 * tier each stage used.
 */
export function ProcessingStatus({
  steps,
  modelProgress,
  modelMessage,
  currentStep,
}: {
  steps: StepLog[];
  modelProgress: number;
  modelMessage: string;
  currentStep: string;
}) {
  return (
    <div className="space-y-1">
      {steps.map((step) => {
        const duration =
          step.finishedAt !== null
            ? `${((step.finishedAt - step.startedAt) / 1000).toFixed(1)}s`
            : null;
        const isInitializing = step.step === "initializing_model" && step.status === "active";

        return (
          <div key={`${step.step}-${step.startedAt}`} className="py-1.5">
            <div className="flex items-start gap-3">
              <span
                className={`mt-0.5 w-4 shrink-0 text-center text-xs ${COLORS[step.status]}`}
                aria-hidden
              >
                {ICONS[step.status]}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span
                    className={`text-sm ${
                      step.status === "pending" ? "text-slate-600" : "text-slate-200"
                    }`}
                  >
                    {step.label}
                  </span>
                  {duration ? (
                    <span className="shrink-0 font-mono text-[11px] text-slate-600">
                      {duration}
                    </span>
                  ) : null}
                </div>

                {step.detail ? (
                  <p className="mt-0.5 text-[11px] text-slate-500">{step.detail}</p>
                ) : null}

                {isInitializing ? (
                  <div className="mt-2">
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-sky-400 transition-[width] duration-300"
                        style={{ width: `${Math.round(modelProgress * 100)}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {modelMessage || "Preparing on-device model…"}
                    </p>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}

      {steps.length === 0 ? (
        <p className="text-sm text-slate-500">Starting ({currentStep})…</p>
      ) : null}
    </div>
  );
}
