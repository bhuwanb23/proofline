/**
 * JUnit XML — the universal CI test report (Phase 2.2.1).
 *
 * Every CI system can emit it: Jenkins, GitHub Actions, GitLab, CircleCI,
 * Travis. Pytest writes it with `--junitxml=`, Jest with `jest-junit`, Maven and
 * Gradle natively. For a tool whose input is "whatever a developer copied out of
 * CI", this is the single highest-coverage format to support.
 *
 * WHY THIS IS NOT A `<testcase>` REGEX, WHICH IS WHAT PHASE 1 SHIPPED
 *
 * The Phase 1 `tryJUnit` matched the first `<testsuite ...>` tag, read its
 * attributes, and stopped. That is wrong in four ways that all produce
 * plausible-looking numbers:
 *
 *   1. Multi-module builds emit one `<testsuite>` per module. Only the first
 *      was counted, so a 400-test run reported 12.
 *   2. `<testsuites>` roots carry authoritative aggregates that the child
 *      suites may not sum to (some runners omit skipped children).
 *   3. Nested `<testsuites>` are legal and appear in real Maven output.
 *   4. `skipped` lives on `<testcase><skipped/>`, and the suite-level attribute
 *      is frequently absent, so passed counts were inflated.
 *
 * A wrong count here is worse than no count: it silently contradicts or
 * confirms a handoff claim using fabricated evidence. So the parser is
 * structured — it walks the element tree with a small scanner rather than
 * guessing from a flat regex — and falls back to a clearly-labelled regex pass
 * when the XML is malformed, recording which path it took.
 *
 * NO XML LIBRARY. The WASM target has no DOM, this must run identically in
 * Rust and TypeScript, and a conformant parser for six attributes is smaller
 * than the code to marshal a tree across the boundary. What is here is enough
 * for machine-generated JUnit output, which is a narrow, regular dialect:
 * elements, attributes, text, CDATA, comments, and self-closing tags.
 */

const MAX_FAILED_NAMES = 200;

/**
 * Structurally identical to `TestStats` in this package.
 *
 * Declared here rather than imported so `src-ts/` stays dependency-free — the
 * same constraint that lets this code port to Rust. The shapes are kept in sync
 * by a typecheck-time assignment in `parse.ts`, not by a comment.
 */
export interface JUnitStats {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  failedTestNames: string[];
  format: "junit-xml";
}

export interface JUnitResult {
  stats: JUnitStats;
  errors: string[];
}

/* ------------------------------------------------------------------ */
/* Detection                                                          */
/* ------------------------------------------------------------------ */

/**
 * True when the input is XML at all.
 *
 * Checked before every other test-output format, because a JUnit report
 * contains arbitrary test names that will happily match Jest's `/^FAIL/` or
 * Vitest's `Tests 4 passed` — a failure message quoting a previous run is
 * enough. Once XML is established, no other parser may look at the text.
 */
export function looksLikeJUnitXml(raw: string): boolean {
  const head = raw.replace(/^\uFEFF/, "").trimStart();
  if (!head.startsWith("<")) return false;
  if (head.startsWith("<?xml")) return true;
  return /^<(?:testsuites|testsuite)\b/.test(head);
}

/* ------------------------------------------------------------------ */
/* Minimal XML scanner                                                */
/* ------------------------------------------------------------------ */

interface XmlAttr {
  [key: string]: string;
}

interface XmlElement {
  name: string;
  attrs: XmlAttr;
  children: XmlElement[];
  /** Concatenated text content, CDATA included, for `<failure>` bodies. */
  text: string;
}

/** Entities that appear in assertion messages. Others pass through. */
function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

function parseAttributes(source: string): XmlAttr {
  const attrs: XmlAttr = {};
  // Attribute values are quoted in all real JUnit output. Both quote styles are
  // accepted because some Windows toolchains emit single quotes.
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  for (const m of source.matchAll(re)) {
    const key = m[1];
    if (!key) continue;
    attrs[key] = decodeEntities(m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/**
 * Scans the document into a shallow element tree.
 *
 * Shallow on purpose: only the parent/child relationships this parser needs are
 * built, and text is accumulated per element. A general DOM would need error
 * recovery rules for cases that cannot occur in generated XML, and every one of
 * those rules is somewhere for a bug to live.
 *
 * Unclosed tags are tolerated rather than fatal — a developer who copies a
 * truncated report still deserves their counts. Tolerance is recorded by the
 * caller as an error string, not silently swallowed.
 */
function scanXml(source: string): { root: XmlElement[]; wellFormed: boolean } {
  const roots: XmlElement[] = [];
  const stack: XmlElement[] = [];
  let wellFormed = true;

  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      const tail = source.slice(i);
      if (tail.trim() && stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top) top.text += decodeEntities(tail);
      }
      break;
    }

    // Text between tags belongs to whatever is open.
    if (lt > i && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top) top.text += decodeEntities(source.slice(i, lt));
    }

    // CDATA is text, not markup — read through to the terminator.
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      const body = end === -1 ? source.slice(lt + 9) : source.slice(lt + 9, end);
      const top = stack[stack.length - 1];
      if (top) top.text += body;
      i = end === -1 ? source.length : end + 3;
      continue;
    }

    // Comments, processing instructions and DOCTYPE carry no test data.
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      const end = source.indexOf(">", lt + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }

    const gt = source.indexOf(">", lt);
    if (gt === -1) {
      // Unterminated tag: the paste was cut off mid-element.
      wellFormed = false;
      break;
    }

    const raw = source.slice(lt + 1, gt);
    i = gt + 1;

    if (raw.startsWith("/")) {
      const name = raw.slice(1).trim();
      // Pop to the matching element. A mismatch means malformed input; recover
      // by popping the top rather than discarding the rest of the document.
      const top = stack[stack.length - 1];
      if (top?.name === name) stack.pop();
      else {
        wellFormed = false;
        const at = stack.map((e) => e.name).lastIndexOf(name);
        if (at !== -1) stack.length = at;
      }
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameMatch = body.match(/^([A-Za-z_:][-A-Za-z0-9_:.]*)/);
    if (!nameMatch?.[1]) continue;

    const el: XmlElement = {
      name: nameMatch[1],
      attrs: parseAttributes(body.slice(nameMatch[1].length)),
      children: [],
      text: "",
    };

    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(el);
    else roots.push(el);

    if (!selfClosing) stack.push(el);
  }

  if (stack.length > 0) wellFormed = false;
  return { root: roots, wellFormed };
}

/* ------------------------------------------------------------------ */
/* Extraction                                                         */
/* ------------------------------------------------------------------ */

function descendants(el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
  for (const child of el.children) {
    if (child.name === name) out.push(child);
    descendants(child, name, out);
  }
  return out;
}

function attrNum(el: XmlElement, name: string): number | null {
  const raw = el.attrs[name];
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** `classname` + `name` is how most runners encode "file › test". */
function testIdentifier(el: XmlElement): string {
  const name = el.attrs.name ?? "";
  const className = el.attrs.classname ?? el.attrs.file ?? "";
  if (!name) return "";
  if (!className) return name;
  return `${className} › ${name}`;
}

/**
 * Walks every `<testcase>` and classifies it.
 *
 * A testcase is counted as failed if it has a `<failure>` OR `<error>` child —
 * runners split assertion failures from runtime errors, and both mean the test
 * did not pass. `<skipped>` is neither.
 */
function classifyTestCases(root: XmlElement[]): {
  cases: number;
  failed: number;
  skipped: number;
  failedNames: string[];
  sawAnyTestcase: boolean;
} {
  let cases = 0;
  let failed = 0;
  let skipped = 0;
  const failedNames: string[] = [];
  let sawAnyTestcase = false;

  const walk = (el: XmlElement): void => {
    for (const child of el.children) {
      if (child.name === "testcase") {
        sawAnyTestcase = true;
        cases += 1;
        const hasFailure = child.children.some((c) => c.name === "failure" || c.name === "error");
        const hasSkipped = child.children.some((c) => c.name === "skipped");
        if (hasFailure) {
          failed += 1;
          const id = testIdentifier(child);
          if (id && !failedNames.includes(id) && failedNames.length < MAX_FAILED_NAMES) {
            failedNames.push(id);
          }
        } else if (hasSkipped) {
          skipped += 1;
        }
      }
      walk(child);
    }
  };

  for (const el of root) walk(el);
  return { cases, failed, skipped, failedNames, sawAnyTestcase };
}

/**
 * Sums suite-level attributes across all `<testsuite>` elements.
 *
 * Used only when the document has no `<testcase>` children at all — some
 * summary-only exports strip them. When testcases ARE present they win, because
 * they are the ground truth that the attributes describe.
 */
function sumSuiteAttributes(root: XmlElement[]): {
  tests: number | null;
  failures: number | null;
  errors: number | null;
  skipped: number | null;
} {
  let tests: number | null = null;
  let failures: number | null = null;
  let errors: number | null = null;
  let skipped: number | null = null;

  const walk = (el: XmlElement): void => {
    for (const child of el.children) {
      if (child.name === "testsuite") {
        const t = attrNum(child, "tests");
        const f = attrNum(child, "failures");
        const e = attrNum(child, "errors");
        const s = attrNum(child, "skipped");
        // `?? 0` after the null check: once ANY suite reports a count, an absent
        // attribute on a sibling suite means that suite had zero, not unknown.
        if (t !== null) tests = (tests ?? 0) + t;
        if (f !== null) failures = (failures ?? 0) + f;
        if (e !== null) errors = (errors ?? 0) + e;
        if (s !== null) skipped = (skipped ?? 0) + s;
      }
      walk(child);
    }
  };

  for (const el of root) {
    if (el.name === "testsuite") {
      const t = attrNum(el, "tests");
      const f = attrNum(el, "failures");
      const e = attrNum(el, "errors");
      const s = attrNum(el, "skipped");
      if (t !== null) tests = (tests ?? 0) + t;
      if (f !== null) failures = (failures ?? 0) + f;
      if (e !== null) errors = (errors ?? 0) + e;
      if (s !== null) skipped = (skipped ?? 0) + s;
    }
    walk(el);
  }

  return { tests, failures, errors, skipped };
}

/**
 * Last-resort regex pass for unparseable XML.
 *
 * Runs only when the scanner produced no usable structure — a hand-edited file,
 * a partial paste that lost its closing tags, or an export with a stray `&`.
 * Extracts whatever numbers are visibly present and labels the result so the
 * drawer can say the counts are approximate.
 *
 * Deliberately does NOT try to reconstruct test names: a name recovered from
 * broken markup may be a truncated fragment, and a wrong name in the evidence
 * list is worse than a missing one.
 */
function regexSalvage(text: string): JUnitStats | null {
  const tests = text.match(/\btests\s*=\s*"(\d+)"/i)?.[1];
  const failures = text.match(/\bfailures\s*=\s*"(\d+)"/i)?.[1];
  const errors = text.match(/\berrors\s*=\s*"(\d+)"/i)?.[1];
  const skipped = text.match(/\bskipped\s*=\s*"(\d+)"/i)?.[1];

  if (tests === undefined && failures === undefined && errors === undefined) return null;

  const total = tests === undefined ? null : Number(tests);
  const failed =
    (failures === undefined ? 0 : Number(failures)) + (errors === undefined ? 0 : Number(errors));
  const skip = skipped === undefined ? null : Number(skipped);
  const passed = total === null ? null : Math.max(0, total - failed - (skip ?? 0));

  return {
    passed,
    failed,
    skipped: skip,
    total,
    failedTestNames: [],
    format: "junit-xml",
  };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                        */
/* ------------------------------------------------------------------ */

/**
 * Parses JUnit XML. Returns `null` when the input is not XML at all.
 *
 * Never throws. Every partial failure is an entry in `errors`, which the caller
 * surfaces as an advisory note rather than an error — a report that yielded 3 of
 * 4 counts is still useful evidence.
 */
export function parseJUnitXml(raw: string): JUnitResult | null {
  if (!looksLikeJUnitXml(raw)) return null;

  const errors: string[] = [];
  const { root, wellFormed } = scanXml(raw);

  const suiteElements = root.flatMap((el) =>
    el.name === "testsuite" ? [el] : descendants(el, "testsuite")
  );
  const rootSuites = root.filter((el) => el.name === "testsuites");

  if (suiteElements.length === 0 && rootSuites.length === 0) {
    const salvaged = regexSalvage(raw);
    if (!salvaged) {
      errors.push("junit_xml_unparseable");
      return null;
    }
    errors.push("junit_xml_regex_salvage");
    return { stats: salvaged, errors };
  }

  if (!wellFormed) errors.push("junit_xml_malformed");

  const cases = classifyTestCases(root);
  const suites = sumSuiteAttributes(root);

  /*
   * Root `<testsuites>` aggregates win over the sum of child suites when both
   * exist. Some runners (notably older Maven Surefire) report a root total that
   * intentionally excludes skipped children; trusting the root keeps the numbers
   * internally consistent with what the developer sees in their CI UI.
   */
  let total = suites.tests;
  let failedAttr = (suites.failures ?? 0) + (suites.errors ?? 0);
  let skippedAttr = suites.skipped;
  /** Did any element declare failures/errors, root or suite level? */
  let failedFromAttribute = suites.failures !== null || suites.errors !== null;

  for (const el of rootSuites) {
    const t = attrNum(el, "tests");
    if (t !== null) total = t;
    const f = attrNum(el, "failures");
    const e = attrNum(el, "errors");
    if (f !== null || e !== null) {
      failedAttr = (f ?? 0) + (e ?? 0);
      failedFromAttribute = true;
    }
    const s = attrNum(el, "skipped");
    if (s !== null) skippedAttr = s;
  }

  /*
   * ATTRIBUTES WIN for counts; TESTCASES supply names and fill gaps.
   *
   * This is the opposite of what I first wrote, and the first version was wrong.
   * The instinct — "count the actual elements, they are the ground truth" — is
   * wrong because the two describe different things. The attributes are the
   * runner's SUMMARY of the run; the `<testcase>` elements are what it chose to
   * serialize. Runners legitimately omit testcases (trimmed reports, `--quiet`,
   * skipped reporting of passing tests in some Gradle configs), so counting
   * elements under-reports the denominator and turns "3 of 4 passed" into
   * "1 of 1 passed" — a false confirmation, which is the one direction that
   * must never happen.
   *
   * Counting still happens, for three jobs the attributes cannot do:
   *   - failure names (`<failure>` children carry the identifier)
   *   - skipped counts, when no suite declares a `skipped` attribute
   *   - total/failed, when the document carries no attributes at all
   *
   * When both exist and disagree, the counts still come from the attributes and
   * the disagreement is recorded — a runner that miscounts its own output is a
   * fact about the input that a verdict should be able to see.
   */
  let passed: number | null;
  let failed: number;
  let skipped: number | null;
  let totalOut: number | null;

  if (total !== null) {
    totalOut = total;
    failed = failedAttr;
    skipped = skippedAttr ?? (cases.sawAnyTestcase ? cases.skipped : null);
    passed = Math.max(0, total - failedAttr - (skipped ?? 0));
    if (cases.sawAnyTestcase && cases.cases !== total) {
      errors.push("junit_xml_count_mismatch");
    }
  } else if (cases.sawAnyTestcase) {
    // No declared total anywhere: the elements are all we have.
    totalOut = cases.cases;
    failed = cases.failed;
    skipped = cases.skipped;
    passed = Math.max(0, cases.cases - cases.failed - cases.skipped);
  } else {
    totalOut = null;
    failed = failedAttr;
    skipped = skippedAttr;
    passed = null;
  }

  /*
   * Missing attributes are recorded individually rather than as one generic
   * note, because which one is missing changes the reading: a missing `tests`
   * means no denominator (so "all passed" cannot be confirmed), while a missing
   * `failures` on a runner that always emits it is a signal the paste is
   * partial.
   */
  /*
   * Check the EFFECTIVE total, not the sum over `<testsuite>` elements.
   *
   * These two were the same thing in the first version, and that was wrong: a
   * root `<testsuites tests="5" failures="1">` with a single unclosed child
   * suite produced `total = 5` correctly, and then reported "missing tests
   * attribute" anyway because no complete `<testsuite>` element existed to sum.
   * A note that contradicts the number sitting next to it is worse than no note.
   */
  if (totalOut === null) errors.push("junit_xml_missing_tests_attribute");
  /*
   * Only when the failure count had to be defaulted to zero. If any element —
   * root or suite — declared failures or errors, the count is real and noting an
   * absence would be false. `failedFromAttribute` tracks the root `<testsuites>`
   * declarations too, which is where the malformed-input fixture gets its
   * `failures="1"`.
   */
  if (totalOut !== null && !failedFromAttribute && !cases.sawAnyTestcase) {
    errors.push("junit_xml_missing_failures_attribute");
  }

  return {
    stats: {
      passed,
      failed,
      skipped,
      total: totalOut,
      failedTestNames: cases.failedNames,
      format: "junit-xml",
    },
    errors,
  };
}
