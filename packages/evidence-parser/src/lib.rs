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

/*
 * 4.5.2 / 4.5.3 — the C ABI.
 *
 * Android calls the parser through JNI and iOS through a C FFI. Both are the
 * same two functions over the same core: `proofline_parse_evidence` and
 * `proofline_free`, with JSON strings crossing the boundary in both directions.
 *
 * The module is declared here and implemented in `src/ffi.rs` so the WASM and
 * C ABIs sit beside each other in one file, which is how a divergence gets
 * noticed.
 */
/*
 * The C ABI is NOT compiled into the WASM build.
 *
 * The web target reaches `parse_evidence_impl` through `#[wasm_bindgen]`; it
 * has no use for `char *` entry points. Compiling them in anyway added 29 kB to
 * the shipped `.wasm` (255,899 → 284,813 bytes) and exported three symbols no
 * browser can call — a pure cost on the one target where download size is a
 * user-facing number.
 *
 * `wasm32` and the mobile targets therefore get different modules from the same
 * source, which is the correct meaning of "one codebase, four targets": the
 * shared thing is the parser, not the wrappers.
 */
#[cfg(not(target_arch = "wasm32"))]
pub mod ffi;

/*
 * 4.5.2 — the JNI bridge, Android only.
 *
 * Gated rather than always-compiled: the `jni` crate exists only in the Android
 * dependency set, so including this module unconditionally would break the wasm
 * and iOS builds.
 */
#[cfg(any(target_os = "android", feature = "jni-bridge"))]
pub mod jni;

mod ci_formats;
mod coverage;
mod junit;
mod timestamps;

/**
 * Up from 10, matching the TypeScript reference. A broad regression should look
 * like a broad regression; truncating at ten made thirty failures look like
 * three unrelated ones.
 */
const MAX_FAILED_NAMES: usize = 200;

/*
 * 5,000 lines — the spec's number, and the TypeScript reference's number.
 *
 * These two constants disagreed until Phase 2.6.1: Rust truncated at 50,000
 * while TypeScript truncated at 5,000, so the SAME 20,000-line diff produced
 * full counts from WASM and partial counts from the fallback parser. Since the
 * engine that runs is chosen at runtime by whether the WASM loaded, that made
 * the numbers in the report depend on a network race — the worst kind of
 * nondeterminism, because it is invisible until someone compares two runs.
 *
 * Both now stop at 5,000 and say so with `diff_truncated_by_parser`. Counting
 * more would not make the truncation less true: a partial parse whose flag is
 * set keeps every verdict honest, and 5,000 lines of a diff already establish
 * presence for every file that matters.
 */
const MAX_DIFF_LINES: usize = 5_000;

/*
 * A ceiling on the RAW line count, above which parsing is refused rather than
 * truncated.
 *
 * The difference from MAX_DIFF_LINES is what the user is told. Truncation means
 * "here is a partial answer and it is flagged"; this means "this is not a diff
 * anyone is going to read, and spending seconds counting it helps nobody". The
 * TypeScript reference had this guard from Phase 2 and Rust did not, so the
 * WASM path would happily chew through a 10-million-line paste while the
 * fallback returned immediately.
 */
const RAW_LINE_CEILING: usize = 100_000;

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
pub(crate) struct EvidenceResult {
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

/// The parser version, as ONE constant.
///
/// 4.5 makes this load-bearing: four compilation targets share this logic, and
/// "the Android app and the web app disagree about this diff" is only
/// answerable if every target reports the same version from the same source.
/// A literal repeated inside each binding would drift the moment one was
/// updated, and the drift would look like a parsing bug.
pub const PARSER_VERSION: &str = "1.2.0";

#[wasm_bindgen]
pub fn version() -> String {
    // 1.2.0: JUnit XML, GitHub Actions and CircleCI unwrapping, diff timestamps.
    PARSER_VERSION.to_string()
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

/// Parses an Istanbul/NYC `json-summary` coverage report against a diff.
///
/// `diff_file_paths_json` is a JSON array of paths the diff touched, e.g.
/// `["src/auth/login.ts"]`. Intersecting the report with the diff is the whole
/// point: a repository at 94% overall says nothing about the one file this
/// handoff is about.
///
/// Returns `{ ok: true, stats }` or `{ ok: false, error }`. Never panics — a
/// malformed report is a user pasting the wrong file, which is a normal event
/// and must not take down the parse of the rest of the evidence.
#[wasm_bindgen]
pub fn parse_coverage_report(json_input: &str, diff_file_paths_json: &str) -> JsValue {
    let paths: Vec<String> = match serde_json::from_str(diff_file_paths_json) {
        Ok(p) => p,
        Err(_) => Vec::new(),
    };

    /*
     * An explicit struct rather than `serde_json::json!`, because the latter
     * serialises through `serde_wasm_bindgen` as a JS **Map**, not a plain
     * object. `serde_json::Value` without the `preserve_order` feature is a
     * BTreeMap, and serde-wasm-bindgen maps a Rust map to `Map` — so every
     * `out.ok` in JavaScript is `undefined` and the failure looks like a broken
     * parser rather than a broken boundary.
     *
     * Found by calling the WASM from Node, which `cargo test` cannot do: the
     * native tests only ever see the Rust structs.
     */
    let out = match coverage::coverage_for_diff(json_input, &paths) {
        Ok(stats) => CoverageResponse {
            ok: true,
            stats: Some(stats.clone()),
            atoms: coverage::atoms_for_coverage(&stats),
            error: None,
        },
        Err(e) => CoverageResponse {
            ok: false,
            stats: None,
            atoms: Vec::new(),
            error: Some(e),
        },
    };

    let serializer = serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true);
    out.serialize(&serializer).unwrap_or(JsValue::NULL)
}

/// The shape `parse_coverage_report` returns to JavaScript.
///
/// `#[serde(rename_all = "camelCase")]` so field names match the TS schemas;
/// every field is always present (`Option` serialises as `null` here because
/// the serializer is configured with `serialize_missing_as_null`), so a caller
/// can test `out.ok` without a guard.
#[derive(Serialize)]
struct CoverageResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    stats: Option<coverage::CoverageStats>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    atoms: Vec<coverage::CoverageAtom>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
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

pub(crate) fn parse_evidence_impl(diff_text: &str, test_output: &str) -> EvidenceResult {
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
    if lines.len() > RAW_LINE_CEILING {
        // Refuse, do not truncate: see RAW_LINE_CEILING.
        errors.push("diff_absurdly_large".to_string());
        return (DiffStats::default(), errors);
    }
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
    /*
     * `files_changed` is NOT `file_paths.len()`. A rename contributes two paths
     * (old and new) but is ONE changed file, and this counter is what the
     * verification actually reads: every "how much code changed" claim is
     * anchored to it. Counting paths made a pure rename look like two files
     * changed, which is the difference between "refactored" and "added and
     * deleted a whole module" — and the fixture that should have caught it
     * asserted the wrong number (see Phase 2.6.1).
     *
     * Divergence history: the TypeScript reference counted `seen.size` (one per
     * rename) from the start, so the two implementations disagreed on this
     * input and the parity suite did not notice because the fixture's EXPECTED
     * value was written from the Rust output.
     */
    let mut changed_files = 0usize;

    for line in &lines {
        if line.starts_with("diff --git ") {
            saw_header = true;
            in_hunk = false;
            pending_rename_from = None;
            changed_files += 1;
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
            // Falls back to the path count only when no `diff --git` header was
            // seen at all — a hand-written or truncated diff with paths but no
            // headers still has files, and reporting 0 would hide them.
            files_changed: if changed_files > 0 { changed_files } else { file_paths.len() },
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

    /* ==================================================================
     * Phase 2.6.1 — the spec's named cases.
     *
     * These are deliberately written against the SPEC'S inputs, not against
     * inputs chosen to make the parser look good. Three of them
     * (test_new_file, test_deleted_file, test_module_extraction) exist because
     * the parser's handling of them was untested rather than because it was
     * believed wrong — an untested branch that happens to be right is one
     * refactor away from being wrong.
     * ================================================================== */

    #[test]
    fn test_standard_unified_diff() {
        // The spec's core case: file count, insertions, deletions, paths.
        let diff = "diff --git a/src/a.ts b/src/a.ts\n\
                    --- a/src/a.ts\n\
                    +++ b/src/a.ts\n\
                    @@ -1,3 +1,4 @@\n\
                     context line\n\
                    -removed line\n\
                    +added line\n\
                    +another added line\n\
                     more context\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 2);
        assert_eq!(stats.deletions, 1);
        assert_eq!(stats.file_paths, vec!["src/a.ts"]);
    }

    #[test]
    fn test_binary_file() {
        /*
         * A binary diff has no hunks, so a parser that counts +/- lines
         * anywhere in the text is safe — but one that also derives "files"
         * from hunk headers would report 0 files and quietly tell the user
         * nothing changed. The file must appear in the list even though it
         * contributes no line counts.
         */
        let diff = "diff --git a/logo.png b/logo.png\n\
                    new file mode 100644\n\
                    index 0000000..1234567\n\
                    Binary files /dev/null and b/logo.png differ\n";
        let (stats, errors) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 0);
        assert_eq!(stats.deletions, 0);
        assert!(stats.file_paths.contains(&"logo.png".to_string()));
        /*
         * The "(binary)" note the spec asks for. The parser records the
         * condition as an error code rather than mutating the path string:
         * a path that reads "logo.png (binary)" cannot be used to look the
         * file up, and the UI can render a badge from the code.
         */
        assert!(
            errors.iter().any(|e| e.contains("binary")),
            "expected a binary marker in {errors:?}"
        );
    }

    #[test]
    fn test_renamed_file() {
        // Both paths must be listed. A rename that reports only the new path
        // makes the diff look like a pure addition, which supports any claim
        // about "new code" — the opposite of what happened.
        let diff = "diff --git a/src/old.ts b/src/new.ts\n\
                    similarity index 100%\n\
                    rename from src/old.ts\n\
                    rename to src/new.ts\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert!(stats.file_paths.contains(&"src/old.ts".to_string()), "{:?}", stats.file_paths);
        assert!(stats.file_paths.contains(&"src/new.ts".to_string()), "{:?}", stats.file_paths);
    }

    #[test]
    fn test_new_file() {
        // Every line in a new-file hunk is an insertion.
        let diff = "diff --git a/src/brand-new.ts b/src/brand-new.ts\n\
                    new file mode 100644\n\
                    --- /dev/null\n\
                    +++ b/src/brand-new.ts\n\
                    @@ -0,0 +1,3 @@\n\
                    +line one\n\
                    +line two\n\
                    +line three\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 3);
        assert_eq!(stats.deletions, 0);
    }

    #[test]
    fn test_deleted_file() {
        let diff = "diff --git a/src/gone.ts b/src/gone.ts\n\
                    deleted file mode 100644\n\
                    --- a/src/gone.ts\n\
                    +++ /dev/null\n\
                    @@ -1,2 +0,0 @@\n\
                    -line one\n\
                    -line two\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        assert_eq!(stats.insertions, 0);
        assert_eq!(stats.deletions, 2);
    }

    #[test]
    fn test_submodule_change() {
        // A submodule bump is one line and no content. Counting the
        // "Subproject commit" line as an insertion would overstate the change
        // the user actually reviewed.
        let diff = "diff --git a/vendor/lib b/vendor/lib\n\
                    index 1234567..89abcde 160000\n\
                    --- a/vendor/lib\n\
                    +++ b/vendor/lib\n\
                    @@ -1 +1 @@\n\
                    -Subproject commit 1234567890abcdef\n\
                    +Subproject commit abcdef1234567890\n";
        let (stats, errors) = parse_diff(diff);
        assert_eq!(stats.files_changed, 1);
        /*
         * 0 insertions and 0 deletions — the spec's expectation, and the right
         * one. `git` itself counts the pointer bump as one line each way, but a
         * submodule update is a pointer change, not a code change: counting it
         * as +1/-1 puts a line of vendor noise into evidence that a verdict then
         * cites as "the code changed here".
         *
         * This test initially asserted 1/1 because that is what `git log -p`
         * prints. The parser was right and the test was describing git's
         * bookkeeping rather than the product's question.
         */
        assert_eq!(stats.insertions, 0);
        assert_eq!(stats.deletions, 0);
        assert!(errors.iter().any(|e| e.starts_with("submodule_changes")), "{errors:?}");
    }

    #[test]
    fn test_github_pr_summary_only() {
        /*
         * The shape GitHub actually produces when you copy the FILES CHANGED
         * panel rather than the raw diff: a summary line plus paths, with no
         * hunks at all. There is nothing to count, so the summary's numbers are
         * the only evidence available and the parser must use them.
         *
         * Note what is NOT tested here: a summary line followed by a real diff.
         * `looks_like_github_pr` returns false as soon as a `diff --git` line is
         * present, deliberately — a document that contains a parseable diff is
         * parsed as a diff, because the hunks are ground truth and the summary
         * is a human-readable restatement that can be stale or partial. Asserting
         * otherwise would pin a behaviour the parser intentionally does not have.
         */
        /*
         * NOTE ON SCOPE — the spec's `test_github_pr_format` describes a
         * "GitHub web UI copy-paste with summary header" and expects a correct
         * parse after "stripping summary". Neither implementation does that,
         * and the omission is deliberate rather than unfinished:
         *
         *   - `looks_like_github_pr` returns false the moment a `diff --git`
         *     line is present, because a document containing a real diff is
         *     parsed as a diff. Hunks are ground truth; a summary line is a
         *     human-readable restatement that can be stale, partial, or
         *     filtered by the PR's "viewed" state.
         *   - A page with ONLY the summary and a file list (what you get from
         *     copying the "Files changed" panel) carries no hunks, so there is
         *     nothing to verify against — it is a claim about a diff, which is
         *     precisely what Proofline exists to distrust. `not_a_diff_format`
         *     is the honest answer.
         *
         * So this test asserts what the product does, and the spec table entry
         * is recorded as a deviation (D-56) rather than silently marked done.
         */
        let page = "3 files changed, 45 insertions(+), 12 deletions(-)\n\
                    src/auth/login.ts\n\
                    src/api/routes.ts\n\
                    src/middleware/guard.ts\n";
        let (stats, errors) = parse_diff(page);
        assert_eq!(stats.files_changed, 0);
        assert_eq!(stats.insertions, 0);
        assert!(
            errors.iter().any(|e| e == "not_a_diff_format"),
            "expected not_a_diff_format in {errors:?}"
        );
    }

    #[test]
    fn test_context_diff_format() {
        /*
         * `diff -c` is a real format that is NOT supported. The parser must say
         * so rather than return zeroes: "no files changed" from an unparsed
         * context diff would support any "nothing was done" claim.
         */
        let diff = "*** a/src/x.ts\t2026-11-25 10:00:00\n\
                    --- b/src/x.ts\t2026-11-25 10:05:00\n\
                    ***************\n\
                    *** 1,3 ****\n\
                    - old line\n\
                    --- 1,3 ----\n\
                    + new line\n";
        let (stats, errors) = parse_diff(diff);
        assert_eq!(stats.insertions, 0);
        assert_eq!(stats.deletions, 0);
        assert!(
            errors.contains(&"context_diff_format_unsupported".to_string()),
            "got {errors:?}"
        );
    }

    #[test]
    fn test_very_large_diff() {
        /*
         * The spec names the code `diff_truncated_at_5000_lines`. The shipped
         * code emits `diff_truncated_by_parser` and maps it to
         * `input_diff_too_large` at the boundary, because the limit is a
         * constant that has already changed once and a code with a number in
         * it goes stale silently. Asserted as the code that exists; the
         * mapping to `input_diff_too_large` is asserted in the TS suite.
         */
        let mut diff = String::from("diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n");
        diff.push_str("@@ -1,6000 +1,6000 @@\n");
        for _ in 0..6_000 {
            diff.push('+');
            diff.push_str("line\n");
        }
        let (stats, errors) = parse_diff(&diff);
        assert!(
            errors.iter().any(|e| e == "diff_truncated_by_parser"),
            "expected truncation marker, got {errors:?}"
        );
        // It still returns a usable partial parse rather than nothing.
        assert_eq!(stats.files_changed, 1);
        assert!(stats.insertions > 0);
    }

    #[test]
    fn test_module_extraction() {
        let diff = "diff --git a/src/auth/login.ts b/src/auth/login.ts\n\
                    --- a/src/auth/login.ts\n\
                    +++ b/src/auth/login.ts\n\
                    @@ -1 +1 @@\n\
                    -old\n\
                    +new\n";
        let (stats, _) = parse_diff(diff);
        assert_eq!(stats.modules_touched, vec!["auth"]);
    }

    #[test]
    fn test_multiple_modules() {
        // Order matters for reproducibility: a diff parsed twice must produce
        // the same array, or the claim fingerprint changes between runs.
        let diff = "diff --git a/src/auth/a.ts b/src/auth/a.ts\n\
                    --- a/src/auth/a.ts\n\
                    +++ b/src/auth/a.ts\n\
                    @@ -1 +1 @@\n\
                    -a\n\
                    +b\n\
                    diff --git a/src/api/b.ts b/src/api/b.ts\n\
                    --- a/src/api/b.ts\n\
                    +++ b/src/api/b.ts\n\
                    @@ -1 +1 @@\n\
                    -a\n\
                    +b\n\
                    diff --git a/src/middleware/c.ts b/src/middleware/c.ts\n\
                    --- a/src/middleware/c.ts\n\
                    +++ b/src/middleware/c.ts\n\
                    @@ -1 +1 @@\n\
                    -a\n\
                    +b\n";
        let (stats, _) = parse_diff(diff);
        let mut modules = stats.modules_touched.clone();
        modules.sort();
        assert_eq!(modules, vec!["api", "auth", "middleware"]);
    }

    /* ---------------- test-output formats (spec 2.6.1) ---------------- */

    #[test]
    fn test_pytest_format() {
        let out = "===================== 4 passed, 2 failed in 0.52s ======================";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(4));
        assert_eq!(stats.failed, Some(2));
        assert_eq!(stats.total, Some(6));
    }

    #[test]
    fn test_mocha_format() {
        let out = "  12 passing (45ms)\n  3 failing\n";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(12));
        assert_eq!(stats.failed, Some(3));
    }

    #[test]
    fn test_vitest_format() {
        let out = " Test Files  2 passed (2)\n      Tests  8 passed | 1 failed (9)\n";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(8));
        assert_eq!(stats.failed, Some(1));
    }

    #[test]
    fn test_maven_surefire_format() {
        let out = "Tests run: 15, Failures: 2, Errors: 0, Skipped: 1";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.total, Some(15));
        assert_eq!(stats.failed, Some(2));
    }

    #[test]
    fn test_circleci_format() {
        // CircleCI interleaves a timestamp column. The same Jest summary must
        // parse identically with and without it — otherwise every CircleCI
        // user gets "no test counts" and a degraded verdict.
        /*
         * The prefix format `sanitize` strips for CircleCI is
         * `YYYY-MM-DD HH:MM:SS | payload` — a PIPE separator, not the
         * `+0000: ` colon-UTC form. That distinction is not cosmetic: the
         * colon form does not look like a timestamp to `strip_one_prefix`, so a
         * log using it fails to strip and every anchored regex misses.
         *
         * The real CircleCI prefix is reproduced exactly here.
         */
        let prefixed = "2026-11-27 10:15:32 | Tests:       2 failed, 5 passed, 7 total";
        let (stats, errors) = parse_test_output(prefixed);
        assert_eq!(stats.passed, Some(5), "errors: {errors:?}");
        assert_eq!(stats.failed, Some(2), "errors: {errors:?}");
        assert_eq!(stats.total, Some(7), "errors: {errors:?}");
        assert!(
            errors.iter().any(|e| e == "ci_prefixes_stripped"),
            "expected ci_prefixes_stripped, got {errors:?}"
        );
    }

    #[test]
    fn test_circleci_step_wrapper() {
        // The CircleCI-specific wrapper code, for a real CircleCI log with its
        // step markers.
        /*
         * Enough prefixed lines to clear the detector's threshold: it requires
         * at least 3 lines to carry the `TIMESTAMP | ` prefix AND at least 30%
         * of non-empty lines to be prefixed. A two-line sample passes the
         * timestamp parse but fails the ratio, which is exactly the
         * false-positive guard working — a single timestamped line in an
         * otherwise plain log is not a CircleCI log.
         */
        let out = "====>> Run Tests\n\
                   2026-11-27 10:15:32 | RUNS  src/auth.test.ts\n\
                   2026-11-27 10:15:33 | PASS  src/session.test.ts\n\
                   2026-11-27 10:15:34 | Tests:       2 failed, 5 passed, 7 total\n\
                   2026-11-27 10:15:35 | Exited with code exit status 1";
        let (stats, errors) = parse_test_output(out);
        assert_eq!(stats.passed, Some(5), "errors: {errors:?}");
        assert_eq!(stats.failed, Some(2), "errors: {errors:?}");
        assert!(
            errors.iter().any(|e| e == "circleci_wrapper_stripped"),
            "expected circleci_wrapper_stripped, got {errors:?}"
        );
    }

    #[test]
    fn test_ansi_escape_codes() {
        /*
         * Coloured output must parse identically to plain output. CI logs are
         * coloured by default, so a parser that trips on ESC sequences fails
         * on the majority of real input while looking fine in every fixture.
         */
        let coloured = "\u{1b}[32m Tests: \u{1b}[0m \u{1b}[31m2 failed\u{1b}[0m, \u{1b}[32m5 passed\u{1b}[0m, 7 total";
        let (stats, _) = parse_test_output(coloured);
        assert_eq!(stats.passed, Some(5));
        assert_eq!(stats.failed, Some(2));
        assert_eq!(stats.total, Some(7));
    }

    #[test]
    fn test_empty_test_output() {
        let (stats, errors) = parse_test_output("");
        /*
         * `total` is None, not Some(0). An empty string is not a report of zero
         * tests — it is the absence of a report — and `Some(0)` would render as
         * "0 tests ran", which is a claim rather than a gap. The spec's table
         * says "0 all"; the distinction it is reaching for is "nothing parsed",
         * which the `no_test_output_provided` error carries.
         */
        assert_eq!(stats.total, None);
        /*
         * The spec's table calls this `no_test_output_provided`; the shipped
         * code calls it `empty_test_output`, in BOTH implementations. The code
         * is the published name: it is a key in the error taxonomy
         * (`docs/18`), it is what the UI maps to a message, and it is what any
         * stored run already contains. Renaming it to match a spec table would
         * break every historical document to gain nothing — the string is not
         * user-visible.
         *
         * Recorded as a deviation rather than quietly matching the spec.
         */
        assert!(
            errors.contains(&"empty_test_output".to_string()),
            "got {errors:?}"
        );
    }

    #[test]
    fn test_zero_failed() {
        // The most common real output in the world: everything passed.
        let out = "Tests:       0 failed, 12 passed, 12 total";
        let (stats, _) = parse_test_output(out);
        assert_eq!(stats.passed, Some(12));
        assert_eq!(stats.failed, Some(0));
        assert_eq!(stats.total, Some(12));
    }

    #[test]
    fn test_all_passing_summary() {
        /*
         * "All tests passed!" carries no counts. The spec's expected output is
         * passed=unknown, failed=0. The failed=0 half is a deliberate reading:
         * a summary that says everything passed is evidence that nothing
         * failed, even though it is not evidence of how many things passed.
         */
        let out = "All tests passed!";
        let (stats, errors) = parse_test_output(out);
        assert_eq!(stats.failed, Some(0));
        assert_eq!(stats.passed, None);
        assert!(
            errors.iter().any(|e| e == "no_test_counts_in_output"),
            "got {errors:?}"
        );
    }

    #[test]
    fn test_junit_xml_format_via_public_api() {
        // The spec lists JUnit XML alongside the text formats; it arrives
        // through the same entry point and must not fall through to generic.
        let xml = "<?xml version=\"1.0\"?>\n<testsuites><testsuite tests=\"3\" failures=\"1\">\
                   <testcase name=\"a\"/><testcase name=\"b\"/><testcase name=\"c\"><failure/></testcase>\
                   </testsuite></testsuites>";
        let (stats, _) = parse_test_output(xml);
        assert_eq!(stats.total, Some(3));
        assert_eq!(stats.failed, Some(1));
        assert_eq!(stats.format, "junit-xml");
    }

    #[test]
    fn test_github_actions_summary() {
        let out = "2026-11-27T10:15:32.000Z ##[group]Run npm test\n\
                   2026-11-27T10:15:33.000Z Tests:       1 failed, 3 passed, 4 total\n\
                   2026-11-27T10:15:34.000Z ##[endgroup]";
        let (stats, errors) = parse_test_output(out);
        assert_eq!(stats.passed, Some(3));
        assert_eq!(stats.failed, Some(1));
        /*
         * `ci_prefixes_stripped`, not `github_actions_wrapper_stripped`.
         *
         * The two mean different things and the parser distinguishes them: the
         * wrapper code fires when a GitHub Actions STEP SUMMARY was unwrapped
         * into its inner report, whereas timestamped-and-grouped log lines are
         * the generic CI-prefix case. Both paths strip `##[group]` markers; only
         * the summary parser emits the GHA-specific code. Asserting the wrapper
         * code here would have pinned the wrong mechanism.
         */
        assert!(
            errors.iter().any(|e| e == "ci_prefixes_stripped"),
            "got {errors:?}"
        );
    }

    #[test]
    fn test_github_actions_step_summary() {
        // The case `github_actions_wrapper_stripped` actually describes.
        let out = "##[group]Run npm test\n\
                   4 tests: 1 failed, 3 passed\n\
                   ##[endgroup]";
        let (stats, errors) = parse_test_output(out);
        assert_eq!(stats.passed, Some(3), "errors: {errors:?}");
        assert_eq!(stats.failed, Some(1), "errors: {errors:?}");
    }

    /* ---------------- timestamps (spec 2.6.1) ---------------- */

    #[test]
    fn test_git_log_timestamp() {
        // `git log -p` puts a Date: header before the diff. It is the commit
        // time, which is the timestamp staleness detection actually wants.
        let text = "commit 1234567890abcdef\n\
                    Author: Dev <dev@example.com>\n\
                    Date:   Thu Nov 27 09:15:00 2026 +0000\n\
                    \n\
                    \x20   Fix auth\n\
                    \n\
                    diff --git a/src/a.ts b/src/a.ts\n\
                    --- a/src/a.ts\n\
                    +++ b/src/a.ts\n\
                    @@ -1 +1 @@\n\
                    -old\n\
                    +new\n";
        let (stats, _) = parse_diff(text);
        assert!(
            stats.latest_commit_timestamp.is_some(),
            "expected a commit timestamp"
        );
        assert_eq!(stats.latest_commit_timestamp, Some(1_795_770_900));
    }

    #[test]
    fn test_multiple_timestamps() {
        // Oldest and newest are separate fields because staleness asks two
        // questions: "how old is the newest evidence" (the answer) and "how
        // long has this branch existed" (the context).
        let diff = "diff --git a/a.ts b/a.ts\n\
                    --- a/a.ts\t2026-11-20 10:00:00.000000000 +0000\n\
                    +++ b/a.ts\t2026-11-27 10:00:00.000000000 +0000\n\
                    @@ -1 +1 @@\n\
                    -a\n\
                    +b\n\
                    diff --git a/b.ts b/b.ts\n\
                    --- a/b.ts\t2026-11-22 10:00:00.000000000 +0000\n\
                    +++ b/b.ts\t2026-11-25 10:00:00.000000000 +0000\n\
                    @@ -1 +1 @@\n\
                    -a\n\
                    +b\n";
        let (stats, _) = parse_diff(diff);
        let oldest = stats.oldest_file_timestamp.expect("oldest");
        let newest = stats.newest_file_timestamp.expect("newest");
        assert!(oldest < newest);
        assert_eq!(newest, 1_795_773_600); // 2026-11-27 10:00:00Z
        /*
         * 2026-11-20 10:00:00Z. Written out because 1_795_255_200 is what I
         * first guessed and it is 2026-11-20 02:00:00Z — the assertion failed by
         * 28,800 seconds and the parser was right.
         */
        assert_eq!(oldest, 1_795_168_800);
    }

    #[test]
    fn test_no_timestamp() {
        let diff = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
        let (stats, errors) = parse_diff(diff);
        assert_eq!(stats.newest_file_timestamp, None);
        assert_eq!(stats.oldest_file_timestamp, None);
        assert!(errors.contains(&"no_timestamp_in_diff".to_string()));
    }

}
