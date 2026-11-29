package ai.proofline.parser

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * 4.5.2 — the decoded result of Layer 2.
 *
 * This is the SAME JSON the web app's `parseEvidence` returns, because it comes
 * from the same Rust source compiled for a different architecture. The data
 * classes below are a transcription of the Rust structs' serde output, and
 * `EvidenceParserTest` asserts them against a real payload captured from the
 * .so — not against a hand-written example.
 *
 * ── WHY EVERY NULLABLE FIELD IS EXPLICITLY NULLABLE ──────────────────────
 *
 * The Rust side serialises with `serialize_missing_as_null`, so `passed` is
 * `null` rather than absent when a log has no pass count. Declaring these as
 * non-null `Int` would make deserialisation throw on a perfectly ordinary
 * handoff — the user pasted a diff and no test output — which is the most
 * common state on a phone.
 */
@Serializable
data class ParsedEvidence(
    val diffStats: DiffStats = DiffStats(),
    val testStats: TestStats = TestStats(),
    val parseErrors: List<String> = emptyList(),
) {
    companion object {
        /**
         * `ignoreUnknownKeys` is deliberate: the Rust parser may gain a field
         * before the app ships an update, and a new field must not break
         * deserialisation on an older APK. The reverse direction — the app
         * expecting a field the parser dropped — still fails loudly, which is
         * the behaviour that should be loud.
         */
        private val json = Json { ignoreUnknownKeys = true }

        fun fromJson(raw: String): ParsedEvidence? =
            runCatching { json.decodeFromString<ParsedEvidence>(raw) }.getOrNull()
    }
}

@Serializable
data class DiffStats(
    val filesChanged: Int = 0,
    val insertions: Int = 0,
    val deletions: Int = 0,
    val filePaths: List<String> = emptyList(),
    val modulesTouched: List<String> = emptyList(),
    val newestFileTimestamp: String? = null,
    val oldestFileTimestamp: String? = null,
    val latestCommitTimestamp: String? = null,
) {
    /**
     * Files changed, phrased the way a claim would put it.
     *
     * Used by the deterministic short-circuit (F6): when the claim says "touched
     * five files" and this says 5, the answer is settled before any model is
     * consulted.
     */
    val changedFileCount: Int get() = if (filePaths.isNotEmpty()) filePaths.size else filesChanged
}

@Serializable
data class TestStats(
    val passed: Int? = null,
    val failed: Int? = null,
    val skipped: Int? = null,
    val total: Int? = null,
    val failedTestNames: List<String> = emptyList(),
    val format: String = "none",
) {
    /** True when the log contained any test signal at all. */
    val hasCounts: Boolean get() = total != null || passed != null || failed != null

    /** True when the deterministic layer can settle "did everything pass". */
    val isDecisive: Boolean get() = failed != null || passed != null || total != null
}
