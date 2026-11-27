import type { ErrorCode } from "./errors";

/**
 * Pre-flight input validation (Phase 2.1, category A).
 *
 * The spec's rule: **never escalate to AI if the input is clearly invalid.**
 *
 * Phase 1 validated with zod — presence, length, non-empty — and then sent
 * whatever survived to Gemini Nano. That wastes a model download and a cloud
 * call on input that cannot possibly produce a verdict, and it produces a
 * confusing outcome: the model dutifully extracts claims from a README pasted
 * into the diff field.
 *
 * This module answers one question: *is this input worth a model call?* It
 * returns blocking problems (which stop the run) and advisory notes (which the
 * drawer shows but which do not stop anything). Advisory notes matter: a diff
 * the parser could not read is not a reason to refuse, because the handoff and
 * test output may still settle every claim.
 *
 * Pure. No Firebase, no DOM.
 */

export type InputField = "handoff" | "diff" | "testOutput";

export interface InputIssue {
  field: InputField;
  code: ErrorCode;
  /** True when this should stop the submit; false when it is a drawer note. */
  blocking: boolean;
}

export interface InputValidation {
  /** Non-empty means the form should not submit. */
  blocking: InputIssue[];
  /** Shown in the drawer after the run; never blocks. */
  advisory: InputIssue[];
  /** True when at least one field could plausibly support a verdict. */
  worthProcessing: boolean;
}

/** Below this, a handoff cannot contain a checkable statement. */
export const MIN_HANDOFF_CHARS = 10;

/**
 * Verdict-shaped verbs and status words.
 *
 * Deliberately broad and cheap. A handoff that contains none of these is almost
 * certainly a greeting, a pasted stack trace, or a question — and a model asked
 * to extract claims from it will invent something rather than return nothing,
 * which is the failure mode that makes the tool untrustworthy.
 */
const CLAIMISH =
  /\b(pass(?:ed|ing|es)?|fail(?:ed|ing|s)?|complete(?:d)?|done|finished|implement(?:ed)?|add(?:ed)?|fix(?:ed)?|refactor(?:ed)?|update(?:d)?|remove(?:d)?|delet(?:ed)?|ready|ship(?:ped)?|deploy(?:ed)?|merg(?:ed|e)|review(?:ed)?|approv(?:ed)?|test(?:s|ed|ing)?|cover(?:ed|age)?|work(?:s|ing)?|support(?:s|ed)?|migrat(?:ed|e)|bump(?:ed)?|now|no longer|should|must|will|can(?:not|'t)?|all|every|none|zero|no)\b/i;

export function validateInputs(input: {
  handoffText: string;
  diffText: string;
  testOutputText: string;
}): InputValidation {
  const blocking: InputIssue[] = [];
  const advisory: InputIssue[] = [];

  /* ---------------- handoff: the only hard requirement -------------- */
  const handoff = input.handoffText.trim();
  if (handoff.length === 0) {
    blocking.push({ field: "handoff", code: "input_empty_handoff", blocking: true });
  } else if (handoff.length < MIN_HANDOFF_CHARS) {
    blocking.push({ field: "handoff", code: "input_handoff_too_short", blocking: true });
  } else if (!CLAIMISH.test(handoff)) {
    /*
     * NOT blocking, and that is a deliberate reversal of the obvious choice.
     *
     * A regex cannot decide whether prose contains a checkable claim; it can only
     * suspect it does not. Blocking on that suspicion would refuse a valid
     * handoff written in an unusual register ("Auth is green, shipping it") and
     * the user has no way to argue with a regex. The model gets one shot, and
     * `ai_response_no_claims` handles the false negative with a message that
     * gives examples. The cost of the false negative is one wasted cloud call;
     * the cost of blocking is an unusable product.
     */
    advisory.push({ field: "handoff", code: "input_handoff_too_short", blocking: false });
  }

  /* ---------------- diff -------------------------------------------- */
  const diff = input.diffText.trim();
  if (diff.length === 0) {
    advisory.push({ field: "diff", code: "input_no_diff", blocking: false });
  } else {
    const diffShape = classifyDiffShape(diff);
    if (diffShape === "not_a_diff") {
      advisory.push({ field: "diff", code: "input_diff_not_a_diff", blocking: false });
    } else if (diffShape === "context") {
      advisory.push({ field: "diff", code: "input_diff_context_format", blocking: false });
    } else if (diffShape === "huge") {
      advisory.push({ field: "diff", code: "input_diff_too_large", blocking: false });
    }
  }

  /* ---------------- test output ------------------------------------- */
  const tests = input.testOutputText.trim();
  if (tests.length === 0) {
    advisory.push({ field: "testOutput", code: "input_test_output_empty", blocking: false });
  } else if (!/\d/.test(tests) && !/pass|fail|ok\b/i.test(tests)) {
    // Something was pasted, but there is no count and no verdict word in it.
    advisory.push({
      field: "testOutput",
      code: "input_test_output_unrecognized",
      blocking: false,
    });
  }

  /*
   * `worthProcessing` is true whenever the handoff is usable. The diff and test
   * output are evidence for claims, not claims themselves — a user who pastes
   * only a handoff should still get verdicts (all of them UNSUPPORTED or
   * UNKNOWN), because "you have no evidence for any of this" is a genuine and
   * useful answer.
   */
  const worthProcessing = blocking.length === 0;

  return { blocking, advisory, worthProcessing };
}

export type DiffShape = "unified" | "github_pr" | "context" | "binary" | "not_a_diff" | "huge";

/**
 * A cheap structural guess, deliberately not a full parse.
 *
 * This runs on every keystroke in the form (via the preview), so it must be O(n)
 * with a small constant and no allocation. The authoritative answer comes from
 * `parseDiff`, which runs once at submit; this only decides what to tell the user
 * while they type.
 */
export function classifyDiffShape(diff: string): DiffShape {
  if (diff.length > 2_000_000) return "huge";
  if (/^\*\*\* .+$/m.test(diff) && /\*{15,}/m.test(diff)) return "context";
  if (/^diff --git /m.test(diff)) {
    return /^(Binary files|GIT binary patch)/m.test(diff) ? "binary" : "unified";
  }
  if (/^@@ /m.test(diff)) {
    // Hunks but no `diff --git`: this is the GitHub PR page shape.
    return "github_pr";
  }
  return "not_a_diff";
}
