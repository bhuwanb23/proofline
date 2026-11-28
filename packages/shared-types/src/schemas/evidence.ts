import { z } from "zod";

/**
 * Evidence vocabulary — minted ONLY by deterministic code.
 *
 * The model never constructs an EvidenceAtom. That single rule is what lets
 * the UI say "AI never invents evidence" and have it be literally true: the
 * juror may only *cite* atoms that already exist (see `validateCitations` in
 * the firebase-layer guard, Phase 1 Step 7).
 */

export const EVIDENCE_KINDS = [
  "file_added",
  "file_removed",
  "file_modified",
  "symbol_added",
  "symbol_removed",
  "route_added",
  "probe_hit",
  "probe_miss",
  "test_total",
  "test_passed",
  "test_failed",
  "suite_passed",
  "suite_failed",
  "diff_truncated",
  "diff_empty",
  /*
   * 3.5.3 — coverage.
   *
   * Deliberately NOT folded into `test_failed`. A coverage gap is not a failing
   * test: the tests passed, and 44% of a file never ran. Collapsing the two
   * would inflate failure counts and make the "all tests pass" check disagree
   * with the user's own CI — the one thing this product cannot afford to get
   * wrong.
   *
   * `coverage_total` is the report's headline; `coverage_touched` is the
   * intersection with the diff, which is the only part about THIS change;
   * `coverage_gap` is a touched file under the threshold.
   */
  "coverage_total",
  "coverage_touched",
  "coverage_gap",
] as const;

export const EvidenceKindSchema = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const EvidenceAtomSchema = z.object({
  id: z.string().min(1),
  kind: EvidenceKindSchema,
  /** One human-readable line, e.g. "0 of 1204 added lines match /refresh/i". */
  statement: z.string().min(1),
  provenance: z.object({
    source: z.string().min(1),
    path: z.string().optional(),
    detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  }),
  /** True when this atom alone can settle a matching claim. */
  decisive: z.boolean(),
});

export type EvidenceAtom = z.infer<typeof EvidenceAtomSchema>;

/* ------------------------------------------------------------------ */
/* Roll-up statistics (what the UI and the juror request consume)     */
/* ------------------------------------------------------------------ */

export const DiffStatsSchema = z.object({
  filesChanged: z.number().int().nonnegative(),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  filePaths: z.array(z.string()),
  /** Directory prefixes, e.g. "src/auth" from "src/auth/session.ts". */
  modulesTouched: z.array(z.string()),
  /*
   * Timestamps (Phase 2.2.4).
   *
   * All three are Unix SECONDS, nullable, and `null` means "the diff did not
   * say" — never "now". That distinction is the whole point: staleness
   * detection (2.2.5) compares the diff's own clock against the session's, and
   * substituting the current time for a missing timestamp would make every
   * undated diff look maximally fresh. A missing timestamp has to stay missing
   * so the verdict engine knows to fall back to other signals instead of
   * confidently concluding "this is current".
   *
   * `null` everywhere is the common case, not the exception: a plain
   * `git diff` carries no dates at all.
   */
  /** Newest timestamp seen anywhere in the diff. The staleness signal. */
  newestFileTimestamp: z.number().int().nullable().default(null),
  /** Oldest timestamp seen. Only meaningful when more than one was found. */
  oldestFileTimestamp: z.number().int().nullable().default(null),
  /** Commit date from a `git log -p` header, when the input was that shape. */
  latestCommitTimestamp: z.number().int().nullable().default(null),
});

export type DiffStats = z.infer<typeof DiffStatsSchema>;

/**
 * Test counts are NULLABLE, not non-negative integers (deviation D-26).
 *
 * The spec says non-negative integer. But "0 failed" and "we could not parse
 * the test output" are completely different facts, and the difference is the
 * whole product: a handoff claiming "all tests pass" against unparseable
 * output must resolve to UNKNOWN, never to a confident SUPPORTED. A schema
 * that forces 0 into the unknown slot manufactures a false confirmation at the
 * type level. `null` means unknown and the juror is instructed to treat it
 * as such.
 */
const Count = z.number().int().nonnegative().nullable();

export const TestStatsSchema = z.object({
  passed: Count,
  failed: Count,
  skipped: Count,
  total: Count,
  failedTestNames: z.array(z.string()),
  /**
   * Which parser matched.
   *
   * Phase 2 added `maven` (Surefire), `gradle`, `github-actions` and `ci-generic`
   * because real developers paste CI output, and "generic" was doing five jobs
   * badly. The enum is exhaustive so the evidence drawer can name the format it
   * used instead of shrugging.
   */
  format: z.enum([
    "jest-vitest",
    "pytest",
    "go",
    "maven",
    "gradle",
    "junit-xml",
    "github-actions",
    "generic",
    "none",
  ]),
});

export type TestStats = z.infer<typeof TestStatsSchema>;

/**
 * The deterministic parser's full output.
 *
 * Carries BOTH the atom list and the spec's roll-up shape. They serve
 * different consumers and both are needed (deviation D-22):
 *   - atoms  → the citation guard (a verdict must name the atoms it rests on)
 *   - stats  → the UI summary and the compact VerdictRequest payload
 * Deriving stats from atoms is trivial; deriving citable atoms from stats is
 * impossible. The atoms are the load-bearing part.
 */
export const EvidenceResultSchema = z.object({
  atoms: z.array(EvidenceAtomSchema),
  diffStats: DiffStatsSchema,
  testStats: TestStatsSchema,
  /** Transparent about what the parser could not handle. Never fatal. */
  parseErrors: z.array(z.string()),
  truncated: z.boolean().default(false),
});

export type EvidenceResult = z.infer<typeof EvidenceResultSchema>;

/* ------------------------------------------------------------------ */
/* Coverage (3.5.3)                                                    */
/* ------------------------------------------------------------------ */

/**
 * Per-file coverage for a file the diff touched.
 *
 * `linePct` is `null` — not 0 — when the file has no countable lines. A pure
 * type-declaration file is unmeasurable, not unprepared, and treating the two
 * the same would flag every `types.ts` in every repository as a gap. A flag
 * that fires on everything is a flag nobody trusts.
 */
export const FileCoverageStatSchema = z.object({
  path: z.string().min(1),
  linePct: z.number().min(0).max(100).nullable(),
  linesTotal: z.number().int().nonnegative().nullable(),
  linesCovered: z.number().int().nonnegative().nullable(),
  /** Branches taken, which lines hide: a covered line can have untaken branches. */
  branchPct: z.number().min(0).max(100).nullable(),
});

export type FileCoverageStat = z.infer<typeof FileCoverageStatSchema>;

/**
 * The coverage parser's output, in the shape the spec asks for.
 *
 * `overallCoverage` is LINE coverage. That choice is forced: lines are the only
 * category every Istanbul-compatible tool reports, and a headline figure that
 * is sometimes statements and sometimes lines is not comparable week to week.
 */
export const CoverageStatsSchema = z.object({
  overallCoverage: z.number().min(0).max(100).nullable(),
  totalFiles: z.number().int().nonnegative(),
  touchedFiles: z.array(FileCoverageStatSchema),
  touchedFilesWithLowCoverage: z.array(FileCoverageStatSchema),
  parseErrors: z.array(z.string()),
});

export type CoverageStats = z.infer<typeof CoverageStatsSchema>;

/**
 * Threshold below which a touched file is reported as a gap.
 *
 * 80% is the spec's number. It is a REPORTING threshold, not a verdict: it
 * decides what the drawer shows, never what the juror concludes.
 */
export const LOW_COVERAGE_PCT = 80;

/**
 * The coverage kinds, as a subset of `EVIDENCE_KINDS`.
 *
 * Exported so the UI can ask "is this atom about coverage?" without string
 * matching at each call site, and so adding a fourth coverage kind cannot be
 * forgotten in one of those places.
 */
export const COVERAGE_ATOM_KINDS = ["coverage_total", "coverage_touched", "coverage_gap"] as const;

export type CoverageAtomKind = (typeof COVERAGE_ATOM_KINDS)[number];

export function isCoverageAtom(kind: EvidenceKind): kind is CoverageAtomKind {
  return (COVERAGE_ATOM_KINDS as readonly string[]).includes(kind);
}

/**
 * A literal search the on-device model asks the deterministic layer to run.
 * This is Claim-Directed Probing: the model names the evidence, the parser
 * retrieves it, and the model never reports what it found.
 */
export const EvidenceProbeSchema = z.object({
  claimId: z.string().min(1),
  /** Literal, case-insensitive terms. Not sentences. */
  terms: z.array(z.string().min(1)).min(1),
  rationale: z.string(),
});

export type EvidenceProbe = z.infer<typeof EvidenceProbeSchema>;

/** Result of executing one probe across added lines. */
export const ProbeResultSchema = z.object({
  claimId: z.string().min(1),
  terms: z.array(z.string()),
  /** Added lines scanned — the denominator that makes an absence auditable. */
  linesScanned: z.number().int().nonnegative(),
  termsFound: z.array(z.string()),
  termsMissing: z.array(z.string()),
});

export type ProbeResult = z.infer<typeof ProbeResultSchema>;
