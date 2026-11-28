//! GitHub Actions and CircleCI unwrapping (Phase 2.2.2, 2.2.3).
//! Port of `src-ts/ci-formats.ts`.
//!
//! Both CI systems DECORATE a runner's output rather than replace it, so the
//! job here is to remove the decoration and hand the inner log back to the
//! existing runner parsers. The CI-only signals (markdown summary table,
//! non-zero exit) are a fallback for when the runner's own summary was not
//! captured, never a first choice: a table can count ✅ rows but cannot tell four
//! tests from four suites, and carries no test names.

const MAX_FAILED_NAMES: usize = 200;

pub struct CiView {
    pub text: String,
    pub saw_non_zero_exit: bool,
    pub saw_error_annotation: bool,
    pub table_rows: Vec<(String, bool)>,
    pub summary: Option<(Option<usize>, Option<usize>)>,
}

/* ------------------------------------------------------------------ */
/* GitHub Actions                                                     */
/* ------------------------------------------------------------------ */

pub fn looks_like_github_actions(raw: &str) -> bool {
    let mut saw_marker = false;
    for line in raw.lines() {
        let t = line.trim_start();
        if t.starts_with("##[group]")
            || t.starts_with("##[command]")
            || t.starts_with("##[error]")
            || t.starts_with("##[warning]")
            || t.starts_with("##[notice]")
            || t.starts_with("##[section]")
            || t.starts_with("::error::")
            || t.starts_with("::warning::")
            || t.starts_with("::notice::")
        {
            saw_marker = true;
            break;
        }
    }
    if saw_marker {
        return true;
    }
    if raw.contains("Process completed with exit code") || raw.contains("$GITHUB_STEP_SUMMARY") {
        return true;
    }

    /*
     * A bare summary table with no markers at all.
     *
     * `parse_test_output` sanitises FIRST, and the sanitizer strips `##[group]`
     * markers — so by the time this runs, every GitHub Actions marker may already
     * be gone and a real workflow paste falls through to the generic counter,
     * which reports "0 passed, 0 failed" for a failing build. The table check
     * depends on no marker, so it survives sanitisation.
     */
    let status_rows = raw
        .lines()
        .filter(|line| {
            let t = line.trim();
            if !t.starts_with('|') {
                return false;
            }
            let cells: Vec<&str> = t
                .trim_start_matches('|')
                .trim_end_matches('|')
                .split('|')
                .map(|c| c.trim())
                .collect();
            if cells.len() < 2 {
                return false;
            }
            let status = cells[1].to_lowercase();
            matches!(
                status.as_str(),
                "✅" | "❌" | "✓" | "✗" | "✔" | "✘" | "×" | "pass" | "passed" | "fail" | "failed"
            )
        })
        .count();
    status_rows >= 2
}

/// `X passed, Y failed` anywhere in the text.
fn parse_summary_line(text: &str) -> Option<(Option<usize>, Option<usize>)> {
    for line in text.lines() {
        /*
         * ORDER MATTERS, and the old code assumed one order.
         *
         * Runners emit both `3 passed, 1 failed` (Vitest, Go, Mocha) and
         * `1 failed, 3 passed` (pytest, and GitHub step-summary tables). The
         * first version of this function only ever looked for " failed" AFTER
         * the " passed" it had found, so the second order returned
         * `passed: Some(3), failed: None` — and `failed: None` is what makes the
         * "all tests passed" guard fire, turning a known failure count into
         * "we cannot tell". A one-failure run then rendered as a passing run
         * with an unknown failure count, which is the single most dangerous
         * misreading in the product.
         *
         * Both directions are searched now and the counts are order-independent.
         */
        let passed = count_before(line, " passed");
        let failed = count_before(line, " failed");

        if passed.is_some() || failed.is_some() {
            /*
             * Require at least one real count and at least one of the two
             * words, so a stray sentence containing "passed" (a test NAME,
             * a prose summary) does not become a scorecard.
             */
            return Some((passed, failed));
        }

        // `**N passed**` with a separate `0 failed` and no adjacent digit.
        if line.contains(" passed") && line.contains("0 failed") {
            if let Some(p) = first_number(line) {
                return Some((Some(p), Some(0)));
            }
        }
    }
    None
}

/// The integer immediately preceding `suffix` on this line, if there is one.
///
/// `"1 failed, 3 passed"` → `count_before(line, " passed") == Some(3)`.
/// Deliberately narrow: it walks back over digits only, so `"Tests: 12 passed"`
/// works but `"3 of 3 passed"` does not silently become 3-of-3 arithmetic.
fn count_before(line: &str, suffix: &str) -> Option<usize> {
    let pos = line.find(suffix)?;
    let bytes = line[..pos].as_bytes();
    let mut i = bytes.len();
    while i > 0 && bytes[i - 1].is_ascii_digit() {
        i -= 1;
    }
    if i == bytes.len() {
        return None;
    }
    line[i..pos].trim().parse().ok()
}

fn first_number(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            return text[start..i].parse().ok();
        }
        i += 1;
    }
    None
}

/// A markdown table whose second column is a pass/fail status.
fn parse_summary_table(text: &str) -> Vec<(String, bool)> {
    let mut rows = Vec::new();

    for line_raw in text.lines() {
        let line = line_raw.trim();
        if !line.starts_with('|') {
            continue;
        }
        let inner = line.trim_start_matches('|').trim_end_matches('|');
        // Separator row: |---|---|
        if inner
            .bytes()
            .all(|b| b == b'-' || b == b':' || b == b'|' || b == b' ')
        {
            continue;
        }
        let cells: Vec<&str> = inner.split('|').map(|c| c.trim()).collect();
        if cells.len() < 2 {
            continue;
        }
        let name = cells[0];
        let status = cells[1];
        if name.is_empty() || status.is_empty() {
            continue;
        }

        let lower = status.to_lowercase();
        let is_pass = matches!(
            lower.as_str(),
            "✅" | "✓" | "✔" | "pass" | "passed" | "success"
        );
        let is_fail = matches!(
            lower.as_str(),
            "❌" | "✗" | "✘" | "×" | "fail" | "failed" | "error"
        );
        if !is_pass && !is_fail {
            continue;
        }

        rows.push((name.to_string(), is_pass));
        if rows.len() >= MAX_FAILED_NAMES {
            break;
        }
    }

    rows
}

pub fn read_github_actions(raw: &str) -> CiView {
    let mut kept: Vec<&str> = Vec::new();
    let mut depth = 0usize;
    let mut saw_non_zero_exit = false;
    let mut saw_error_annotation = false;

    for line in raw.lines() {
        let trimmed = line.trim_start();

        // ##[kind]payload and ::kind::payload
        let cmd: Option<(&str, &str)> = if let Some(rest) = trimmed.strip_prefix("##[") {
            rest.find(']').map(|end| (&rest[..end], &rest[end + 1..]))
        } else if let Some(rest) = trimmed.strip_prefix("::") {
            rest.find("::")
                .map(|end| (&rest[..end], &rest[end + 2..]))
        } else {
            None
        };

        if let Some((kind, payload)) = cmd {
            // `::error file=x,line=2::message` carries options before the `::`.
            let kind = kind.split_whitespace().next().unwrap_or(kind);
            match kind {
                "group" | "section" => {
                    depth += 1;
                }
                "endgroup" => {
                    depth = depth.saturating_sub(1);
                }
                "error" => {
                    saw_error_annotation = true;
                    if let Some(pos) = payload.find("exit code ") {
                        let digits: String = payload[pos + 10..]
                            .chars()
                            .take_while(|c| c.is_ascii_digit())
                            .collect();
                        if !digits.is_empty() && digits.trim() != "0" {
                            saw_non_zero_exit = true;
                        }
                    } else if !payload.trim().is_empty() {
                        kept.push(payload);
                    }
                }
                _ => {
                    if !payload.trim().is_empty() {
                        kept.push(payload);
                    }
                }
            }
            continue;
        }

        kept.push(line);
        let _ = depth;
    }

    CiView {
        text: kept.join("\n"),
        saw_non_zero_exit,
        saw_error_annotation,
        table_rows: parse_summary_table(raw),
        summary: parse_summary_line(raw),
    }
}

/* ------------------------------------------------------------------ */
/* CircleCI                                                           */
/* ------------------------------------------------------------------ */

/// `TIMESTAMP | payload` — the separator is literal and unambiguous.
fn strip_circle_prefix(line: &str) -> Option<&str> {
    let t = line.trim_start();
    let bytes = t.as_bytes();
    // YYYY-MM-DD
    if bytes.len() < 20 || !bytes[..4].iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if bytes[10] != b'T' && bytes[10] != b' ' {
        return None;
    }
    if bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let mut i = 19;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    if bytes.get(i) == Some(&b'Z') {
        i += 1;
    }
    while i < bytes.len() && bytes[i] == b' ' {
        i += 1;
    }
    let rest = &t[i..];
    if let Some(payload) = rest.strip_prefix('|') {
        return Some(payload.trim_start_matches(' '));
    }
    if let Some(payload) = rest.strip_prefix('⟩') {
        return Some(payload.trim_start_matches(' '));
    }
    None
}

pub fn looks_like_circleci(raw: &str) -> bool {
    // Timestamps alone are NOT sufficient: many CI systems prefix an ISO
    // timestamp, and `sanitize` handles those generically. Requiring a
    // CircleCI-specific marker keeps a prefixed pytest run from being
    // double-unwrapped and reporting a CircleCI step that never existed.
    let has_circle_marker = raw.contains("====>>") || raw.contains("Exited with code exit status");
    if !has_circle_marker {
        return false;
    }

    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return false;
    }
    let prefixed = lines
        .iter()
        .filter(|l| strip_circle_prefix(l).is_some())
        .count();
    prefixed >= 3 && (prefixed * 10) / lines.len() >= 3
}

pub struct CircleCiView {
    pub text: String,
    pub saw_non_zero_exit: bool,
    /// Section headers (`====>> Run Tests`). Collected but not consumed yet:
    /// the step name is useful for the drawer ("this output came from the Run
    /// Tests step") and keeping it costs nothing. `allow(dead_code)` rather than
    /// deleting it, so the TypeScript and Rust views stay structurally identical
    /// — a field missing on one side is how parity drift starts.
    #[allow(dead_code)]
    pub step_names: Vec<String>,
}

fn exit_status(line: &str) -> Option<usize> {
    let pos = line.find("Exited with code exit status ")?;
    let digits: String = line[pos + 29..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

pub fn read_circleci(raw: &str) -> CircleCiView {
    let mut kept: Vec<&str> = Vec::new();
    let mut step_names: Vec<String> = Vec::new();
    let mut saw_non_zero_exit = false;

    for line in raw.lines() {
        if let Some(code) = exit_status(line) {
            if code != 0 {
                saw_non_zero_exit = true;
            }
        }

        let stripped = strip_circle_prefix(line).unwrap_or(line);

        if let Some(rest) = stripped.trim_start().strip_prefix("====>>") {
            if !rest.trim().is_empty() {
                step_names.push(rest.trim().to_string());
            }
            continue;
        }

        // Shell echoes carry no test information and confuse runner anchors.
        let t = stripped.trim();
        if t.starts_with("#!/bin/")
            || t == "set -e"
            || t == "npm test"
            || t == "npm run test"
            || t == "yarn test"
            || t == "pnpm test"
        {
            continue;
        }
        if exit_status(stripped).is_some() {
            continue;
        }

        kept.push(stripped);
    }

    CircleCiView {
        text: kept.join("\n"),
        saw_non_zero_exit,
        step_names,
    }
}
