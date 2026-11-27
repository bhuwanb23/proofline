import { EscalationReasonSchema } from "./schemas/ai";
import { TRUNCATION_MARKER, TruncationResultSchema } from "./schemas/budget";
import type { TruncationResult } from "./schemas/budget";

/**
 * Pure on-device context budgeting. No Firebase, no DOM — testable in isolation
 * and reusable by any future platform shell.
 *
 * Deviation D-31: the spec truncates the diff to an arbitrary character offset.
 * A diff cut mid-hunk produces *confident nonsense* — a half-hunk reads as a
 * complete change, so the model reports a structural fact that was never true.
 * This implementation cuts on `diff --git` boundaries only, and never emits a
 * partial file section.
 *
 * Deviation D-32: the spec keeps the test output intact and only shrinks the
 * diff. But a 40,000-line Jest log can exceed the entire budget on its own, and
 * then `availableForDiff` goes negative and the escalation path fires for a
 * reason the message lies about ("your diff is large"). Test output is
 * truncated first, keeping the *summary* lines (which is where every count
 * lives) and dropping the per-test chatter.
 */

export interface BudgetInput {
  handoffText: string;
  diffText: string;
  testOutputText: string;
  budgetChars: number;
  /** Kept for parity with the spec's decision tree; not used to compute. */
  minUsefulDiffChars?: number;
}

const DEFAULT_MIN_USEFUL_DIFF = 500;

export function budgetInputs(input: BudgetInput): TruncationResult {
  const minUsefulDiff = input.minUsefulDiffChars ?? DEFAULT_MIN_USEFUL_DIFF;
  const total = input.handoffText.length + input.diffText.length + input.testOutputText.length;

  /* ---- fits: send everything untouched ---- */
  if (total <= input.budgetChars) {
    return {
      handoffText: input.handoffText,
      diffText: input.diffText,
      testOutputText: input.testOutputText,
      truncated: false,
      strategy: "none",
      escalationReason: null,
      message: null,
      budgetChars: input.budgetChars,
      usedChars: total,
      omittedLines: 0,
    };
  }

  const handoffChars = input.handoffText.length;

  /* ---- step 1: shrink test output, preserving summary lines ---- */
  let testOutputText = input.testOutputText;
  let usedByTests = testOutputText.length;
  let strategy: TruncationResult["strategy"] = "none";
  let omittedLines = 0;

  const remainingAfterHandoff = input.budgetChars - handoffChars;

  /*
   * Reserve a useful slice of the diff BEFORE the test log may take its share.
   * Getting this order wrong produced a 361-character diff alongside a
   * 400-character test log: strictly valid budget arithmetic, and a diff too
   * small to support any claim about the 49 files the model never saw.
   *
   * Priority is explicit: handoff (may contain the claim) > useful diff >
   * test log (counts, which are re-derivable from the diff in most cases).
   */
  const diffReserve = Math.min(minUsefulDiff, Math.max(0, remainingAfterHandoff));
  const testBudgetPool = Math.max(0, remainingAfterHandoff - diffReserve);
  const testAllowance = Math.min(input.testOutputText.length, testBudgetPool);

  if (input.testOutputText.length > testAllowance) {
    const shrunk = shrinkTestOutput(input.testOutputText, testAllowance);
    testOutputText = shrunk.text;
    usedByTests = testOutputText.length;
    omittedLines += shrunk.omittedLines;
    strategy = "truncated_test_output";
  }

  /* ---- step 2: give the diff whatever is left ---- */
  const availableForDiff = input.budgetChars - handoffChars - usedByTests;

  if (availableForDiff < minUsefulDiff) {
    return {
      handoffText: input.handoffText,
      diffText: input.diffText,
      testOutputText: input.testOutputText,
      truncated: true,
      strategy: "escalate_to_cloud",
      escalationReason: "diff_too_large",
      message:
        "This handoff is too large to read on-device. It will be processed in the cloud, which means source context leaves this browser for this run.",
      budgetChars: input.budgetChars,
      usedChars: total,
      omittedLines,
    };
  }

  const diff = truncateDiffAtFileBoundary(input.diffText, availableForDiff);
  if (diff.truncated) strategy = "truncated_at_file_boundary";

  const usedChars = handoffChars + testOutputText.length + diff.text.length;

  return {
    handoffText: input.handoffText,
    diffText: diff.text,
    testOutputText,
    truncated: true,
    strategy,
    escalationReason: null,
    message: diff.truncated
      ? `The diff exceeded the on-device budget and was cut at a file boundary (${diff.droppedFiles} file section(s) omitted). Verdicts that depend on absence are capped at UNKNOWN because a truncated diff can prove presence, never absence.`
      : null,
    budgetChars: input.budgetChars,
    usedChars,
    omittedLines: omittedLines + diff.omittedLines,
  };
}

/* ------------------------------------------------------------------ */
/* Diff truncation — file boundaries only                             */
/* ------------------------------------------------------------------ */

export interface DiffTruncation {
  text: string;
  truncated: boolean;
  droppedFiles: number;
  omittedLines: number;
}

export function truncateDiffAtFileBoundary(raw: string, maxChars: number): DiffTruncation {
  if (raw.length <= maxChars) {
    return { text: raw, truncated: false, droppedFiles: 0, omittedLines: 0 };
  }

  // Split on file headers, keeping each header with its section.
  const sections = raw.split(/(?=^diff --git )/m).filter((s) => s.length > 0);
  const kept: string[] = [];
  let used = 0;
  let droppedFiles = 0;
  let omittedLines = 0;
  let removedAnything = false;

  for (const [index, section] of sections.entries()) {
    const room = maxChars - used;

    if (section.length <= room) {
      kept.push(section);
      used += section.length;
      continue;
    }

    // Too big to keep whole. If nothing has been kept yet, fall back to cutting
    // at HUNK boundaries inside this one file — hunks are independent, so a
    // complete hunk is still honest evidence, whereas a truncated hunk is not.
    if (index === 0 && kept.length === 0) {
      const partial = truncateAtHunkBoundary(section, room);
      if (partial.text.length > 0) {
        kept.push(partial.text);
        used += partial.text.length;
        omittedLines += partial.omittedLines;
        removedAnything = removedAnything || partial.omittedLines > 0;
        continue;
      }
    }

    droppedFiles += 1;
    omittedLines += countLines(section);
    removedAnything = true;
  }

  // Nothing was actually removed (every section fit) — do not claim truncation.
  if (!removedAnything) {
    return { text: raw, truncated: false, droppedFiles: 0, omittedLines: 0 };
  }

  const body = kept.join("");
  const marker = TRUNCATION_MARKER.replace("{n}", String(omittedLines));

  return {
    text: `${body}\n${marker}\n`,
    truncated: true,
    droppedFiles,
    omittedLines,
  };
}

/**
 * Cuts inside a single oversized file section, at `@@` hunk boundaries.
 * Returns at least the file header plus the first complete hunk, or an empty
 * string when even one hunk cannot fit.
 */
function truncateAtHunkBoundary(
  section: string,
  room: number
): { text: string; omittedLines: number } {
  const parts = section.split(/(?=^@@)/m);
  if (parts.length <= 1) return { text: "", omittedLines: 0 };

  const [header, ...hunks] = parts;
  let text = header;
  if (text.length > room) return { text: "", omittedLines: 0 };

  let dropped = 0;
  for (const hunk of hunks) {
    if (text.length + hunk.length > room) {
      dropped += countLines(hunk);
      continue;
    }
    text += hunk;
  }

  return { text, omittedLines: dropped };
}

/* ------------------------------------------------------------------ */
/* Test-output shrinking — keep the summary, drop the chatter          */
/* ------------------------------------------------------------------ */

/**
 * Test summaries are usually at the END of the output (Jest, Vitest, pytest),
 * while per-test detail is in the middle. So rather than truncating by plain
 * character offset, we keep the last N lines (which contain every count) plus
 * any line matching a summary pattern anywhere in the text.
 */
const SUMMARY_PATTERN =
  /(Tests:|Test Suites:|Test Files|passed|failed|passing|failing|FAILED|ERROR|===|^ok\s|^FAIL\s|Ran \d+ tests|errors?)/i;

/**
 * Failure *names* are their own priority class. Jest prints "● auth › refreshes
 * token", pytest prints "FAILED tests/x.py::test_y", Go prints "--- FAIL: TestX".
 * These are the only lines that tell a human which thing broke, so they are
 * reserved before the generic tail.
 */
const FAILURE_NAME_PATTERN = /^\s*(?:●|✕|×|---\s*FAIL:|FAILED\s)/;

export function shrinkTestOutput(
  raw: string,
  maxChars: number
): { text: string; omittedLines: number } {
  if (raw.length <= maxChars) return { text: raw, omittedLines: 0 };

  const lines = raw.split(/\r?\n/);

  /*
   * Priority order matters more than selection. An earlier version collected
   * every summary line and every tail line into one set, then emitted them in
   * document order under a single running budget — so ~200 lines of "✓ does
   * thing N" consumed the budget first and the actual "Tests: 1 failed, 3
   * passed" summary was dropped. The shrinker deleted the only lines that
   * mattered.
   *
   * Now: summary and failure lines are reserved FIRST, then the tail fills
   * whatever budget remains. Counts survive intact at any budget above a few
   * hundred characters.
   */
  const summaryIdx = new Set<number>();
  const failureNameIdx = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (SUMMARY_PATTERN.test(lines[i])) summaryIdx.add(i);
    if (FAILURE_NAME_PATTERN.test(lines[i])) failureNameIdx.add(i);
  }

  const tailStart = Math.max(0, lines.length - 25);
  const tailIdx = new Set<number>();
  for (let i = tailStart; i < lines.length; i++) tailIdx.add(i);

  const chosen = new Set<number>();
  let used = 0;

  const tryAdd = (idx: number): boolean => {
    const cost = lines[idx].length + 1;
    if (used + cost > maxChars) return false;
    chosen.add(idx);
    used += cost;
    return true;
  };

  // 1. counts — a verdict about tests is worthless without these
  for (const idx of Array.from(summaryIdx).sort((a, b) => a - b)) tryAdd(idx);
  // 2. which tests failed
  for (const idx of Array.from(failureNameIdx).sort((a, b) => a - b)) tryAdd(idx);
  // 3. the tail, in case the format puts context there
  for (const idx of Array.from(tailIdx).sort((a, b) => a - b)) tryAdd(idx);

  const ordered = Array.from(chosen).sort((a, b) => a - b);
  let out = "";
  let prev = -1;
  for (const idx of ordered) {
    if (prev !== -1 && idx !== prev + 1) out += "…\n";
    out += `${lines[idx]}\n`;
    prev = idx;
  }

  /*
   * Last resort. Some real outputs have no usable line structure — a minified
   * single-line summary, or a format that emitted everything on one line. Then
   * every candidate line is larger than the whole budget and `out` comes back
   * empty, which silently deletes the test counts. Return a hard slice instead:
   * partial text is recoverable by the model, nothing at all is not.
   */
  if (out.length === 0 && raw.length > 0) {
    const slice = raw.slice(0, maxChars);
    return { text: slice, omittedLines: Math.max(1, lines.length - 1) };
  }

  // A hard guarantee the caller can rely on.
  if (out.length > maxChars) out = out.slice(0, maxChars);

  const omittedLines = Math.max(0, lines.length - ordered.length);
  return { text: out, omittedLines };
}

function countLines(s: string): number {
  return s.split("\n").length;
}

/** Validates a budget result and re-exports the schema for callers. */
export { TruncationResultSchema };
export type { TruncationResult };
export { EscalationReasonSchema };
