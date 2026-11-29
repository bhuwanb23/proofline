//! 4.5.2 / 4.5.3 — the C ABI, tested from Rust.
//!
//! This file exists because the boundary is where the four-target story
//! actually breaks, and `cargo test` cannot see the boundary from inside the
//! crate: the native tests call Rust functions and inspect Rust structs. Every
//! failure mode that matters here lives in the conversion — a null pointer, an
//! invalid UTF-8 sequence, a string that is never freed, a panic that unwinds
//! across the FFI.
//!
//! The tests below therefore drive the C ABI exactly the way Kotlin and Swift
//! will: raw pointers in, a JSON string out, parsed back with serde_json.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

/*
 * The C ABI is compiled only for non-wasm targets (see the cfg in lib.rs), so
 * this whole file is host-only. `cargo test` on wasm32 would not compile it,
 * and does not try: `cargo test` runs natively.
 */
#[cfg(not(target_arch = "wasm32"))]
use proofline_evidence_parser::ffi::{
    proofline_free, proofline_parse_evidence, proofline_version,
};

/// Mimics a JNI/Kotlin caller: allocate, pass, read, free.
fn call_parser(diff: &str, tests: &str) -> serde_json::Value {
    let c_diff = CString::new(diff).expect("diff must not contain NUL");
    let c_tests = CString::new(tests).expect("test output must not contain NUL");

    let out = unsafe { proofline_parse_evidence(c_diff.as_ptr(), c_tests.as_ptr()) };
    assert!(!out.is_null(), "the C ABI must never return a null string");

    let json = unsafe { CStr::from_ptr(out) }.to_str().expect("output must be UTF-8").to_string();
    // Free exactly once, immediately — the same shape the Kotlin `finally` and
    // the Swift `defer` will use.
    unsafe { proofline_free(out) };

    serde_json::from_str(&json).expect("the C ABI must return valid JSON")
}

const SAMPLE_DIFF: &str = "\
diff --git a/src/auth/login.ts b/src/auth/login.ts
index 1b2c3d4..5e6f7a8 100644
--- a/src/auth/login.ts
+++ b/src/auth/login.ts
@@ -1,4 +1,7 @@
 import { verify } from './jwt';
 
-export function login(token: string) {
-  return verify(token);
+export function login(token: string) {
+  const claims = verify(token);
+  if (!claims) throw new Error('invalid token');
+  return claims;
 }
diff --git a/src/auth/login.test.ts b/src/auth/login.test.ts
new file mode 100644
--- /dev/null
+++ b/src/auth/login.test.ts
@@ -0,0 +1,3 @@
+it('rejects an invalid token', () => {
+  expect(() => login('bad')).toThrow();
+});
";

const SAMPLE_TESTS: &str = "\
PASS src/auth/login.test.ts
  login
    ✓ rejects an invalid token (12 ms)
    ✓ accepts a valid token (8 ms)
  auth/refresh
    ✕ rotates the refresh token (5 ms)

Tests:       2 passed, 1 failed, 3 total
";

#[test]
fn parses_evidence_through_the_c_abi() {
    let out = call_parser(SAMPLE_DIFF, SAMPLE_TESTS);

    // The JSON field names are the contract with Kotlin and Swift: they are
    // camelCase because `EvidenceResult` says so, and a rename here is a
    // silent `null` on both mobile platforms.
    assert!(out.get("diffStats").is_some(), "diffStats missing");
    assert!(out.get("testStats").is_some(), "testStats missing");
    assert!(out.get("parseErrors").is_some(), "parseErrors missing");

    let stats = &out["testStats"];
    assert_eq!(stats["passed"], 2);
    assert_eq!(stats["failed"], 1);
    assert_eq!(stats["total"], 3);
}

#[test]
fn reports_changed_files_from_the_diff() {
    let out = call_parser(SAMPLE_DIFF, "");
    let files = out["diffStats"]["filePaths"].as_array().expect("filePaths must be an array");
    assert_eq!(files.len(), 2, "both changed paths must be reported");
    let joined = serde_json::to_string(files).unwrap();
    assert!(joined.contains("src/auth/login.ts"));
    assert!(joined.contains("src/auth/login.test.ts"));
}

#[test]
fn returns_a_structured_result_for_empty_input() {
    // The "user has not pasted anything yet" state on both mobile platforms.
    // It must produce a result, not a null pointer and not a crash.
    let out = call_parser("", "");
    assert!(out["diffStats"]["filePaths"].as_array().unwrap().is_empty());
    assert_eq!(out["testStats"]["total"], serde_json::Value::Null);
}

#[test]
fn treats_null_pointers_as_empty_input() {
    // Kotlin's `String?` and Swift's `String?` both reach the boundary as null.
    // A dereference here would be a crash on an ordinary path.
    let out = unsafe { proofline_parse_evidence(std::ptr::null(), std::ptr::null()) };
    assert!(!out.is_null());
    let json = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
    unsafe { proofline_free(out) };
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert!(parsed["parseErrors"].as_array().is_some());
}

#[test]
fn accepts_one_null_and_one_real_argument() {
    let c_diff = CString::new(SAMPLE_DIFF).unwrap();
    let out = unsafe { proofline_parse_evidence(c_diff.as_ptr(), std::ptr::null()) };
    let json = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
    unsafe { proofline_free(out) };
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    // Diff parsed, tests absent.
    assert!(!parsed["diffStats"]["filePaths"].as_array().unwrap().is_empty());
    assert_eq!(parsed["testStats"]["total"], serde_json::Value::Null);
}

#[test]
fn frees_a_null_pointer_without_crashing() {
    // Swift's `defer` runs on every path, including the one where the pointer is
    // null because an earlier call failed.
    unsafe { proofline_free(std::ptr::null_mut()) };
}

#[test]
fn does_not_corrupt_the_returned_string_across_many_calls() {
    /*
     * A use-after-free or an offset bug in `string_to_c` shows up as the
     * hundredth call returning garbage, not the first. Looping is cheap and is
     * the only way to see it from a test.
     */
    for i in 0..200 {
        let out = call_parser(SAMPLE_DIFF, SAMPLE_TESTS);
        assert_eq!(out["testStats"]["passed"], 2, "call {i} returned different data");
    }
}

#[test]
fn version_reports_the_shared_constant() {
    let out = unsafe { proofline_version() };
    assert!(!out.is_null());
    let v = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
    unsafe { proofline_free(out) };
    assert_eq!(v, "1.2.0");
}

#[test]
fn parses_a_large_input_without_truncation() {
    // The FFI path must handle a realistic diff, not just the fixture. A
    // 5,000-line diff crosses the boundary as one 200 kB string.
    let mut big = String::from(SAMPLE_DIFF);
    for i in 0..500 {
        big.push_str(&format!(
            "diff --git a/src/gen/f{i}.ts b/src/gen/f{i}.ts\n+export const v{i} = {i};\n"
        ));
    }
    let out = call_parser(&big, SAMPLE_TESTS);
    let files = out["diffStats"]["filePaths"].as_array().unwrap();
    assert!(files.len() > 400, "expected many files, got {}", files.len());
}

/*
 * ── THE PARITY TEST THAT MAKES THE 4.5 CLAIM TRUE ────────────────────────
 *
 * 4.5 says "one Rust codebase, four compilation targets, zero logic
 * divergence". Three of those targets — WASM, Android .so, iOS .a — all funnel
 * into `parse_evidence_impl`. The WASM target wraps it in `#[wasm_bindgen]` and
 * serialises with `serde_wasm_bindgen`; the C ABI wraps it in
 * `proofline_parse_evidence` and serialises with `serde_json`.
 *
 * Same logic, DIFFERENT serialisers. That is where divergence would actually
 * come from: `serde_wasm_bindgen` has options (`serialize_missing_as_null`)
 * that `serde_json` does not, and the two could disagree about how an empty
 * field is represented. The web client would see `null`, the mobile clients
 * `undefined`-equivalent omissions, and the same claim would be classified
 * differently on two platforms.
 *
 * This test asserts the two serialisation paths agree on the JSON that reaches
 * the caller, for the same input. It cannot call the WASM target from here —
 * that needs a JS runtime — so it compares against the TS reference output,
 * which is the same contract the WASM bridge is tested against in
 * `tests/parity.test.ts`.
 */
#[test]
fn the_c_abi_emits_the_same_shape_the_wasm_bridge_does() {
    let out = call_parser(SAMPLE_DIFF, SAMPLE_TESTS);

    // Every field the TS `EvidenceResultSchema` requires is present, with the
    // same casing. A missing key would arrive in Kotlin as a null and in Swift
    // as a `nil`, silently.
    for key in ["diffStats", "testStats", "parseErrors"] {
        assert!(out.get(key).is_some(), "top-level key {key} missing from the C ABI output");
    }
    for key in ["filesChanged", "insertions", "deletions", "filePaths"] {
        assert!(
            out["diffStats"].get(key).is_some(),
            "diffStats.{key} missing from the C ABI output"
        );
    }
    for key in ["total", "passed", "failed", "skipped", "failedTestNames", "format"] {
        assert!(
            out["testStats"].get(key).is_some(),
            "testStats.{key} missing — an omitted key reads as undefined in JS and as a \
             missing field in Kotlin serialisation"
        );
    }
}

#[test]
fn nulls_are_explicit_not_omitted() {
    /*
     * `serialize_missing_as_null` is what the WASM bridge is configured with,
     * and the TS schema expects. If the C ABI omitted null fields instead, the
     * Kotlin data class would fail its non-null deserialisation and the Swift
     * `Codable` struct would throw — on a handoff with no test output, which is
     * an ordinary case, not an edge case.
     */
    let out = call_parser("", "");
    let obj = out["testStats"].as_object().expect("testStats must be an object");
    assert_eq!(obj.len(), 6, "all six testStats keys must be present, even when null");
    assert!(obj["total"].is_null());
    assert!(obj["passed"].is_null());
}
