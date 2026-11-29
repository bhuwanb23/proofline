import XCTest
@testable import Proofline

/// 4.5.3 — the iOS Layer 1 seam.
///
/// The generation itself cannot be tested without a device running Apple
/// Intelligence, so what is tested here is the part that CAN be wrong on any
/// machine: the mapping from Apple's `@Generable` structs into the JSON shape
/// the rest of the pipeline decodes.
///
/// That mapping is the only place the two on-device implementations — Gemini
/// Nano on Android, Foundation Models here — are reconciled. If this function
/// drifts, an iOS claim reaches Stage 2 with a shape no other client produces,
/// and the failure appears as a schema error deep in the Function rather than
/// here.
final class OnDeviceExtractorTests: XCTestCase {

    func testEncodeProducesTheSameShapeTheGeminiPathDoes() throws {
        let extraction = GeneratedExtraction(
            claims: [
                GeneratedClaim(
                    text: "All 12 tests pass.",
                    claimType: "test_result",
                    evidenceSummary: "11 passed, 1 failed"
                )
            ],
            evidenceSummary: "Touches the auth module."
        )

        let json = try XCTUnwrap(OnDeviceExtractor.encode(extraction))
        let data = try XCTUnwrap(json.data(using: .utf8))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        // Top level: exactly the two keys the Gemini path emits.
        XCTAssertEqual(Set(obj.keys), ["claims", "evidenceSummary"])

        let claims = try XCTUnwrap(obj["claims"] as? [[String: Any]])
        XCTAssertEqual(claims.count, 1)
        XCTAssertEqual(claims[0]["text"] as? String, "All 12 tests pass.")
        XCTAssertEqual(claims[0]["claimType"] as? String, "test_result")
    }

    func testClaimTypeIsLowercasedToTheWireValue() throws {
        /*
         * Guided generation returns whatever casing the model produces — the
         * prompt asks for "test_result" but the model may capitalise it. The
         * wire value must be lowercase or the Firestore document is rejected by
         * the web app's Zod enum, and the claim vanishes from the web UI while
         * being visible on iOS. A maddening bug to find.
         */
        let extraction = GeneratedExtraction(
            claims: [
                GeneratedClaim(text: "a", claimType: "TEST_RESULT", evidenceSummary: "b"),
                GeneratedClaim(text: "c", claimType: "Deployment", evidenceSummary: "d"),
            ],
            evidenceSummary: ""
        )
        let json = try XCTUnwrap(OnDeviceExtractor.encode(extraction))
        XCTAssertTrue(json.contains("\"test_result\""))
        XCTAssertTrue(json.contains("\"deployment\""))
        XCTAssertFalse(json.contains("\"TEST_RESULT\""))
    }

    func testAnUnexpectedClaimTypeIsPreservedForDownstreamValidation() throws {
        /*
         * Not coerced to "other". A type the prompt did not enumerate is an
         * EXTRACTION ERROR worth counting (F4 in the 4.4.2 taxonomy), not a
         * value to silently repair — repairing it here would hide the failure
         * rate that decides the next prompt revision.
         */
        let extraction = GeneratedExtraction(
            claims: [GeneratedClaim(text: "a", claimType: "performance", evidenceSummary: "b")],
            evidenceSummary: ""
        )
        let json = try XCTUnwrap(OnDeviceExtractor.encode(extraction))
        XCTAssertTrue(json.contains("\"performance\""))
    }

    func testKeysAreSortedSoTwoRunsProduceIdenticalBytes() throws {
        // Deterministic output matters for the same reason it does in the
        // override export: a diff between two runs should show real changes.
        let extraction = GeneratedExtraction(
            claims: [GeneratedClaim(text: "t", claimType: "other", evidenceSummary: "e")],
            evidenceSummary: "s"
        )
        let a = OnDeviceExtractor.encode(extraction)
        let b = OnDeviceExtractor.encode(extraction)
        XCTAssertEqual(a, b)
        // "claims" sorts before "evidenceSummary".
        XCTAssertTrue(try XCTUnwrap(a).hasPrefix("{\"claims\""))
    }

    func testAnEmptyExtractionIsStillValidJson() throws {
        // A handoff with no verifiable claims is a legitimate outcome, and it
        // must not produce malformed JSON that crashes the decoder downstream.
        let extraction = GeneratedExtraction(claims: [], evidenceSummary: "")
        let json = try XCTUnwrap(OnDeviceExtractor.encode(extraction))
        let data = try XCTUnwrap(json.data(using: .utf8))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual((obj["claims"] as? [Any])?.count, 0)
    }
}
