/**
 * GitHub Actions and CircleCI output shapes (Phase 2.2.2, 2.2.3).
 *
 * Both are *wrappers* around a normal test runner's output. The runner still
 * printed Jest or Pytest; the CI system decorated it. So the strategy is not to
 * write a new test parser — it is to remove the decoration and hand the result
 * back to the parsers that already exist, then use CI-only signals (exit codes,
 * summary tables) only where the underlying runner output is missing or
 * ambiguous.
 *
 * That distinction matters. A hand-written "GitHub Actions parser" that tries to
 * extract counts from a markdown table will get ✅/❌ counts but cannot give test
 * names, cannot tell 4 tests from 4 suites, and silently disagrees with the
 * Jest parser on any run that contains both shapes. Stripping and delegating
 * keeps one source of truth per format.
 */

const MAX_FAILED_NAMES = 200;

/* ------------------------------------------------------------------ */
/* GitHub Actions                                                     */
/* ------------------------------------------------------------------ */

/** `##[group]`, `##[error]`, ... — the workflow command wrapper. */
const GH_COMMAND_RE = /^##\[([a-zA-Z]+)\](.*)$/;

/** `::error::` style annotations (newer syntax, same meaning). */
const GH_ANNOTATION_RE = /^::([a-zA-Z]+)(?:\s+[^:]*)?::(.*)$/;

export interface CiView {
  /** Text with CI decoration removed, ready for the normal runner parsers. */
  text: string;
  /** Everything inside `##[group]…##[endgroup]`, joined. Often the real log. */
  grouped: string;
  /** True when an explicit non-zero exit was reported. */
  sawNonZeroExit: boolean;
  /** True when a `##[error]` annotation appeared. */
  sawErrorAnnotation: boolean;
  /** Markdown table rows: [name, status emoji, duration]. */
  tableRows: { name: string; passed: boolean }[];
  /** `X passed, Y failed` style summary found anywhere. */
  summary: { passed: number | null; failed: number | null } | null;
}

export function looksLikeGitHubActions(raw: string): boolean {
  if (
    /^##\[(?:group|command|error|warning|notice|section)\]/m.test(raw) ||
    /^::(?:error|warning|notice)::/m.test(raw) ||
    /Process completed with exit code/.test(raw) ||
    /\$GITHUB_STEP_SUMMARY/.test(raw)
  ) {
    return true;
  }
  /*
   * A bare summary table with no markers at all.
   *
   * This specific check exists because of an ordering bug: `parseTestOutput`
   * sanitises FIRST, and the sanitizer strips `##[group]` markers — so by the
   * time this function saw the text, every GitHub Actions marker was gone and a
   * real workflow paste fell through to the generic counter, which returned
   * "0 passed, 0 failed". The table check does not depend on any marker, so it
   * survives sanitisation and catches the paste on its content instead.
   *
   * Requiring at least two status rows keeps it from firing on a markdown table
   * that merely mentions the word "pass".
   */
  const statusRows = raw
    .split("\n")
    .filter((line) =>
      /^\s*\|[^|]*\|\s*(?:✅|❌|✓|✗|✔|✘|×|pass(?:ed)?|fail(?:ed)?)\s*\|/i.test(line)
    );
  return statusRows.length >= 2;
}

/**
 * A markdown test-results table, as written to `$GITHUB_STEP_SUMMARY`.
 *
 * Recognised by shape rather than by heading, because the heading is whatever
 * the workflow author chose. A table whose first column is a test name and whose
 * second column contains ✅/❌/pass/fail is a test table.
 */
function parseSummaryTable(text: string): { name: string; passed: boolean }[] {
  const rows: { name: string; passed: boolean }[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    // Separator row: |---|---|
    if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;

    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.length < 2) continue;

    const [name, status] = cells;
    if (!name || !status) continue;
    // Skip the header row and any row whose status is not a status.
    const isPass = /^(?:✅|✓|✔|pass(?:ed)?|success)$/i.test(status);
    const isFail = /^(?:❌|✗|✘|×|fail(?:ed)?|error)$/i.test(status);
    if (!isPass && !isFail) continue;

    rows.push({ name, passed: isPass });
    if (rows.length >= MAX_FAILED_NAMES) break;
  }

  return rows;
}

/** `**2 passed, 2 failed**` and variants. */
function parseSummaryLine(text: string): { passed: number | null; failed: number | null } | null {
  const m = text.match(/(\d+)\s+passed\b[^\n]*?(\d+)\s+failed\b/i);
  if (m?.[1]) {
    return { passed: Number(m[1]), failed: m[2] ? Number(m[2]) : null };
  }
  const onlyPassed = text.match(/\*\*?\s*(\d+)\s+passed\s*\*?\*?/i);
  if (onlyPassed?.[1] && /\b0\s+failed\b/i.test(text)) {
    return { passed: Number(onlyPassed[1]), failed: 0 };
  }
  return null;
}

/**
 * Strips GitHub Actions decoration and extracts the CI-level signals.
 *
 * Note what is NOT stripped: the `##[error]` line's *content* beyond the marker
 * (`Process completed with exit code 1`) is parsed for the exit code, because
 * that is the one piece of information the runner output does not contain.
 */
export function readGitHubActions(raw: string): CiView {
  const kept: string[] = [];
  const grouped: string[] = [];
  let depth = 0;
  let sawNonZeroExit = false;
  let sawErrorAnnotation = false;

  for (const line of raw.split("\n")) {
    const cmd = line.match(GH_COMMAND_RE) ?? line.match(GH_ANNOTATION_RE);
    if (cmd) {
      const kind = (cmd[1] ?? "").toLowerCase();
      const rest = cmd[2] ?? "";

      if (kind === "group" || kind === "section") {
        depth += 1;
        continue;
      }
      if (kind === "endgroup") {
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (kind === "error") {
        sawErrorAnnotation = true;
        // "Process completed with exit code 1" is the authoritative failure
        // signal when the runner's own summary was swallowed.
        const exit = rest.match(/exit code (\d+)/i)?.[1];
        if (exit !== undefined && exit !== "0") sawNonZeroExit = true;
        // Any other error annotation is a real message; keep its text.
        if (!/exit code/i.test(rest) && rest.trim()) kept.push(rest.trim());
        continue;
      }
      // command / debug / warning / notice: wrapper only, keep the payload.
      if (rest.trim()) kept.push(rest.trim());
      continue;
    }

    kept.push(line);
    if (depth > 0) grouped.push(line);
  }

  const text = kept.join("\n");
  return {
    text,
    grouped: grouped.join("\n"),
    sawNonZeroExit,
    sawErrorAnnotation,
    tableRows: parseSummaryTable(raw),
    summary: parseSummaryLine(raw),
  };
}

/* ------------------------------------------------------------------ */
/* CircleCI                                                           */
/* ------------------------------------------------------------------ */

/**
 * CircleCI prefixes every line with `TIMESTAMP | ` (or `TIMESTAMP⟩ ` in newer
 * runners). The separator is literal and unambiguous; there is no plausible
 * test line that begins with a full ISO-8601 timestamp followed by a bar.
 */
const CIRCLECI_LINE_RE = /^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*[|⟩]\s?(.*)$/;

/** `====>> Step name` section header. */
const CIRCLECI_STEP_RE = /^\s*====>>\s*(.*)$/;

/** `Exited with code exit status 1` — CircleCI's failure marker. */
const CIRCLECI_EXIT_RE = /Exited with code exit status (\d+)/i;

export function looksLikeCircleCi(raw: string): boolean {
  /*
   * Timestamps alone are NOT sufficient, and assuming they were was a bug.
   *
   * Many CI systems prefix lines with an ISO timestamp (GitLab, Buildkite, any
   * `ts`-piped log), and `sanitizeTerminalOutput` already handles those
   * generically. Treating every timestamped log as CircleCI meant a plain
   * prefixed pytest run got unwrapped twice and reported
   * `circleci_wrapper_stripped` for output that never came from CircleCI — a
   * log line that would send someone hunting for a CircleCI config that does
   * not exist.
   *
   * So the timestamp share is necessary but not sufficient: a CircleCI paste has
   * to ALSO carry one of its own markers — the `====>>` step header or the
   * `Exited with code exit status N` line. Those two do not appear anywhere else.
   */
  const lines = raw.split("\n").filter((l) => l.trim());
  if (lines.length === 0) return false;

  const hasCircleMarker = /====>>/.test(raw) || /Exited with code exit status/i.test(raw);
  if (!hasCircleMarker) return false;

  const prefixed = lines.filter((l) => CIRCLECI_LINE_RE.test(l)).length;
  // A single timestamped line inside a mostly-clean log is quoted output, not a
  // CircleCI paste.
  return prefixed >= 3 && prefixed / lines.length >= 0.3;
}

export interface CircleCiView {
  text: string;
  sawNonZeroExit: boolean;
  stepNames: string[];
}

export function readCircleCi(raw: string): CircleCiView {
  const kept: string[] = [];
  const stepNames: string[] = [];
  let sawNonZeroExit = false;

  for (const line of raw.split("\n")) {
    const exit = line.match(CIRCLECI_EXIT_RE);
    if (exit?.[1] !== undefined && exit[1] !== "0") sawNonZeroExit = true;

    const step = line.replace(CIRCLECI_LINE_RE, "$1").match(CIRCLECI_STEP_RE);
    if (step?.[1]?.trim()) {
      stepNames.push(step[1].trim());
      continue;
    }

    const stripped = line.replace(CIRCLECI_LINE_RE, "$1");
    // Shell echoes carry no test information and confuse the runners' anchors.
    if (/^\s*(#!\/bin\/|set -e|npm (?:run )?test|yarn test|pnpm test)\s*$/.test(stripped)) continue;
    if (CIRCLECI_EXIT_RE.test(stripped)) continue;
    kept.push(stripped);
  }

  return { text: kept.join("\n"), sawNonZeroExit, stepNames };
}
