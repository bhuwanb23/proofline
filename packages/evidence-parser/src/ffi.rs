//! 4.5.2 / 4.5.3 — the C ABI, shared by Android (JNI) and iOS (Swift FFI).
//!
//! One codebase, four compilation targets. Three of them cross a boundary this
//! file defines:
//!
//! | target            | reaches this file via      | output |
//! |-------------------|----------------------------|--------|
//! | web               | `#[wasm_bindgen]` (lib.rs) | `.wasm`|
//! | Android           | JNI → `proofline_parse_evidence` | `.so` |
//! | iOS               | C FFI → `proofline_parse_evidence` | `.a`  |
//!
//! The web target does NOT go through this file — it uses `parse_evidence`
//! directly — so the two paths share `parse_evidence_impl` rather than sharing
//! this wrapper. That is why the parity tests below compare the C ABI's JSON
//! against the WASM's JSON rather than comparing code.
//!
//! ── WHY JSON STRINGS AND NOT A STRUCT ABI ─────────────────────────────────
//!
//! A struct ABI (`#[repr(C)]`, field offsets, nested arrays) would be faster and
//! would be the wrong call. It requires the Kotlin and Swift sides to redeclare
//! every field, type and optional, and a mismatch is silent: the struct has the
//! right size, the values are just in the wrong places. JSON is self-describing,
//! so a drift produces a parse error naming the field instead of a plausible
//! wrong number.
//!
//! The parse is microseconds against a model call that is hundreds of
//! milliseconds. Correctness at the boundary is worth more than the saving.
//!
//! ── OWNERSHIP ─────────────────────────────────────────────────────────────
//!
//! Every function that returns `*mut c_char` transfers ownership to the caller.
//! The caller MUST call `proofline_free` on the returned pointer exactly once.
//! Leaking one string per verification is not a crash, it is a slow leak that
//! appears in a memory profile a month later; the JNI and Swift bindings both
//! free in a `defer`/`finally`.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use crate::parse_evidence_impl;

/// Parse a diff and a test-output blob, returning a JSON `EvidenceResult`.
///
/// # Safety
///
/// Both pointers must be either null or valid NUL-terminated UTF-8 strings that
/// stay alive for the duration of the call. The returned pointer must be freed
/// with [`proofline_free`].
///
/// Null is accepted for either argument and treated as an empty string: the
/// Android and Swift bindings both have a "user pasted nothing" state, and a
/// null dereference there would be a crash on a normal path.
#[no_mangle]
pub unsafe extern "C" fn proofline_parse_evidence(
    diff_text: *const c_char,
    test_output: *const c_char,
) -> *mut c_char {
    // Catch a panic before it crosses the FFI boundary, where it is undefined
    // behaviour: unwinding into JNI or Swift corrupts the caller's stack and
    // produces a crash report that points at the host app, not at this code.
    let result = std::panic::catch_unwind(|| {
        let diff = c_str_to_string(diff_text);
        let tests = c_str_to_string(test_output);
        let parsed = parse_evidence_impl(&diff, &tests);
        serde_json::to_string(&parsed).unwrap_or_else(|e| {
            // A serialisation failure means the Rust struct and its serde
            // attributes disagree, which is a build-time bug that survived to
            // runtime. Return a valid empty result rather than a null pointer,
            // so the caller's own error handling runs instead of a segfault.
            format!(
                r#"{{"diffStats":{{"files":[],"linesAdded":0,"linesRemoved":0}},"testStats":{{"total":null,"passed":null,"failed":null,"skipped":null}},"parseErrors":["serialization_failed: {}"]}}"#,
                e.to_string().replace('"', "'")
            )
        })
    });

    match result {
        Ok(json) => string_to_c(json),
        Err(_) => string_to_c(
            r#"{"diffStats":{"files":[],"linesAdded":0,"linesRemoved":0},"testStats":{"total":null,"passed":null,"failed":null,"skipped":null},"parseErrors":["rust_panic_caught"]}"#
                .to_string(),
        ),
    }
}

/// The parser's version string, so a mobile client can report which build of
/// the shared logic it is running.
///
/// Worth having on its own: without it, "the Android app and the web app
/// disagree about this diff" is unanswerable, because nothing identifies the
/// parser build on the mobile side.
#[no_mangle]
pub unsafe extern "C" fn proofline_version() -> *mut c_char {
    string_to_c(crate::PARSER_VERSION.to_string())
}

/// Free a string returned by any function in this module.
///
/// # Safety
///
/// `ptr` must be either null or a pointer returned by this module that has not
/// already been freed. Double-free and freeing a foreign pointer are both
/// undefined behaviour; the JNI and Swift wrappers are written so that neither
/// can happen, and this comment is the only thing enforcing it in C.
#[no_mangle]
pub unsafe extern "C" fn proofline_free(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    // Reconstruct the CString so its Drop runs. The pointer came from
    // CString::into_raw, so this is the documented inverse.
    drop(CString::from_raw(ptr));
}

/* ------------------------------------------------------------------ */
/* Internals                                                          */
/* ------------------------------------------------------------------ */

/// Read a caller-supplied C string.
///
/// # Safety
///
/// `ptr` must be null or a valid NUL-terminated string.
unsafe fn c_str_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    match CStr::from_ptr(ptr).to_str() {
        Ok(s) => s.to_string(),
        // Invalid UTF-8 is not a parse failure, it is a broken caller. Treating
        // it as empty keeps the rest of the parse running, and the resulting
        // "no files found" is a visible wrong answer rather than a crash.
        Err(_) => String::new(),
    }
}

/// Convert a Rust string into a heap pointer the caller owns.
///
/// Interior NUL bytes cannot be represented in a C string. They also cannot
/// occur in serde_json output (it escapes them as `\u0000`), so this is a
/// belt-and-braces replacement rather than a live path.
fn string_to_c(s: String) -> *mut c_char {
    let sanitised = if s.as_bytes().contains(&0) {
        s.replace('\0', "")
    } else {
        s
    };
    match CString::new(sanitised) {
        Ok(c) => c.into_raw(),
        Err(_) => CString::new("{}").map(CString::into_raw).unwrap_or(std::ptr::null_mut()),
    }
}
