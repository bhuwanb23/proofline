package ai.proofline.parser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 4.5.2 — decoding the native parser's output.
 *
 * ── WHERE THE JSON IN THIS FILE COMES FROM ───────────────────────────────
 *
 * The two payloads below were CAPTURED from the compiled library, not written
 * by hand:
 *
 *     cc capture.c -Ltarget/release -lproofline_evidence_parser
 *     LD_LIBRARY_PATH=target/release ./capture
 *
 * That distinction is the point. A hand-written fixture asserts that Kotlin
 * parses what the test author believed Rust emits, which is the same belief
 * that would have produced a wrong data class. These assert that Kotlin parses
 * what Rust actually emits.
 *
 * If the Rust struct changes, this test fails on the next capture and the two
 * payloads must be regenerated with the command above. `docs/41` §4 records it.
 */
class ParsedEvidenceTest {

    /** Captured: diff + a failing test log. */
    private val withTests = """
        {"diffStats":{"filesChanged":1,"insertions":1,"deletions":0,"filePaths":["src/a.ts"],
        "modulesTouched":[],"newestFileTimestamp":null,"oldestFileTimestamp":null,
        "latestCommitTimestamp":null},"testStats":{"passed":3,"failed":1,"skipped":null,
        "total":4,"failedTestNames":[],"format":"jest-vitest"},
        "parseErrors":["no_timestamp_in_diff"]}
    """.trimIndent().replace("\n", "")

    /** Captured: both inputs empty — the first-launch state. */
    private val empty = """
        {"diffStats":{"filesChanged":0,"insertions":0,"deletions":0,"filePaths":[],
        "modulesTouched":[],"newestFileTimestamp":null,"oldestFileTimestamp":null,
        "latestCommitTimestamp":null},"testStats":{"passed":null,"failed":null,
        "skipped":null,"total":null,"failedTestNames":[],"format":"none"},
        "parseErrors":["empty_diff","empty_test_output"]}
    """.trimIndent().replace("\n", "")

    @Test
    fun `decodes the real payload`() {
        val parsed = ParsedEvidence.fromJson(withTests)
        assertNotNull("the captured payload must decode", parsed)
        requireNotNull(parsed)

        assertEquals(1, parsed.diffStats.filesChanged)
        assertEquals(1, parsed.diffStats.insertions)
        assertEquals(listOf("src/a.ts"), parsed.diffStats.filePaths)
        assertEquals(3, parsed.testStats.passed)
        assertEquals(1, parsed.testStats.failed)
        assertEquals(4, parsed.testStats.total)
        assertEquals("jest-vitest", parsed.testStats.format)
        assertEquals(listOf("no_timestamp_in_diff"), parsed.parseErrors)
    }

    @Test
    fun `null counts decode to null, not zero`() {
        /*
         * The distinction the whole verdict rests on. A log with no pass count
         * must not become "0 passed" — that would let Stage 2 report
         * "0 of 0 tests passed" as CONTRADICTED evidence for a claim about
         * tests, which is a confident wrong answer produced by a data-model
         * mistake.
         */
        val parsed = ParsedEvidence.fromJson(empty)!!
        assertNull(parsed.testStats.passed)
        assertNull(parsed.testStats.failed)
        assertNull(parsed.testStats.total)
        assertFalse(parsed.testStats.hasCounts)
    }

    @Test
    fun `missing timestamps are null`() {
        val parsed = ParsedEvidence.fromJson(withTests)!!
        assertNull(parsed.diffStats.newestFileTimestamp)
        assertNull(parsed.diffStats.latestCommitTimestamp)
    }

    @Test
    fun `a parse error does not prevent decoding`() {
        // `parseErrors` is informational. A document with errors still yields
        // everything the parser could establish, and the UI shows the errors
        // without discarding the counts.
        val parsed = ParsedEvidence.fromJson(withTests)!!
        assertTrue(parsed.parseErrors.isNotEmpty())
        assertEquals(4, parsed.testStats.total)
    }

    @Test
    fun `unknown fields are ignored so an older APK survives a parser upgrade`() {
        // The Rust crate may add a field before the app ships an update. A new
        // key must not break deserialisation on an older build.
        val withExtra = withTests.replace(
            "\"parseErrors\"",
            "\"newFieldTheAppDoesNotKnow\":42,\"parseErrors\"",
        )
        assertNotNull(ParsedEvidence.fromJson(withExtra))
    }

    @Test
    fun `malformed json returns null rather than throwing`() {
        // The bridge returns whatever Rust emitted; if that is unparseable the
        // caller falls back to cloud-only evidence rather than crashing.
        assertNull(ParsedEvidence.fromJson("{not json"))
        assertNull(ParsedEvidence.fromJson(""))
    }

    @Test
    fun `changedFileCount prefers the file list over the count field`() {
        /*
         * The two can disagree when a diff names files the parser could not
         * count (binary files, renames). The list is the more specific fact, so
         * it wins — and F6's deterministic short-circuit reads this value.
         */
        val stats = DiffStats(filesChanged = 99, filePaths = listOf("a.ts", "b.ts"))
        assertEquals(2, stats.changedFileCount)
    }

    @Test
    fun `changedFileCount falls back to the count when there is no list`() {
        assertEquals(5, DiffStats(filesChanged = 5, filePaths = emptyList()).changedFileCount)
    }

    @Test
    fun `testStats is decisive only when a count is present`() {
        assertFalse(TestStats().isDecisive)
        assertTrue(TestStats(failed = 0).isDecisive)
        assertTrue(TestStats(total = 12).isDecisive)
    }
}
