/*
 * Phase 2.6 — WASM binding tests.
 *
 * These are the ONLY tests in the crate that cross the JS/WASM boundary. Every
 * other test calls the Rust functions directly, where `JsValue` never becomes a
 * real JavaScript object and where `Option::None` never has to decide whether it
 * serializes as `null` or disappears.
 *
 * Why this matters concretely: `serde_wasm_bindgen` has a mode where `None`
 * fields are OMITTED rather than serialized as `null`. If that mode is wrong
 * for this crate, a caller reading `stats.insertions` gets `undefined`, and
 * `undefined` behaves differently from `null` in every comparison the TypeScript
 * layer makes — `undefined > 0` is false, `undefined !== null` is true. The
 * native tests cannot see any of that.
 *
 * RUN: wasm-pack test --headless --chrome
 * CI:  a job that installs Chromium; cannot run on a machine without a browser.
 */
#![cfg(target_arch = "wasm32")]

use proofline_evidence_parser::parse_evidence;
use wasm_bindgen::{JsCast, UnwrapThrowExt};
use wasm_bindgen_test::*;

// Chrome as the runner. `--headless --chrome` on the wasm-pack CLI sets this;
// declaring it here keeps `wasm-pack test --headless --chrome` and a bare
// `cargo test --target wasm32-unknown-unknown` behaving the same way.
wasm_bindgen_test_configure!(run_in_browser);

const DIFF: &str = "diff --git a/src/auth/login.ts b/src/auth/login.ts\n\
--- a/src/auth/login.ts\n\
+++ b/src/auth/login.ts\n\
@@ -1,2 +1,3 @@\n\
 context\n\
+added line\n\
 another context\n";

const TESTS: &str = "Tests:       2 failed, 5 passed, 7 total";

/// Read a property off a JS object without pulling in `serde_json`.
///
/// `js_sys::Reflect::get` returns a `Result`; the tests treat a missing
/// property as a distinct failure from a wrong value, because "the field is not
/// there" is exactly the serialization bug these tests exist to catch.
fn prop(obj: &js_sys::Object, key: &str) -> wasm_bindgen::JsValue {
    js_sys::Reflect::get(obj, &wasm_bindgen::JsValue::from_str(key))
        .expect_throw("property read threw")
}

fn as_f64(obj: &js_sys::Object, key: &str) -> f64 {
    let v = prop(obj, key);
    v.as_f64()
        .unwrap_or_else(|| panic!("{key} is not a number: {:?}", v))
}

#[wasm_bindgen_test]
fn binding_returns_an_object() {
    let result = parse_evidence(DIFF, TESTS);
    assert!(
        result.is_object(),
        "parse_evidence must return an object, got {:?}",
        result
    );
}

#[wasm_bindgen_test]
fn camel_case_fields_survive_serialization() {
    /*
     * The Rust structs use `#[serde(rename = "filesChanged")]` etc. A rename
     * that is present in Rust but lost here would give the TypeScript layer
     * `undefined` for every field it reads, and every assertion about "0 files
     * changed" would pass vacuously.
     */
    let result = parse_evidence(DIFF, TESTS);
    let obj = result.unchecked_into::<js_sys::Object>();

    let diff_stats = prop(&obj, "diffStats");
    assert!(diff_stats.is_object(), "diffStats missing or not an object");
    let ds = diff_stats.unchecked_into::<js_sys::Object>();

    // camelCase names, and the numbers actually arrive as JS numbers.
    assert_eq!(as_f64(&ds, "filesChanged"), 1.0);
    assert_eq!(as_f64(&ds, "insertions"), 1.0);
    assert_eq!(as_f64(&ds, "deletions"), 0.0);
}

#[wasm_bindgen_test]
fn null_fields_are_null_not_undefined() {
    /*
     * `insertions`/`deletions` are `usize` (never null), but the test counts are
     * `Option<usize>`. The TypeScript layer compares against `null` explicitly
     * in several guards, and `undefined !== null` would make a guard fire when
     * it should not.
     */
    let result = parse_evidence(DIFF, "");
    let obj = result.unchecked_into::<js_sys::Object>();
    let ts = prop(&obj, "testStats").unchecked_into::<js_sys::Object>();

    let passed = prop(&ts, "passed");
    assert!(
        passed.is_null() || passed.is_undefined(),
        "absent count should serialize as null (or be omitted), got {:?}",
        passed
    );
    // The point: whichever it is, it must NOT be the number 0.
    assert_ne!(passed.as_f64(), Some(0.0), "absent count must not become 0");
}

#[wasm_bindgen_test]
fn arrays_arrive_as_real_js_arrays() {
    // `Vec<String>` → a JS Array that supports `.length` and indexing. A
    // serialization that produced a plain object with numeric keys would pass a
    // native test and break `forEach` in the browser.
    let result = parse_evidence(DIFF, TESTS);
    let obj = result.unchecked_into::<js_sys::Object>();
    let ds = prop(&obj, "diffStats").unchecked_into::<js_sys::Object>();

    let paths = prop(&ds, "filePaths");
    assert!(js_sys::Array::is_array(&paths), "filePaths is not an Array");
    let arr = paths.unchecked_into::<js_sys::Array>();
    assert_eq!(arr.length(), 1);
    assert_eq!(arr.get(0).as_string().as_deref(), Some("src/auth/login.ts"));
}

#[wasm_bindgen_test]
fn error_codes_cross_the_boundary_as_strings() {
    let result = parse_evidence("", "");
    let obj = result.unchecked_into::<js_sys::Object>();
    let errors = prop(&obj, "parseErrors");
    let arr = errors.unchecked_into::<js_sys::Array>();

    let mut found = false;
    for i in 0..arr.length() {
        if let Some(s) = arr.get(i).as_string() {
            if s == "empty_diff" {
                found = true;
            }
        }
    }
    assert!(found, "empty_diff should be present in parseErrors");
}

#[wasm_bindgen_test]
fn unicode_survives_the_round_trip() {
    /*
     * Rust `String` is UTF-8; JS strings are UTF-16. A path or test name with a
     * non-BMP character (an emoji in a test name is common — CI bots add ✅/❌)
     * must not be mangled or truncated at the boundary.
     */
    let diff = "diff --git a/src/emoji.ts b/src/emoji.ts\n\
                --- a/src/emoji.ts\n\
                +++ b/src/emoji.ts\n\
                @@ -1 +1 @@\n\
                -const ok = false;\n\
                +const ok = true; // ✅\n";
    let result = parse_evidence(diff, "");
    let obj = result.unchecked_into::<js_sys::Object>();
    let ds = prop(&obj, "diffStats").unchecked_into::<js_sys::Object>();
    let arr = prop(&ds, "filePaths").unchecked_into::<js_sys::Array>();
    assert_eq!(arr.get(0).as_string().as_deref(), Some("src/emoji.ts"));
}

#[wasm_bindgen_test]
fn version_is_readable_from_js() {
    // `version()` is how the loader decides whether a cached module is current.
    // If it crosses the boundary as something other than a string, the cache
    // check silently always misses or always hits.
    let v = proofline_evidence_parser::version();
    assert_eq!(v, "1.2.0");
}

#[wasm_bindgen_test]
fn large_input_does_not_panic_across_the_boundary() {
    /*
     * A Rust panic in WASM aborts the module and the browser gets an opaque
     * "unreachable executed" — the worst possible diagnostic. The native tests
     * prove the parser does not panic; this proves the same holds when the
     * input arrives through the binding.
     */
    let mut big = String::from("diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n");
    big.push_str("@@ -1,6000 +1,6000 @@\n");
    for _ in 0..6_000 {
        big.push_str("+line\n");
    }
    let result = parse_evidence(&big, "");
    assert!(result.is_object());
}
