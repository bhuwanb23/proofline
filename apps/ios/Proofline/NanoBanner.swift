import SwiftUI

/// 4.5.3 / 4.5.2 — the on-device availability banner, matching Android and web.
///
/// The copy for the UNAVAILABLE state is the same sentence 4.5.2 specifies
/// verbatim, because it is what a user needs if they chose Proofline for its
/// privacy story and their device cannot deliver it. The other two states need
/// different words: a device that supports Apple Intelligence but has it
/// switched off is not "not available", and telling its owner so would strand
/// the feature behind a message that sounds permanent.
struct NanoBanner: View {
    let state: NanoState
    var onOpenSettings: () -> Void = {}

    var body: some View {
        switch state {
        case .available:
            EmptyView() // silence is the correct UI when everything works

        case .unavailable:
            banner {
                Text("On-device AI not available on this device. All processing will use cloud.")
                    .font(.callout)
            }

        case .notEnabled(let reason):
            banner {
                Text(reason).font(.callout)
                Button("Open Settings", action: onOpenSettings)
                    .font(.callout.weight(.semibold))
            }
        }
    }

    @ViewBuilder
    private func banner<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "cpu")
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 4, content: content)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal)
        // VoiceOver reads the banner as one unit rather than two fragments.
        .accessibilityElement(children: .combine)
    }
}
