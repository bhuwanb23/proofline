package ai.proofline.parser

/**
 * 4.5.2 — Layer 2 on Android: the Rust parser through JNI.
 *
 * This object is the ONLY place the app touches native code. Everything above
 * it deals in the data classes in `ParsedEvidence.kt`, so a missing `.so`, a
 * wrong ABI or a renamed symbol all surface here and nowhere else.
 *
 * ── THE FAILURE THIS MUST SURVIVE ────────────────────────────────────────
 *
 * `System.loadLibrary` throws `UnsatisfiedLinkError` when the `.so` is absent
 * for the device's ABI. That is not hypothetical: an arm64 device loading an
 * APK that only packaged `armeabi-v7a` fails at class-initialisation time, and a
 * build copied without `jniLibs/` fails on every device.
 *
 * Layer 2 is what makes evidence deterministic, and the juror's whole verdict
 * rests on it. So an unavailable parser is REPORTED to the caller rather than
 * thrown: the UI can then say the counts are unavailable and the run still
 * produces verdicts from the model's reading of the diff, flagged as such. A
 * crash would lose the handoff entirely, which is a much worse outcome than a
 * degradation the user can see.
 *
 * ── WHY `by lazy` AND NOT A COMPANION INIT ───────────────────────────────
 *
 * A `companion object { init { loadLibrary() } }` throws during class
 * initialisation, and the JVM caches that failure — every later reference to
 * the class throws `NoClassDefFoundError`, including the reference in the catch
 * block meant to handle it. `runCatching` inside a `lazy` keeps the failure as
 * a value, so it can be read, displayed and tested.
 */
object EvidenceParser {

    private val loaded: Result<Unit> by lazy {
        runCatching { System.loadLibrary("proofline_evidence_parser") }
    }

    /** Null when the library loaded; otherwise a message suitable for the UI. */
    val loadError: String?
        get() = loaded.exceptionOrNull()?.let {
            "On-device evidence parsing is unavailable (${it.javaClass.simpleName}). " +
                "Verdicts will use the model's summary of the diff instead of deterministic counts."
        }

    val isAvailable: Boolean get() = loaded.isSuccess

    /**
     * Which build of the shared parser this APK carries.
     *
     * Reported with every verification. Without it, "the web app and the Android
     * app disagree on this handoff" is unanswerable, because nothing on the
     * mobile side identifies the parser.
     */
    val version: String?
        get() = if (isAvailable) runCatching { parserVersion() }.getOrNull() else null

    /**
     * Layer 2 entry point.
     *
     * Both arguments are nullable because they map straight to UI state: the
     * user may have pasted a diff and no test output, which is an ordinary
     * handoff rather than an error.
     *
     * Returns `null` only when the native library is unavailable or the bridge
     * returned nothing. A malformed diff is NOT a null return — it is reported
     * in `parseErrors` inside the result, because "we could not parse" and "we
     * could not run" are different problems with different fixes.
     */
    fun parse(diff: String?, testOutput: String?): ParsedEvidence? {
        if (!isAvailable) return null
        val json = runCatching { parseEvidence(diff, testOutput) }.getOrNull() ?: return null
        return ParsedEvidence.fromJson(json)
    }

    /*
     * The symbol names are exact: JNI resolves `Java_<package with underscores>_
     * <Class>_<method>`. Renaming a package or method here without regenerating
     * the Rust side produces UnsatisfiedLinkError at first call — which is why
     * `jni-harness` in packages/evidence-parser calls these same names from a
     * real JVM before any of this reaches a device.
     */
    @JvmStatic private external fun parseEvidence(diff: String?, tests: String?): String?
    @JvmStatic private external fun parserVersion(): String?
}
