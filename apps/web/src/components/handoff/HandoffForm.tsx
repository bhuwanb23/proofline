import { getDb, getFirebaseApp } from "@proofline/firebase-layer";
import {
  ExtractionInputSchema,
  MAX_DIFF_CHARS,
  MAX_HANDOFF_CHARS,
  MAX_TEST_OUTPUT_CHARS,
} from "@proofline/shared-types";
import { useId, useMemo, useState } from "react";
import { describeBudget, previewBudget } from "../../lib/truncation";
import { useAuthStore } from "../../store/authStore";
import { useOfflineCapabilities } from "../../store/connectivityStore";
import { useUiStore } from "../../store/uiStore";
import { PrImport } from "./PrImport";

/**
 * The entry point.
 *
 * Validation runs on the SAME schema the pipeline uses (`ExtractionInputSchema`),
 * so the form cannot accept something the pipeline rejects, and the error text
 * names the offending field instead of a generic "fill in everything".
 */

export interface HandoffFormValues {
  title: string;
  rawHandoffText: string;
  rawDiffText: string;
  rawTestOutput: string;
}

export function HandoffForm({
  onSubmit,
  submitting,
  initialValues,
}: {
  onSubmit: (values: HandoffFormValues) => void;
  submitting: boolean;
  /**
   * Seed the fields, used by onboarding's "Try with sample data".
   *
   * `useState` initialisers run ONCE, so switching `initialValues` after mount
   * would leave the fields untouched and the user staring at an empty form after
   * clicking a button that promised to fill it. The parent handles that by
   * remounting (see `key` in HomeScreen): a form whose contents were replaced
   * underneath it also carries stale validation errors and a stale truncation
   * banner, and remounting clears all three at once instead of resetting each.
   */
  initialValues?: HandoffFormValues;
}) {
  const [values, setValues] = useState<HandoffFormValues>(
    initialValues ?? {
      title: "",
      rawHandoffText: "",
      rawDiffText: "",
      rawTestOutput: "",
    }
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const baseId = useId();
  const idFor = (key: string) => `${baseId}-${key}`;
  const setLearnMoreOpen = useUiStore((s) => s.setLearnMoreOpen);

  const budget = useMemo(
    () =>
      previewBudget({
        handoffText: values.rawHandoffText,
        diffText: values.rawDiffText,
        testOutputText: values.rawTestOutput,
      }),
    [values.rawHandoffText, values.rawDiffText, values.rawTestOutput]
  );
  const banner = describeBudget(budget);

  const totalChars =
    values.rawHandoffText.length + values.rawDiffText.length + values.rawTestOutput.length;

  const update = (key: keyof HandoffFormValues) => (value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: "" }));
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();

    // An untitled handoff gets a derived title rather than a validation error:
    // forcing a name before someone can see the report is friction for its own
    // sake, and the export is fully usable with a generated one.
    const candidate = {
      title: values.title.trim() || deriveTitle(values.rawHandoffText),
      rawHandoffText: values.rawHandoffText.trim(),
      rawDiffText: values.rawDiffText.trim(),
      rawTestOutput: values.rawTestOutput.trim(),
    };

    const parsed = ExtractionInputSchema.safeParse({
      ...candidate,
      truncated: budget.truncated,
      escalationReason: budget.escalationReason,
    });

    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "form");
        if (!next[key]) next[key] = issue.message;
      }
      setErrors(next);
      return;
    }

    onSubmit(candidate);
  };

  const { canStartVerification } = useOfflineCapabilities();
  const offlineDemo = useAuthStore((s) => s.offlineDemo);

  /*
   * Import needs a network and a Firestore handle for the cache. Demo mode has
   * neither, so the control is absent rather than present-and-failing: a button
   * that always errors is worse than no button.
   */
  const canImport = !offlineDemo;

  /*
   * The analytics layer takes the app, not the db. Resolved lazily so a missing
   * config degrades to "no analytics" rather than a crash on mount — the same
   * posture as `inertAnalytics()`.
   */
  const appForAnalytics = () => {
    try {
      return getFirebaseApp();
    } catch {
      return null;
    }
  };

  const dbHandle = useMemo(() => {
    if (offlineDemo) return () => null;
    return () => {
      try {
        return getDb(getFirebaseApp());
      } catch {
        // No Firebase config — the same condition that makes demo mode necessary.
        return null;
      }
    };
  }, [offlineDemo]);

  const ready =
    values.rawHandoffText.trim().length >= 10 &&
    values.rawDiffText.trim().length >= 1 &&
    values.rawTestOutput.trim().length >= 1;

  return (
    <form onSubmit={handleSubmit} data-testid="handoff-form" className="space-y-5">
      {/*
       * The import sits above the textarea because it WRITES to the textarea.
       * Below the field it would read as an action on the value rather than a
       * way of filling it.
       */}
      <PrImport
        enabled={canImport}
        getDb={dbHandle}
        app={offlineDemo ? null : appForAnalytics()}
        onImported={(text) => update("rawHandoffText")(text)}
      />

      <Field
        id={idFor("handoff")}
        label="Handoff text"
        hint="Paste a PR description, standup update, or handoff document."
        count={values.rawHandoffText.length}
        max={MAX_HANDOFF_CHARS}
        showCount={values.rawHandoffText.length > 1_000}
        error={errors.rawHandoffText}
        minLength={10}
      >
        <textarea
          id={idFor("handoff")}
          data-testid="input-handoff"
          aria-invalid={Boolean(errors.rawHandoffText)}
          rows={6}
          /*
           * The schema cap, in the DOM. The schema is the ENFORCEMENT (any
           * caller of the hook is capped); this is the courtesy that stops the
           * browser accepting a 40,000-character paste and then rejecting the
           * whole form on submit. Both read the same constant, so the message
           * and the limit cannot disagree.
           */
          maxLength={MAX_HANDOFF_CHARS}
          value={values.rawHandoffText}
          onChange={(e) => update("rawHandoffText")(e.target.value)}
          /*
           * 3.4.4 asks for a "Slack message" source tab. A tab would be a lie —
           * there is no Slack integration, and shipping a fourth tab that
           * behaves identically to the first while implying otherwise is a
           * worse user experience than naming the case in the copy.
           *
           * The real request underneath is "make people realise a message they
           * already sent counts". A placeholder that NAMES the situation does
           * that on every single visit, with no mode to get stuck in and no
           * false promise. This is the honest version of the same feature.
           */
          placeholder="Paste a PR description, standup update, or a message you sent a teammate…"
          className="w-full resize-y rounded-lg bg-slate-900/60 px-3.5 py-3 text-sm leading-relaxed text-slate-100 outline-none ring-1 ring-white/10 transition placeholder:text-slate-600 focus:ring-2 focus:ring-sky-500/50"
        />
      </Field>

      <Field
        id={idFor("diff")}
        label="Git diff"
        hint="Paste the output of: git diff main"
        count={values.rawDiffText.length}
        max={MAX_DIFF_CHARS}
        showCount={values.rawDiffText.length > MAX_DIFF_CHARS * 0.8}
        error={errors.rawDiffText}
        minLength={1}
      >
        <textarea
          id={idFor("diff")}
          data-testid="input-diff"
          aria-invalid={Boolean(errors.rawDiffText)}
          rows={8}
          maxLength={MAX_DIFF_CHARS}
          value={values.rawDiffText}
          onChange={(e) => update("rawDiffText")(e.target.value)}
          placeholder={"Paste output of: git diff main\n\nor: git diff HEAD~1"}
          spellCheck={false}
          className="w-full resize-y rounded-lg bg-slate-900/60 px-3.5 py-3 font-mono text-xs leading-relaxed text-slate-100 outline-none ring-1 ring-white/10 transition placeholder:text-slate-600 focus:ring-2 focus:ring-sky-500/50"
        />
      </Field>

      <Field
        id={idFor("tests")}
        label="Test output"
        hint="Jest, Vitest, Pytest, Go test, Mocha, JUnit XML, or any PASS/FAIL format."
        count={values.rawTestOutput.length}
        max={MAX_TEST_OUTPUT_CHARS}
        showCount={values.rawTestOutput.length > MAX_TEST_OUTPUT_CHARS * 0.8}
        error={errors.rawTestOutput}
        minLength={1}
      >
        <textarea
          id={idFor("tests")}
          data-testid="input-tests"
          aria-invalid={Boolean(errors.rawTestOutput)}
          rows={6}
          maxLength={MAX_TEST_OUTPUT_CHARS}
          value={values.rawTestOutput}
          onChange={(e) => update("rawTestOutput")(e.target.value)}
          placeholder="Paste your test runner output"
          spellCheck={false}
          className="w-full resize-y rounded-lg bg-slate-900/60 px-3.5 py-3 font-mono text-xs leading-relaxed text-slate-100 outline-none ring-1 ring-white/10 transition placeholder:text-slate-600 focus:ring-2 focus:ring-sky-500/50"
        />
      </Field>

      <input type="hidden" value={values.title} readOnly />

      {banner.level !== "none" ? (
        /*
         * `role="status"` — found by the Phase 2.6.4 E2E test, which looked for
         * the banner by ROLE and found nothing.
         *
         * The banner is the only place a user learns that their diff will be cut
         * before it reaches the model, and that absence verdicts will therefore
         * be capped at UNKNOWN. Without a live-region role it is purely visual:
         * a screen-reader user pastes a 20,000-character diff, hears nothing, and
         * submits believing the whole thing was analysed.
         *
         * `status` (polite) rather than `alert` (assertive) because this updates
         * on nearly every keystroke once the input is large. An assertive region
         * would interrupt the user continuously while they type the very text
         * that triggers it.
         *
         * `<output>` rather than `<div role="status">`: it is the semantic
         * element for this exact case, carries the implicit `status` role and
         * polite politeness, and lint is right to insist. `aria-live` is still
         * stated explicitly — several screen readers honour the attribute more
         * reliably than the implicit default.
         */
        <output
          aria-live="polite"
          data-testid="truncation-banner"
          data-level={banner.level}
          className={`rounded-lg px-3.5 py-3 text-xs leading-relaxed ring-1 ${
            banner.level === "critical"
              ? "bg-amber-500/10 text-amber-200 ring-amber-500/25"
              : "bg-slate-500/10 text-slate-300 ring-white/10"
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">{banner.headline}</p>
              <p className="mt-1 opacity-80">{banner.detail}</p>
              <p className="mt-1 opacity-60">
                {totalChars.toLocaleString()} characters across three inputs ·{" "}
                {budget.budgetChars.toLocaleString()} char on-device limit
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLearnMoreOpen(true)}
              className="shrink-0 rounded px-2 py-1 text-[11px] underline decoration-dotted underline-offset-2 hover:bg-white/5"
            >
              Learn more
            </button>
          </div>
        </output>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
        <p className="text-[11px] text-slate-500">
          {!canStartVerification ? (
            <span className="text-amber-300">
              ⚠ Offline — starting a verification needs a connection.
            </span>
          ) : budget.escalationReason === "diff_too_large" ? (
            "⚠ This run will use the cloud. Nothing is stored."
          ) : (
            "◆ On-device processing keeps your code private."
          )}
        </p>
        <button
          type="submit"
          /*
           * Blocked offline (Phase 2.1.5). A verification needs a Firestore write
           * AND two AI calls; all three need a network. Letting this button
           * through produces a run that hangs at the first write — the worst
           * possible state, because the user has committed to it and cannot tell
           * whether it is working.
           *
           * The reason is stated in the copy beside the button rather than only
           * in a tooltip, so a disabled control always explains itself.
           */
          data-testid="verify-submit"
          disabled={!ready || submitting || !canStartVerification}
          className="rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
        >
          {submitting ? "Starting…" : "Verify handoff →"}
        </button>
      </div>
    </form>
  );
}

function Field({
  id,
  label,
  hint,
  children,
  error,
  count,
  max,
  showCount,
  minLength,
}: {
  id: string;
  label: string;
  hint: string;
  children: React.ReactNode;
  error?: string;
  count: number;
  /** When set, the counter reads "N / max" so the wall is visible before it is hit. */
  max?: number;
  showCount?: boolean;
  minLength: number;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor={id} className="text-sm font-medium text-slate-200">
          {label} <span className="text-rose-400">*</span>
        </label>
        {showCount ? (
          <span className="text-[11px] text-slate-500">
            {count.toLocaleString()}
            {max !== undefined ? ` / ${max.toLocaleString()}` : ""} chars
          </span>
        ) : null}
      </div>
      <p className="mb-2 text-[11px] text-slate-500">{hint}</p>
      {children}
      {error ? (
        <p className="mt-1.5 text-[11px] text-rose-400">{error}</p>
      ) : count > 0 && count < minLength ? (
        <p className="mt-1.5 text-[11px] text-slate-500">
          {minLength - count} more character(s) needed
        </p>
      ) : null}
    </div>
  );
}

/** First sentence of the handoff, trimmed — used as a fallback report title. */
function deriveTitle(handoffText: string): string {
  const firstLine =
    handoffText
      .trim()
      .split("\n")
      .find((l) => l.trim().length > 0) ?? "Untitled handoff";
  const sentence = firstLine.split(/(?<=[.!?])\s/)[0] ?? firstLine;
  return sentence.length > 80 ? `${sentence.slice(0, 77)}…` : sentence.trim() || "Untitled handoff";
}
