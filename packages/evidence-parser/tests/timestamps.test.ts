import { describe, expect, it } from "vitest";
import { extractDiffTimestamps, parseGitTimestamp } from "../src-ts/timestamps";

/**
 * Diff timestamp extraction (Phase 2.2.4).
 *
 * The single most important property is stated first and asserted everywhere:
 * a missing timestamp is `null`, never a plausible-looking number. Staleness
 * detection is built on these fields, and inventing "now" would make every
 * undated diff look maximally fresh — the exact failure this product exists to
 * prevent, committed by the layer that is supposed to be incorruptible.
 */
describe("parseGitTimestamp", () => {
  const EPOCH_2026 = 1_767_225_600; // 2026-01-01T00:00:00Z

  it("parses every format git emits, to the same instant", () => {
    const formats = [
      "2026-01-01T00:00:00Z",
      "2026-01-01T05:30:00+05:30",
      "2026-01-01T00:00:00+00:00",
      "2026-01-01 00:00:00.000000000 +0000",
      "Thu Jan 1 00:00:00 2026 +0000",
    ];
    for (const format of formats) {
      expect(parseGitTimestamp(format), format).toBe(EPOCH_2026);
    }
  });

  it("honours the offset rather than ignoring it", () => {
    // Same wall-clock string, different offsets, different instants. A parser
    // that dropped the offset would pass a naive round-trip test and be wrong
    // by hours — which is invisible until it crosses a staleness threshold.
    const utc = parseGitTimestamp("2026-01-01T12:00:00+00:00");
    const ist = parseGitTimestamp("2026-01-01T12:00:00+05:30");
    // `toBeNull` first narrows the type for the subtraction below and — more
    // usefully — makes a null result fail on the line that caused it rather than
    // as a confusing NaN comparison.
    expect(utc).toBeTypeOf("number");
    expect(ist).toBeTypeOf("number");
    expect((utc ?? 0) - (ist ?? 0)).toBe(5.5 * 3600);
  });

  it("returns null for anything it cannot parse", () => {
    for (const input of ["", "yesterday", "2026", "not a date", "Mon", "2026-13-45T99:99:99Z"]) {
      expect(parseGitTimestamp(input), input).toBeNull();
    }
  });

  it("strips nine-digit sub-second precision", () => {
    // git's filesystem format emits nanoseconds. `Date.parse` handles them
    // inconsistently across engines, so they are stripped before parsing.
    expect(parseGitTimestamp("2026-01-01 00:00:00.123456789 +0000")).toBe(EPOCH_2026);
    expect(parseGitTimestamp("2026-01-01T00:00:00.999Z")).toBe(EPOCH_2026);
  });
});

describe("extractDiffTimestamps", () => {
  it("returns all nulls for a plain diff with no dates", () => {
    // The COMMON case. A plain `git diff` has no timestamps at all.
    const result = extractDiffTimestamps(
      "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n+a"
    );
    expect(result.newestFileTimestamp).toBeNull();
    expect(result.oldestFileTimestamp).toBeNull();
    expect(result.latestCommitTimestamp).toBeNull();
    expect(result.sources).toEqual([]);
  });

  it("reads both sides of a file header and separates oldest from newest", () => {
    const result = extractDiffTimestamps(
      [
        "diff --git a/x.ts b/x.ts",
        "--- a/x.ts\t2026-11-25 14:32:00.000000000 +0000",
        "+++ b/x.ts\t2026-11-27 09:15:00.000000000 +0000",
      ].join("\n")
    );
    expect(result.newestFileTimestamp).toBe(1_795_770_900);
    expect(result.oldestFileTimestamp).toBe(1_795_617_120);
    expect(result.sources).toContain("new-file");
    expect(result.sources).toContain("old-file");
  });

  it("requires a TAB before the timestamp", () => {
    /*
     * A removed line whose CONTENT happens to begin with a date is not a header.
     * Without the TAB requirement, this would put a fabricated timestamp into the
     * evidence — and staleness detection would then report with confidence that
     * a file was modified on a date nobody claimed.
     */
    const result = extractDiffTimestamps(
      [
        "diff --git a/x.ts b/x.ts",
        "@@ -1,2 +1,2 @@",
        '-const msg = "--- a/x.ts   2026-11-27 09:15:00 +0000";',
      ].join("\n")
    );
    expect(result.newestFileTimestamp).toBeNull();
  });

  it("uses the FIRST commit date from a git log paste", () => {
    /*
     * `git log -p` prints newest first. The first `Date:` is the commit that
     * landed, and every later one is its ancestor — using the last would date
     * the change to whenever the repository was created.
     */
    const result = extractDiffTimestamps(
      [
        "commit def456",
        "Author: Dev <dev@example.com>",
        "Date:   Fri Nov 27 09:15:00 2026 +0000",
        "",
        "    Implement auth",
        "",
        "commit abc123",
        "Date:   Mon Jan 5 00:00:00 2026 +0000",
      ].join("\n")
    );
    expect(result.latestCommitTimestamp).toBe(1_795_770_900);
    expect(result.sources).toContain("commit");
  });

  it("folds the commit date into newestFileTimestamp", () => {
    // Staleness detection reads ONE field. A commit date is a modification time
    // and the strongest available signal, so it wins when newer.
    const result = extractDiffTimestamps(["Date:   Fri Nov 27 09:15:00 2026 +0000"].join("\n"));
    expect(result.newestFileTimestamp).toBe(result.latestCommitTimestamp);
  });

  it("keeps the newest file date when it beats the commit date", () => {
    const result = extractDiffTimestamps(
      [
        "Date:   Mon Jan 5 00:00:00 2026 +0000",
        "+++ b/x.ts\t2026-11-27 09:15:00.000000000 +0000",
      ].join("\n")
    );
    // The file header is later, so `newest` reflects it, not the commit.
    expect(result.newestFileTimestamp).toBe(1_795_770_900);
    // Mon Jan 5 2026 00:00:00 +0000 — five days after the epoch used elsewhere.
    expect(result.latestCommitTimestamp).toBe(1_767_571_200);
  });

  it("handles empty and whitespace input without throwing", () => {
    for (const input of ["", "   ", "\n\n\n"]) {
      const r = extractDiffTimestamps(input);
      expect(r.newestFileTimestamp).toBeNull();
    }
  });
});
