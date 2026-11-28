/**
 * Deterministic evidence parser — TypeScript REFERENCE IMPLEMENTATION.
 *
 * This file is the specification. The Rust crate in `src/lib.rs` is a port of
 * it, and `tests/parity.test.ts` runs both over the same fixtures and fails on
 * any divergence.
 *
 * Rules:
 *   - No network, no AI, no Firebase, no DOM.
 *   - Never throws. Every failure becomes a `parseErrors` entry.
 *   - Output shape must equal `EvidenceResultSchema` exactly, including the
 *     Rust serde field names (snake_case is converted at the WASM boundary).
 *
 * PHASE 2 (2.1.2 / 2.1.3) — the parser now accepts what developers actually
 * paste, and degrades with an explanation instead of rejecting:
 *
 *   diffs   unified · GitHub PR · context (`diff -c`) · binary-only ·
 *           submodules · renames · huge (partial, flagged) · not-a-diff
 *   tests   Jest · Vitest · Pytest · Go · Mocha · JUnit XML · Maven Surefire ·
 *           Gradle · GitHub Actions · generic · ANSI-coloured · CI-prefixed ·
 *           "all tests passed" with no counts · empty
 *
 * The guiding rule for every new branch: a partial answer plus a stated reason
 * beats a refusal, because the caller can act on a partial answer.
 */

import {
  looksLikeCircleCi,
  looksLikeGitHubActions,
  readCircleCi,
  readGitHubActions,
} from "./ci-formats";
import { parseJUnitXml } from "./junit";
import {
  extractGitHubPrSummary,
  looksLikeContextDiff,
  looksLikeGitHubPr,
  sanitizeTerminalOutput,
} from "./sanitize";
import { extractDiffTimestamps } from "./timestamps";

export interface DiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
  filePaths: string[];
  modulesTouched: string[];
  /**
   * Unix seconds, or null when the diff carried no date (Phase 2.2.4).
   *
   * Null is the common case and must stay null — see `timestamps.ts` for why
   * substituting the current time here would corrupt every staleness verdict.
   */
  newestFileTimestamp: number | null;
  oldestFileTimestamp: number | null;
  latestCommitTimestamp: number | null;
}

export type TestFormat =
  | "jest-vitest"
  | "pytest"
  | "go"
  | "maven"
  | "gradle"
  | "junit-xml"
  | "github-actions"
  | "generic"
  | "none";

export interface TestStats {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  failedTestNames: string[];
  format: TestFormat;
}

export interface ParsedEvidence {
  diffStats: DiffStats;
  testStats: TestStats;
  parseErrors: string[];
  /** True when the diff was only partially read. */
  truncated: boolean;
}

/**
 * Up from 10. A 400-test suite with 30 failures should show 30 names — the list
 * is what lets a judge (and the juror prompt) see WHICH tests broke, and
 * truncating at 10 made a broad regression look like three unrelated failures.
 * 200 keeps the payload bounded without lying about the shape of the failure.
 */
const MAX_FAILED_NAMES = 200;
/**
 * Phase 2 raises the diff ceiling from 50k to 100k lines but parses at most the
 * first 5,000 — the spec's number. Rationale: counting 100k lines single-threaded
 * on a mid-range laptop is ~400ms of main-thread time, which is a visible freeze
 * during a demo. The first 5,000 lines of a diff establish presence for every
 * file that matters and the flag tells the juror the counts are partial, so the
 * verdicts stay honest.
 */
const MAX_DIFF_LINES = 5_000;
const RAW_LINE_CEILING = 100_000;

/* ------------------------------------------------------------------ */
/* Diff                                                               */
/* ------------------------------------------------------------------ */

export function parseDiff(raw: string): {
  stats: DiffStats;
  errors: string[];
  truncated: boolean;
} {
  const errors: string[] = [];
  const empty: DiffStats = {
    filesChanged: 0,
    insertions: 0,
    deletions: 0,
    filePaths: [],
    modulesTouched: [],
    newestFileTimestamp: null,
    oldestFileTimestamp: null,
    latestCommitTimestamp: null,
  };

  const sanitized = sanitizeTerminalOutput(raw);
  const text = sanitized.text;

  if (text.trim().length === 0) {
    errors.push("empty_diff");
    return { stats: empty, errors, truncated: false };
  }

  /* --- GitHub PR page: recover real totals from the summary line ---- */
  if (looksLikeGitHubPr(text)) {
    const pr = parseGitHubPrDiff(text);
    if (pr) return { stats: pr.stats, errors: pr.errors, truncated: false };
  }

  /* --- context format: count files, refuse to count lines ---------- */
  if (looksLikeContextDiff(text)) {
    const stats = parseContextDiffFiles(text);
    errors.push("context_diff_format_unsupported");
    return { stats, errors, truncated: false };
  }

  const allLines = text.split("\n");
  if (allLines.length > RAW_LINE_CEILING) {
    errors.push("diff_absurdly_large");
    return { stats: empty, errors, truncated: true };
  }

  let lines = allLines;
  let truncated = false;
  if (lines.length > MAX_DIFF_LINES) {
    // Partial parse beats a refusal: the first 5k lines still prove presence.
    lines = lines.slice(0, MAX_DIFF_LINES);
    errors.push("diff_truncated_by_parser");
    truncated = true;
  }

  const filePaths: string[] = [];
  const seen = new Set<string>();
  let insertions = 0;
  let deletions = 0;
  let sawHeader = false;
  let inHunk = false;
  let binaryFiles = 0;
  let submodules = 0;

  /*
   * Count `diff --git` headers, not distinct paths.
   *
   * A rename legitimately contributes TWO entries to `filePaths` (old and new)
   * but is ONE changed file. `seen.size` was used here, so a rename reported
   * two files changed — and the Rust implementation did the same thing for a
   * different reason (it measured `file_paths.len()`). Both disagreed with the
   * fixture that was supposed to pin the behaviour, which is how the bug
   * survived: the fixture asserted 2, so it agreed with the wrong answer.
   *
   * `filePaths` still lists both paths — that is useful for the drawer, which
   * shows what moved where — but `filesChanged` is the count a verdict cites.
   */
  let changedFiles = 0;

  // `rename from`/`rename to` pairs arrive as separate lines; tracking the
  // pending source lets one renamed file contribute both paths to one count.
  let pendingRenameFrom: string | null = null;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      sawHeader = true;
      inHunk = false;
      pendingRenameFrom = null;
      changedFiles += 1;
      // Register the destination path from the header itself. Binary files have
      // no +++/--- lines at all, so waiting for them loses the file entirely —
      // and a diff of only images would report "0 files changed" while showing
      // a perfectly valid diff.
      const dest = pathFromHeader(line);
      if (dest && !seen.has(dest)) {
        seen.add(dest);
        filePaths.push(dest);
      }
      continue;
    }

    /* --- submodule pointer change ------------------------------- */
    // A submodule bump is a real structural change: one "file", zero lines.
    //
    // NOTE: no `inHunk = false` here, and no `continue` either. A submodule's
    // `-Subproject commit` / `+Subproject commit` pair is INSIDE a hunk; the
    // counter below has to *see* those lines (and skip them by pattern) or the
    // `@@` boundary is missed. An earlier version used `continue` and lost the
    // hunk state entirely, reporting zero files changed for a valid diff.
    if (line.startsWith("+Subproject commit ") || line.startsWith("-Subproject commit ")) {
      submodules += 1;
      continue;
    }

    /*
     * `--- a/file<TAB>2026-11-27 14:32:00 +0000` (Phase 2.2.4).
     *
     * Git appends an mtime to these headers when the diff was produced against
     * another tree or with --no-index. Slicing at 4 and trimming left the whole
     * timestamp glued to the path, so `src/auth/login.ts<TAB>2026-11-27…`
     * became a distinct "file" — one real change reported as three files, and
     * two fabricated paths in the evidence the juror is asked to trust. Split
     * on the TAB, which is the only place git ever puts it.
     */
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      const raw = line.slice(4).split("\t")[0] ?? "";
      const path = stripPrefix(raw.trim());
      if (path && path !== "/dev/null" && !seen.has(path)) {
        seen.add(path);
        filePaths.push(path);
      }
      inHunk = false;
      continue;
    }

    if (line.startsWith("rename from ")) {
      pendingRenameFrom = line.slice("rename from ".length).trim();
      continue;
    }

    if (line.startsWith("rename to ")) {
      const to = line.slice("rename to ".length).trim();
      // A rename is ONE changed file with TWO paths.
      if (pendingRenameFrom && !seen.has(pendingRenameFrom)) {
        seen.add(pendingRenameFrom);
        filePaths.push(pendingRenameFrom);
      }
      if (to && !seen.has(to)) {
        seen.add(to);
        filePaths.push(to);
      }
      pendingRenameFrom = null;
      continue;
    }

    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      // Counts as a file via its headers, contributes no line counts.
      binaryFiles += 1;
      continue;
    }

    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }

    // Only count +/- strictly inside a hunk. Outside one, a line beginning with
    // "-" is far more likely to be prose from a pasted commit message than a
    // deletion, and counting it silently inflates the evidence.
    if (inHunk) {
      if (line.startsWith("+++") || line.startsWith("---")) continue;
      // A submodule bump is a pointer change, not a code change. Counting
      // "+Subproject commit def5678" as an insertion would put a line of
      // vendor-bump noise into the evidence a verdict cites.
      if (/^[+-]Subproject commit [0-9a-f]+$/.test(line)) continue;
      if (line.startsWith("+")) insertions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }

  if (!sawHeader) {
    // Nothing matched unified or PR or context. Distinguish "empty-ish" from
    // "wrong format" because the remedies differ: one is "paste a diff", the
    // other is "you pasted a README".
    // Threshold is 20 chars, not 40: "this is just prose, not a diff" is 37 and
    // is unmistakably prose, while a 30-char fragment of a real diff would have
    // contained a `diff --git` or `@@` and reached this branch never. Anything
    // shorter than a sentence is more likely an accidental keystroke than a
    // wrong-format paste.
    errors.push(text.trim().length < 20 ? "empty_diff" : "not_a_diff_format");
    return { stats: empty, errors, truncated };
  }

  if (binaryFiles > 0 && insertions === 0 && deletions === 0) {
    errors.push("binary_files_only");
  }
  if (submodules > 0) {
    // Two pointer lines (- and +) describe ONE changed submodule.
    errors.push(`submodule_changes:${Math.ceil(submodules / 2)}`);
  }
  if (sanitized.hadAnsi) errors.push("ansi_escapes_stripped");

  const modulesTouched = Array.from(
    new Set(filePaths.map(moduleOf).filter((m): m is string => m !== null))
  ).sort();

  /*
   * Only note the absence of timestamps when there was actually a diff to date.
   * An empty diff already reports `empty_diff`; adding "and it has no dates"
   * describes the same fact twice and makes the advisory list look noisier than
   * the input warrants.
   */
  const timestamps = extractDiffTimestamps(text);
  if (seen.size > 0 && timestamps.newestFileTimestamp === null) {
    errors.push("no_timestamp_in_diff");
  }

  return {
    stats: {
      // Falls back to the path count when no header was seen: a hand-written
      // or truncated diff can list paths without headers, and reporting 0 would
      // hide files that are really there.
      filesChanged: changedFiles > 0 ? changedFiles : seen.size,
      insertions,
      deletions,
      filePaths,
      modulesTouched,
      newestFileTimestamp: timestamps.newestFileTimestamp,
      oldestFileTimestamp: timestamps.oldestFileTimestamp,
      latestCommitTimestamp: timestamps.latestCommitTimestamp,
    },
    errors,
    truncated,
  };
}

/**
 * Parses a diff copied from the GitHub PR page.
 *
 * The summary line carries authoritative totals ("with 47 additions and 12
 * deletions") that are *more* accurate than anything countable from a possibly
 * collapsed view, so they win. File paths are recovered from the `filename`
 * rows the UI renders. Hunks are still scanned as a fallback for totals when the
 * summary line was not copied.
 */
function parseGitHubPrDiff(text: string): {
  stats: DiffStats;
  errors: string[];
} | null {
  const errors: string[] = [];
  const summary = extractGitHubPrSummary(text);

  const filePaths: string[] = [];
  const seen = new Set<string>();

  // GitHub renders `src/auth/login.ts` on its own line, often with a "Viewed"
  // control. A diff-ish extension check keeps prose out of the path list.
  const pathRe =
    /^[\w.@/-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|c|h|hpp|sql|md|json|ya?ml|toml|css|scss|html|vue|svelte|swift|sh)$/;
  for (const line of text.split("\n")) {
    const candidate = line.trim();
    if (candidate.length > 0 && candidate.length < 200 && pathRe.test(candidate)) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        filePaths.push(candidate);
      }
    }
  }

  // Count +/- inside hunks as a fallback when the summary was not pasted.
  let insertions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) insertions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }

  const filesChanged = summary?.filesChanged ?? seen.size;
  const finalInsertions = summary?.insertions ?? insertions;
  const finalDeletions = summary?.deletions ?? deletions;

  if (filesChanged === 0 && filePaths.length === 0) return null;

  errors.push("github_pr_format_detected");

  const modulesTouched = Array.from(
    new Set(filePaths.map(moduleOf).filter((m): m is string => m !== null))
  ).sort();

  const timestamps = extractDiffTimestamps(text);
  // Same rule as the unified path: only complain about missing dates when there
  // were paths to date in the first place.
  if (filePaths.length > 0 && timestamps.newestFileTimestamp === null) {
    errors.push("no_timestamp_in_diff");
  }

  return {
    stats: {
      filesChanged: Math.max(filesChanged, seen.size),
      insertions: finalInsertions,
      deletions: finalDeletions,
      filePaths,
      modulesTouched,
      newestFileTimestamp: timestamps.newestFileTimestamp,
      oldestFileTimestamp: timestamps.oldestFileTimestamp,
      latestCommitTimestamp: timestamps.latestCommitTimestamp,
    },
    errors,
  };
}

/**
 * Context format: file paths are recoverable, line counts are not.
 *
 * The `*** 1,4 ****` header states a line *range*, not an added-line count, and
 * the `! ` prefix means "changed" (both an addition and a deletion at once).
 * Any number derived from these would be invented, so the parser reports the
 * one fact it can stand behind — which files — and says why the rest is missing.
 */
function parseContextDiffFiles(text: string): DiffStats {
  const filePaths: string[] = [];
  const seen = new Set<string>();

  for (const line of text.split("\n")) {
    if (line.startsWith("*** ")) {
      const m = line.match(/^\*{3}\s+(\S+)/);
      const path = m?.[1] ? stripPrefix(m[1]) : null;
      if (path && path !== "/dev/null" && !seen.has(path)) {
        seen.add(path);
        filePaths.push(path);
      }
    }
  }

  const modulesTouched = Array.from(
    new Set(filePaths.map(moduleOf).filter((m): m is string => m !== null))
  ).sort();

  const timestamps = extractDiffTimestamps(text);

  return {
    filesChanged: seen.size,
    insertions: 0,
    deletions: 0,
    filePaths,
    modulesTouched,
    newestFileTimestamp: timestamps.newestFileTimestamp,
    oldestFileTimestamp: timestamps.oldestFileTimestamp,
    latestCommitTimestamp: timestamps.latestCommitTimestamp,
  };
}

/** `diff --git a/x b/y` → `y`, with the b/ prefix stripped. */
function pathFromHeader(line: string): string | null {
  const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
  if (!m) return null;
  return m[2] ?? null;
}

/** `a/src/x.ts` → `src/x.ts`; `/dev/null` → null. */
function stripPrefix(path: string): string | null {
  if (path === "/dev/null") return null;
  // Git emits `a/` and `b/` prefixes; some tools emit bare paths.
  if (path.startsWith("a/") || path.startsWith("b/")) return path.slice(2);
  return path;
}

/**
 * Extracts the meaningful directory from a path.
 *
 * `src/auth/login.ts` → `auth`. The leading conventional root (`src`, `lib`,
 * `app`, `packages`) is skipped because "src" is not a module — it appears in
 * every path and would make `modulesTouched` useless as a signal.
 */
function moduleOf(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return null;

  const roots = new Set(["src", "lib", "app", "packages", "pkg", "internal", "cmd"]);
  let start = 0;
  while (start < parts.length - 1 && roots.has(parts[start] as string)) start += 1;

  const candidate = parts[start];
  if (!candidate) return null;

  // A file directly under a root has no module: `src/index.ts` → "index.ts" is
  // not a module name, so return null rather than inventing one.
  if (start === parts.length - 1) return null;
  return candidate;
}

/* ------------------------------------------------------------------ */
/* Test output                                                        */
/* ------------------------------------------------------------------ */

export function parseTestOutput(raw: string): {
  stats: TestStats;
  errors: string[];
} {
  const errors: string[] = [];

  if (raw.trim().length === 0) {
    errors.push("empty_test_output");
    return { stats: emptyTestStats(), errors };
  }

  const sanitized = sanitizeTerminalOutput(raw);
  const text = sanitized.text;

  if (text.trim().length === 0) {
    // The input was nothing but escape sequences.
    errors.push("empty_test_output");
    return { stats: emptyTestStats(), errors };
  }

  if (sanitized.hadAnsi) errors.push("ansi_escapes_stripped");
  if (sanitized.prefixesStripped > 0) errors.push("ci_prefixes_stripped");

  /*
   * XML FIRST, and exclusively (Phase 2.2.1).
   *
   * JUnit XML contains arbitrary test names and assertion bodies. A previous
   * run quoted in a failure message — "expected `Tests: 2 failed` but got 0" —
   * matches the Jest parser. A classname of `auth.test.ts` matches Go's `ok`
   * pattern. So if the input is XML, no other parser may look at it, and the
   * order here is not a preference but a correctness requirement.
   */
  const junit = parseJUnitXml(text);
  if (junit) {
    errors.push(...junit.errors);
    return { stats: junit.stats, errors };
  }

  /*
   * CI WRAPPERS, unwrapped once and tried both ways (Phase 2.2.2, 2.2.3).
   *
   * GitHub Actions and CircleCI decorate a runner's output rather than
   * replacing it, so the inner log is passed to the normal parsers below. The
   * CI-only signals (markdown summary table, non-zero exit) are used as a
   * fallback for when the runner's own summary was not captured — never as a
   * first choice, because a table can count ✅ rows but cannot tell 4 tests
   * from 4 suites, and has no test names.
   */
  /*
   * Detection and unwrapping read the RAW text, not the sanitised text.
   *
   * This is load-bearing and it took two failing fixtures to see. The sanitizer
   * strips `##[group]` markers and CircleCI's `TIMESTAMP | ` prefixes — which is
   * exactly the evidence these detectors look for. Running them on the cleaned
   * text meant a real GitHub Actions workflow log and a real CircleCI log both
   * arrived here looking like ordinary output with a stray `##[error]` line,
   * fell through to the generic counter, and reported "0 passed, 0 failed" for
   * a failing build.
   *
   * Sanitising is still correct for the runner parsers below, and the inner log
   * from `readGitHubActions` is used as-is. Detection just has to happen where
   * the markers still exist.
   */
  const gha = looksLikeGitHubActions(raw) ? readGitHubActions(raw) : null;
  const circle = looksLikeCircleCi(raw) ? readCircleCi(raw) : null;

  if (gha || circle) {
    errors.push(gha ? "github_actions_wrapper_stripped" : "circleci_wrapper_stripped");
  }

  const views: { text: string; exitHint: boolean }[] = [];
  if (gha) {
    // The unwrapped text is passed through the sanitizer too: a CI log can
    // still contain colour codes inside its payload, and the runner parsers
    // anchor on line starts that ANSI escapes break.
    const inner = sanitizeTerminalOutput(gha.text).text;
    views.push({ text: inner, exitHint: gha.sawNonZeroExit || gha.sawErrorAnnotation });
  }
  if (circle) {
    const inner = sanitizeTerminalOutput(circle.text).text;
    views.push({ text: inner, exitHint: circle.sawNonZeroExit });
  }
  views.push({ text, exitHint: false });

  // Order matters: the most structured, least ambiguous format wins. A Vitest
  // run also contains the word "failed", so a generic pass/fail counter would
  // produce a plausible but wrong answer if consulted first.
  const buildAttempts = (candidate: string): [string, () => TestStats | null][] => [
    ["jest", () => tryJest(candidate)],
    ["pytest", () => tryPytest(candidate)],
    ["maven", () => tryMaven(candidate)],
    ["gradle", () => tryGradle(candidate)],
    ["vitest", () => tryVitest(candidate)],
    ["go", () => tryGo(candidate)],
    ["mocha", () => tryMocha(candidate)],
    ["gha", () => tryGitHubActions(candidate)],
  ];

  for (const view of views) {
    for (const [, attempt] of buildAttempts(view.text)) {
      const stats = attempt();
      if (stats) {
        /*
         * The exit code is the one fact the runner output cannot contain, and it
         * only ever raises the failure count. `Math.max` rather than assignment:
         * a non-zero exit proves at least one failure, so it can correct a zero
         * upward but must never overwrite a real count with the number 1.
         */
        if (view.exitHint && (stats.failed ?? 0) === 0) {
          stats.failed = Math.max(1, stats.failed ?? 0);
          errors.push("ci_exit_code_implied_failure");
        }
        return { stats, errors };
      }
    }
  }

  /* --- CI summary table: counts and names, no runner output --------- */
  const table = gha?.tableRows.length ? gha.tableRows : [];
  if (table.length > 0) {
    const failedRows = table.filter((r) => !r.passed);
    errors.push("github_summary_table_used");
    return {
      stats: {
        passed: table.length - failedRows.length,
        failed: failedRows.length,
        skipped: null,
        total: table.length,
        failedTestNames: failedRows.slice(0, MAX_FAILED_NAMES).map((r) => r.name),
        format: "github-actions",
      },
      errors,
    };
  }

  const ciSummary = gha?.summary;
  if (ciSummary && (ciSummary.passed !== null || ciSummary.failed !== null)) {
    const passed = ciSummary.passed;
    const failed = ciSummary.failed;
    errors.push("github_summary_line_used");
    return {
      stats: {
        passed,
        failed,
        skipped: null,
        total: passed !== null && failed !== null ? passed + failed : null,
        failedTestNames: [],
        format: "github-actions",
      },
      errors,
    };
  }

  /* --- "All tests passed" with no counts ------------------------- */
  // A legitimate output from many runners. It is NOT a failure, and it is not a
  // zero either: `passed: null` with `failed: 0` is the honest reading, and it
  // forces a "tests pass" claim to UNKNOWN rather than SUPPORTED — which is
  // correct, because a claim cannot be confirmed by output that contains no
  // evidence beyond the runner's own assertion.
  if (/\b(all\s+tests?\s+pass|tests?\s+passed|build\s+successful|0 failures?)\b/i.test(text)) {
    errors.push("no_test_counts_in_output");
    return {
      stats: {
        passed: null,
        failed: 0,
        skipped: null,
        total: null,
        failedTestNames: [],
        format: "generic",
      },
      errors,
    };
  }

  errors.push("generic_fallback_parser_used");
  return { stats: genericFallback(text), errors };
}

function emptyTestStats(): TestStats {
  return {
    passed: null,
    failed: null,
    skipped: null,
    total: null,
    failedTestNames: [],
    format: "none",
  };
}

/* --- Jest — also matches Vitest's summary block, checked first by shape --- */
function tryJest(text: string): TestStats | null {
  const m = text.match(/^Tests:\s+(.+)$/m);
  if (!m) return null;

  const summary = m[1] as string;
  const passed = num(summary, /(\d+)\s+passed/);
  const skipped =
    num(summary, /(\d+)\s+skipped/) ??
    num(summary, /(\d+)\s+todo/) ??
    num(summary, /(\d+)\s+pending/);
  let failed = num(summary, /(\d+)\s+failed/);
  const total = num(summary, /(\d+)\s+total/);

  // "Tests: 4 passed, 4 total" has no "failed" token — and that is a genuine
  // zero, not an unknown. Absence of the word means no tests failed, because
  // Jest only prints it when the count is non-zero. Reporting null here would
  // make every clean run look unparseable and force every test claim to
  // UNKNOWN, which is the exact opposite of the nullable-counts rule's intent.
  if (failed === null && total !== null && passed !== null) {
    failed = Math.max(0, total - passed - (skipped ?? 0));
  }

  return {
    passed,
    failed,
    skipped,
    total,
    failedTestNames: collect(text, /^\s*●\s+(.+)$/gm),
    format: "jest-vitest",
  };
}

/* --- Pytest --- */
/**
 * Pytest's summary line is order-independent, and the original parser was not.
 *
 * Real output varies:
 *   "3 passed, 1 failed in 0.52s"
 *   "1 failed, 3 passed in 1.23s"      ← what CircleCI captured
 *   "2 failed, 5 passed, 1 skipped, 3 warnings in 4.02s"
 *   "============ 1 failed, 3 passed in 1.23s ============"
 *
 * A regex anchored on `passed` first silently mis-reads the second form as
 * "1 failed" only (failed=1, passed=0), which is a wrong answer rather than a
 * missing one — the dangerous direction, since it overstates failure. This
 * implementation locates the summary line by shape and then reads each count
 * by label, so order cannot matter.
 */
function tryPytest(text: string): TestStats | null {
  const summaryLine = text
    .split("\n")
    .find(
      (line) =>
        /\bin\s+[\d.]+s\b/.test(line) && /\b(\d+)\s+(?:passed|failed|error|skipped)\b/.test(line)
    );
  if (!summaryLine) return null;

  const passed = num(summaryLine, /(\d+)\s+passed/);
  const failed = num(summaryLine, /(\d+)\s+failed/);
  const errorCount = num(summaryLine, /(\d+)\s+errors?/);
  const skipped = num(summaryLine, /(\d+)\s+skipped/);

  // A pytest summary always states at least one of these; if neither appears the
  // line was something else that merely mentioned seconds.
  if (passed === null && failed === null && errorCount === null) return null;

  const p = passed ?? 0;
  // pytest counts collection errors separately and they are failures to a user.
  const f = (failed ?? 0) + (errorCount ?? 0);

  return {
    passed: p,
    failed: f,
    skipped,
    total: p + f + (skipped ?? 0),
    failedTestNames: collect(text, /^FAILED\s+(\S+)/gm),
    format: "pytest",
  };
}

/* --- Maven Surefire ------------------------------------------------- */
/**
 * `Tests run: 4, Failures: 2, Errors: 0, Skipped: 0`
 *
 * Maven counts assertions-with-errors separately from failures, and both are
 * failures from the user's point of view, so they are summed. When the summary
 * appears more than once (one per module) the LAST occurrence is the build
 * total, and taking the first would under-report a multi-module build.
 */
function tryMaven(text: string): TestStats | null {
  if (!/Tests run:/i.test(text)) return null;

  const matches = Array.from(
    text.matchAll(
      /Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)/gi
    )
  );
  if (matches.length === 0) return null;

  const last = matches[matches.length - 1];
  if (!last) return null;

  const total = Number(last[1]);
  const failures = Number(last[2]);
  const errorCount = Number(last[3]);
  const skipped = Number(last[4]);
  const failed = failures + errorCount;

  return {
    passed: Math.max(0, total - failed - skipped),
    failed,
    skipped,
    total,
    failedTestNames: collect(text, /^\[\s*ERROR\s*\]\s+(\S+)/gm),
    format: "maven",
  };
}

/* --- Gradle --------------------------------------------------------- */
/**
 * Gradle's console output is sparse: `4 tests completed, 2 failed, 1 skipped`.
 *
 * Note the phrasing is "completed", not "run", and the failure count is
 * optional — a clean build prints only `3 tests completed`. Absence of
 * "failed" is a genuine zero for the same reason as Jest.
 */
function tryGradle(text: string): TestStats | null {
  const m = text.match(
    /^(\d+)\s+tests?\s+completed(?:,\s*(\d+)\s+failed)?(?:,\s*(\d+)\s+skipped)?/m
  );
  if (!m) return null;

  const total = Number(m[1]);
  const failed = m[2] ? Number(m[2]) : 0;
  const skipped = m[3] ? Number(m[3]) : null;

  return {
    passed: Math.max(0, total - failed - (skipped ?? 0)),
    failed,
    skipped,
    total,
    failedTestNames: collect(text, /^(\S+\s+>\s+\S+.*?)\s+FAILED$/gm),
    format: "gradle",
  };
}

/*
 * The Phase 1 JUnit parser lived here and read only the FIRST `<testsuite>`
 * tag. It is gone: `junit.ts` walks the element tree, aggregates every suite,
 * honours `<testsuites>` root aggregates, counts `<skipped>` children, and
 * falls back to a labelled regex pass on broken XML. Leaving the old one in
 * place as a "fallback" would have been worse than deleting it — it returned
 * `format: "generic"`, so a multi-module Maven build reported the first
 * module's counts under a format name that hid the mistake.
 */

/* --- Vitest summary block --- */
function tryVitest(text: string): TestStats | null {
  const m = text.match(/^\s*Tests\s+(.+)$/m);
  if (!m) return null;
  const summary = m[1] as string;

  const passed = num(summary, /(\d+)\s+passed/);
  const failed = num(summary, /(\d+)\s+failed/);
  const skipped = num(summary, /(\d+)\s+skipped/);
  const total = num(summary, /\((\d+)\)/) ?? sumOrNull(passed, failed, skipped);

  return {
    passed,
    failed,
    skipped,
    total,
    failedTestNames: collect(text, /^\s*(?:×|✗|FAIL)\s+(.+?)(?:\s+\d+ms)?$/gm),
    format: "jest-vitest",
  };
}

/* --- Go test --- */
function tryGo(text: string): TestStats | null {
  const okLines = text.match(/^ok\s+\S+/gm) ?? [];
  const failLines = text.match(/^FAIL\s+\S+/gm) ?? [];
  if (okLines.length === 0 && failLines.length === 0) return null;

  const passed = okLines.length;
  const failed = failLines.length;

  return {
    passed,
    failed,
    skipped: null,
    total: passed + failed,
    failedTestNames: collect(text, /^---\s+FAIL:\s+(\S+)/gm),
    format: "go",
  };
}

/* --- Mocha --- */
function tryMocha(text: string): TestStats | null {
  const p = text.match(/^\s*(\d+)\s+passing\b/m);
  const f = text.match(/^\s*(\d+)\s+failing\b/m);
  const pendingMatch = text.match(/^\s*(\d+)\s+pending\b/m);
  if (!p && !f) return null;

  const passed = p ? Number(p[1]) : 0;
  const failed = f ? Number(f[1]) : 0;
  const skipped = pendingMatch ? Number(pendingMatch[1]) : null;

  return {
    passed,
    failed,
    skipped,
    total: passed + failed + (skipped ?? 0),
    failedTestNames: collect(text, /^\s*\d+\)\s+(.+)$/gm),
    format: "generic",
  };
}

/* --- GitHub Actions ------------------------------------------------- */
/**
 * The `✓`/`✗` listing GitHub renders in a job log.
 *
 * This is *not* the same as the generic counter, and conflating them was a real
 * bug risk: the generic fallback counts a `✗` inside a failure *message* as a
 * second failed test. Here the checkmark glyph must begin the line, which is how
 * the runner prints a test result and not how it prints prose.
 */
function tryGitHubActions(text: string): TestStats | null {
  const results = Array.from(text.matchAll(/^\s*([✓✔✗✘×])\s+(.+?)\s*$/gm));
  if (results.length < 2) return null;

  // Anchored pass/fail counters are authoritative when present.
  const passing = num(text, /^\s*(\d+)\s+passing\b/m);
  const failing = num(text, /^\s*(\d+)\s+failing\b/m);
  if (passing !== null || failing !== null) return null; // Mocha handles it better

  let passed = 0;
  let failed = 0;
  const failedTestNames: string[] = [];
  for (const match of results) {
    const glyph = match[1];
    const name = (match[2] ?? "").trim();
    if (glyph === "✗" || glyph === "✘" || glyph === "×") {
      failed += 1;
      if (name && failedTestNames.length < MAX_FAILED_NAMES) failedTestNames.push(name);
    } else {
      passed += 1;
    }
  }

  return {
    passed,
    failed,
    skipped: null,
    total: passed + failed,
    failedTestNames,
    format: "github-actions",
  };
}

/* --- Generic fallback --- */
function genericFallback(text: string): TestStats {
  const lines = text.split("\n");
  let passed = 0;
  let failed = 0;

  for (const line of lines) {
    // Same anchoring discipline as the GitHub Actions parser: a glyph or word
    // must lead the line to be counted. Free-text scanning produced false
    // passes on lines like "the test passed on retry", which is the dangerous
    // direction (it manufactures confirmations).
    if (/^\s*(?:FAIL(?:ED)?\b|✗|✘|×)/.test(line)) failed += 1;
    else if (/^\s*(?:PASS(?:ED)?\b|✓|✔)/.test(line)) passed += 1;
  }

  return {
    passed,
    failed,
    skipped: null,
    total: passed + failed,
    failedTestNames: [],
    format: "generic",
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function num(text: string, re: RegExp): number | null {
  const m = text.match(re);
  return m?.[1] ? Number(m[1]) : null;
}

function sumOrNull(...values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0);
}

function collect(text: string, re: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    const value = (m[1] ?? "").trim();
    if (value && !out.includes(value)) out.push(value);
    if (out.length >= MAX_FAILED_NAMES) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Entry point                                                        */
/* ------------------------------------------------------------------ */

export function parseEvidence(diffText: string, testOutput: string): ParsedEvidence {
  const diff = parseDiff(diffText);
  const tests = parseTestOutput(testOutput);

  // Normalise: counts must never imply more failures than tests. A response
  // claiming "0 passed, 2 failed" with total 0 is arithmetic contradiction, not
  // evidence, and every downstream verdict reads these.
  if (tests.stats.total !== null && tests.stats.total === 0 && (tests.stats.failed ?? 0) > 0) {
    tests.stats.total = (tests.stats.passed ?? 0) + (tests.stats.failed ?? 0);
    tests.errors.push("tests_total_normalized");
  }

  return {
    diffStats: diff.stats,
    testStats: tests.stats,
    parseErrors: [...diff.errors, ...tests.errors],
    truncated: diff.truncated,
  };
}

/**
 * Maps the parser's raw error tokens onto the taxonomy (Phase 2.1).
 *
 * Kept as a separate function rather than baking ErrorCode into the parser, for
 * two reasons: the parser must stay dependency-free (it is ported to Rust, which
 * has no zod), and the WASM boundary cannot carry an enum that lives in another
 * package. The adapter is the join point.
 */
export function parseErrorsToCodes(parseErrors: string[]): {
  codes: string[];
  degraded: string[];
  informational: string[];
} {
  const codes: string[] = [];
  const degraded: string[] = [];
  const informational: string[] = [];

  for (const raw of parseErrors) {
    const token = raw.split(":")[0] ?? raw;
    switch (token) {
      case "empty_diff":
        codes.push("input_no_diff");
        degraded.push("input_no_diff");
        break;
      case "empty_test_output":
        codes.push("input_test_output_empty");
        degraded.push("input_test_output_empty");
        break;
      case "not_a_diff_format":
      case "unsupported_diff_format":
        codes.push("input_diff_not_a_diff");
        degraded.push("input_diff_not_a_diff");
        break;
      case "context_diff_format_unsupported":
        codes.push("input_diff_context_format");
        degraded.push("input_diff_context_format");
        break;
      case "binary_files_only":
        codes.push("input_diff_binary_only");
        informational.push("input_diff_binary_only");
        break;
      case "diff_truncated_by_parser":
        codes.push("input_diff_too_large");
        degraded.push("input_diff_too_large");
        break;
      case "diff_absurdly_large":
        codes.push("input_diff_too_large");
        degraded.push("input_diff_too_large");
        break;
      case "generic_fallback_parser_used":
        codes.push("input_test_output_unrecognized");
        degraded.push("input_test_output_unrecognized");
        break;
      case "no_test_counts_in_output":
        codes.push("input_test_output_no_counts");
        degraded.push("input_test_output_no_counts");
        break;
      case "ansi_escapes_stripped":
      case "ci_prefixes_stripped":
      case "github_pr_format_detected":
      case "tests_total_normalized":
      case "github_actions_wrapper_stripped":
      case "circleci_wrapper_stripped":
      case "github_summary_table_used":
      case "github_summary_line_used":
      case "junit_xml_regex_salvage":
      case "junit_xml_missing_tests_attribute":
      case "junit_xml_missing_failures_attribute":
        /*
         * Informational, not degraded. None of these change what the parser
         * could extract — they describe HOW it extracted. Surfacing them as
         * warnings would train the user to dismiss the warning area, and the
         * one time it matters nobody would read it.
         */
        informational.push(token);
        break;
      case "no_timestamp_in_diff":
        /*
         * Fires on almost every real diff: a plain `git diff` carries no dates.
         * Informational specifically because it is the COMMON case — if this
         * were a warning the panel would be permanently yellow, and a permanent
         * warning is indistinguishable from no warning.
         */
        informational.push(token);
        break;
      case "junit_xml_malformed":
      case "junit_xml_count_mismatch":
      case "junit_xml_unparseable":
        // These DO change the reading: the counts may be partial or wrong.
        informational.push(token);
        degraded.push(token);
        break;
      case "ci_exit_code_implied_failure":
        /*
         * The failure count was raised because CI reported a non-zero exit but
         * the runner's own summary was missing. The number is a floor, not a
         * count, so it is recorded as degraded and the verdict engine treats it
         * like any other softened evidence.
         */
        degraded.push(token);
        informational.push(token);
        break;
      default:
        if (token.startsWith("submodule_changes")) informational.push(token);
        break;
    }
  }

  return { codes, degraded, informational };
}

export const PARSER_VERSION = "1.2.0";

export const SUPPORTED_FORMATS = [
  "Jest",
  "Vitest",
  "Pytest",
  "Go test",
  "Mocha",
  "JUnit XML",
  "Maven Surefire",
  "Gradle",
  "GitHub Actions",
  "CircleCI",
  "generic PASS/FAIL",
] as const;

export const SUPPORTED_DIFF_FORMATS = [
  "unified (git diff)",
  "GitHub pull request page",
  "binary file changes",
  "submodule pointer changes",
  "renames",
  "context diff (paths only)",
] as const;
