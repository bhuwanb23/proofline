import Foundation
import FoundationModels

/// 4.5.3 — Layer 1 on iOS: Apple Foundation Models.
///
/// ── WHY THIS IS THE ARCHITECTURALLY INTERESTING TARGET ───────────────────
///
/// iOS has no Gemini Nano. The submission text claims the three-layer
/// architecture is platform-agnostic — "Gemini Nano on Android or Apple
/// Foundation Models on iOS slot into exactly the same Layer 1 role". This file
/// is that claim, and it is worth being precise about how far it holds:
///
/// WHAT IS GENUINELY THE SAME
///   • The role: on-device structured extraction, input never leaves the phone.
///   • The prompt text: selected by `claim_extraction_prompt_version` from
///     Remote Config, the same string the web and Android clients receive.
///   • The output schema: the same five claim types, the same fields, because
///     it is decoded into the same `ExtractionOutput` the other clients use.
///   • The three-state availability model and the cloud fallback.
///
/// WHAT IS NECESSARILY DIFFERENT
///   • The model itself. Different weights, different training, different
///     failure characteristics. "Same prompt" does not mean "same output" —
///     and pretending otherwise would make an iOS-vs-web accuracy comparison
///     look like a regression when it is a different model.
///   • Guided generation. Foundation Models constrains decoding with `@Generable`
///     Swift types rather than a JSON schema string, so the schema is expressed
///     twice: once in Zod for the web/Android prompt, once here. That duplication
///     is a real risk, and `docs/41` §7 records it as the place a divergence
///     would start.
///   • Availability. `SystemLanguageModel.default.availability` is a device
///     capability AND a user setting (Apple Intelligence can be switched off),
///     which Android's `isAvailable` does not model.
///
/// ── THE PATH THAT IS NOT TAKEN ───────────────────────────────────────────
///
/// 4.5.3 offers cloud-only as the alternative. It is rejected: it would make
/// the iOS app strictly worse than the web app on privacy for no gain in
/// correctness, and the architecture claim would be false on the one platform
/// that could showcase it.
enum NanoState: Equatable {
    case available
    /// Apple Intelligence is supported by the hardware but not enabled (or the
    /// model is still downloading). Distinct from `unavailable` because the
    /// remedy is a Settings toggle, not a new phone.
    case notEnabled(reason: String)
    case unavailable(reason: String)
}

/// Where a run's extraction actually happened. Mirrors the web and Android
/// enums, and the wire strings are what land in Firestore.
enum InferenceSource: String {
    case onDevice = "on_device"
    case inCloud = "in_cloud"
}

enum ExtractionOutcome {
    case success(json: String, source: InferenceSource)
    case failure(message: String)
}

/// The structured type Foundation Models generates.
///
/// ── `@Generable` IS THE SCHEMA ────────────────────────────────────────────
///
/// Guided generation constrains the model's decoding to exactly this shape, so
/// an unparseable response is not a case that can occur — the model cannot emit
/// a field that is not here, or a type that does not match. That is stronger
/// than a JSON schema in a prompt, and it is why the Swift side does not need
/// the repair loop the web client has.
///
/// The cost: this struct and the Zod schema in
/// `packages/shared-types/src/schemas/extraction.ts` describe the same contract
/// in two languages, and nothing checks that they agree. See `docs/41` §7.
@Generable
struct GeneratedClaim {
    @Guide(description: "The claim as a single sentence, preserving hedges like 'considered' or 'did not'.")
    var text: String

    @Guide(description: "One of: completion, test_result, review_status, deployment, other.")
    var claimType: String

    @Guide(description: "The specific evidence in the diff or test output that supports or contradicts this claim.")
    var evidenceSummary: String
}

@Generable
struct GeneratedExtraction {
    @Guide(description: "Every verifiable claim in the handoff, at most 12.")
    var claims: [GeneratedClaim]

    @Guide(description: "A two-sentence summary of what the diff changes.")
    var evidenceSummary: String
}

/// Layer 1.
actor OnDeviceExtractor {
    private let model = SystemLanguageModel.default

    /// Probe before the first real call so the banner is decided before the
    /// user taps anything.
    ///
    /// Apple distinguishes "not supported" from "supported but not enabled".
    /// Collapsing them means telling a user with a compatible iPhone to buy a
    /// new phone when the fix is a Settings toggle — the same mistake the
    /// Android side avoids by separating NEEDS_DOWNLOAD from UNAVAILABLE.
    func check() -> NanoState {
        switch model.availability {
        case .available:
            return .available
        case .unavailable(let reason):
            switch reason {
            case .appleIntelligenceNotEnabled:
                return .notEnabled(reason: "Turn on Apple Intelligence in Settings to keep your code on this device.")
            case .deviceNotEligible:
                return .unavailable(reason: "This device does not support on-device AI.")
            case .modelNotReady:
                return .notEnabled(reason: "The on-device model is still downloading.")
            @unknown default:
                return .unavailable(reason: "On-device AI is unavailable.")
            }
        @unknown default:
            return .unavailable(reason: "On-device AI is unavailable.")
        }
    }

    /// Run Stage 1 on the device.
    ///
    /// `instructions:` carries the system prompt — the SAME text the web and
    /// Android clients get from Remote Config. That is the whole architectural
    /// point: the prompt is a shared artifact, the model behind it is not.
    func extract(userInput: String, systemPrompt: String) async -> ExtractionOutcome {
        guard case .available = check() else {
            // No on-device path. The caller falls back to cloud; reporting the
            // reason here would duplicate what `check()` already told the UI.
            return .failure(message: "on-device model unavailable")
        }

        do {
            let session = LanguageModelSession(instructions: systemPrompt)
            let response = try await session.respond(
                to: userInput,
                generating: GeneratedExtraction.self
            )
            // Guided generation guarantees the shape, so this encode cannot
            // fail on a schema mismatch — only on a programming error.
            guard let json = Self.encode(response.content) else {
                return .failure(message: "could not encode the generated extraction")
            }
            return .success(json: json, source: .onDevice)
        } catch {
            // A thrown generation error is NOT silently reported as on-device.
            // If we cannot generate locally, the caller must go to cloud, and
            // the failure has to be visible so it can be counted.
            return .failure(message: error.localizedDescription)
        }
    }

    /// Encode the generated struct into the SAME JSON shape the Gemini path
    /// produces, so that everything downstream — Stage 2, the claim documents,
    /// the golden set — is model-agnostic.
    ///
    /// This mapping is the seam where the two on-device implementations could
    /// drift. It is one function, it is tested, and it is the only place the
    /// difference between "Gemini structured output" and "Apple guided
    /// generation" is reconciled.
    static func encode(_ extraction: GeneratedExtraction) -> String? {
        let claims: [[String: Any]] = extraction.claims.map { claim in
            [
                "text": claim.text,
                // Preserve the type verbatim; validation happens downstream so
                // that an unexpected type is a visible extraction error rather
                // than a silent default to "other".
                "claimType": claim.claimType.lowercased(),
                "evidenceSummary": claim.evidenceSummary,
            ]
        }
        let payload: [String: Any] = [
            "claims": claims,
            "evidenceSummary": extraction.evidenceSummary,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
}
