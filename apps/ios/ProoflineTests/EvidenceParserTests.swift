import XCTest
@testable import Proofline

/// 4.5.3 — decoding the Rust parser's output on iOS.
///
/// The payloads are the SAME bytes the Android and web clients decode, captured
/// from the compiled library:
///
///     cc capture.c -Ltarget/release -lproofline_evidence_parser
///     LD_LIBRARY_PATH=target/release ./capture
///
/// Using identical fixtures across the three clients is what turns "one Rust
/// codebase, zero logic divergence" from a claim into a test: if the iOS
/// decoder needed different bytes, the divergence would show up here rather
/// than in a bug report from one platform.
final class EvidenceParserTests: XCTestCase {

    private let withTests = """
    {"diffStats":{"filesChanged":1,"insertions":1,"deletions":0,"filePaths":["src/a.ts"],"modulesTouched":[],"newestFileTimestamp":null,"oldestFileTimestamp":null,"latestCommitTimestamp":null},"testStats":{"passed":3,"failed":1,"skipped":null,"total":4,"failedTestNames":[],"format":"jest-vitest"},"parseErrors":["no_timestamp_in_diff"]}
    """

    private let empty = """
    {"diffStats":{"filesChanged":0,"insertions":0,"deletions":0,"filePaths":[],"modulesTouched":[],"newestFileTimestamp":null,"oldestFileTimestamp":null,"latestCommitTimestamp":null},"testStats":{"passed":null,"failed":null,"skipped":null,"total":null,"failedTestNames":[],"format":"none"},"parseErrors":["empty_diff","empty_test_output"]}
    """

    func testDecodesTheRealPayload() throws {
        let parsed = try XCTUnwrap(ParsedEvidence.from(json: withTests))
        XCTAssertEqual(parsed.diffStats.filesChanged, 1)
        XCTAssertEqual(parsed.diffStats.filePaths, ["src/a.ts"])
        XCTAssertEqual(parsed.testStats.passed, 3)
        XCTAssertEqual(parsed.testStats.failed, 1)
        XCTAssertEqual(parsed.testStats.total, 4)
        XCTAssertEqual(parsed.parseErrors, ["no_timestamp_in_diff"])
    }

    func testNullCountsStayNullRatherThanBecomingZero() throws {
        // The distinction every verdict rests on: a log with no pass count must
        // not become "0 passed", which would let Stage 2 report a confident and
        // wrong CONTRADICTED for a claim about tests.
        let parsed = try XCTUnwrap(ParsedEvidence.from(json: empty))
        XCTAssertNil(parsed.testStats.passed)
        XCTAssertNil(parsed.testStats.failed)
        XCTAssertFalse(parsed.testStats.isDecisive)
    }

    func testMalformedJsonReturnsNilInsteadOfThrowing() {
        XCTAssertNil(ParsedEvidence.from(json: "{not json"))
        XCTAssertNil(ParsedEvidence.from(json: ""))
    }

    func testChangedFileCountPrefersTheList() {
        let stats = DiffStats(
            filesChanged: 99,
            insertions: 0,
            deletions: 0,
            filePaths: ["a.ts", "b.ts"],
            modulesTouched: [],
            newestFileTimestamp: nil,
            oldestFileTimestamp: nil,
            latestCommitTimestamp: nil
        )
        XCTAssertEqual(stats.changedFileCount, 2)
    }

    /// The C ABI itself, exercised through Swift's interop.
    ///
    /// Runs only when the static library is linked into the test target — which
    /// it is in an Xcode build, and is not in this repository's CI, where no
    /// Apple toolchain exists. The assertion is therefore conditional in the
    /// same way the Android JVM test is: it must never crash, and when the
    /// library IS present it must produce a real parse.
    func testCRoundTripThroughGeneratedHeader() throws {
        // If the symbols are absent this test would fail to link rather than
        // fail at runtime, so reaching here means the library is present.
        let version = EvidenceParser.version
        XCTAssertEqual(version, "1.2.0")

        let parsed = try XCTUnwrap(
            EvidenceParser.parse(
                diff: """
                diff --git a/src/a.ts b/src/a.ts
                --- a/src/a.ts
                +++ b/src/a.ts
                @@ -1,2 +1,3 @@
                 const x = 1;
                +const y = 2;
                """,
                testOutput: "Tests: 3 passed, 1 failed, 4 total\n"
            )
        )
        XCTAssertEqual(parsed.testStats.passed, 3)
        XCTAssertEqual(parsed.testStats.failed, 1)
        XCTAssertTrue(parsed.diffStats.filePaths.contains("src/a.ts"))
    }

    func testNullInputsDoNotCrash() throws {
        // The "user has not pasted anything yet" state. The C ABI documents
        // null as empty input; this asserts the Swift wrapper preserves that.
        let parsed = try XCTUnwrap(EvidenceParser.parse(diff: nil, testOutput: nil))
        XCTAssertEqual(parsed.diffStats.filesChanged, 0)
        XCTAssertFalse(parsed.testStats.isDecisive)
    }
}
