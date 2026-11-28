//! Istanbul / NYC coverage report parsing.
//!
//! # Why this module exists, and what it must not become
//!
//! A handoff that says "94% test coverage" is currently unverifiable: no
//! coverage report is parsed as evidence, so the claim comes back UNSUPPORTED
//! even when it is perfectly true. 3.5.3 fixes a missing INPUT, and that is all
//! it fixes.
//!
//! Coverage measures whether lines were EXECUTED. It does not measure whether
//! the assertions were any good, and a line can be covered by a test that
//! asserts nothing at all:
//!
//! ```js
//! it("rotates the refresh token", () => { rotateToken(); })  // zero assertions
//! ```
//!
//! That test covers every line of `rotateToken` and proves nothing about
//! rotation. So a high coverage number is NOT evidence that a behaviour claim
//! is true, and this module must never be allowed to mint an atom implying
//! otherwise.
//!
//! The line this module holds: **coverage can contradict a coverage claim, and
//! can refute a "tested" claim when a touched file is barely exercised — but it
//! can never confirm that behaviour works.** A coverage atom is decisive in
//! exactly one direction. The atom builders below are written so that asymmetry
//! is expressed in code rather than in a comment somebody can drift from.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One category (lines, statements, functions, branches) as Istanbul writes it.
///
/// Untrusted input: every field is optional and may be negative, absurd, or
/// missing. `parse_coverage_report` never panics on any of these; it reports a
/// parse error and returns `None` for the percentage instead.
#[derive(Debug, Clone, Default, Deserialize)]
struct CoverageSummary {
    #[serde(default)]
    total: Option<f64>,
    #[serde(default)]
    covered: Option<f64>,
    #[serde(default)]
    pct: Option<f64>,
}

/// Per-file entry. Istanbul in `json-summary` format puts lines/statements/
/// functions/branches at the same level as the file key's value.
#[derive(Debug, Clone, Default, Deserialize)]
struct FileCoverage {
    #[serde(default)]
    lines: Option<CoverageSummary>,
    #[serde(default)]
    statements: Option<CoverageSummary>,
    #[serde(default)]
    functions: Option<CoverageSummary>,
    #[serde(default)]
    branches: Option<CoverageSummary>,
}

/// A file's coverage, reduced to what the verdict layer can actually use.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FileCoverageStat {
    /// Path as the report wrote it (`src/auth/login.ts`).
    pub path: String,
    /// Line coverage percentage, 0–100. `None` when the file has no countable
    /// lines — a file of pure type declarations is not "0% covered", it is
    /// unmeasurable, and treating the two as equal would flag every `types.ts`
    /// in every repository as a coverage gap.
    #[serde(rename = "linePct")]
    pub line_pct: Option<f64>,
    #[serde(rename = "linesTotal")]
    pub lines_total: Option<u64>,
    #[serde(rename = "linesCovered")]
    pub lines_covered: Option<u64>,
    /*
     * Branch coverage, and why it is carried even though lines is the headline.
     *
     * A file can be at 100% line coverage while most of its branches are never
     * taken: `if (token.expired) {...}` counts as covered the moment the line
     * runs, whether or not `expired` was ever true. For a handoff claiming
     * "refresh token rotation is implemented AND TESTED", the untaken branch is
     * frequently the exact thing the claim is about — the expiry path.
     *
     * `None` when the report has no countable branches, so "no branches" does
     * not read as "0% of branches".
     */
    #[serde(rename = "branchPct")]
    pub branch_pct: Option<f64>,
}

/// The whole report, reduced.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CoverageStats {
    /// Overall LINE coverage, 0–100. The spec calls this `overallCoverage`.
    #[serde(rename = "overallCoverage")]
    pub overall_coverage: Option<f64>,
    /// How many files the report contains at all.
    #[serde(rename = "totalFiles")]
    pub total_files: usize,
    /// Coverage for files that ALSO appear in the diff — the intersection, which
    /// is the only part of a coverage report that has anything to do with this
    /// change. A repository can be at 94% overall and 0% on the file the handoff
    /// is actually about.
    #[serde(rename = "touchedFiles")]
    pub touched_files: Vec<FileCoverageStat>,
    /// Touched files below [`LOW_COVERAGE_PCT`], worst first.
    #[serde(rename = "touchedFilesWithLowCoverage")]
    pub touched_files_with_low_coverage: Vec<FileCoverageStat>,
    #[serde(rename = "parseErrors")]
    pub parse_errors: Vec<String>,
}

/// Below this line-coverage percentage, a touched file is reported as a gap.
pub const LOW_COVERAGE_PCT: f64 = 80.0;

/// Parses an Istanbul `json-summary` (or `coverage-summary.json`) report.
///
/// Returns `Err` only when the input is not a JSON object at all. Anything
/// object-shaped is parsed leniently: unknown keys are ignored, missing
/// categories become `None`, so a report from a different Istanbul version
/// degrades to fewer facts instead of failing outright.
pub fn parse_coverage_json(json_input: &str) -> Result<CoverageStats, String> {
    let raw: serde_json::Value =
        serde_json::from_str(json_input).map_err(|e| format!("coverage_not_json: {e}"))?;

    let obj = raw
        .as_object()
        .ok_or_else(|| "coverage_not_object: report is not a JSON object".to_string())?;

    let mut parse_errors: Vec<String> = Vec::new();
    let mut files: BTreeMap<String, FileCoverage> = BTreeMap::new();
    let mut overall: Option<f64> = None;

    for (key, value) in obj {
        if key == "total" {
            /*
             * `total` is the roll-up. Istanbul writes it in every json-summary;
             * a report missing it is not fatally broken, so this stays optional
             * and the overall figure falls back to computing from the files.
             */
            if let Ok(t) = serde_json::from_value::<FileCoverage>(value.clone()) {
                overall = t.lines.as_ref().and_then(pct_of);
            } else {
                parse_errors.push("coverage_total_unreadable".to_string());
            }
            continue;
        }

        /*
         * A top-level key that is NOT a file is more likely a different report
         * shape than a real file. Flagging it is how a user who pasted a
         * `coverage-final.json` (a different Istanbul format, with statement
         * maps rather than summaries) finds out why nothing was parsed,
         * instead of staring at an empty panel that looks like 0% coverage.
         */
        match serde_json::from_value::<FileCoverage>(value.clone()) {
            Ok(fc) => {
                if fc.lines.is_some() || fc.statements.is_some() || fc.functions.is_some() {
                    files.insert(key.clone(), fc);
                } else {
                    parse_errors.push(format!("coverage_file_unreadable: {key}"));
                }
            }
            Err(_) => parse_errors.push(format!("coverage_file_unreadable: {key}")),
        }
    }

    if overall.is_none() && !files.is_empty() {
        overall = weighted_line_pct(&files);
    }

    if files.is_empty() && overall.is_none() {
        parse_errors.push("coverage_empty_report".to_string());
    }

    Ok(CoverageStats {
        overall_coverage: overall,
        total_files: files.len(),
        // Filled in by `intersect_with_diff`, which is what makes the numbers
        // relevant to this particular change.
        touched_files: Vec::new(),
        touched_files_with_low_coverage: Vec::new(),
        parse_errors,
    })
}

fn pct_of(s: &CoverageSummary) -> Option<f64> {
    /*
     * `pct` is trusted only when it is a sane percentage. Istanbul writes
     * "Unknown" as a STRING in some versions and `100` for an empty category,
     * and a `pct` of 0 with a `total` of 0 means "nothing to measure", not
     * "0% covered". Distinguishing those is the difference between flagging
     * every empty file as a gap and flagging none of them.
     */
    if let Some(p) = s.pct {
        if p.is_finite() && (0.0..=100.0).contains(&p) && s.total.unwrap_or(1.0) > 0.0 {
            return Some(p);
        }
        return None;
    }
    // Fall back to computing it.
    match (s.total, s.covered) {
        (Some(t), Some(c)) if t > 0.0 && c >= 0.0 && c <= t => Some(c / t * 100.0),
        _ => None,
    }
}

/// Line coverage across all files, weighted by line count.
///
/// Weighted, not averaged: the mean of per-file percentages says a 2-line file
/// is as important as a 2000-line one. When `total` is absent from the report
/// this is the best available reconstruction, and it is flagged as such by
/// being computed here rather than assigned in `parse_coverage_json`'s fast path.
fn weighted_line_pct(files: &BTreeMap<String, FileCoverage>) -> Option<f64> {
    let mut total = 0.0f64;
    let mut covered = 0.0f64;
    for fc in files.values() {
        if let Some(lines) = &fc.lines {
            if let (Some(t), Some(c)) = (lines.total, lines.covered) {
                if t > 0.0 && c >= 0.0 && c <= t {
                    total += t;
                    covered += c;
                }
            }
        }
    }
    if total > 0.0 {
        Some(covered / total * 100.0)
    } else {
        None
    }
}

/// Normalises a path so a diff path and a coverage path can be compared.
///
/// They habitually disagree by a leading `./`, a leading `/`, or a `webpack://`
/// prefix, and comparing raw strings silently yields an empty intersection —
/// which reads as "no touched file has coverage data" and is indistinguishable
/// from a real finding. Normalising is what stops a bug from looking like a
/// conclusion.
pub fn normalise_path(p: &str) -> String {
    let s = p.trim();
    let s = s.strip_prefix("webpack://").unwrap_or(s);
    let s = s.strip_prefix("./").unwrap_or(s);
    let s = s.trim_start_matches('/');
    // Coverage tools often write absolute container paths; the longest suffix
    // that matches the diff is found by the caller, so only strip here.
    s.to_string()
}

/// True when a coverage path and a diff path refer to the same file.
///
/// Suffix matching in BOTH directions, because a monorepo's coverage report
/// writes `packages/web/src/a.ts` while the diff, produced from inside that
/// package, writes `src/a.ts` — and the reverse happens just as often. Requiring
/// equal strings would make the intersection empty for reasons that have
/// nothing to do with coverage, and an empty intersection is indistinguishable
/// from a real "these files have no coverage data" finding.
pub fn paths_match(coverage_path: &str, diff_path: &str) -> bool {
    let a = normalise_path(coverage_path);
    let b = normalise_path(diff_path);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    // `a` ends with `b` or `b` ends with `a`, and the boundary is a `/`.
    // The boundary check is what stops `src/auth.ts` matching
    // `src/not-auth.ts`, which a bare `ends_with` would happily accept.
    let a_suffix_of_b = |long: &str, short: &str| {
        long.len() > short.len()
            && long.ends_with(short)
            && long.as_bytes()[long.len() - short.len() - 1] == b'/'
    };
    a_suffix_of_b(&a, &b) || a_suffix_of_b(&b, &a)
}

/// Parses a report AND reduces it to the files the diff touched.
///
/// This is the entry point the pipeline uses. `parse_coverage_json` alone
/// answers "what does this report say"; this answers "what does it say about
/// THIS change", which is the only question a verdict can rest on.
pub fn coverage_for_diff(
    json_input: &str,
    diff_file_paths: &[String],
) -> Result<CoverageStats, String> {
    let mut stats = parse_coverage_json(json_input)?;

    // Re-read the report to get per-file detail: `CoverageStats` is the reduced
    // shape and deliberately does not carry the full map to the caller.
    let raw: serde_json::Value =
        serde_json::from_str(json_input).map_err(|e| format!("coverage_not_json: {e}"))?;
    let obj = raw.as_object().cloned().unwrap_or_default();

    let mut touched: Vec<FileCoverageStat> = Vec::new();
    for (path, value) in &obj {
        if path == "total" {
            continue;
        }
        if !diff_file_paths
            .iter()
            .any(|d| paths_match(path, d))
        {
            continue;
        }
        let Ok(fc) = serde_json::from_value::<FileCoverage>(value.clone()) else {
            continue;
        };
        let lines = fc.lines.as_ref();
        touched.push(FileCoverageStat {
            path: path.clone(),
            line_pct: lines.and_then(pct_of),
            lines_total: lines.and_then(|l| l.total).map(|t| t.max(0.0) as u64),
            lines_covered: lines.and_then(|l| l.covered).map(|c| c.max(0.0) as u64),
            branch_pct: fc.branches.as_ref().and_then(pct_of),
        });
    }

    // Worst first: the gap is the point, and a list that puts 100% files above
    // a 56% file buries it.
    touched.sort_by(|a, b| {
        let av = a.line_pct.unwrap_or(f64::MAX);
        let bv = b.line_pct.unwrap_or(f64::MAX);
        av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
    });
    touched.dedup_by(|a, b| a.path == b.path);

    let low: Vec<FileCoverageStat> = touched
        .iter()
        .filter(|f| matches!(f.line_pct, Some(p) if p < LOW_COVERAGE_PCT))
        .cloned()
        .collect();

    stats.touched_files = touched;
    stats.touched_files_with_low_coverage = low;
    Ok(stats)
}

/* ------------------------------------------------------------------ */
/* Atoms                                                               */
/* ------------------------------------------------------------------ */

/// One evidence atom, matching `EvidenceAtomSchema` in shared-types.
///
/// Defined here rather than imported because the Rust crate cannot depend on
/// the TS schema; `coverage-atoms.test.ts` is the contract test that keeps the
/// two shapes equal, and it fails loudly if either drifts.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CoverageAtom {
    pub id: String,
    pub kind: String,
    pub statement: String,
    pub provenance: CoverageProvenance,
    /// See [`atoms_for_coverage`]: coverage is decisive ONLY against a claim.
    pub decisive: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CoverageProvenance {
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub detail: BTreeMap<String, String>,
}

fn detail(pairs: &[(&str, String)]) -> BTreeMap<String, String> {
    pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

/// Mints coverage atoms.
///
/// # The one rule
///
/// **Every atom produced here is non-decisive.** Not because coverage is
/// unimportant, but because of the direction it can settle a claim in.
///
/// Coverage is a fact about EXECUTION. A file at 56% tells you that 44% of its
/// lines never ran — which is a real, checkable refutation of "this module is
/// fully tested". But a file at 100% tells you only that every line ran, not
/// that any of them were asserted on:
///
/// ```js
/// it("rotates the token", () => { rotateToken() })   // 100% coverage, 0 assertions
/// ```
///
/// That is why `decisive` is false on the positive side, and — this is the part
/// that is easy to get wrong — it stays false on the low-coverage side too.
/// 56% on `refresh.ts` refutes a *coverage* claim ("94% coverage"), but it does
/// not refute a *behaviour* claim ("rotation is implemented"), because the
/// untested 44% might be error branches the handoff never mentioned. The atom
/// states the fact; the juror decides what it is worth. Making the atom decisive
/// would be this module forming a verdict, which is not its job.
///
/// So: no atom here can be cited alone to reach SUPPORTED, and none is marked
/// decisive at all. The gap atoms are still the useful ones — they give the
/// juror something to reason with when a handoff claims a module is tested.
pub fn atoms_for_coverage(stats: &CoverageStats) -> Vec<CoverageAtom> {
    let mut atoms: Vec<CoverageAtom> = Vec::new();
    let mut next_id = 0usize;
    let mut mint = |kind: &str, statement: String, path: Option<String>, det: BTreeMap<String, String>| {
        next_id += 1;
        CoverageAtom {
            id: format!("cov-{next_id}"),
            kind: kind.to_string(),
            statement,
            provenance: CoverageProvenance {
                source: "coverage_report".to_string(),
                path,
                detail: det,
            },
            // Always false. See the doc comment above; there is no code path
            // that sets this to true, and that is deliberate.
            decisive: false,
        }
    };

    if let Some(overall) = stats.overall_coverage {
        atoms.push(mint(
            "coverage_total",
            format!(
                "Overall line coverage is {overall:.1}% across {} files.",
                stats.total_files
            ),
            None,
            detail(&[("overall", format!("{overall:.2}"))]),
        ));
    }

    if !stats.touched_files.is_empty() {
        let listed = stats
            .touched_files
            .iter()
            .map(|f| match f.line_pct {
                Some(p) => format!("{} ({p:.0}%)", f.path),
                None => format!("{} (unmeasurable)", f.path),
            })
            .collect::<Vec<_>>()
            .join(", ");
        atoms.push(mint(
            "coverage_touched",
            format!(
                "{} file(s) touched by this diff appear in the coverage report: {listed}.",
                stats.touched_files.len()
            ),
            None,
            detail(&[("touched", stats.touched_files.len().to_string())]),
        ));
    }

    for f in &stats.touched_files_with_low_coverage {
        let Some(pct) = f.line_pct else { continue };
        atoms.push(mint(
            /*
             * `coverage_gap`, not `test_failed`. A coverage gap is not a failing
             * test and must not be counted as one — the product's central
             * distinction is pass/fail versus everything else, and collapsing
             * this into `test_failed` would inflate failure counts and make the
             * "all tests pass" check disagree with the user's CI.
             */
            "coverage_gap",
            format!(
                "{} has {pct:.1}% line coverage ({} of {} lines), below the {LOW_COVERAGE_PCT:.0}% threshold.",
                f.path,
                f.lines_covered.unwrap_or(0),
                f.lines_total.unwrap_or(0)
            ),
            Some(f.path.clone()),
            {
                let mut d = detail(&[
                    ("pct", format!("{pct:.2}")),
                    ("covered", f.lines_covered.unwrap_or(0).to_string()),
                    ("total", f.lines_total.unwrap_or(0).to_string()),
                ]);
                if let Some(b) = f.branch_pct {
                    d.insert("branchPct".to_string(), format!("{b:.2}"));
                }
                d
            },
        ));
    }

    atoms
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    /// The spec's own example report.
    const REPORT: &str = r#"{
      "total": {
        "lines": { "total": 428, "covered": 403, "pct": 94.16 },
        "statements": { "total": 512, "covered": 481, "pct": 93.95 },
        "functions": { "total": 89, "covered": 83, "pct": 93.26 },
        "branches": { "total": 124, "covered": 112, "pct": 90.32 }
      },
      "src/auth/login.ts": {
        "lines": { "total": 45, "covered": 45, "pct": 100 },
        "branches": { "total": 10, "covered": 10, "pct": 100 }
      },
      "src/auth/refresh.ts": {
        "lines": { "total": 32, "covered": 18, "pct": 56.25 },
        "branches": { "total": 8, "covered": 2, "pct": 25 }
      },
      "src/unrelated.ts": {
        "lines": { "total": 100, "covered": 100, "pct": 100 }
      }
    }"#;

    fn paths(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_the_overall_figure() {
        let s = parse_coverage_json(REPORT).unwrap();
        assert_eq!(s.overall_coverage, Some(94.16));
        assert_eq!(s.total_files, 3);
    }

    #[test]
    fn intersects_with_the_diff_and_nothing_else() {
        let s = coverage_for_diff(
            REPORT,
            &paths(&["src/auth/login.ts", "src/auth/refresh.ts"]),
        )
        .unwrap();
        let names: Vec<&str> = s.touched_files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"src/auth/login.ts"));
        assert!(names.contains(&"src/auth/refresh.ts"));
        // `unrelated.ts` is at 100% and is NOT in the diff. Including it would
        // make a handoff about auth look better than it is.
        assert!(!names.contains(&"src/unrelated.ts"));
    }

    #[test]
    fn reports_only_touched_files_below_the_threshold() {
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts", "src/auth/refresh.ts"])).unwrap();
        assert_eq!(s.touched_files_with_low_coverage.len(), 1);
        assert_eq!(s.touched_files_with_low_coverage[0].path, "src/auth/refresh.ts");
        assert_eq!(s.touched_files_with_low_coverage[0].line_pct, Some(56.25));
    }

    #[test]
    fn sorts_worst_first() {
        // The gap is the point; a list that buries 56% under 100% is a list
        // nobody reads to the end.
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts", "src/auth/refresh.ts"])).unwrap();
        assert_eq!(s.touched_files[0].path, "src/auth/refresh.ts");
    }

    #[test]
    fn carries_branch_coverage_because_lines_hide_untaken_branches() {
        /*
         * refresh.ts is 56% on lines and 25% on branches. A claim that rotation
         * "is implemented and tested" is about the untaken branch as often as
         * the unexecuted line, so the branch figure has to survive the parse.
         */
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/refresh.ts"])).unwrap();
        assert_eq!(s.touched_files[0].branch_pct, Some(25.0));
    }

    #[test]
    fn empty_diff_intersects_to_nothing() {
        let s = coverage_for_diff(REPORT, &paths(&[])).unwrap();
        assert!(s.touched_files.is_empty());
        // But the report itself still parsed, so the overall figure is known.
        assert_eq!(s.overall_coverage, Some(94.16));
    }

    #[test]
    fn matches_paths_across_monorepo_prefixes() {
        // Coverage says `packages/web/src/a.ts`; the diff, run from inside that
        // package, says `src/a.ts`. Requiring equal strings would empty the
        // intersection for a reason that has nothing to do with coverage.
        assert!(paths_match("packages/web/src/a.ts", "src/a.ts"));
        assert!(paths_match("src/a.ts", "packages/web/src/a.ts"));
        assert!(paths_match("./src/a.ts", "src/a.ts"));
        assert!(paths_match("/abs/root/src/a.ts", "src/a.ts"));
        assert!(paths_match("webpack:///src/a.ts", "src/a.ts"));
    }

    #[test]
    fn does_not_match_on_a_bare_suffix() {
        // `ends_with` alone would match these. The `/` boundary check is what
        // stops `src/auth.ts` matching `src/not-auth.ts`.
        assert!(!paths_match("src/not-auth.ts", "src/auth.ts"));
        assert!(!paths_match("src/auth.ts", "src/not-auth.ts"));
        assert!(!paths_match("src/a.ts", "src/b.ts"));
    }

    #[test]
    fn a_file_with_no_countable_lines_is_unmeasurable_not_zero() {
        /*
         * A pure type-declaration file has 0 lines to cover. Reporting 0% would
         * flag every `types.ts` in every repository as a coverage gap, and a
         * flag that fires on everything is a flag nobody trusts.
         */
        let report = r#"{"total":{"lines":{"total":0,"covered":0,"pct":0}},"src/types.ts":{"lines":{"total":0,"covered":0,"pct":0}}}"#;
        let s = coverage_for_diff(report, &paths(&["src/types.ts"])).unwrap();
        assert_eq!(s.touched_files.len(), 1);
        assert_eq!(s.touched_files[0].line_pct, None);
        assert!(s.touched_files_with_low_coverage.is_empty());
    }

    #[test]
    fn rejects_input_that_is_not_json() {
        assert!(parse_coverage_json("not json at all").is_err());
    }

    #[test]
    fn flags_a_report_of_the_wrong_shape_rather_than_reporting_zero() {
        /*
         * `coverage-final.json` is a DIFFERENT Istanbul format: statement maps
         * rather than summaries. A user who pastes it must be told, because an
         * empty panel looks exactly like "0% coverage" and would be a false
         * accusation against their project.
         */
        let wrong = r#"{"src/a.ts":{"path":"src/a.ts","statementMap":{},"s":{"0":1}}}"#;
        let s = parse_coverage_json(wrong).unwrap();
        assert!(s.parse_errors.iter().any(|e| e.starts_with("coverage_file_unreadable")));
    }

    #[test]
    fn tolerates_garbage_numbers_without_panicking() {
        let weird = r#"{"total":{"lines":{"total":10,"covered":99,"pct":990}},"src/a.ts":{"lines":{"total":-5,"covered":2}}}"#;
        let s = parse_coverage_json(weird).unwrap();
        // 990 is not a percentage; 99 of 10 is impossible. Neither is accepted.
        assert_eq!(s.overall_coverage, None);
    }

    /* ---- the atoms ---- */

    #[test]
    fn no_coverage_atom_is_ever_decisive() {
        /*
         * The load-bearing test of this module.
         *
         * Coverage is a fact about EXECUTION. 100% on a file proves every line
         * ran, not that any line was asserted on — `it("rotates", () => { rotate() })`
         * is 100% covered and tests nothing. So no coverage atom may be cited
         * on its own to reach SUPPORTED, and none is marked decisive anywhere.
         *
         * This is checked over a report that produces EVERY atom kind this
         * module can mint, so a future atom cannot skip the rule by being new.
         */
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts", "src/auth/refresh.ts"])).unwrap();
        let atoms = atoms_for_coverage(&s);
        assert!(atoms.len() >= 3, "expected total + touched + gap atoms");
        for a in &atoms {
            assert!(
                !a.decisive,
                "atom {id} is decisive; coverage can never settle a claim alone",
                id = a.id
            );
        }
    }

    #[test]
    fn mints_a_gap_atom_that_names_the_file_and_the_numbers() {
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts", "src/auth/refresh.ts"])).unwrap();
        let atoms = atoms_for_coverage(&s);
        let gap = atoms
            .iter()
            .find(|a| a.kind == "coverage_gap")
            .expect("a gap atom for refresh.ts");
        assert!(gap.statement.contains("src/auth/refresh.ts"));
        assert!(gap.statement.contains("56.2%"));
        assert_eq!(gap.provenance.path.as_deref(), Some("src/auth/refresh.ts"));
        assert_eq!(gap.provenance.detail.get("branchPct").map(String::as_str), Some("25.00"));
    }

    #[test]
    fn ids_are_unique_within_a_report() {
        // The citation guard resolves an atom by id; a collision would let the
        // juror cite one fact while appearing to cite another.
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts", "src/auth/refresh.ts"])).unwrap();
        let atoms = atoms_for_coverage(&s);
        let mut ids: Vec<&str> = atoms.iter().map(|a| a.id.as_str()).collect();
        let before = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), before);
    }

    #[test]
    fn a_fully_covered_diff_mints_no_gap_atom() {
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/login.ts"])).unwrap();
        let atoms = atoms_for_coverage(&s);
        assert!(!atoms.iter().any(|a| a.kind == "coverage_gap"));
    }

    #[test]
    fn a_gap_is_not_a_failing_test() {
        /*
         * The product's central distinction is pass/fail versus everything
         * else. A coverage gap is not a failing test: folding it into
         * `test_failed` would inflate failure counts and make the "all tests
         * pass" check disagree with the user's own CI.
         */
        let s = coverage_for_diff(REPORT, &paths(&["src/auth/refresh.ts"])).unwrap();
        let atoms = atoms_for_coverage(&s);
        assert!(!atoms.iter().any(|a| a.kind == "test_failed"));
        assert!(atoms.iter().all(|a| a.kind.starts_with("coverage_")));
    }
}
