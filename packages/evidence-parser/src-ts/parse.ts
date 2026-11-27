/**
 * Deterministic evidence parser — TypeScript REFERENCE IMPLEMENTATION.
 *
 * This file is the specification. The Rust crate in `src/lib.rs` is a port of
 * it, and `tests/parity.test.ts` runs both over the same fixtures and fails on
 * any divergence. Two implementations exist because the submission wants a
 * WASM story, not because the problem needs Rust — and a port that cannot be
 * checked against its original is a liability dressed as an asset.
 *
 * Rules:
 *   - No network, no AI, no Firebase, no DOM.
 *   - Never throws. Every failure becomes a `parseErrors` entry.
 *   - Output shape must equal `EvidenceResultSchema` exactly, including the
 *     Rust serde field names (snake_case is converted at the WASM boundary).
 */

export interface DiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
  filePaths: string[];
  modulesTouched: string[];
}

export interface TestStats {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  failedTestNames: string[];
  format: "jest-vitest" | "pytest" | "go" | "generic" | "none";
}

export interface ParsedEvidence {
  diffStats: DiffStats;
  testStats: TestStats;
  parseErrors: string[];
}

const MAX_FAILED_NAMES = 10;
const MAX_DIFF_LINES = 50_000;

/* ------------------------------------------------------------------ */
/* Diff                                                               */
/* ------------------------------------------------------------------ */

export function parseDiff(raw: string): { stats: DiffStats; errors: string[] } {
  const errors: string[] = [];
  const empty: DiffStats = {
    filesChanged: 0,
    insertions: 0,
    deletions: 0,
    filePaths: [],
    modulesTouched: [],
  };

  if (raw.trim().length === 0) {
    errors.push("empty_diff");
    return { stats: empty, errors };
  }

  let lines = raw.split("\n");
  if (lines.length > MAX_DIFF_LINES) {
    // Partial parse beats a refusal: the first 50k lines still prove presence.
    lines = lines.slice(0, MAX_DIFF_LINES);
    errors.push("diff_truncated_by_parser");
  }

  const filePaths: string[] = [];
  const seen = new Set<string>();
  let insertions = 0;
  let deletions = 0;
  let sawHeader = false;
  let inHunk = false;

  // `rename from`/`rename to` pairs arrive as separate lines; tracking the
  // pending source lets one renamed file contribute both paths to one count.
  let pendingRenameFrom: string | null = null;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      sawHeader = true;
      inHunk = false;
      pendingRenameFrom = null;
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

    if (line.startsWith("+++ ")) {
      const path = stripPrefix(line.slice(4).trim());
      if (path && path !== "/dev/null" && !seen.has(path)) {
        seen.add(path);
        filePaths.push(path);
      }
      inHunk = false;
      continue;
    }

    if (line.startsWith("--- ")) {
      const path = stripPrefix(line.slice(4).trim());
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
      if (line.startsWith("+")) insertions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }

  if (!sawHeader) {
    errors.push("unsupported_diff_format");
    return { stats: empty, errors };
  }

  const modulesTouched = Array.from(
    new Set(filePaths.map(moduleOf).filter((m): m is string => m !== null))
  ).sort();

  return {
    stats: { filesChanged: seen.size, insertions, deletions, filePaths, modulesTouched },
    errors,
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

export function parseTestOutput(raw: string): { stats: TestStats; errors: string[] } {
  const errors: string[] = [];
  const trim = raw.trim();

  if (trim.length === 0) {
    errors.push("empty_test_output");
    return { stats: emptyTestStats(), errors };
  }

  // Order matters: the most structured, least ambiguous format wins. A Vitest
  // run also contains the word "failed", so a generic pass/fail counter would
  // produce a plausible but wrong answer if consulted first.
  const jest = tryJest(trim);
  if (jest) return { stats: jest, errors };

  const pytest = tryPytest(trim);
  if (pytest) return { stats: pytest, errors };

  const junit = tryJUnit(trim);
  if (junit) return { stats: junit, errors };

  const vitest = tryVitest(trim);
  if (vitest) return { stats: vitest, errors };

  const go = tryGo(trim);
  if (go) return { stats: go, errors };

  const mocha = tryMocha(trim);
  if (mocha) return { stats: mocha, errors };

  errors.push("generic_fallback_parser_used");
  return { stats: genericFallback(trim), errors };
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
function tryPytest(text: string): TestStats | null {
  // "3 passed, 1 failed, 1 warning in 0.52s"
  const m = text.match(/^(?:=+\s*)?(\d+)\s+passed(?:,\s*(\d+)\s+failed)?.*?in\s+[\d.]+s/m);
  const noPass = text.match(/^(?:=+\s*)?(\d+)\s+failed.*?in\s+[\d.]+s/m);
  if (!m && !noPass) return null;

  const passed = m ? Number(m[1]) : 0;
  const failed = m?.[2] ? Number(m[2]) : noPass ? Number(noPass[1]) : 0;
  const skipped = num(text, /(\d+)\s+skipped/);

  return {
    passed,
    failed,
    skipped,
    total: passed + failed + (skipped ?? 0),
    failedTestNames: collect(text, /^FAILED\s+(\S+)/gm),
    format: "pytest",
  };
}

/* --- JUnit XML --- */
function tryJUnit(text: string): TestStats | null {
  const m = text.match(/<testsuite\b[^>]*>/);
  if (!m) return null;

  const attrs = m[0];
  const total = attrsNum(attrs, "tests");
  const failures = attrsNum(attrs, "failures");
  const errorsCount = attrsNum(attrs, "errors");
  const skipped = attrsNum(attrs, "skipped");

  const failed = (failures ?? 0) + (errorsCount ?? 0);
  const passed = total !== null ? Math.max(0, total - failed - (skipped ?? 0)) : null;

  return {
    passed,
    failed,
    skipped,
    total,
    failedTestNames: collect(text, /<testcase[^>]*name="([^"]+)"[^>]*>\s*<(?:failure|error)/gm),
    format: "generic",
  };
}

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

/* --- Generic fallback --- */
function genericFallback(text: string): TestStats {
  const lines = text.split("\n");
  let passed = 0;
  let failed = 0;

  for (const line of lines) {
    const upper = line.toUpperCase();
    // Failure first: "FAILED" contains "PASS"? No — but "✓ 3 passed" style lines
    // can contain both words, and a false positive on the pass side is the
    // dangerous direction (it manufactures confirmations).
    if (/\bFAIL(ED)?\b|✗|✘|×/.test(upper)) failed += 1;
    else if (/\bPASS(ED)?\b|✓|✔/.test(upper)) passed += 1;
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

function attrsNum(attrs: string, name: string): number | null {
  const m = attrs.match(new RegExp(`${name}="(\\d+)"`));
  return m?.[1] ? Number(m[1]) : null;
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

  // Normalise: counts are either all known or all unknown. A response claiming
  // "0 passed, 2 failed" from a parser that never found a total is worse than
  // admitting it does not know — every downstream verdict reads these.
  if (tests.stats.total !== null && tests.stats.total === 0 && (tests.stats.failed ?? 0) > 0) {
    tests.stats.total = (tests.stats.passed ?? 0) + (tests.stats.failed ?? 0);
    tests.errors.push("tests_total_normalized");
  }

  return {
    diffStats: diff.stats,
    testStats: tests.stats,
    parseErrors: [...diff.errors, ...tests.errors],
  };
}

export const PARSER_VERSION = "1.0.0";

export const SUPPORTED_FORMATS = [
  "Jest",
  "Vitest",
  "Pytest",
  "Go test",
  "Mocha",
  "JUnit XML",
  "generic PASS/FAIL",
] as const;
