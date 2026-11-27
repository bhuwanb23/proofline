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

const MAX_FAILED_NAMES: usize = 10;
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
    "1.0.0".to_string()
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
    serde_wasm_bindgen::to_value(&result).unwrap_or(JsValue::NULL)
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

    if raw.trim().is_empty() {
        errors.push("empty_diff".to_string());
        return (DiffStats::default(), errors);
    }

    let mut lines: Vec<&str> = raw.split('\n').collect();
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

        if let Some(rest) = line.strip_prefix("+++ ") {
            if let Some(path) = strip_prefix(rest.trim()) {
                push_unique(&mut file_paths, path);
            }
            in_hunk = false;
            continue;
        }

        if let Some(rest) = line.strip_prefix("--- ") {
            if let Some(path) = strip_prefix(rest.trim()) {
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
        errors.push("unsupported_diff_format".to_string());
        return (DiffStats::default(), errors);
    }

    let mut modules: Vec<String> = file_paths
        .iter()
        .filter_map(|p| module_of(p))
        .collect();
    modules.sort();
    modules.dedup();

    (
        DiffStats {
            files_changed: file_paths.len(),
            insertions,
            deletions,
            file_paths,
            modules_touched: modules,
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

fn parse_test_output(raw: &str) -> (TestStats, Vec<String>) {
    let mut errors = Vec::new();
    let text = raw.trim();

    if text.is_empty() {
        errors.push("empty_test_output".to_string());
        return (TestStats::default(), errors);
    }

    if let Some(stats) = try_jest(text) {
        return (stats, errors);
    }
    if let Some(stats) = try_pytest(text) {
        return (stats, errors);
    }
    if let Some(stats) = try_junit(text) {
        return (stats, errors);
    }
    if let Some(stats) = try_vitest(text) {
        return (stats, errors);
    }
    if let Some(stats) = try_go(text) {
        return (stats, errors);
    }
    if let Some(stats) = try_mocha(text) {
        return (stats, errors);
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

fn try_pytest(text: &str) -> Option<TestStats> {
    // "=== 3 passed, 1 failed, 1 warning in 0.52s ==="
    let mut passed: Option<usize> = None;
    let mut failed: Option<usize> = None;
    let mut matched = false;

    for line in text.lines() {
        if !line.contains(" in ") || !(line.contains("passed") || line.contains("failed")) {
            continue;
        }
        if !(line.contains('s') && line.trim_end().ends_with('s')) {
            continue;
        }
        if let Some(v) = capture_num(line, "passed") {
            passed = Some(v);
            matched = true;
        }
        if let Some(v) = capture_num(line, "failed") {
            failed = Some(v);
            matched = true;
        }
        if matched {
            break;
        }
    }

    if !matched {
        return None;
    }

    let p = passed.unwrap_or(0);
    let f = failed.unwrap_or(0);
    let skipped = capture_num(text, "skipped");

    Some(TestStats {
        passed: Some(p),
        failed: Some(f),
        skipped,
        total: Some(p + f + skipped.unwrap_or(0)),
        failed_test_names: collect_after(text, "FAILED "),
        format: "pytest",
    })
}

fn try_junit(text: &str) -> Option<TestStats> {
    let idx = text.find("<testsuite")?;
    let rest = &text[idx..];
    let end = rest.find('>')?;
    let attrs = &rest[..end];

    let total = attr_num(attrs, "tests");
    let failures = attr_num(attrs, "failures").unwrap_or(0);
    let errors_count = attr_num(attrs, "errors").unwrap_or(0);
    let skipped = attr_num(attrs, "skipped");
    let failed = failures + errors_count;

    let passed = total.map(|t| t.saturating_sub(failed + skipped.unwrap_or(0)));

    Some(TestStats {
        passed,
        failed: Some(failed),
        skipped,
        total,
        failed_test_names: Vec::new(),
        format: "generic",
    })
}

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
    let ok_lines = text.lines().filter(|l| l.starts_with("ok ")).count();
    let fail_lines = text.lines().filter(|l| l.starts_with("FAIL ")).count();
    if ok_lines == 0 && fail_lines == 0 {
        return None;
    }

    Some(TestStats {
        passed: Some(ok_lines),
        failed: Some(fail_lines),
        skipped: None,
        total: Some(ok_lines + fail_lines),
        failed_test_names: collect_after(text, "--- FAIL: "),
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

fn attr_num(attrs: &str, name: &str) -> Option<usize> {
    let needle = format!("{}=\"", name);
    let idx = attrs.find(&needle)? + needle.len();
    let rest = &attrs[idx..];
    let end = rest.find('"')?;
    rest[..end].parse().ok()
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
        assert_eq!(version(), "1.0.0");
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
        assert!(errors.is_empty());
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
