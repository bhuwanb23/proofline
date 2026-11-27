//! Proofline evidence parser.
//!
//! Design constraint that justifies this crate's existence:
//! **no network, no DOM, no Firebase, no model SDK is linked into it.**
//! The guarantee that "AI never invents evidence" is therefore enforced by a
//! module boundary rather than by code review.
//!
//! This is a port of `src-ts/parse.ts`, which is the specification. The parity
//! test feeds both implementations the same fixtures and fails on any
//! divergence. The TS version came first deliberately: writing the Rust first
//! and the reference second would mean "parity" only proves Rust equals Rust.

use serde::Serialize;
use wasm_bindgen::prelude::*;

mod ci_formats;
mod junit;
mod timestamps;

/**
 * Up from 10, matching the TypeScript reference. A broad regression should look
 * like a broad regression; truncating at ten made thirty failures look like
 * three unrelated ones.
 */
const MAX_FAILED_NAMES: usize = 200;
const MAX_DIFF_LINES: usize = 50_000;

#[derive(Serialize, Clone, Debug, Default)]
struct DiffStats {
    #[serde(rename = "filesChanged")]
    files_changed: usize,
    insertions: usize,
    deletions: usize,
    #[serde(rename = "filePaths")]
    file_paths: Vec<String>,
    #[serde(rename = "modulesTouched")]
    modules_touched: Vec<String>,
    /*
     * Unix seconds, `None` when the diff carried no date (Phase 2.2.4).
     *
     * `Option<i64>` and serialized as `null`, never as 0: the whole point is
     * that staleness detection can tell "the diff is undated" from "the diff is
     * dated 1970". `serialize_missing_as_null` in `parse_evidence` is what makes
     * `None` arrive as `null` on the JavaScript side rather than `undefined`.
     */
    #[serde(rename = "newestFileTimestamp")]
    newest_file_timestamp: Option<i64>,
    #[serde(rename = "oldestFileTimestamp")]
    oldest_file_timestamp: Option<i64>,
    #[serde(rename = "latestCommitTimestamp")]
    latest_commit_timestamp: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
struct TestStats {
    passed: Option<usize>,
    failed: Option<usize>,
    skipped: Option<usize>,
    total: Option<usize>,
    #[serde(rename = "failedTestNames")]
    failed_test_names: Vec<String>,
    format: &'static str,
}

impl Default for TestStats {
    fn default() -> Self {
        Self {
            passed: None,
            failed: None,
            skipped: None,
            total: None,
            failed_test_names: Vec::new(),
            format: "none",
        }
    }
}

#[derive(Serialize)]
struct EvidenceResult {
    #[serde(rename = "diffStats")]
    diff_stats: DiffStats,
    #[serde(rename = "testStats")]
    test_stats: TestStats,
    #[serde(rename = "parseErrors")]
    parse_errors: Vec<String>,
}

/* ------------------------------------------------------------------ */
/* Public WASM API                                                    */
/* ------------------------------------------------------------------ */

#[wasm_bindgen]
pub fn version() -> String {
    // 1.2.0: JUnit XML, GitHub Actions and CircleCI unwrapping, diff timestamps.
    "1.2.0".to_string()
}

#[wasm_bindgen]
pub fn supported_formats() -> JsValue {
    let formats = vec![
        "Jest",
        "Vitest",
        "Pytest",
        "Go test",
        "Mocha",
        "JUnit XML",
        "generic PASS/FAIL",
    ];
    serde_wasm_bindgen::to_value(&formats).unwrap_or(JsValue::NULL)
}

/// Main entry point. Never panics: every failure becomes a `parseErrors` entry.
#[wasm_bindgen]
pub fn parse_evidence(diff_text: &str, test_output: &str) -> JsValue {
    let result = parse_evidence_impl(diff_text, test_output);

    /*
     * `serialize_missing_as_null` is REQUIRED, not cosmetic.
     *
     * By default serde-wasm-bindgen turns `Option::None` into `undefined`. The
     * TypeScript reference — which `EvidenceResultSchema` describes and every
     * downstream consumer reads — uses `null`. `{skipped: undefined}` and
     * `{skipped: null}` look identical in the console and differ under
     * `toEqual`, zod's `.nullable()`, and `JSON.stringify`. The WASM parity gate
     * caught this on its first real run; the ad-hoc script that preceded it did
     * not, because it only compared six scalar fields and never touched
     * `skipped`.
     */
    let serializer = serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true);
    result.serialize(&serializer).unwrap_or(JsValue::NULL)
}

fn parse_evidence_impl(diff_text: &str, test_output: &str) -> EvidenceResult {
    let (diff_stats, mut errors) = parse_diff(diff_text);
    let (mut test_stats, test_errors) = parse_test_output(test_output);
    errors.extend(test_errors);

    // Normalise: a total of 0 alongside non-zero failures means the parser
    // found failures but no total. Recompute rather than report the impossible.
    if test_stats.total == Some(0) && test_stats.failed.unwrap_or(0) > 0 {
        test_stats.total = Some(test_stats.passed.unwrap_or(0) + test_stats.failed.unwrap_or(0));
        errors.push("tests_total_normalized".to_string());
    }

    EvidenceResult {
        diff_stats,
        test_stats,
        parse_errors: errors,
    }
}

/* ------------------------------------------------------------------ */
/* Diff                                                               */
/* ------------------------------------------------------------------ */

fn parse_diff(raw: &str) -> (DiffStats, Vec<String>) {
    let mut errors = Vec::new();

    // Phase 2.1.3: sanitise BEFORE detection, or ANSI-coloured diffs and
    // CI-prefixed output parse as empty.
    let (clean, had_ansi, _prefixes) = sanitize(raw);
    let text = clean.as_str();

    if text.trim().is_empty() {
        errors.push("empty_diff".to_string());
        return (DiffStats::default(), errors);
    }
    if had_ansi {
        errors.push("ansi_escapes_stripped".to_string());
    }

    if looks_like_github_pr(text) {
        let (files, insertions, deletions) = match github_pr_summary(text) {
            Some(v) => v,
            None => (0, 0, 0),
        };
        let mut paths: Vec<String> = Vec::new();
        for line in text.lines() {
            let candidate = line.trim();
            if candidate.is_empty() || candidate.len() >= 200 {
                continue;
            }
            if looks_like_source_path(candidate) {
                push_unique(&mut paths, candidate.to_string());
            }
        }
        let modules = modules_of(&paths);
        errors.push("github_pr_format_detected".to_string());
        let ts = timestamps::extract_diff_timestamps(text);
        if !paths.is_empty() && ts.newest_file_timestamp.is_none() {
            errors.push("no_timestamp_in_diff".to_string());
        }
        return (
            DiffStats {
                files_changed: files.max(paths.len()),
                insertions,
                deletions,
                file_paths: paths,
                modules_touched: modules,
                newest_file_timestamp: ts.newest_file_timestamp,
                oldest_file_timestamp: ts.oldest_file_timestamp,
                latest_commit_timestamp: ts.latest_commit_timestamp,
            },
            errors,
        );
    }

    if looks_like_context_diff(text) {
        let paths = context_diff_paths(text);
        let modules = modules_of(&paths);
        errors.push("context_diff_format_unsupported".to_string());
        let ts = timestamps::extract_diff_timestamps(text);
        if !paths.is_empty() && ts.newest_file_timestamp.is_none() {
            errors.push("no_timestamp_in_diff".to_string());
        }
        return (
            DiffStats {
                files_changed: paths.len(),
                insertions: 0,
                deletions: 0,
                file_paths: paths,
                modules_touched: modules,
                newest_file_timestamp: ts.newest_file_timestamp,
                oldest_file_timestamp: ts.oldest_file_timestamp,
                latest_commit_timestamp: ts.latest_commit_timestamp,
            },
            errors,
        );
    }

    let mut lines: Vec<&str> = text.split('\n').collect();
    if lines.len() > MAX_DIFF_LINES {
        lines.truncate(MAX_DIFF_LINES);
        errors.push("diff_truncated_by_parser".to_string());
    }

    let mut file_paths: Vec<String> = Vec::new();
    let mut insertions = 0usize;
    let mut deletions = 0usize;
    let mut saw_header = false;
    let mut in_hunk = false;
    let mut pending_rename_from: Option<String> = None;
    let mut binary_files = 0usize;
    let mut submodules = 0usize;

    for line in &lines {
        if line.starts_with("diff --git ") {
            saw_header = true;
            in_hunk = false;
            pending_rename_from = None;
            // Binary files emit no +++/--- lines, so the header is the only
            // place the destination path appears.
            if let Some(dest) = path_from_header(line) {
                push_unique(&mut file_paths, dest);
            }
            continue;
        }

        // `--- a/file<TAB>2026-11-27 14:32:00 +0000` — split on the TAB, or the
        // timestamp becomes part of the path and one change reports as three
        // files with two fabricated names.
        if let Some(rest) = line
            .strip_prefix("+++ ")
            .or_else(|| line.strip_prefix("--- "))
        {
            let clean = rest.split('\t').next().unwrap_or("").trim();
            if let Some(path) = strip_prefix(clean) {
                push_unique(&mut file_paths, path);
            }
            in_hunk = false;
            continue;
        }

        if let Some(rest) = line.strip_prefix("rename from ") {
            pending_rename_from = Some(rest.trim().to_string());
            continue;
        }

        if let Some(rest) = line.strip_prefix("rename to ") {
            let to = rest.trim();
            if let Some(from) = pending_rename_from.take() {
                push_unique(&mut file_paths, from);
            }
            push_unique(&mut file_paths, to.to_string());
            continue;
        }

        if line.starts_with("Binary files ") || line.starts_with("GIT binary patch") {
            binary_files += 1;
            continue;
        }

        if line.starts_with("+Subproject commit ") || line.starts_with("-Subproject commit ") {
            submodules += 1;
            in_hunk = false;
            continue;
        }

        if line.starts_with("@@") {
            in_hunk = true;
            continue;
        }

        // Only count +/- strictly inside a hunk. Outside one, a leading "-" is
        // prose from a pasted commit message, and counting it inflates evidence.
        if in_hunk {
            if line.starts_with("+++") || line.starts_with("---") {
                continue;
            }
            if line.starts_with('+') {
                insertions += 1;
            } else if line.starts_with('-') {
                deletions += 1;
            }
        }
    }

    if !saw_header {
        errors.push("not_a_diff_format".to_string());
        return (DiffStats::default(), errors);
    }

    if binary_files > 0 && insertions == 0 && deletions == 0 {
        errors.push("binary_files_only".to_string());
    }
    if submodules > 0 {
        // Two pointer lines (- and +) describe ONE changed submodule.
        let count = (submodules + 1) / 2;
        errors.push(format!("submodule_changes:{}", count));
    }

    let mut modules: Vec<String> = file_paths
        .iter()
        .filter_map(|p| module_of(p))
        .collect();
    modules.sort();
    modules.dedup();

    // Only note a missing date when there was something to date.
    let ts = timestamps::extract_diff_timestamps(text);
    if !file_paths.is_empty() && ts.newest_file_timestamp.is_none() {
        errors.push("no_timestamp_in_diff".to_string());
    }

    (
        DiffStats {
            files_changed: file_paths.len(),
            insertions,
            deletions,
            file_paths,
            modules_touched: modules,
            newest_file_timestamp: ts.newest_file_timestamp,
            oldest_file_timestamp: ts.oldest_file_timestamp,
            latest_commit_timestamp: ts.latest_commit_timestamp,
        },
        errors,
    )
}

fn push_unique(vec: &mut Vec<String>, value: String) {
    if !value.is_empty() && !vec.iter().any(|v| v == &value) {
        vec.push(value);
    }
}

fn path_from_header(line: &str) -> Option<String> {
    // "diff --git a/src/x.ts b/src/x.ts" → "src/x.ts"
    let rest = line.strip_prefix("diff --git ")?;
    let mut parts = rest.rsplitn(2, ' ');
    let dest = parts.next()?;
    dest.strip_prefix("b/").map(|s| s.to_string())
}

fn strip_prefix(path: &str) -> Option<String> {
    if path == "/dev/null" {
        return None;
    }
    if let Some(rest) = path.strip_prefix("a/") {
        return Some(rest.to_string());
    }
    if let Some(rest) = path.strip_prefix("b/") {
        return Some(rest.to_string());
    }
    Some(path.to_string())
}

fn module_of(path: &str) -> Option<String> {
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return None;
    }

    let roots = ["src", "lib", "app", "packages", "pkg", "internal", "cmd"];
    let mut start = 0usize;
    while start < parts.len() - 1 && roots.contains(&parts[start]) {
        start += 1;
    }

    // A file sitting directly under a root has no module name.
    if start == parts.len() - 1 {
        return None;
    }
    Some(parts[start].to_string())
}

/* ------------------------------------------------------------------ */
/* Test output                                                        */
/* ------------------------------------------------------------------ */


/* ================================================================== */
/* Phase 2.1.3 — sanitisation (parity with src-ts/sanitize.ts)        */
/* ================================================================== */

/// Strips ANSI escape sequences and normalises line endings.
///
/// Hand-rolled rather than a `regex` dependency: adding regex to a WASM crate
/// costs ~200 kB of binary for four escape patterns, and the state machine is
/// forty lines. The parser must stay small enough to load instantly.
fn strip_ansi(raw: &str) -> (String, bool) {
    let mut out = String::with_capacity(raw.len());
    let mut had_ansi = false;
    let mut chars = raw.chars().peekable();

    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            had_ansi = true;
            match chars.peek() {
                // CSI: ESC [ ... final byte in @..~
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                // OSC: ESC ] ... BEL or ESC \
                Some(']') => {
                    chars.next();
                    let mut prev = '\0';
                    for next in chars.by_ref() {
                        if next == '\u{7}' || (prev == '\u{1b}' && next == '\\') {
                            break;
                        }
                        prev = next;
                    }
                }
                // Single-character escape.
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        out.push(c);
    }

    (out, had_ansi)
}

/// Normalises CRLF/CR to LF and drops a leading BOM.
fn normalise_newlines(text: &str) -> String {
    let without_bom = text.strip_prefix('\u{feff}').unwrap_or(text);
    without_bom.replace("\r\n", "\n").replace('\r', "\n")
}

/// Removes CI log prefixes that break every anchored regex.
///
/// Covers GitHub Actions (`2026-11-20T14:22:01.123Z `), CircleCI
/// (`2026-11-20 14:22:01 | `) and bracketed timestamps. Returns the cleaned
/// text and how many lines were changed.
fn strip_ci_prefixes(text: &str) -> (String, usize) {
    let mut stripped = 0usize;
    let mut out = String::with_capacity(text.len());

    for (index, line) in text.split('\n').enumerate() {
        let cleaned = strip_one_prefix(line);
        if cleaned != line {
            stripped += 1;
        }
        if index > 0 {
            out.push('\n');
        }
        out.push_str(cleaned);
    }

    (out, stripped)
}

fn strip_one_prefix(line: &str) -> &str {
    // `YYYY-MM-DDTHH:MM:SS(.fff)?Z ` or `YYYY-MM-DD HH:MM:SS | `
    let bytes = line.as_bytes();
    let looks_like_date = bytes.len() > 20
        && bytes.get(4) == Some(&b'-')
        && bytes.get(7) == Some(&b'-')
        && matches!(bytes.get(10), Some(&b'T') | Some(&b' '));

    if looks_like_date {
        if let Some(sep) = line.find(['|', '⟩', '>']) {
            // Only treat it as a prefix if the timestamp is short enough to be
            // a timestamp; otherwise we would eat a test name containing a pipe.
            if sep < 40 {
                return line[sep + 1..].trim_start();
            }
        }
        if let Some(space) = line.find(' ') {
            // `2026-11-20T14:22:01.123Z ` with nothing after the separator.
            let head = &line[..space];
            if head.ends_with('Z') {
                return line[space + 1..].trim_start();
            }
        }
    }

    // `[12:34:56] `
    if bytes.len() > 10 && bytes[0] == b'[' && bytes.get(9) == Some(&b']') {
        let inner = &line[1..9];
        if inner.chars().filter(|c| *c == ':').count() == 2
            && inner.chars().all(|c| c.is_ascii_digit() || c == ':')
        {
            return line[10..].trim_start();
        }
    }

    // GitHub Actions group markers.
    for marker in [
        "##[group]",
        "##[endgroup]",
        "##[debug]",
        "##[warning]",
        "##[error]",
        "##[notice]",
    ] {
        if let Some(rest) = line.strip_prefix(marker) {
            return rest.trim_start();
        }
    }

    line
}

/// Shared pre-processing for both parsers.
fn sanitize(raw: &str) -> (String, bool, usize) {
    let normalised = normalise_newlines(raw);
    let (without_ansi, had_ansi) = strip_ansi(&normalised);
    let (without_prefixes, prefixes) = strip_ci_prefixes(&without_ansi);
    (without_prefixes, had_ansi, prefixes)
}

/// True when the text is a GitHub PR page rather than a raw diff.
fn looks_like_github_pr(text: &str) -> bool {
    if text.lines().any(|l| l.starts_with("diff --git ")) {
        return false;
    }
    let lower = text.to_lowercase();
    (lower.contains("changed file") || lower.contains("additions"))
        && lower.contains("addition")
        && lower.contains("deletion")
        && text.lines().any(|l| l.starts_with("@@ "))
}

/// True when the text is a context (`diff -c`) patch.
fn looks_like_context_diff(text: &str) -> bool {
    if text.lines().any(|l| l.starts_with("diff --git ")) {
        return false;
    }
    let has_stars_header = text
        .lines()
        .any(|l| l.starts_with("*** ") && l.len() > 4);
    let has_separator = text.lines().any(|l| l.starts_with("***************"));
    has_stars_header && has_separator
}

/// Extracts the totals GitHub prints above its PR diff.
fn github_pr_summary(text: &str) -> Option<(usize, usize, usize)> {
    // "Showing 3 changed files with 47 additions and 12 deletions."
    for line in text.lines() {
        let lower = line.to_lowercase();
        if !lower.contains("changed file") || !lower.contains("addition") {
            continue;
        }
        let nums: Vec<usize> = lower
            .split(|c: char| !c.is_ascii_digit())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        if nums.len() >= 3 {
            return Some((nums[0], nums[1], nums[2]));
        }
    }
    None
}


/* ================================================================== */
/* Phase 2 helpers — context diff paths, module roll-up, Maven, Gradle */
/* ================================================================== */

/// Collects `*** path` headers from a context-format patch.
fn context_diff_paths(text: &str) -> Vec<String> {
    let mut paths: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix("*** ") else {
            continue;
        };
        let token = rest.split_whitespace().next().unwrap_or("");
        // Line-range headers look like `*** 1,4 ****`; paths do not start with a digit.
        if token.is_empty() || token.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            continue;
        }
        if let Some(path) = strip_prefix(token) {
            push_unique(&mut paths, path);
        }
    }
    paths
}

/// True when a line looks like a bare source file path (GitHub PR layout).
fn looks_like_source_path(candidate: &str) -> bool {
    const EXTENSIONS: [&str; 30] = [
        ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java", ".kt", ".rb",
        ".php", ".cs", ".cpp", ".c", ".h", ".hpp", ".sql", ".md", ".json", ".yaml", ".yml", ".toml",
        ".css", ".scss", ".html", ".vue", ".svelte", ".swift",
    ];
    if candidate.contains(' ') {
        return false;
    }
    EXTENSIONS.iter().any(|ext| candidate.ends_with(ext))
}

fn modules_of(paths: &[String]) -> Vec<String> {
    let mut modules: Vec<String> = paths.iter().filter_map(|p| module_of(p)).collect();
    modules.sort();
    modules.dedup();
    modules
}

/// `Tests run: 4, Failures: 2, Errors: 0, Skipped: 0` (Maven Surefire).
///
/// The LAST occurrence wins: a multi-module build prints one summary per module
/// followed by the reactor total, and taking the first under-reports.
fn try_maven(text: &str) -> Option<TestStats> {
    if !text.contains("Tests run:") {
        return None;
    }

    let mut best: Option<(usize, usize, usize, usize)> = None;
    for line in text.lines() {
        let Some(idx) = line.find("Tests run: ") else {
            continue;
        };
        let tail = &line[idx + "Tests run: ".len()..];
        let nums = parse_ints(tail);
        if nums.len() >= 4 {
            best = Some((nums[0], nums[1], nums[2], nums[3]));
        }
    }

    let (total, failures, errors_count, skipped) = best?;
    let failed = failures + errors_count;

    let mut failed_names: Vec<String> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("[ERROR] ") {
            let name = rest.split_whitespace().next().unwrap_or("");
            if !name.is_empty() {
                push_unique(&mut failed_names, name.to_string());
            }
        }
        if failed_names.len() >= MAX_FAILED_NAMES {
            break;
        }
    }

    Some(TestStats {
        passed: Some(total.saturating_sub(failed + skipped)),
        failed: Some(failed),
        skipped: Some(skipped),
        total: Some(total),
        failed_test_names: failed_names,
        format: "maven",
    })
}

/// `4 tests completed, 2 failed, 1 skipped` (Gradle).
///
/// Absence of "failed" is a genuine zero — Gradle omits the clause on a clean run.
fn try_gradle(text: &str) -> Option<TestStats> {
    let mut found: Option<(usize, Option<usize>, Option<usize>)> = None;

    for line in text.lines() {
        let lower = line.to_lowercase();
        let Some(pos) = lower.find(" test") else {
            continue;
        };
        let head = lower[..pos].trim();
        if !head.chars().all(|c| c.is_ascii_digit()) || head.is_empty() {
            continue;
        }
        if !lower.contains("completed") {
            continue;
        }
        let total: usize = head.parse().ok()?;
        let failed = capture_num(&lower, "failed");
        let skipped = capture_num(&lower, "skipped");
        found = Some((total, failed, skipped));
    }

    let (total, failed, skipped) = found?;
    let failed = failed.unwrap_or(0);

    let mut failed_names: Vec<String> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.ends_with(" FAILED") {
            continue;
        }
        let name = trimmed.trim_end_matches(" FAILED").trim().to_string();
        if !name.is_empty() {
            push_unique(&mut failed_names, name);
        }
        if failed_names.len() >= MAX_FAILED_NAMES {
            break;
        }
    }

    Some(TestStats {
        passed: Some(total.saturating_sub(failed + skipped.unwrap_or(0))),
        failed: Some(failed),
        skipped,
        total: Some(total),
        failed_test_names: failed_names,
        format: "gradle",
    })
}

/// Every integer in a string, in order.
fn parse_ints(text: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut current = String::new();
    for c in text.chars() {
        if c.is_ascii_digit() {
            current.push(c);
        } else if !current.is_empty() {
            if let Ok(v) = current.parse::<usize>() {
                out.push(v);
            }
            current.clear();
        }
    }
    if !current.is_empty() {
        if let Ok(v) = current.parse::<usize>() {
            out.push(v);
        }
    }
    out
}

fn parse_test_output(raw: &str) -> (TestStats, Vec<String>) {
    let mut errors = Vec::new();

    // Phase 2.1.3: a coloured `\u{1b}[31mFAIL\u{1b}[0m` line does not match
    // `starts_with("FAIL")`, so a fully failing suite parses as zero failures.
    // Sanitising first is the highest-value change in this file.
    let (clean, had_ansi, prefixes) = sanitize(raw);
    let text = clean.trim();

    if text.is_empty() {
        errors.push("empty_test_output".to_string());
        return (TestStats::default(), errors);
    }
    if had_ansi {
        errors.push("ansi_escapes_stripped".to_string());
    }
    if prefixes > 0 {
        errors.push("ci_prefixes_stripped".to_string());
    }

    /*
     * XML FIRST, and exclusively (Phase 2.2.1).
     *
     * JUnit XML bodies contain arbitrary test names and assertion text; a
     * quoted previous run inside a failure message will match the Jest parser.
     * When the input is XML, no other parser may look at it.
     */
    if let Some(junit) = junit::parse_junit_xml(text) {
        errors.extend(junit.errors.clone());
        return (
            TestStats {
                passed: junit.passed,
                failed: junit.failed,
                skipped: junit.skipped,
                total: junit.total,
                failed_test_names: junit.failed_names,
                format: "junit-xml",
            },
            errors,
        );
    }

    /*
     * CI WRAPPERS, stripped once and tried both ways (Phase 2.2.2, 2.2.3).
     * The inner log goes back through the normal runner parsers; the CI-only
     * signals are a fallback for when the runner summary was not captured.
     */
    /*
     * Detection reads the RAW text, not the sanitised text — the same fix as the
     * TypeScript reference, and for the same reason. `sanitize` strips
     * `##[group]` markers and the `##[error] Process completed with exit code 1`
     * line, which is precisely the evidence these detectors look for. Running
     * detection after sanitisation meant a real GitHub Actions log reached here
     * looking like ordinary output and reported "0 failed" for a failing build.
     */
    let gha = if ci_formats::looks_like_github_actions(raw) {
        Some(ci_formats::read_github_actions(raw))
    } else {
        None
    };
    let circle = if ci_formats::looks_like_circleci(raw) {
        Some(ci_formats::read_circleci(raw))
    } else {
        None
    };

    if gha.is_some() {
        errors.push("github_actions_wrapper_stripped".to_string());
    }
    if circle.is_some() {
        errors.push("circleci_wrapper_stripped".to_string());
    }

    /*
     * The unwrapped payload is sanitised too: a CI log can still carry colour
     * codes inside its body, and the runner parsers anchor on line starts that
     * ANSI escapes break.
     */
    let gha_inner = gha
        .as_ref()
        .map(|g| sanitize(&g.text))
        .map(|(clean, _, _)| clean);
    let circle_inner = circle
        .as_ref()
        .map(|c| sanitize(&c.text))
        .map(|(clean, _, _)| clean);

    let mut views: Vec<(&str, bool)> = Vec::new();
    if let (Some(ref g), Some(ref inner)) = (&gha, &gha_inner) {
        views.push((inner.as_str(), g.saw_non_zero_exit || g.saw_error_annotation));
    }
    if let (Some(ref c), Some(ref inner)) = (&circle, &circle_inner) {
        views.push((inner.as_str(), c.saw_non_zero_exit));
    }
    views.push((text, false));

    for (candidate, exit_hint) in &views {
        let attempt = try_jest(candidate)
            .or_else(|| try_pytest(candidate))
            .or_else(|| try_maven(candidate))
            .or_else(|| try_gradle(candidate))
            .or_else(|| try_vitest(candidate))
            .or_else(|| try_go(candidate))
            .or_else(|| try_mocha(candidate));

        if let Some(mut stats) = attempt {
            /*
             * A non-zero exit only ever RAISES the failure count. It proves at
             * least one failure, so it can correct a zero upward and must never
             * overwrite a real count with the number 1.
             */
            if *exit_hint && stats.failed.unwrap_or(0) == 0 {
                stats.failed = Some(1);
                errors.push("ci_exit_code_implied_failure".to_string());
            }
            return (stats, errors);
        }
    }

    // CI summary table: counts and names, when no runner output survived.
    if let Some(ref g) = gha {
        if !g.table_rows.is_empty() {
            let failed_rows: Vec<&(String, bool)> =
                g.table_rows.iter().filter(|(_, pass)| !pass).collect();
            errors.push("github_summary_table_used".to_string());
            return (
                TestStats {
                    passed: Some(g.table_rows.len() - failed_rows.len()),
                    failed: Some(failed_rows.len()),
                    skipped: None,
                    total: Some(g.table_rows.len()),
                    failed_test_names: failed_rows
                        .iter()
                        .take(MAX_FAILED_NAMES)
                        .map(|(name, _)| name.clone())
                        .collect(),
                    format: "github-actions",
                },
                errors,
            );
        }
    }

    if let Some((passed, failed)) = gha.as_ref().and_then(|g| g.summary) {
        errors.push("github_summary_line_used".to_string());
        return (
            TestStats {
                passed,
                failed,
                skipped: None,
                total: match (passed, failed) {
                    (Some(p), Some(f)) => Some(p + f),
                    _ => None,
                },
                failed_test_names: Vec::new(),
                format: "github-actions",
            },
            errors,
        );
    }

    // "All tests passed" with no counts is legitimate runner output, not a
    // failure and not a zero: `passed: null, failed: 0`. That forces a
    // "tests pass" claim to UNKNOWN rather than SUPPORTED, which is correct —
    // the output asserts success without evidencing it.
    let lower = text.to_lowercase();
    let asserts_success = lower.contains("all tests pass")
        || lower.contains("all test pass")
        || lower.contains("tests passed")
        || lower.contains("test passed")
        || lower.contains("build successful")
        || lower.contains("0 failures")
        || lower.contains("0 failed");
    if asserts_success {
        errors.push("no_test_counts_in_output".to_string());
        return (
            TestStats {
                passed: None,
                failed: Some(0),
                skipped: None,
                total: None,
                failed_test_names: Vec::new(),
                format: "generic",
            },
            errors,
        );
    }

    errors.push("generic_fallback_parser_used".to_string());
    (generic_fallback(text), errors)
}

fn try_jest(text: &str) -> Option<TestStats> {
    let summary = line_starting_with(text, "Tests:")?;
    let summary = summary.trim_start_matches("Tests:");

    let passed = capture_num(summary, "passed");
    let mut failed = capture_num(summary, "failed");
    let skipped = capture_num(summary, "skipped")
        .or_else(|| capture_num(summary, "todo"))
        .or_else(|| capture_num(summary, "pending"));
    let mut total = capture_num(summary, "total");

    // Jest prints "failed" only when non-zero. Its absence next to a total is a
    // real zero, not an unknown — reporting null would make every clean run
    // look unparseable and force every test claim to UNKNOWN.
    if failed.is_none() && total.is_some() && passed.is_some() {
        failed = Some(
            total
                .unwrap_or(0)
                .saturating_sub(passed.unwrap_or(0) + skipped.unwrap_or(0)),
        );
    }
    if total.is_none() {
        total = sum_options(&[passed, failed, skipped]);
    }

    Some(TestStats {
        passed,
        failed,
        skipped,
        total,
        failed_test_names: collect(text, "● "),
        format: "jest-vitest",
    })
}

/// Pytest summaries are order-independent and the first port was not.
///
/// Real output appears as both "3 passed, 1 failed in 0.52s" and
/// "1 failed, 3 passed in 1.23s". A passed-anchored regex reads the second form
/// as one failure and zero passes — a wrong answer that overstates failure.
/// Locating the summary line by shape and then reading each label fixes both.
fn try_pytest(text: &str) -> Option<TestStats> {
    let mut summary: Option<&str> = None;
    for line in text.lines() {
        if !has_seconds_suffix(line) {
            continue;
        }
        if capture_num(line, "passed").is_none()
            && capture_num(line, "failed").is_none()
            && capture_num(line, "error").is_none()
        {
            continue;
        }
        summary = Some(line);
        break;
    }

    let line = summary?;

    let passed = capture_num(line, "passed");
    let failed = capture_num(line, "failed");
    let errors_count = capture_num(line, "error");
    let skipped = capture_num(line, "skipped");

    if passed.is_none() && failed.is_none() && errors_count.is_none() {
        return None;
    }

    let p = passed.unwrap_or(0);
    let f = failed.unwrap_or(0) + errors_count.unwrap_or(0);

    Some(TestStats {
        passed: Some(p),
        failed: Some(f),
        skipped,
        total: Some(p + f + skipped.unwrap_or(0)),
        failed_test_names: collect_after(text, "FAILED "),
        format: "pytest",
    })
}

/*
 * The Phase 1 JUnit parser lived here and read only the FIRST `<testsuite>`
 * tag, reporting the result as `format: "generic"` — so a multi-module build
 * showed the first module's counts under a name that hid the mistake. Replaced
 * by `junit.rs`, which aggregates every suite and names the format honestly.
 */

fn try_vitest(text: &str) -> Option<TestStats> {
    // "      Tests  1 failed | 3 passed (4)"
    let line = text
        .lines()
        .find(|l| l.trim_start().starts_with("Tests") && l.contains('|'))?;
    if !line.contains('|') {
        return None;
    }

    let passed = capture_num(line, "passed");
    let failed = capture_num(line, "failed");
    let skipped = capture_num(line, "skipped");
    let total = paren_num(line).or_else(|| sum_options(&[passed, failed, skipped]));

    Some(TestStats {
        passed,
        failed,
        skipped,
        total,
        failed_test_names: collect_marked_failures(text),
        format: "jest-vitest",
    })
}

fn try_go(text: &str) -> Option<TestStats> {
    // Go separates the verb from the package with a TAB, not a space:
    // "FAIL\tgithub.com/x/auth\t0.015s". `starts_with("FAIL ")` silently
    // counted zero failures on real `go test` output, which would have turned a
    // contradicted claim into a supported one. The TS reference uses `\s+`.
    let ok_lines = text
        .lines()
        .filter(|l| l.starts_with("ok ") || l.starts_with("ok\t"))
        .count();
    let fail_lines = text
        .lines()
        .filter(|l| l.starts_with("FAIL ") || l.starts_with("FAIL\t"))
        .count();
    if ok_lines == 0 && fail_lines == 0 {
        return None;
    }

    // `--- FAIL: TestRefresh (0.00s)` → `TestRefresh`; the duration is not part
    // of the name and including it made the evidence drawer look malformed.
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(idx) = line.find("--- FAIL: ") else {
            continue;
        };
        let rest = &line[idx + "--- FAIL: ".len()..];
        let name = rest.split_whitespace().next().unwrap_or("").to_string();
        if !name.is_empty() {
            push_unique(&mut names, name);
        }
        if names.len() >= MAX_FAILED_NAMES {
            break;
        }
    }

    Some(TestStats {
        passed: Some(ok_lines),
        failed: Some(fail_lines),
        skipped: None,
        total: Some(ok_lines + fail_lines),
        failed_test_names: names,
        format: "go",
    })
}

fn try_mocha(text: &str) -> Option<TestStats> {
    let mut passing: Option<usize> = None;
    let mut failing: Option<usize> = None;
    let mut pending: Option<usize> = None;

    for line in text.lines() {
        let t = line.trim_start();
        if passing.is_none() {
            if let Some(v) = leading_then_word(t, "passing") {
                passing = Some(v);
            }
        }
        if failing.is_none() {
            if let Some(v) = leading_then_word(t, "failing") {
                failing = Some(v);
            }
        }
        if pending.is_none() {
            if let Some(v) = leading_then_word(t, "pending") {
                pending = Some(v);
            }
        }
    }

    if passing.is_none() && failing.is_none() {
        return None;
    }

    let p = passing.unwrap_or(0);
    let f = failing.unwrap_or(0);

    Some(TestStats {
        passed: Some(p),
        failed: Some(f),
        skipped: pending,
        total: Some(p + f + pending.unwrap_or(0)),
        failed_test_names: Vec::new(),
        format: "generic",
    })
}

fn generic_fallback(text: &str) -> TestStats {
    let mut passed = 0usize;
    let mut failed = 0usize;

    for line in text.lines() {
        let upper = line.to_uppercase();
        // Failure first: a false positive on the pass side manufactures
        // confirmations, which is the dangerous direction.
        if upper.contains("FAIL") || line.contains('✗') || line.contains('✘') || line.contains('×') {
            failed += 1;
        } else if upper.contains("PASS") || line.contains('✓') || line.contains('✔') {
            passed += 1;
        }
    }

    TestStats {
        passed: Some(passed),
        failed: Some(failed),
        skipped: None,
        total: Some(passed + failed),
        failed_test_names: Vec::new(),
        format: "generic",
    }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

fn line_starting_with<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    text.lines().find(|l| l.starts_with(prefix))
}

/// "1 failed, 3 passed, 4 total" + "passed" → Some(3)
/// True when the text contains `in <number>s` anywhere (`in 0.52s`, `in 3.1s`).
///
/// Mirrors the TS reference's `/in\s+[\d.]+s/` — a substring test, not a line
/// suffix test, so `=== 3 passed in 0.52s ===` matches.
fn has_seconds_suffix(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        // look for "in"
        if bytes[i] == b'i' && bytes[i + 1] == b'n' {
            let mut j = i + 2;
            // require at least one whitespace
            if j < bytes.len() && bytes[j].is_ascii_whitespace() {
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                // digits and dots
                let start = j;
                while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                    j += 1;
                }
                let saw_digit = bytes[start..j].iter().any(|b| b.is_ascii_digit());
                if saw_digit && j < bytes.len() && bytes[j] == b's' {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn capture_num(text: &str, label: &str) -> Option<usize> {
    let idx = text.find(label)?;
    let before = &text[..idx];
    let digits: String = before
        .chars()
        .rev()
        .skip_while(|c| c.is_whitespace())
        .take_while(|c| c.is_ascii_digit())
        .collect::<Vec<char>>()
        .into_iter()
        .rev()
        .collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse().ok()
}

/// "… (4)" → Some(4)
fn paren_num(text: &str) -> Option<usize> {
    let start = text.rfind('(')?;
    let end = text[start..].find(')')? + start;
    text[start + 1..end].trim().parse().ok()
}

fn leading_then_word(text: &str, word: &str) -> Option<usize> {
    let idx = text.find(word)?;
    let head = text[..idx].trim();
    head.parse().ok()
}

fn sum_options(values: &[Option<usize>]) -> Option<usize> {
    let present: Vec<usize> = values.iter().filter_map(|v| *v).collect();
    if present.is_empty() {
        None
    } else {
        Some(present.iter().sum())
    }
}

/// Jest failure names: "  ● auth › refreshes a token"
fn collect(text: &str, marker: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        if let Some(idx) = line.find(marker) {
            let value = line[idx + marker.len()..].trim().to_string();
            if !value.is_empty() && !out.contains(&value) {
                out.push(value);
            }
            if out.len() >= MAX_FAILED_NAMES {
                break;
            }
        }
    }
    out
}

/// Pytest / Go style: "FAILED tests/x.py::test_y", "--- FAIL: TestRefresh"
fn collect_after(text: &str, marker: &str) -> Vec<String> {
    collect(text, marker)
}

fn collect_marked_failures(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let t = line.trim_start();
        let hit = t.starts_with('×') || t.starts_with('✗');
        if !hit {
            continue;
        }
        let value = t
            .trim_start_matches(['×', '✗'])
            .trim()
            .trim_end_matches("ms")
            .trim()
            .to_string();
        if !value.is_empty() && !out.contains(&value) {
            out.push(value);
        }
        if out.len() >= MAX_FAILED_NAMES {
            break;
        }
    }
    out
}

/* ------------------------------------------------------------------ */
/* Native tests                                                       */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_pinned() {
        assert_eq!(version(), "1.2.0");
    }

    #[test]
    fn counts_a_simple_diff() {
        let diff = "diff --git a/src/auth.ts b/src/auth.ts\n\
                    --- a/src/auth.ts\n\
                    +++ b/src/auth.ts\n\
                    @@ -1,2 +1,3 @@\n\
                    +export function issueToken() {}\n\
                    diff --git a/src/session.ts b/src/session.ts\n\
                    --- a/src/session.ts\n\
                    +++ b/src/session.ts\n";
        let (stats, errors) = parse_diff(diff);
        assert_eq!(stats.files_changed, 2);
        assert_eq!(stats.insertions, 1);
        /*
         * `no_timestamp_in_diff` is expected, not a regression. A plain
         * `git diff` carries no dates, and Phase 2.2.4 records that fact rather
         * than inventing one. Assert on the errors that would indicate a real
         * problem instead of demanding an empty list.
         */
        assert!(
            errors.iter().all(|e| e == "no_timestamp_in_diff"),
            "unexpected errors: {errors:?}"
        );
    }

    #[test]
    fn timestamps_are_extracted_from_headers() {
        let diff = "diff --git a/x.ts b/x.ts\n\
                    --- a/x.ts\t2026-11-25 14:32:00.000000000 +0000\n\
                    +++ b/x.ts\t2026-11-27 09:15:00.000000000 +0000\n\
                    @@ -1 +1,2 @@\n\
                    +const a = 1;\n";
        let (stats, errors) = parse_diff(diff);
        // The tab-separated timestamp must NOT become part of the path.
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 1);
        assert!(!errors.iter().any(|e| e == "no_timestamp_in_diff"));
        // 2026-11-27T09:15:00Z
        assert_eq!(stats.newest_file_timestamp, Some(1_795_770_900));
        // 2026-11-25T14:32:00Z
        assert_eq!(stats.oldest_file_timestamp, Some(1_795_617_120));
    }

    #[test]
    fn timestamp_parsing_matches_known_epochs() {
        use crate::timestamps::parse_git_timestamp;
        // 2026-01-01T00:00:00Z
        assert_eq!(parse_git_timestamp("2026-01-01T00:00:00Z"), Some(1_767_225_600));
        // Same instant, expressed with a +05:30 offset.
        assert_eq!(
            parse_git_timestamp("2026-01-01T05:30:00+05:30"),
            Some(1_767_225_600)
        );
        // Filesystem format with nanoseconds.
        assert_eq!(
            parse_git_timestamp("2026-01-01 00:00:00.000000000 +0000"),
            Some(1_767_225_600)
        );
        // git log format.
        assert_eq!(
            parse_git_timestamp("Thu Jan 1 00:00:00 2026 +0000"),
            Some(1_767_225_600)
        );
        // Garbage stays None — never "now".
        assert_eq!(parse_git_timestamp("yesterday"), None);
        assert_eq!(parse_git_timestamp(""), None);
    }

    #[test]
    fn junit_aggregates_multiple_suites() {
        let xml = "<testsuites tests=\"6\" failures=\"2\" errors=\"0\" skipped=\"1\">\
                   <testsuite tests=\"3\" failures=\"1\"><testcase name=\"a\"/></testsuite>\
                   <testsuite tests=\"3\" failures=\"1\"><testcase name=\"b\"/></testsuite>\
                   </testsuites>";
        let parsed = crate::junit::parse_junit_xml(xml).expect("xml");
        assert_eq!(parsed.total, Some(6));
        assert_eq!(parsed.failed, Some(2));
        assert_eq!(parsed.skipped, Some(1));
        assert_eq!(parsed.passed, Some(3));
    }

    #[test]
    fn junit_never_panics_on_broken_xml() {
        for input in [
            "<testsuite",
            "<testsuites><testsuite tests=\"3\"",
            "<testsuite tests=\"x\" failures=\"y\"/>",
            "<testsuite><testcase><failure></testcase></testsuite>",
        ] {
            let _ = crate::junit::parse_junit_xml(input);
        }
    }

    #[test]
    fn binary_file_still_counts() {
        let diff = "diff --git a/assets/logo.png b/assets/logo.png\n\
                    Binary files a/assets/logo.png and b/assets/logo.png differ\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 0);
    }

    #[test]
    fn empty_diff_reports_reason() {
        let (stats, errors) = parse_diff("");
        assert_eq!(stats.files_changed, 0);
        assert!(errors.contains(&"empty_diff".to_string()));
    }

    #[test]
    fn jest_summary_parses() {
        let out = "  ● auth › refreshes a token\nTests:       1 failed, 3 passed, 4 total";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(3));
        assert_eq!(stats.failed, Some(1));
        assert_eq!(stats.total, Some(4));
        assert_eq!(stats.failed_test_names, vec!["auth › refreshes a token"]);
    }

    #[test]
    fn missing_failed_count_is_zero_not_null() {
        let (stats, _) = parse_test_output("Tests: 4 passed, 4 total");
        assert_eq!(stats.passed, Some(4));
        assert_eq!(stats.failed, Some(0));
    }

    #[test]
    fn go_test_counts_ok_and_fail_lines() {
        let out = "ok   pkg/auth 0.3s\nFAIL pkg/api  0.8s";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(1));
        assert_eq!(stats.failed, Some(1));
        assert_eq!(stats.format, "go");
    }

    #[test]
    fn unrecognised_output_uses_generic_fallback() {
        let (stats, errors) = parse_test_output("1 PASS\n1 FAIL");
        assert_eq!(stats.format, "generic");
        assert!(errors.contains(&"generic_fallback_parser_used".to_string()));
    }
}
