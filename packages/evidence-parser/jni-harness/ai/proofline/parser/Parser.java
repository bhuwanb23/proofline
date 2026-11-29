package ai.proofline.parser;

/**
 * 4.5.2 — the JNI contract, exercised from a real JVM.
 *
 * The Kotlin class in apps/android has exactly this shape: a class with
 * `external fun` declarations and a `System.loadLibrary` in its initializer.
 * Running it here on the JVM proves the symbol names, the signatures and the
 * string marshalling are right, without waiting for an emulator.
 *
 * The one thing this does NOT prove is that the ARM64 build of the same source
 * behaves identically — but both are compiled from src/jni.rs and src/ffi.rs,
 * and the C-ABI tests already cover the shared core.
 */
public final class Parser {
    static { System.loadLibrary("proofline_evidence_parser"); }
    private Parser() {}

    public static native String parseEvidence(String diff, String tests);
    public static native String parserVersion();

    public static void main(String[] args) {
        String diff =
            "diff --git a/src/a.ts b/src/a.ts\n" +
            "--- a/src/a.ts\n" +
            "+++ b/src/a.ts\n" +
            "@@ -1,2 +1,3 @@\n" +
            " const x = 1;\n" +
            "+const y = 2;\n";
        String tests = "Tests: 3 passed, 1 failed, 4 total\n";

        boolean ok = true;

        String version = parserVersion();
        System.out.println("version: " + version);
        ok &= "1.2.0".equals(version);

        String out = parseEvidence(diff, tests);
        System.out.println("result: " + out);
        ok &= out != null && out.contains("\"passed\":3") && out.contains("\"failed\":1")
              && out.contains("src/a.ts");

        // Kotlin's String? reaches JNI as a null jstring. This is the
        // "user hasn't pasted anything yet" state, and it must not crash.
        String nullIn = parseEvidence(null, null);
        System.out.println("null-safe: " + (nullIn != null));
        ok &= nullIn != null;

        // A second call, to catch a local-reference or double-free bug.
        String again = parseEvidence(diff, tests);
        ok &= out.equals(again);

        System.out.println(ok ? "ALL JNI CHECKS PASSED" : "JNI CHECKS FAILED");
        if (!ok) System.exit(1);
    }
}
