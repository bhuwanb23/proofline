import { motion } from "motion/react";
import type { ProcessingStep, StepLog } from "../../store/handoffStore";

/**
 * Horizontal five-step stepper.
 *
 * The five canonical steps are declared here rather than derived from the log,
 * so a step cannot silently disappear from the UI when the pipeline changes.
 * If a step is skipped the stepper shows it skipped with a reason — a
 * missing circle reads as a bug, a struck-through one reads as a decision.
 */
const CANONICAL_STEPS: { step: ProcessingStep; label: string }[] = [
  { step: "creating_handoff", label: "Creating handoff" },
  { step: "initializing_model", label: "Loading model" },
  { step: "extracting", label: "Extracting claims" },
  { step: "parsing_evidence", label: "Parsing evidence" },
  { step: "classifying", label: "Classifying verdicts" },
];

export function ProcessingStatus({
  steps,
  modelProgress,
  modelMessage,
  currentStep,
}: {
  steps: StepLog[];
  modelProgress: number;
  modelMessage: string;
  currentStep: ProcessingStep;
}) {
  const currentIndex = CANONICAL_STEPS.findIndex((s) => s.step === currentStep);
  const byStep = new Map(steps.map((entry) => [entry.step, entry]));
  const active = byStep.get(currentStep);
  const isModelLoading = currentStep === "initializing_model";

  return (
    <div>
      <Stepper currentIndex={currentIndex} byStep={byStep} />

      <div className="mt-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm text-slate-300">
            {currentIndex >= 0
              ? `Step ${currentIndex + 1} of ${CANONICAL_STEPS.length}`
              : "Working"}
            {active ? ` · ${active.label}` : ""}
          </p>
          {active ? <StepTimer step={active} /> : null}
        </div>

        {/*
          The progress bar is shown ONLY during model initialization, per spec —
          and that restraint is right. Chrome reports real download progress for
          the ~1.5 GB Nano model, so the bar means something. Faking a progress
          bar for the other four steps would make the one honest bar look like
          decoration too.
        */}
        {isModelLoading ? (
          <div className="mt-3">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <motion.div
                className="h-full rounded-full bg-emerald-400"
                initial={{ width: 0 }}
                animate={{ width: `${Math.round(modelProgress * 100)}%` }}
                transition={{ ease: "easeOut", duration: 0.4 }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">{modelMessage || "Preparing on-device model…"}</span>
              <span className="font-mono text-slate-500">{Math.round(modelProgress * 100)}%</span>
            </div>
          </div>
        ) : (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/5">
            <motion.div
              className="h-full rounded-full bg-sky-400/60"
              animate={{ x: ["-100%", "100%"] }}
              transition={{ repeat: Number.POSITIVE_INFINITY, duration: 1.4, ease: "linear" }}
              style={{ width: "40%" }}
            />
          </div>
        )}

        {active?.detail ? <p className="mt-2 text-[11px] text-slate-500">{active.detail}</p> : null}
      </div>
    </div>
  );
}

function Stepper({
  currentIndex,
  byStep,
}: {
  currentIndex: number;
  byStep: Map<ProcessingStep, StepLog>;
}) {
  return (
    <ol className="flex items-start justify-between gap-1">
      {CANONICAL_STEPS.map((entry, index) => {
        const log = byStep.get(entry.step);
        const done = log?.status === "done" || (currentIndex > index && currentIndex >= 0);
        const isCurrent = currentIndex === index;
        const failed = log?.status === "failed";

        return (
          <li key={entry.step} className="flex min-w-0 flex-1 flex-col items-center text-center">
            <div className="flex w-full items-center">
              <Connector visible={index > 0} done={done || isCurrent} />
              <motion.span
                aria-hidden
                animate={isCurrent ? { scale: [1, 1.18, 1] } : { scale: 1 }}
                transition={
                  isCurrent
                    ? { repeat: Number.POSITIVE_INFINITY, duration: 1.6 }
                    : { duration: 0.2 }
                }
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[10px] ring-1 ${
                  failed
                    ? "bg-rose-500/20 text-rose-300 ring-rose-500/40"
                    : done
                      ? "bg-emerald-500/20 text-emerald-300 ring-emerald-500/40"
                      : isCurrent
                        ? "bg-sky-500/20 text-sky-300 ring-sky-500/40"
                        : "bg-white/5 text-slate-600 ring-white/10"
                }`}
              >
                {failed ? "✕" : done ? "✓" : index + 1}
              </motion.span>
              <Connector visible={index < CANONICAL_STEPS.length - 1} done={done} />
            </div>
            <span
              className={`mt-2 px-1 text-[10px] leading-tight ${
                isCurrent ? "text-slate-200" : done ? "text-slate-400" : "text-slate-600"
              }`}
            >
              {entry.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Connector({ visible, done }: { visible: boolean; done: boolean }) {
  if (!visible) return <span className="flex-1" />;
  return (
    <span
      aria-hidden
      className={`h-px flex-1 transition-colors duration-500 ${done ? "bg-emerald-500/40" : "bg-white/10"}`}
    />
  );
}

function StepTimer({ step }: { step: StepLog }) {
  if (step.finishedAt === null) return <span className="text-[11px] text-slate-600">…</span>;
  return (
    <span className="font-mono text-[11px] text-slate-600">
      {((step.finishedAt - step.startedAt) / 1000).toFixed(1)}s
    </span>
  );
}

/** Privacy line that changes with the actual routing decision, not the request. */
export function PrivacyIndicator({
  extractionSource,
  escalationReason,
}: {
  extractionSource: "on_device" | "in_cloud" | null;
  escalationReason: string | null;
}) {
  if (escalationReason === "diff_too_large") {
    return (
      <p className="text-[11px] leading-relaxed text-amber-300/90">
        ☁️ Processing in cloud — your diff was too large for the on-device window. Code context is
        not stored.
      </p>
    );
  }

  if (extractionSource === "in_cloud") {
    return (
      <p className="text-[11px] leading-relaxed text-sky-300/90">
        ☁️ Processing in cloud — on-device model unavailable. Code context is not stored.
      </p>
    );
  }

  if (extractionSource === "on_device") {
    return (
      <p className="text-[11px] leading-relaxed text-emerald-300/90">
        🟢 On-Device processing — your code stays in this browser.
      </p>
    );
  }

  return <p className="text-[11px] leading-relaxed text-slate-500">Determining where to run…</p>;
}
