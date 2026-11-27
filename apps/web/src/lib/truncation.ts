import { type TruncationResult, budgetInputs } from "@proofline/shared-types";

/**
 * Web-facing wrapper around the shared budget logic.
 *
 * The decision tree itself lives in `@proofline/shared-types` so it can be
 * tested without a DOM and reused by any future shell. This file only supplies
 * the browser's configured budget.
 *
 * The 9,000-character figure is the spec's working estimate of the on-device
 * context window. It is a character count, not a token count, because
 * `countTokens` is unusable in hybrid mode — the two tiers tokenise differently,
 * so any number the SDK could give would be wrong for whichever tier ran. A
 * documented character budget is honest; a fabricated token budget is not.
 */

export const DEFAULT_ON_DEVICE_BUDGET_CHARS = 9_000;

export type { TruncationResult };

export interface PreviewInput {
  handoffText: string;
  diffText: string;
  testOutputText: string;
  budgetChars?: number;
}

/** Recomputes the banner state as the user types. Cheap enough to run on every keystroke. */
export function previewBudget(input: PreviewInput): TruncationResult {
  return budgetInputs({
    handoffText: input.handoffText,
    diffText: input.diffText,
    testOutputText: input.testOutputText,
    budgetChars: input.budgetChars ?? DEFAULT_ON_DEVICE_BUDGET_CHARS,
  });
}

/** Human-readable summary for the warning banner. */
export function describeBudget(result: TruncationResult): {
  level: "none" | "warning" | "critical";
  headline: string;
  detail: string;
} {
  if (result.escalationReason === "diff_too_large") {
    return {
      level: "critical",
      headline: "This handoff is too large to read on-device",
      detail:
        "It will be processed in the cloud for this run. Your source leaves the browser, but nothing is stored.",
    };
  }

  if (result.truncated) {
    return {
      level: "warning",
      headline: `Large input (${result.budgetChars.toLocaleString()} char on-device limit)`,
      detail: `${result.omittedLines} line(s) will be trimmed before on-device processing. Absence claims will be capped at UNKNOWN because a truncated diff cannot prove something is missing.`,
    };
  }

  return {
    level: "none",
    headline: "",
    detail: "On-device processing keeps your code private.",
  };
}
