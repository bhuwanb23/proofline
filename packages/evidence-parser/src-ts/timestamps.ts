/**
 * Timestamp extraction from diff headers (Phase 2.2.4).
 *
 * Purpose: staleness detection. A handoff saying "auth is fixed" is a different
 * claim on a diff from three days ago than on one from ten minutes ago, and the
 * parser is the only layer that can establish which it is — the model must not
 * be asked to guess a date, for the same reason it is never asked to count
 * lines.
 *
 * THREE SOURCES, IN PRIORITY ORDER
 *
 *   1. `Date:` from `git log -p`. The commit's own timestamp. Most reliable,
 *      because it is recorded by git rather than implied by a filesystem.
 *   2. `+++ b/file <timestamp>`. The new file's mtime. This is what `git diff`
 *      emits with `--stat` or against another tree, and it is the closest thing
 *      to "when was this change made".
 *   3. `--- a/file <timestamp>`. The ORIGINAL file's mtime — the age of what was
 *      replaced, not of the change. Kept because it is the only timestamp in
 *      some diffs, but it is the weakest signal: a file untouched for a year and
 *      edited today has a `---` timestamp of a year ago and a `+++` of today.
 *
 * WHY SECONDS AND NOT A DATE STRING
 *
 * `DiffStats` fields are `number | null` Unix seconds. A preformatted date would
 * force every consumer to re-parse it, and the two known consumers (staleness
 * comparison, drawer display) both want arithmetic. Formatting is a UI concern.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 *
 * It never substitutes the current time for a missing timestamp. A plain
 * `git diff` has no dates at all, which is the common case, and inventing
 * "now" would make every undated diff look maximally fresh — turning the
 * absence of evidence into a confident positive, which is the one failure mode
 * this entire product exists to prevent. Missing stays `null` and the caller
 * records `no_timestamp_in_diff`.
 */

export interface DiffTimestamps {
  /** Commit date from a `git log -p` header, if present. */
  latestCommitTimestamp: number | null;
  /** Earliest and latest `+++` file timestamps. */
  oldestFileTimestamp: number | null;
  newestFileTimestamp: number | null;
  /** Which sources contributed. Used to explain the reading in the drawer. */
  sources: ("commit" | "new-file" | "old-file")[];
}

const EMPTY: DiffTimestamps = {
  latestCommitTimestamp: null,
  oldestFileTimestamp: null,
  newestFileTimestamp: null,
  sources: [],
};

/**
 * Parses a timestamp in any of the three formats git emits.
 *
 * Returns Unix SECONDS, or null. Sub-second precision is discarded: the
 * staleness threshold is measured in days, so microseconds are noise, and
 * `Date.parse` handles the high-precision fractional-seconds format git uses
 * (`2026-11-27 14:32:00.000000000 +0000`) inconsistently across engines — it
 * truncates to milliseconds in V8 but rejects nine digits in some parsers. The
 * fractional part is stripped before parsing so the behaviour is identical
 * everywhere, including the Rust port.
 */
export function parseGitTimestamp(raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;

  // ISO 8601 with optional fractional seconds and Z/offset:
  //   2026-11-27T14:32:00Z, 2026-11-27T14:32:00+00:00
  const iso = value.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/
  );
  if (iso?.[1] && iso[2]) {
    const t = Date.parse(`${iso[1]}T${iso[2]}${iso[3] === "Z" ? "Z" : (iso[3] ?? "")}`);
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  }

  // Filesystem format with nanoseconds and a numeric offset:
  //   2026-11-27 14:32:00.000000000 +0000
  const fs = value.match(/^(\d{4}-\d{2}-\d{2})[ ](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*([+-]\d{4})?$/);
  if (fs?.[1] && fs[2]) {
    const offset = fs[3] ?? "+0000";
    const t = Date.parse(`${fs[1]}T${fs[2]}${offset.slice(0, 3)}:${offset.slice(3)}`);
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  }

  // Git log format without seconds' offset normalisation:
  //   Mon Nov 25 14:32:00 2026 +0000
  const log = value.match(
    /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4} [+-]\d{4}$/
  );
  if (log) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  }

  return null;
}

/**
 * Extracts every timestamp in a diff and reduces it to the three stats fields.
 *
 * Single pass, no backtracking regexes over the whole document: diff bodies can
 * be megabytes, and every pattern here is anchored to a line start with a known
 * prefix.
 */
export function extractDiffTimestamps(text: string): DiffTimestamps {
  if (!text) return EMPTY;

  let latestCommit: number | null = null;
  let newest: number | null = null;
  let oldest: number | null = null;
  const sources = new Set<"commit" | "new-file" | "old-file">();

  const lines = text.split("\n");
  for (const line of lines) {
    /*
     * `Date:` from git log. Only the first is taken: `git log -p` for a range
     * prints many commits, and the newest is the first, which is the one that
     * describes when this change landed. Later ones are its ancestors.
     */
    if (latestCommit === null && /^Date:\s+/.test(line)) {
      const parsed = parseGitTimestamp(line.replace(/^Date:\s+/, ""));
      if (parsed !== null) {
        latestCommit = parsed;
        sources.add("commit");
      }
      continue;
    }

    /*
     * `--- a/file<TAB>2026-11-27 14:32:00.000000000 +0000`
     *
     * The separator is a TAB in git's output. Requiring one, rather than any
     * whitespace, is what keeps this from matching a diff line whose content
     * happens to look like a date — `--- a/file.js` followed by spaces and a
     * date in a removed line is not a header, and treating it as one would put a
     * bogus timestamp in the evidence.
     */
    const oldTs = line.match(/^--- \S+\t(\d{4}-\d{2}-\d{2}[ ].*)$/);
    if (oldTs?.[1]) {
      const parsed = parseGitTimestamp(oldTs[1]);
      if (parsed !== null) {
        sources.add("old-file");
        if (oldest === null || parsed < oldest) oldest = parsed;
        if (newest === null || parsed > newest) newest = parsed;
      }
      continue;
    }

    const newTs = line.match(/^\+\+\+ \S+\t(\d{4}-\d{2}-\d{2}[ ].*)$/);
    if (newTs?.[1]) {
      const parsed = parseGitTimestamp(newTs[1]);
      if (parsed !== null) {
        sources.add("new-file");
        if (oldest === null || parsed < oldest) oldest = parsed;
        if (newest === null || parsed > newest) newest = parsed;
      }
    }
  }

  /*
   * A commit timestamp IS a modification time, and the newest signal available.
   * Folding it into `newestFileTimestamp` means staleness detection has one
   * field to read instead of three, and `latestCommitTimestamp` stays available
   * for the drawer to explain where the number came from.
   */
  if (latestCommit !== null && (newest === null || latestCommit > newest)) {
    newest = latestCommit;
  }

  return {
    latestCommitTimestamp: latestCommit,
    oldestFileTimestamp: oldest,
    newestFileTimestamp: newest,
    sources: [...sources],
  };
}
