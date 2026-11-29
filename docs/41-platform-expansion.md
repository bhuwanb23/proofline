# 41 — Platform expansion (4.5)

**Status:** the Rust fourth-target story is *built and verified*. The Android and
iOS applications are *written but not compiled* — this environment has a JDK but
no Android SDK, Gradle or Apple toolchain.

That split is the whole point of this page. §4.5's testable claim is not "there
is a mobile app"; it is **"one Rust codebase, four compilation targets, zero
logic divergence."** Three of those four targets have now been compiled and
executed here. The fourth needs macOS, which is Apple's rule rather than a gap
in the port.

---

## 1. What was actually executed

| command | result |
|---|---|
| `cargo test` | **56 tests, green** |
| `cargo build --target wasm32-unknown-unknown` | green |
| `wasm-pack build --target web` | `pkg/` regenerated; the TS parity suite still passes against it (166/166) |
| `cargo ndk -t arm64-v8a -t armeabi-v7a` | **two real `.so` files** |
| `cargo test --test ffi_bindings` | **11 tests** through the C ABI |
| `c-abi/c-harness/run.sh` | a **real C program**, linked through the generated header |
| `jni-harness/run.sh` | a **real JVM**, calling the JNI entry points |

Target status:

| platform | target | entry point | output | verified here |
|---|---|---|---|---|
| Web | `wasm32-unknown-unknown` | `#[wasm_bindgen]` | `.wasm` | **yes** — rebuilt, parity green |
| Android | `aarch64-linux-android`, `armv7-linux-androideabi` | JNI | `.so` ×2 | **yes** — compiled, symbols checked |
| iOS | `aarch64-apple-ios` | C FFI | `.a` | **no** — needs macOS |
| Host | `x86_64-unknown-linux-gnu` | C FFI | `.so` | **yes** — how the C and JNI tests run |

The iOS row is the honest gap. `build-mobile.sh ios` refuses to run on Linux
and says why:

```
ERROR: iOS builds require macOS (cargo-lipo and the Apple SDK). This is not a
limitation of the crate — nothing here is Apple-specific — it is how Apple
requires the toolchain to be provisioned.
```

---

## 2. The C ABI is the thing that makes four targets one codebase

`packages/evidence-parser/src/ffi.rs` exports three symbols:

```c
char *proofline_parse_evidence(const char *diff_text, const char *test_output);
char *proofline_version(void);
void  proofline_free(char *ptr);
```

Both mobile platforms go through these. The web target does **not** — it uses
`#[wasm_bindgen]` directly — so what the four targets actually share is
`parse_evidence_impl`, not the wrapper. That is why the parity tests compare
*output* rather than assuming shared code means shared behaviour.

### Why JSON strings and not a struct ABI

A `#[repr(C)]` struct ABI would be faster and would be the wrong call. It
requires Kotlin and Swift to redeclare every field, type and optional, and a
mismatch is **silent**: the struct is the right size and the values are in the
wrong places. JSON is self-describing, so a drift produces a parse error naming
the field. The parse costs microseconds against a model call that costs hundreds
of milliseconds.

### Ownership

Every returned pointer is the caller's, freed exactly once with
`proofline_free`. The JNI wrapper frees immediately; the Swift wrapper uses
`defer`. A leaked string is not a crash, it is a slow leak that appears in a
profile a month later.

### Panics must not cross the boundary

`proofline_parse_evidence` wraps its body in `catch_unwind`. Unwinding into JNI
or Swift is undefined behaviour, and the crash report lands on the host app, not
on this code — which would make it look like an Android bug for as long as it
took anyone to suspect the parser.

---

## 3. Three bugs the boundary work found

None of these could have been found by reading the code, which is the argument
for building the harnesses rather than writing about them.

### 3.1 The JNI bridge crashed on null, on every first launch

`env.get_string()` on a null `jstring` returns `Err`, and the first version of
`src/jni.rs` returned null from the whole call in that case. Kotlin's `String?`
reaches JNI as exactly that null, and "the user has not pasted the diff yet" is
the state the app opens in.

Every Rust test passed, because they only ever passed real strings. The bug
appeared the first time `jni-harness/run.sh` ran from a real JVM:

```
null-safe: false
JNI CHECKS FAILED
```

The C ABI already treated null as empty; the JNI layer did not. Two layers
disagreeing about what null means is exactly the mobile-only divergence the
whole exercise exists to prevent. Fixed in `read_nullable_jstring`, and
`EvidenceParserTest` pins it.

### 3.2 The version string was a literal in three places

`version()` returned `"1.2.0".to_string()`. With four targets, an echoing literal
is how "the Android app and the web app disagree about this diff" becomes
unanswerable. It is now `pub const PARSER_VERSION`, and `proofline_version()`
reports the same constant to Kotlin and Swift.

### 3.3 `build-mobile.sh` failed unhelpfully

Two failures were fixed in the script itself:

- `cargo ndk` with no NDK resolves to the **host** linker and fails with `file
  in wrong format`, which reads as a broken crate. The script now checks for the
  NDK by name and says so.
- The `jni` crate is an optional dependency, so the Android build needs
  `--features jni-bridge`. Without it: three `cannot find crate jni` errors that
  look like a broken manifest.

---

## 4. Android: what is written and what is not compiled

`apps/android/` contains a Jetpack Compose app:

| file | purpose |
|---|---|
| `parser/EvidenceParser.kt` | the only place native code is touched; reports unavailability instead of throwing |
| `parser/ParsedEvidence.kt` | data classes transcribed from the Rust serde output |
| `inference/OnDeviceExtractor.kt` | Layer 1 via Firebase AI Logic |
| `data/ClaimDocuments.kt` | Firestore documents + the analytics event catalog |
| `ui/VerifyScreen.kt` | the three-layer flow |
| `ui/NanoBanner.kt` | availability banner |

**Not compiled.** There is a JDK here and no Android SDK, Gradle or AGP, so no
`./gradlew build` has run. The Kotlin is written to the documented APIs and its
logic is mirrored by tests that *can* run (the JVM JNI harness, the C harness),
but the Compose tree has never been rendered.

### Two places the spec's code is not the SDK's code

**4.5.2 shows a `FirebaseAI.getInstance(app, vertexAI())` model with
`inferenceMode` as a `generativeModel` parameter.** That is the *web* SDK's
shape. The Android SDK, per Firebase's own docs, configures hybrid inference
through an `OnDeviceConfig` object and requires the separate
`firebase-ai-ondevice` artifact:

```kotlin
Firebase.ai(backend = GenerativeBackend.googleAI())
    .generativeModel(
        modelName = modelName,
        onDeviceConfig = OnDeviceConfig(InferenceMode.PREFER_ON_DEVICE),
    )
```

Omitting `firebase-ai-ondevice` is the dangerous failure: `PREFER_ON_DEVICE` is
accepted and silently resolves to cloud, so every run reports `in_cloud` while
looking configured for on-device. Also worth stating plainly: Firebase documents
Android hybrid inference as **experimental**, which is why the on-device claim is
worded "preferred, with cloud fallback" rather than as unconditional privacy.

**4.5.2 collapses availability into a boolean.** There are three states, and
merging them produces misleading copy. A Pixel that supports Nano but has not
downloaded the ~50 MB model is not "not available" — telling its owner so would
strand the feature behind a message that sounds permanent. `NanoState` has
`AVAILABLE` / `NEEDS_DOWNLOAD` / `UNAVAILABLE`, and only the third uses 4.5.2's
sentence verbatim.

### `minSdk` is 26, not 34

Nano needs Android 14, but AI Logic falls back to cloud on older devices, so an
Android 8 phone gets a working app with cloud extraction rather than an install
that refuses. Raising `minSdk` to 34 would exclude every non-Nano user in order
to avoid a banner.

---

## 5. iOS: what is written and what is not compiled

`apps/ios/Proofline/` contains `EvidenceParser.swift`, `OnDeviceExtractor.swift`
and `NanoBanner.swift`, plus tests.

**Not compiled at all.** No Swift, no Xcode, no simulator. It is written to the
documented Foundation Models API (`SystemLanguageModel.default.availability`,
`LanguageModelSession`, `@Generable`, `@Guide`).

### How far "the same Layer 1 role" actually holds

4.5.3 claims the architecture is platform-agnostic. Specifically:

**Genuinely shared:** the role (on-device structured extraction, input never
leaves the device); the prompt text (selected by the same Remote Config key);
the output contract (decoded into the same shape); the three-state availability
model; the cloud fallback.

**Necessarily different, and should be said out loud:**

- **The model.** Different weights, different training, different failure modes.
  "Same prompt" does not mean "same output." An iOS-vs-web accuracy comparison
  would be measuring two models, not one architecture — and if it were presented
  as a regression it would be wrong.
- **The schema is expressed twice.** Guided generation constrains decoding with
  `@Generable` Swift types, not a JSON schema string. So the contract exists in
  Zod for web/Android and in Swift for iOS, and nothing checks that they agree.
  That is the most likely place a divergence starts. `OnDeviceExtractor.encode`
  is the single reconciliation point, and it is tested.
- **Availability includes a user setting.** Apple Intelligence can be switched
  off, so iOS distinguishes `notEnabled` (remedy: Settings) from `unavailable`
  (remedy: new hardware). Android's `isAvailable` does not model that.

`build-mobile.sh ios` is written and refuses with an explanation on non-macOS.
The command that closes this gap is in the script.

---

## 6. What to run on a machine with the toolchains

```bash
# 1. The Rust targets and the C ABI (works anywhere)
cd packages/evidence-parser
cargo test                                   # 56 + 11
./c-harness/run.sh                           # real C caller
./jni-harness/run.sh                         # real JVM caller

# 2. Android (needs NDK + Android SDK)
export ANDROID_NDK_HOME=/path/to/ndk
./build-mobile.sh android                    # → mobile-out/android/*/*.so
cd ../../apps/android && ./gradlew assembleDebug
./gradlew test                               # the Kotlin tests in app/src/test

# 3. iOS (needs macOS + Xcode)
./build-mobile.sh ios                        # → mobile-out/ios/*.a
cd ../../apps/ios && xcodebuild test -scheme Proofline
```

Until step 2 runs, the Android app should be described as **written**, and the
Compose UI as **unrendered**. Until step 3 runs, the same for iOS. The parser
targets are a different matter: three of four are compiled and two have been
executed from a foreign runtime.

---

## 7. Known risks, recorded rather than hidden

1. **The Kotlin data classes and `claim.ts` can drift.** Nothing checks them
   against each other. `SchemaParityTest` pins the wire strings, and the rule is
   that `packages/shared-types/src/schemas/claim.ts` and
   `apps/android/.../data/ClaimDocuments.kt` are diffed whenever either changes.
2. **`ClaimType` is a closed enum in Kotlin.** A sixth claim type added on the
   web makes every handoff containing one fail to decode on an older APK. That
   is the correct behaviour — silently mapping to `OTHER` would put a claim in
   front of the wrong rules — but it means a web-side type addition is a
   breaking change for shipped mobile clients.
3. **The `@Generable` schema has no automated check against the Zod schema.**
   See §5. This is the single largest correctness risk in the iOS app.
4. **Firebase Android hybrid inference is experimental.** An SDK change can
   alter fallback behaviour without notice. The observed `inferenceSource` is
   recorded from the response precisely so a change shows up as data.
5. **No mobile code has rendered.** Neither Compose nor SwiftUI has been laid
   out. Layout bugs are certain; none of the logic above depends on them.

---

## 8. What 4.5.5 excludes, and whether that survived

| excluded | status |
|---|---|
| Camera handoff input | not attempted — no camera permission declared |
| Push on PR creation | not attempted — no FCM service, no exported receivers |
| Offline-first | not claimed; partial offline is not presented as a feature |
| Widgets / shortcuts | not attempted |
| Tablet / foldable | one-column phone layout only |

The manifest declares exactly one exported component (the launcher activity) and
no permissions of its own. Firebase's manifest merge adds `INTERNET`, which is
worth noting: the privacy guarantee is enforced by what the app *sends*, not by
what it is *allowed* to send.
