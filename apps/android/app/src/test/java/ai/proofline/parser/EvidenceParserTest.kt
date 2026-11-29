package ai.proofline.parser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 4.5.2 — the JNI bridge and, more importantly, its failure behaviour.
 *
 * These tests run on the JVM, not on a device, so `System.loadLibrary` looks
 * for a desktop build of the library. That build exists: it is produced by
 *
 *     cargo build --release --features jni-bridge
 *
 * and `jni-harness/run.sh` in `packages/evidence-parser` runs the same entry
 * points from a plain `java` process. When the library is absent — which is the
 * normal state in CI, where no Rust toolchain may be installed — these tests
 * assert the DEGRADED behaviour instead, which is the part that must not crash.
 *
 * ── WHAT IS DELIBERATELY NOT TESTED HERE ─────────────────────────────────
 *
 * The ARM64 `.so` itself. That needs an emulator or a device, and it is covered
 * by `docs/41` §5's instrumented checklist rather than pretended about in a
 * unit test.
 */
class EvidenceParserTest {

    @Test
    fun `reports unavailability instead of throwing when the library is missing`() {
        /*
         * The behaviour that matters most on Android.
         *
         * `System.loadLibrary` throwing during class initialisation is
         * unrecoverable — the JVM caches the failure and every later reference
         * throws NoClassDefFoundError. `EvidenceParser` catches it into a
         * `Result`, so `isAvailable` is readable and `parse` returns null.
         *
         * This test is written to pass in BOTH environments: with the library
         * present it asserts a successful parse; without it, a null result and
         * a non-null explanation. What it forbids is an exception.
         */
        if (EvidenceParser.isAvailable) {
            val parsed = EvidenceParser.parse("diff --git a/x b/x\n+line\n", "")
            assertNotNull("with the library present, parse must succeed", parsed)
            assertEquals("1.2.0", EvidenceParser.version)
        } else {
            assertEquals(null, EvidenceParser.parse("", ""))
            assertNotNull(
                "an unavailable parser must explain itself, or the UI has nothing to show",
                EvidenceParser.loadError,
            )
            assertTrue(EvidenceParser.loadError!!.contains("unavailable"))
        }
    }

    @Test
    fun `null inputs are treated as empty rather than failing`() {
        /*
         * The bug this test exists for: the first version of the JNI bridge
         * returned null from the whole call when either argument was null,
         * because `env.get_string` on a null jstring errors. That is the
         * "user has not pasted anything yet" state, so it broke on every first
         * launch — and passed every Rust test, which only passed real strings.
         *
         * Found by running the bridge from a real JVM (jni-harness/run.sh), not
         * from Rust.
         */
        if (!EvidenceParser.isAvailable) return

        val fromNull = EvidenceParser.parse(null, null)
        assertNotNull(fromNull)

        val fromEmpty = EvidenceParser.parse("", "")
        assertNotNull(fromEmpty)

        // Both spellings of "nothing" must produce the same result.
        assertEquals(fromEmpty!!.diffStats.filesChanged, fromNull!!.diffStats.filesChanged)
    }

    @Test
    fun `parses a diff and reports the changed file`() {
        if (!EvidenceParser.isAvailable) return
        val diff = """
            diff --git a/src/a.ts b/src/a.ts
            --- a/src/a.ts
            +++ b/src/a.ts
            @@ -1,2 +1,3 @@
             const x = 1;
            +const y = 2;
        """.trimIndent()
        val parsed = EvidenceParser.parse(diff, null)!!
        assertEquals(1, parsed.diffStats.filesChanged)
        assertTrue(parsed.diffStats.filePaths.contains("src/a.ts"))
    }

    @Test
    fun `repeated calls return identical results`() {
        /*
         * A use-after-free or a local-reference bug in the bridge shows up as
         * the nth call returning garbage. Cheap to check, and the JNI harness
         * does the same thing from the other side.
         */
        if (!EvidenceParser.isAvailable) return
        val first = EvidenceParser.parse("diff --git a/b b/b\n+x\n", "Tests: 1 passed, 0 failed, 1 total\n")
        repeat(50) {
            val again = EvidenceParser.parse(
                "diff --git a/b b/b\n+x\n",
                "Tests: 1 passed, 0 failed, 1 total\n",
            )
            assertEquals(first, again)
        }
    }
}
