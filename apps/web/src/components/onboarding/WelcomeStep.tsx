import { motion } from "motion/react";
import { useState } from "react";
import type { OnboardingPath } from "../../lib/onboarding/state";
import { CheckGlyph, CrossGlyph, DotGlyph, WaveGlyph } from "./VerdictGlyph";

/**
 * Step 1 of 3 — the first screen a new beta user sees.
 *
 * WHAT IT IS TRYING TO DO
 *
 * Not to explain the product. To get a first real run started in under thirty
 * seconds. Every paragraph on this screen is a tax on that, so there are three
 * short ones and no more.
 *
 * WHY "SAMPLE FIRST" IS THE DEFAULT
 *
 * The user's own handoff is the thing that eventually produces the aha moment,
 * so it is tempting to push them straight at it. But the first run is also the
 * slowest — model download, cold cache, and a diff they may have copied
 * incompletely. A user whose first experience is a two-minute wait and a
 * parse error does not come back for a second run.
 *
 * The sample makes the machine's behaviour legible in a minute, then the closing
 * message sends them at their own data with a reason to expect it works.
 */
export function WelcomeStep({
  onChoose,
  onSkip,
}: {
  onChoose: (path: OnboardingPath) => void;
  onSkip: () => void;
}) {
  const [choice, setChoice] = useState<OnboardingPath | null>(null);

  return (
    <motion.div
      data-testid="onboarding-welcome"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="mx-auto max-w-2xl"
    >
      <p className="text-[11px] font-medium tracking-wider text-slate-500 uppercase">
        Step 1 of 3 · What is Proofline?
      </p>

      <h1 className="mt-3 flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-slate-100">
        <WaveGlyph className="h-6 w-6 shrink-0" />
        Welcome to Proofline
      </h1>

      <p className="mt-4 text-[15px] leading-relaxed text-slate-300">
        Proofline fact-checks developer handoffs — PR descriptions, standup notes, transition docs —
        against your actual git diff and test output.
      </p>

      <p className="mt-4 text-sm text-slate-400">It tells you which claims are:</p>
      <ul className="mt-2 space-y-1.5 text-sm">
        {/*
          Drawn glyphs, not emoji — see VerdictGlyph.tsx. The three marks are the
          whole content of this list; empty boxes would leave three identical
          lines and nothing for the step-3 tour to attach its colour language to.
        */}
        <li className="flex items-center gap-2 text-slate-300">
          <CheckGlyph className="h-4 w-4 shrink-0" />{" "}
          <strong className="font-medium">SUPPORTED</strong>
          <span className="text-slate-500">by evidence</span>
        </li>
        <li className="flex items-center gap-2 text-slate-300">
          <CrossGlyph className="h-4 w-4 shrink-0" />{" "}
          <strong className="font-medium">CONTRADICTED</strong>
          <span className="text-slate-500">by evidence</span>
        </li>
        <li className="flex items-center gap-2 text-slate-300">
          <DotGlyph className="h-4 w-4 shrink-0" />{" "}
          <strong className="font-medium">UNSUPPORTED</strong>
          <span className="text-slate-500">no evidence found</span>
        </li>
      </ul>

      <p className="mt-5 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 text-[13px] leading-relaxed text-emerald-200/90">
        Your code stays in your browser. On-device AI reads your diff and tests — cloud AI does the
        semantic reasoning over abstracted summaries only.
      </p>

      {/*
        The recommendation is stated as a recommendation, not a gate.
        Disabling "use my own data" would be the obvious way to steer people at
        the sample, and it would be wrong: the whole point of the beta is teams
        verifying their own work, and a user who already has a diff open in
        another tab should not be stopped from pasting it.
      */}
      <p className="mt-6 text-[13px] text-slate-400">
        <strong className="font-medium text-slate-300">Start with sample data first</strong> — it
        takes 60 seconds and shows you exactly what Proofline does.
      </p>

      <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
        <button
          type="button"
          data-testid="onboarding-sample"
          onClick={() => {
            setChoice("sample");
            onChoose("sample");
          }}
          disabled={choice !== null}
          className="rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-sky-400 disabled:opacity-60"
        >
          {choice === "sample" ? "Starting…" : "Try with sample data →"}
        </button>
        <button
          type="button"
          data-testid="onboarding-own-data"
          onClick={() => {
            setChoice("own_data");
            onChoose("own_data");
          }}
          disabled={choice !== null}
          className="rounded-lg border border-white/15 px-5 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-white/5 disabled:opacity-60"
        >
          Use my own data
        </button>
      </div>

      <button
        type="button"
        data-testid="onboarding-skip-welcome"
        onClick={onSkip}
        className="mt-5 text-xs text-slate-500 underline decoration-dotted underline-offset-2 hover:text-slate-400"
      >
        Skip the tour
      </button>
    </motion.div>
  );
}
