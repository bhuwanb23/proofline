/**
 * Input sanitisation applied BEFORE any format detection (Phase 2.1.3).
 *
 * Two jobs, both of which must happen before parsing or every downstream parser
 * is wrong in a way that looks like a parser bug:
 *
 *   1. **ANSI escape stripping.** A developer copies output out of a terminal
 *      with colour codes intact. `\u001b[31mFAIL\u001b[0m` does not match
 *      `/^FAIL\s/`, so a Jest run with red FAILs parses as zero failures — the
 *      single most dangerous possible outcome, because it turns a contradiction
 *      into silence. This is the highest-value six lines in Phase 2.
 *
 *   2. **CI log-prefix stripping.** GitHub Actions, CircleCI and GitLab prefix
 *      every line (`2026-11-20T14:22:01.123Z | `, `##[group]`, `[32m`). Pytest's
 *      anchored `/^(\d+) passed/` never matches a prefixed line, so a real
 *      pytest run falls through to the generic counter.
 *
 * Both are pure string transforms with no format knowledge, so they cannot
 * change the meaning of text that was already clean.
 */

/**
 * `ESC [` + parameters + final byte. Covers SGR, cursor moves, OSC incl. BEL/ST.
 *
 * The `biome-ignore` must sit IMMEDIATELY above the regex literal, not above the
 * `const`. Biome's formatter reflowed the assignment onto its own line and the
 * suppression stopped applying — a lint rule firing on the one line in the
 * codebase where control characters are the entire point.
 */
const ANSI_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are the target
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** Lines for the most common CI timestamp prefixes. */
const CI_PREFIXES: RegExp[] = [
  // GitHub Actions: 2026-11-20T14:22:01.1234567Z ##[group]...
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s+/,
  // CircleCI: 2026-11-20 14:22:01 | or 2026-11-20T14:22:01Z |
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*[|:⟩>]?\s+/,
  // GitLab: [0;36m and section_start markers
  /^section_(?:start|end):\d+:[a-zA-Z_]+\s*/,
  // Unix `time`-like and generic "[12:34:56] "
  /^\[\d{2}:\d{2}:\d{2}\]\s*/,
];

/** GitHub Actions annotations that carry no test meaning. */
const GH_MARKERS = /^##\[(?:group|endgroup|debug|command|warning|error|notice|section)\]/;

export interface SanitizeResult {
  text: string;
  /** True when ANSI codes were present and removed. */
  hadAnsi: boolean;
  /** Number of lines whose prefix was stripped. */
  prefixesStripped: number;
}

/**
 * Strips ANSI escapes, CR line endings, BOM, and CI log prefixes.
 *
 * Deliberately conservative about the timestamp regexes: a test *name* that
 * begins with a date-like string is vanishingly rare, and a false strip would
 * only shorten a name, never invent a count. The failure direction is safe.
 */
export function sanitizeTerminalOutput(raw: string): SanitizeResult {
  let text = raw;

  // BOM breaks every `^` anchor on the first line.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  // Normalise line endings before anything anchors on `$` or splits on `\n`.
  text = text.replace(/\r\n?/g, "\n");

  const hadAnsi = ANSI_RE.test(text);
  if (hadAnsi) {
    ANSI_RE.lastIndex = 0;
    text = text.replace(ANSI_RE, "");
  }

  let prefixesStripped = 0;
  const lines = text.split("\n").map((line) => {
    let out = line;
    for (const re of CI_PREFIXES) {
      const next = out.replace(re, "");
      if (next !== out) {
        out = next;
        prefixesStripped += 1;
        break;
      }
    }
    if (GH_MARKERS.test(out)) {
      const next = out.replace(GH_MARKERS, "").trimStart();
      if (next !== out) {
        out = next;
        prefixesStripped += 1;
      }
    }
    return out;
  });

  return { text: lines.join("\n"), hadAnsi, prefixesStripped };
}

/**
 * Detects GitHub's PR "diff" as copied from the browser.
 *
 * The web UI renders a summary line, then per-file headers, then hunks — with
 * the `diff --git` line missing entirely. It is the single most likely thing a
 * developer pastes, because it is what you see when you review a PR, and Phase 1
 * rejected it as `unsupported_diff_format`.
 *
 * Returns the summary counts when present, so the parser can use real numbers
 * instead of only what it can count from hunks.
 */
export interface PrSummary {
  filesChanged: number | null;
  insertions: number | null;
  deletions: number | null;
}

export function extractGitHubPrSummary(raw: string): PrSummary | null {
  // "Showing 3 changed files with 47 additions and 12 deletions."
  const m = raw.match(
    /Showing\s+(\d+)\s+changed\s+files?\s+with\s+(\d+)\s+additions?\s+and\s+(\d+)\s+deletions?/i
  );
  if (m) {
    return {
      filesChanged: Number(m[1]),
      insertions: Number(m[2]),
      deletions: Number(m[3]),
    };
  }
  return null;
}

/**
 * True when the text looks like a GitHub PR page rather than a raw diff.
 *
 * Requires the summary line OR the characteristic "N additions" + filename
 * layout without any `diff --git` header. The `diff --git` absence check keeps
 * this from firing on real diffs that quote the phrase in a comment.
 */
export function looksLikeGitHubPr(raw: string): boolean {
  if (/^diff --git /m.test(raw)) return false;
  if (extractGitHubPrSummary(raw)) return true;
  return (
    /\b\d+\s+additions?\b/i.test(raw) && /\b\d+\s+deletions?\b/i.test(raw) && /^@@ /m.test(raw)
  );
}

/**
 * True when the text is a context-format (`diff -c`) patch.
 *
 * Context diffs use `*** a/file` / `--- b/file` for the file headers and
 * `***************` as the hunk separator. Critically, the `--- ` line comes
 * AFTER the `*** ` line here — the opposite of unified format — which is why
 * this must be detected before the unified parser runs, or the unified parser
 * will read `*** 1,4 ****` as a deletion.
 */
export function looksLikeContextDiff(raw: string): boolean {
  if (/^diff --git /m.test(raw)) return false;
  return /^\*{3} .+$/m.test(raw) && /\*{15,}/m.test(raw);
}
