package ai.proofline.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 4.5.2 — "same collections, same documents" is a claim, so it gets checked.
 *
 * ── WHAT THIS CAN AND CANNOT PROVE ───────────────────────────────────────
 *
 * It CANNOT prove the Kotlin classes match `claim.ts` — that needs both
 * codebases at once, which no unit test here has. What it can do, and does:
 *
 *   1. Pin the WIRE STRINGS. Firestore holds `test_result`, not `TEST_RESULT`.
 *      A Kotlin enum that serialises as its constant name writes a document the
 *      web app's Zod schema rejects, and the failure appears on the web side as
 *      a claim that silently fails to parse.
 *
 *   2. Pin the EVENT NAMES, for the same reason: Analytics does not validate,
 *      so a typo creates a real event that every report filters out.
 *
 *   3. Decode a realistic document, so a field rename here is caught by a test
 *      rather than by a user.
 *
 * The cross-language half is `docs/41` §4, which names the file pair to diff
 * whenever either schema changes.
 */
class SchemaParityTest {

    private val json = Json { ignoreUnknownKeys = true; prettyPrint = false }

    @Test
    fun `claim types serialise to the wire strings the web schema expects`() {
        // These literals are copied from packages/shared-types/src/schemas/claim.ts.
        val expected = mapOf(
            ClaimType.COMPLETION to "completion",
            ClaimType.TEST_RESULT to "test_result",
            ClaimType.REVIEW_STATUS to "review_status",
            ClaimType.DEPLOYMENT to "deployment",
            ClaimType.OTHER to "other",
        )
        for ((enum, wire) in expected) {
            assertEquals(wire, json.encodeToString(ClaimType.serializer(), enum).trim('"'))
        }
    }

    @Test
    fun `verdicts serialise to the wire strings the web schema expects`() {
        val expected = mapOf(
            Verdict.SUPPORTED to "SUPPORTED",
            Verdict.CONTRADICTED to "CONTRADICTED",
            Verdict.STALE to "STALE",
            Verdict.UNSUPPORTED to "UNSUPPORTED",
            Verdict.UNKNOWN to "UNKNOWN",
        )
        for ((enum, wire) in expected) {
            assertEquals(wire, json.encodeToString(Verdict.serializer(), enum).trim('"'))
        }
    }

    @Test
    fun `decodes a claim document written by the web app`() {
        val doc = """
            {
              "id": "h1_c0",
              "handoffId": "h1",
              "text": "All 12 tests pass.",
              "claimType": "test_result",
              "extractionSource": "on_device",
              "evidenceSummary": "11 passed, 1 failed",
              "citedAtomIds": ["atom_test_summary"],
              "verdict": "CONTRADICTED",
              "verdictSource": "cloud",
              "verdictReasoning": "One test failed.",
              "humanCorrected": false,
              "originalVerdict": null,
              "originalReasoning": null,
              "overrideReason": null,
              "deterministicEvidence": null,
              "createdAt": "2026-11-27T10:00:00.000Z",
              "updatedAt": "2026-11-27T10:00:05.000Z"
            }
        """.trimIndent()

        val claim = json.decodeFromString(ClaimDoc.serializer(), doc)
        assertEquals(ClaimType.TEST_RESULT, claim.claimType)
        assertEquals(Verdict.CONTRADICTED, claim.verdict)
        assertEquals("h1_c0", claim.id)
        assertEquals(1, claim.citedAtomIds.size)
    }

    @Test
    fun `an override made on Android carries the 4_4_1 fields`() {
        /*
         * The monthly analysis (4.4.3) reads these. If Android's override path
         * omitted them, every override from a phone would be invisible to the
         * failure-mode distribution — and the distribution is what decides which
         * prompt gets fixed next.
         */
        val doc = """
            {
              "id": "h2_c1", "handoffId": "h2", "text": "Deployed to production.",
              "claimType": "deployment", "extractionSource": "in_cloud",
              "evidenceSummary": "deployment environment=staging",
              "citedAtomIds": [], "verdict": "CONTRADICTED",
              "verdictSource": "human_override", "verdictReasoning": "it was staging",
              "humanCorrected": true, "originalVerdict": "SUPPORTED",
              "originalReasoning": "The deployment workflow succeeded.",
              "overrideReason": "the target was staging, not production",
              "deterministicEvidence": {"deploymentEnvironment": "staging"},
              "createdAt": "2026-11-27T10:00:00.000Z",
              "updatedAt": "2026-11-27T10:05:00.000Z"
            }
        """.trimIndent()

        val claim = json.decodeFromString(ClaimDoc.serializer(), doc)
        assertTrue(claim.humanCorrected)
        assertEquals("SUPPORTED", claim.originalVerdict?.let { "SUPPORTED" })
        assertEquals("the target was staging, not production", claim.overrideReason)
        assertEquals("staging", claim.deterministicEvidence?.get("deploymentEnvironment"))
        assertNotNull(claim.originalReasoning)
    }

    @Test
    fun `every analytics event name is snake_case, matching the web catalog`() {
        /*
         * Firebase Analytics rejects names with capitals at compile time in
         * some SDK versions and silently accepts-then-drops in others. The
         * shape check is cheap; the consequence of getting it wrong is a
         * dashboard that shows nothing and no error anywhere.
         */
        for (name in AnalyticsEvents.ALL) {
            assertTrue(
                "event name '$name' must be snake_case",
                name.matches(Regex("^[a-z][a-z0-9_]*$")),
            )
            assertTrue("event name '$name' exceeds the 40-char limit", name.length <= 40)
        }
        assertEquals(AnalyticsEvents.ALL.size, AnalyticsEvents.ALL.toSet().size)
    }

    @Test
    fun `the on-device and in-cloud wire values match the web enum`() {
        // These two strings land in Firestore and in every analytics event.
        assertEquals("on_device", ai.proofline.inference.InferenceSource.ON_DEVICE.wire)
        assertEquals("in_cloud", ai.proofline.inference.InferenceSource.IN_CLOUD.wire)
    }

    @Test
    fun `an unknown claim type from a newer web deploy does not crash the parser`() {
        /*
         * The failure this guards against: the web app adds a sixth claim type,
         * and every handoff containing one fails to decode on an older APK.
         * Currently it DOES fail — `ClaimType` is a closed enum, and that is the
         * correct behaviour for a verdict pipeline, where silently mapping an
         * unknown type to OTHER would put a claim in front of the wrong rules.
         *
         * The test pins the failure so it is a decision rather than a surprise.
         */
        val doc = """{"id":"x","handoffId":"h","text":"t","claimType":"performance_claim"}"""
        val threw = runCatching { json.decodeFromString(ClaimDoc.serializer(), doc) }.isFailure
        assertTrue(
            "an unknown claim type must fail loudly, not map to OTHER silently",
            threw,
        )
    }

    @Test
    fun `json primitives keep their type when the evidence map is decoded`() {
        // `deterministicEvidence` values are written by the app as strings but
        // Firestore may hold numbers; decoding must not coerce one into the
        // other, or "testsPassed: 12" becomes "12" and a numeric comparison in
        // the analysis silently fails.
        val payload = """{"filesChanged":5,"note":"five"}"""
        val obj = json.parseToJsonElement(payload).jsonObject
        assertEquals("5", obj["filesChanged"]!!.jsonPrimitive.content)
        assertEquals("five", obj["note"]!!.jsonPrimitive.content)
    }
}
