//! JUnit XML parsing (Phase 2.2.1). Port of `src-ts/junit.ts`.
//!
//! Same reasoning as the TypeScript module, plus one Rust-specific note: there
//! is no XML crate here and there will not be. `quick-xml` is ~150 kB of code
//! and its `Reader` is built for streaming with error recovery; this parser
//! needs six attributes off machine-generated output. Hand-rolling keeps the
//! WASM small and — the actual point — keeps the two implementations
//! comparable line by line, which is what makes the parity gate meaningful.
//!
//! The counting rule is the one thing to get right, and it is counter-intuitive:
//!
//!   **Suite attributes own the COUNTS. Testcase elements own the NAMES.**
//!
//! Counting elements instead looks more trustworthy and is wrong. Runners
//! legitimately serialise fewer testcases than they ran (trimmed reports,
//! `--quiet`, some Gradle configurations omitting passing tests). Counting what
//! was serialised therefore understates the denominator, turning "3 of 4 passed"
//! into "1 of 1 passed" — a false confirmation, the one direction that must
//! never happen. Elements are used for counts only when the document declares
//! no totals at all.

/// Structural output, kept separate from the WASM-facing struct in `lib.rs`.
pub struct JUnit {
    pub passed: Option<usize>,
    pub failed: Option<usize>,
    pub skipped: Option<usize>,
    pub total: Option<usize>,
    pub failed_names: Vec<String>,
    pub errors: Vec<String>,
}

const MAX_FAILED_NAMES: usize = 200;

/// True when the input is XML. Checked before every other test-output format.
pub fn looks_like_junit_xml(raw: &str) -> bool {
    let head = raw.trim_start_matches('\u{feff}').trim_start();
    if !head.starts_with('<') {
        return false;
    }
    if head.starts_with("<?xml") {
        return true;
    }
    head.starts_with("<testsuites") || head.starts_with("<testsuite")
}

/* ------------------------------------------------------------------ */
/* Scanner                                                            */
/* ------------------------------------------------------------------ */

#[derive(Debug, Default)]
struct Element {
    name: String,
    /// `tests="4" failures="1"` — flattened, because nothing here needs ordering.
    attrs: Vec<(String, String)>,
    /// Indexes into `elements` for children.
    children: Vec<usize>,
    text: String,
}

impl Element {
    fn attr_num(&self, name: &str) -> Option<usize> {
        self.attr(name).and_then(|v| v.trim().parse::<usize>().ok())
    }

    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

fn decode_entities(value: &str) -> String {
    if !value.contains('&') {
        return value.to_string();
    }
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn parse_attributes(source: &str, attrs: &mut Vec<(String, String)>) {
    let bytes = source.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // Skip to the start of a name.
        while i < bytes.len() && !(bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' || bytes[i] == b':')
        {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len()
            && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.' || bytes[i] == b':' || bytes[i] == b'-')
        {
            i += 1;
        }
        if i == name_start {
            break;
        }
        let name = source[name_start..i].to_string();

        while i < bytes.len() && bytes[i] != b'=' && bytes[i] != b'>' {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1; // past '='
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        if quote != b'"' && quote != b'\'' {
            continue;
        }
        i += 1;
        let val_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        let raw = &source[val_start..i.min(source.len())];
        attrs.push((name, decode_entities(raw)));
        if i < bytes.len() {
            i += 1;
        }
    }
}

/// Elements, open-element stack, and whether the document closed cleanly.
struct Scan {
    elements: Vec<Element>,
    root_children: Vec<usize>,
    well_formed: bool,
}

fn scan_xml(source: &str) -> Scan {
    let bytes = source.as_bytes();
    let mut elements: Vec<Element> = Vec::new();
    let mut root_children: Vec<usize> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut well_formed = true;

    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = source[i..].find('<') else {
            break;
        };
        let lt = i + rel;

        // Text between tags belongs to the open element.
        if lt > i {
            if let Some(&top) = stack.last() {
                elements[top].text.push_str(&decode_entities(&source[i..lt]));
            }
        }

        // CDATA is text, not markup.
        if source[lt..].starts_with("<![CDATA[") {
            let body_start = lt + 9;
            let end = source[body_start..]
                .find("]]>")
                .map(|p| body_start + p)
                .unwrap_or(source.len());
            if let Some(&top) = stack.last() {
                elements[top].text.push_str(&source[body_start..end]);
            }
            i = (end + 3).min(source.len());
            continue;
        }
        if source[lt..].starts_with("<!--") {
            i = source[lt + 4..]
                .find("-->")
                .map(|p| lt + 4 + p + 3)
                .unwrap_or(source.len());
            continue;
        }
        if source[lt..].starts_with("<?") {
            i = source[lt + 2..]
                .find("?>")
                .map(|p| lt + 2 + p + 2)
                .unwrap_or(source.len());
            continue;
        }
        if source[lt..].starts_with("<!") {
            i = source[lt + 2..]
                .find('>')
                .map(|p| lt + 2 + p + 1)
                .unwrap_or(source.len());
            continue;
        }

        let Some(gt_rel) = source[lt..].find('>') else {
            well_formed = false;
            break;
        };
        let gt = lt + gt_rel;
        let raw = &source[lt + 1..gt];
        i = gt + 1;

        if let Some(closing) = raw.strip_prefix('/') {
            let name = closing.trim();
            if let Some(&top) = stack.last() {
                if elements[top].name == name {
                    stack.pop();
                } else {
                    well_formed = false;
                    // Recover: pop to the matching ancestor if there is one.
                    if let Some(pos) = stack.iter().rposition(|&idx| elements[idx].name == name) {
                        stack.truncate(pos);
                    }
                }
            }
            continue;
        }

        let self_closing = raw.ends_with('/');
        let body = if self_closing {
            &raw[..raw.len() - 1]
        } else {
            raw
        };

        let name_end = body
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == ':' || c == '.' || c == '-'))
            .unwrap_or(body.len());
        if name_end == 0 {
            continue;
        }
        let name = body[..name_end].to_string();
        let mut attrs = Vec::new();
        parse_attributes(&body[name_end..], &mut attrs);

        let idx = elements.len();
        elements.push(Element {
            name,
            attrs,
            children: Vec::new(),
            text: String::new(),
        });

        match stack.last() {
            Some(&parent) => elements[parent].children.push(idx),
            None => root_children.push(idx),
        }
        if !self_closing {
            stack.push(idx);
        }
    }

    if !stack.is_empty() {
        well_formed = false;
    }

    Scan {
        elements,
        root_children,
        well_formed,
    }
}

/* ------------------------------------------------------------------ */
/* Extraction                                                         */
/* ------------------------------------------------------------------ */

fn walk<'a>(scan: &'a Scan, idx: usize, out: &mut Vec<usize>) {
    for &child in &scan.elements[idx].children {
        out.push(child);
        walk(scan, child, out);
    }
}

struct CaseCounts {
    cases: usize,
    failed: usize,
    skipped: usize,
    names: Vec<String>,
    saw_any: bool,
}

fn classify_cases(scan: &Scan) -> CaseCounts {
    let mut counts = CaseCounts {
        cases: 0,
        failed: 0,
        skipped: 0,
        names: Vec::new(),
        saw_any: false,
    };

    // Every element, in document order.
    let mut all: Vec<usize> = Vec::new();
    for &root in &scan.root_children {
        all.push(root);
        walk(scan, root, &mut all);
    }

    for idx in all {
        let el = &scan.elements[idx];
        if el.name != "testcase" {
            continue;
        }
        counts.saw_any = true;
        counts.cases += 1;

        let has_failure = el.children.iter().any(|&c| {
            let n = &scan.elements[c].name;
            n == "failure" || n == "error"
        });
        let has_skipped = el
            .children
            .iter()
            .any(|&c| scan.elements[c].name == "skipped");

        if has_failure {
            counts.failed += 1;
            let name = el.attr("name").unwrap_or("");
            let class = el.attr("classname").or_else(|| el.attr("file")).unwrap_or("");
            let id = if name.is_empty() {
                String::new()
            } else if class.is_empty() {
                name.to_string()
            } else {
                format!("{class} › {name}")
            };
            if !id.is_empty() && !counts.names.contains(&id) && counts.names.len() < MAX_FAILED_NAMES {
                counts.names.push(id);
            }
        } else if has_skipped {
            counts.skipped += 1;
        }
    }

    counts
}

#[derive(Default)]
struct SuiteSums {
    tests: Option<usize>,
    failures: Option<usize>,
    errors: Option<usize>,
    skipped: Option<usize>,
}

fn add(acc: &mut Option<usize>, value: Option<usize>) {
    if let Some(v) = value {
        *acc = Some(acc.unwrap_or(0) + v);
    }
}

fn sum_suite_attributes(scan: &Scan) -> SuiteSums {
    let mut sums = SuiteSums::default();

    let mut all: Vec<usize> = Vec::new();
    for &root in &scan.root_children {
        all.push(root);
        walk(scan, root, &mut all);
    }

    for idx in all {
        let el = &scan.elements[idx];
        if el.name != "testsuite" {
            continue;
        }
        add(&mut sums.tests, el.attr_num("tests"));
        add(&mut sums.failures, el.attr_num("failures"));
        add(&mut sums.errors, el.attr_num("errors"));
        add(&mut sums.skipped, el.attr_num("skipped"));
    }

    sums
}

/// Last-resort numeric salvage for XML too broken to scan.
fn regex_salvage(text: &str) -> Option<JUnit> {
    fn grab(text: &str, name: &str) -> Option<usize> {
        let needle = format!("{name}=\"");
        let start = text.find(&needle)? + needle.len();
        let end = text[start..].find('"')? + start;
        text[start..end].trim().parse::<usize>().ok()
    }

    let tests = grab(text, "tests");
    let failures = grab(text, "failures");
    let errors = grab(text, "errors");
    let skipped = grab(text, "skipped");

    if tests.is_none() && failures.is_none() && errors.is_none() {
        return None;
    }

    let failed = failures.unwrap_or(0) + errors.unwrap_or(0);
    let passed = tests.map(|t| t.saturating_sub(failed + skipped.unwrap_or(0)));

    Some(JUnit {
        passed,
        failed: Some(failed),
        skipped,
        total: tests,
        failed_names: Vec::new(),
        errors: vec!["junit_xml_regex_salvage".to_string()],
    })
}

/// Parses JUnit XML. `None` when the input is not XML at all.
pub fn parse_junit_xml(raw: &str) -> Option<JUnit> {
    if !looks_like_junit_xml(raw) {
        return None;
    }

    let mut errors: Vec<String> = Vec::new();
    let scan = scan_xml(raw);

    let has_suite = scan
        .elements
        .iter()
        .any(|e| e.name == "testsuite" || e.name == "testsuites");

    if !has_suite {
        return match regex_salvage(raw) {
            Some(mut salvaged) => {
                let mut e = vec!["junit_xml_regex_salvage".to_string()];
                e.extend(salvaged.errors.drain(..));
                salvaged.errors = e;
                Some(salvaged)
            }
            None => {
                errors.push("junit_xml_unparseable".to_string());
                None
            }
        };
    }

    if !scan.well_formed {
        errors.push("junit_xml_malformed".to_string());
    }

    let cases = classify_cases(&scan);
    let suites = sum_suite_attributes(&scan);

    // Root `<testsuites>` aggregates override the sum of children — older Maven
    // Surefire reports totals that intentionally exclude skipped children, and
    // the root is what the developer saw in their CI UI.
    let mut total = suites.tests;
    let mut failed_attr = suites.failures.unwrap_or(0) + suites.errors.unwrap_or(0);
    let mut skipped_attr = suites.skipped;
    // Did any element declare failures/errors, root or suite level?
    let mut failed_from_attribute = suites.failures.is_some() || suites.errors.is_some();

    for &idx in &scan.root_children {
        let el = &scan.elements[idx];
        if el.name != "testsuites" {
            continue;
        }
        if let Some(t) = el.attr_num("tests") {
            total = Some(t);
        }
        let f = el.attr_num("failures");
        let e = el.attr_num("errors");
        if f.is_some() || e.is_some() {
            failed_attr = f.unwrap_or(0) + e.unwrap_or(0);
            failed_from_attribute = true;
        }
        if let Some(s) = el.attr_num("skipped") {
            skipped_attr = Some(s);
        }
    }

    // Attributes own the counts; elements own the names. See the module header.
    let (passed, failed, skipped, total_out) = if let Some(t) = total {
        let failed = failed_attr;
        let skipped = skipped_attr.or(if cases.saw_any { Some(cases.skipped) } else { None });
        if cases.saw_any && cases.cases != t {
            errors.push("junit_xml_count_mismatch".to_string());
        }
        (Some(t.saturating_sub(failed + skipped.unwrap_or(0))), Some(failed), skipped, Some(t))
    } else if cases.saw_any {
        let failed = cases.failed;
        let skipped = cases.skipped;
        (
            Some(cases.cases.saturating_sub(failed + skipped)),
            Some(failed),
            Some(skipped),
            Some(cases.cases),
        )
    } else {
        (None, Some(failed_attr), skipped_attr, None)
    };

    // Check the EFFECTIVE total, not the sum over <testsuite> elements: a root
    // `<testsuites tests="5">` with one unclosed child yields total=5 correctly,
    // and a "missing tests attribute" note beside it would contradict the number.
    if total_out.is_none() {
        errors.push("junit_xml_missing_tests_attribute".to_string());
    }
    if total_out.is_some() && !failed_from_attribute && !cases.saw_any {
        errors.push("junit_xml_missing_failures_attribute".to_string());
    }

    Some(JUnit {
        passed,
        failed,
        skipped,
        total: total_out,
        failed_names: cases.names,
        errors,
    })
}
