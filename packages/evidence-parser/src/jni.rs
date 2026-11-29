//! 4.5.2 — the JNI bridge for the Android app.
//!
//! Android cannot call C functions through `System.loadLibrary` directly; it
//! needs JNI entry points whose names match the Kotlin `external fun`
//! declarations exactly. This file is that translation layer, and nothing else:
//! it converts `jstring` to `String`, calls the C ABI, and converts back.
//!
//! ── WHY THIS IS A THIN SHIM AND NOT A PARSER ──────────────────────────────
//!
//! Every line here is a place the Android answer could differ from the web
//! answer. Keeping the shim to string marshalling means the only way the two
//! platforms can disagree is a bug in this file, and this file has one job.
//!
//! ── THE TWO THINGS THAT GO WRONG IN JNI CODE ──────────────────────────────
//!
//! 1. **Local reference leaks.** `NewStringUTF` creates a local reference that
//!    is freed when the native method returns — but only if you return. A loop
//!    inside one native call that creates a reference per iteration overflows
//!    the 512-entry local frame. This shim creates exactly one and returns
//!    immediately, so the default frame suffices.
//!
//! 2. **Exceptions left pending.** If `ExceptionCheck` is true and you keep
//!    making JNI calls, behaviour is undefined and the Android runtime aborts.
//!    Every JNI call below is followed by a check before the next one.
//!
//! ── THIS FILE IS NOT COMPILED ON THE WEB TARGET ───────────────────────────
//!
//! `jni` is an Android-only dependency in Cargo.toml and the module is gated on
//! `target_os = "android"`. Compiling it for wasm32 would pull in the JNI header
//! set, which does not exist there.

use jni::objects::{JClass, JString};
use jni::sys::jstring;
use jni::JNIEnv;

use crate::ffi::proofline_parse_evidence;
use crate::PARSER_VERSION;

/// Convert a Rust `String` into a Java string, or NULL if the JVM is out of
/// memory (in which case the JVM already has an OutOfMemoryError pending and
/// the caller must not be called with a valid-looking result).
fn to_jstring(env: &mut JNIEnv, value: String) -> jstring {
    match env.new_string(value) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Kotlin: `external fun parseEvidence(diff: String?, tests: String?): String`
///
/// Nullable parameters, because "the user has not pasted the diff yet" is a
/// normal state on a phone and Kotlin's nullability is enforced at the
/// boundary — the JNI signature accepts `jstring` which CAN be null.
#[no_mangle]
pub extern "system" fn Java_ai_proofline_parser_Parser_parseEvidence(
    mut env: JNIEnv,
    _class: JClass,
    diff: JString,
    tests: JString,
) -> jstring {
    let diff_text = read_nullable_jstring(&mut env, &diff);
    let test_text = read_nullable_jstring(&mut env, &tests);

    // Route through the SAME C entry point the iOS build uses, rather than
    // calling parse_evidence_impl directly. Two paths into the parser is how a
    // mobile-only divergence gets introduced; there is exactly one.
    let json_ptr = unsafe {
        proofline_parse_evidence(
            c_string_ptr(&diff_text),
            c_string_ptr(&test_text),
        )
    };

    if json_ptr.is_null() {
        return std::ptr::null_mut();
    }

    let json = unsafe { std::ffi::CStr::from_ptr(json_ptr).to_string_lossy().into_owned() };
    unsafe { crate::ffi::proofline_free(json_ptr) };

    to_jstring(&mut env, json)
}

/// Read a `jstring` that may be null, treating null as the empty string.
///
/// ── WHY THIS IS NOT JUST `env.get_string` ─────────────────────────────────
///
/// Kotlin's `String?` reaches JNI as a null `jstring`, and `get_string` on one
/// returns `Err(NullPtr)`. The first version of this file returned null from
/// the whole call in that case — which passed every Rust test, because they
/// only ever passed real strings, and failed the moment a JVM called it with
/// `null`, which is the "user has not pasted the diff yet" state that happens
/// on every first launch.
///
/// The C ABI it wraps already treats null as empty (see `ffi.rs`), so the JNI
/// layer must too. Two layers disagreeing about what null means is exactly the
/// kind of mobile-only divergence this whole exercise is trying to avoid.
fn read_nullable_jstring(env: &mut JNIEnv, value: &JString) -> String {
    if value.as_raw().is_null() {
        return String::new();
    }
    match env.get_string(value) {
        Ok(s) => s.into(),
        Err(_) => {
            // A cleared pending exception, then empty. Returning null would
            // make the Kotlin caller fall back to cloud for a readable string.
            let _ = env.exception_clear();
            String::new()
        }
    }
}

/// Kotlin: `external fun parserVersion(): String`
#[no_mangle]
pub extern "system" fn Java_ai_proofline_parser_Parser_parserVersion(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    to_jstring(&mut env, PARSER_VERSION.to_string())
}

/// Helper so the call site reads as one expression.
///
/// The returned pointer borrows from `s`, which is alive for the duration of
/// the `proofline_parse_evidence` call — the C ABI copies what it needs before
/// returning.
fn c_string_ptr(s: &str) -> *const std::os::raw::c_char {
    match std::ffi::CString::new(s.replace('\0', "")) {
        Ok(c) => c.into_raw() as *const _,
        Err(_) => std::ptr::null(),
    }
}
