import Foundation

/// 4.5.3 — Layer 2 on iOS: the Rust parser through the C ABI.
///
/// The library arrives as `libproofline_evidence_parser.a`, built by
/// `packages/evidence-parser/build-mobile.sh ios`, and its declarations come
/// from the GENERATED header `include/proofline.h` — surfaced to Swift through
/// the bridging header, so there is no hand-written Swift signature to drift.
///
/// ── THE TWO WAYS THIS GOES WRONG ─────────────────────────────────────────
///
/// 1. **Not freeing.** Every returned `char *` is heap-allocated by Rust and
///    freed by Rust's allocator. Swift's ARC knows nothing about it, so a
///    missing `proofline_free` is a leak per verification. It is one line in a
///    `defer`, and forgetting it is invisible until a memory graph shows it.
///
/// 2. **Treating "no parser" as an error.** Like Android, a missing library is
///    a degraded mode, not a crash: the verification can still run on the
///    model's reading of the diff, flagged as such. An app that dies because
///    its counts are unavailable has failed at the one job it had.
enum EvidenceParser {

    /// The shared parser's version, for the routing log.
    ///
    /// `proofline_version` exists so "iOS and the web disagree on this handoff"
    /// is answerable. Without it nothing on the client identifies the parser.
    static var version: String? {
        guard let ptr = proofline_version() else { return nil }
        defer { proofline_free(ptr) }
        return String(cString: ptr)
    }

    /// Layer 2 entry point.
    ///
    /// Both arguments are optional because they map to UI state: a user may
    /// paste a diff and no test output, which is an ordinary handoff.
    ///
    /// Returns `nil` only when the bridge produced nothing. A malformed diff is
    /// reported in `parseErrors` inside the result, because "we could not
    /// parse" and "we could not run" are different problems.
    static func parse(diff: String?, testOutput: String?) -> ParsedEvidence? {
        // `withCString` guarantees a NUL-terminated UTF-8 buffer that lives for
        // the duration of the closure — exactly the contract the Rust side
        // documents. Passing a String's internal buffer directly would be a
        // dangling pointer the moment the closure returns.
        let parse: (UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> ParsedEvidence? = { d, t in
            guard let out = proofline_parse_evidence(d, t) else { return nil }
            defer { proofline_free(out) }
            return ParsedEvidence.from(json: String(cString: out))
        }

        // A `nil` argument becomes a null pointer, which the C ABI documents as
        // "empty input" rather than a crash.
        switch (diff, testOutput) {
        case let (d?, t?):
            return d.withCString { dp in t.withCString { tp in parse(dp, tp) } }
        case let (d?, nil):
            return d.withCString { dp in parse(dp, nil) }
        case let (nil, t?):
            return t.withCString { tp in parse(nil, tp) }
        case (nil, nil):
            return parse(nil, nil)
        }
    }
}

// MARK: - Decoded output

/// The decoded result of Layer 2.
///
/// This mirrors the same Rust structs the web and Android clients decode, so
/// the three platforms read the same JSON from the same source.
///
/// Every optional is optional for a reason: the Rust side serialises with
/// `serialize_missing_as_null`, so `passed` is `null` — not absent — when a log
/// has no pass count. A non-optional `Int` would make decoding throw on the
/// most common handoff there is: a diff and no test output.
struct ParsedEvidence: Decodable, Equatable {
    let diffStats: DiffStats
    let testStats: TestStats
    let parseErrors: [String]

    static func from(json: String) -> ParsedEvidence? {
        guard let data = json.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(ParsedEvidence.self, from: data)
    }
}

struct DiffStats: Decodable, Equatable {
    let filesChanged: Int
    let insertions: Int
    let deletions: Int
    let filePaths: [String]
    let modulesTouched: [String]
    let newestFileTimestamp: String?
    let oldestFileTimestamp: String?
    let latestCommitTimestamp: String?

    /// The count the deterministic short-circuit (F6) reads.
    ///
    /// The file list wins over `filesChanged` when they disagree: the list is
    /// the more specific fact, and a diff with a rename can report a count the
    /// parser could not enumerate.
    var changedFileCount: Int { filePaths.isEmpty ? filesChanged : filePaths.count }
}

struct TestStats: Decodable, Equatable {
    let passed: Int?
    let failed: Int?
    let skipped: Int?
    let total: Int?
    let failedTestNames: [String]
    let format: String

    /// True when the deterministic layer can settle "did everything pass".
    var isDecisive: Bool { failed != nil || passed != nil || total != nil }
}
