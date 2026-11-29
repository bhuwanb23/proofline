package ai.proofline.data

import kotlinx.serialization.Serializable

/**
 * 4.5.2 — "Firestore schema (same collections, same documents)".
 *
 * These are a transcription of `packages/shared-types/src/schemas/claim.ts`,
 * not a parallel design. The field names are the Firestore field names, so a
 * document written by the web app deserialises here unchanged and a document
 * written here is readable by the web app's Zod schema.
 *
 * ── WHY TRANSCRIBE AND NOT GENERATE ──────────────────────────────────────
 *
 * Generating Kotlin from Zod would be a build tool with its own failure modes
 * for four data classes. The transcription is checked the only way that
 * matters: `ClaimDocumentsTest` parses a document captured from the real
 * schema, and `docs/41` records that the two are compared whenever the schema
 * changes.
 *
 * The risk this does NOT remove: a field added to the Zod schema is silently
 * ignored by Kotlin (`ignoreUnknownKeys`). That is the right default — an older
 * APK must keep reading new documents — but it means a feature built on a new
 * field will simply not appear on Android until this file is updated, and that
 * must be a deliberate decision rather than a mystery.
 */
@Serializable
data class ClaimDoc(
    val id: String = "",
    val handoffId: String = "",
    val text: String = "",
    val claimType: ClaimType = ClaimType.OTHER,
    val extractionSource: String = "on_device",
    val evidenceSummary: String = "",
    val citedAtomIds: List<String> = emptyList(),
    val verdict: Verdict? = null,
    val verdictSource: String? = null,
    val verdictReasoning: String? = null,
    val humanCorrected: Boolean = false,
    val originalVerdict: Verdict? = null,
    /* 4.4.1 — the override analysis fields. Present so an override made on
     * Android is usable by the monthly loop exactly like one made on the web. */
    val originalReasoning: String? = null,
    val overrideReason: String? = null,
    val deterministicEvidence: Map<String, String>? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
)

/**
 * The five types. Serialised as their wire strings, because a Kotlin enum name
 * (`TEST_RESULT`) is not what Firestore holds (`test_result`).
 */
@Serializable
enum class ClaimType {
    @kotlinx.serialization.SerialName("completion") COMPLETION,
    @kotlinx.serialization.SerialName("test_result") TEST_RESULT,
    @kotlinx.serialization.SerialName("review_status") REVIEW_STATUS,
    @kotlinx.serialization.SerialName("deployment") DEPLOYMENT,
    @kotlinx.serialization.SerialName("other") OTHER,
}

@Serializable
enum class Verdict {
    @kotlinx.serialization.SerialName("SUPPORTED") SUPPORTED,
    @kotlinx.serialization.SerialName("CONTRADICTED") CONTRADICTED,
    @kotlinx.serialization.SerialName("STALE") STALE,
    @kotlinx.serialization.SerialName("UNSUPPORTED") UNSUPPORTED,
    @kotlinx.serialization.SerialName("UNKNOWN") UNKNOWN,
}

/**
 * 4.5.2 — "same event catalog".
 *
 * Event names are string constants shared with the web app. Firebase Analytics
 * does not validate names, so a typo produces an event that exists in the
 * dashboard and is silently excluded from every report that filters by the
 * correct name — a bug that looks like "Android users don't do this".
 */
object AnalyticsEvents {
    const val HANDOFF_STARTED = "handoff_started"
    const val HANDOFF_COMPLETED = "handoff_completed"
    const val VERDICT_OVERRIDDEN = "verdict_overridden"
    const val INFERENCE_ROUTED = "inference_routed"
    const val MODEL_DOWNLOAD_STARTED = "model_download_started"
    const val MODEL_DOWNLOAD_COMPLETED = "model_download_completed"
    const val MODEL_DOWNLOAD_FAILED = "model_download_failed"
    const val NANO_UNAVAILABLE = "nano_unavailable"

    /** Every name, for the test that checks them against the web catalog. */
    val ALL = listOf(
        HANDOFF_STARTED, HANDOFF_COMPLETED, VERDICT_OVERRIDDEN, INFERENCE_ROUTED,
        MODEL_DOWNLOAD_STARTED, MODEL_DOWNLOAD_COMPLETED, MODEL_DOWNLOAD_FAILED,
        NANO_UNAVAILABLE,
    )
}
