import SwiftUI

/// Shown once before the tunnel can be used. App Review guideline 5.4 asks a VPN app to state, on a screen of the app
/// and before the service is used, what data is collected and how it is used.
struct DisclosureView: View {
    /// Raise this when the text changes, so everyone has to read it again.
    static let version = 1

    @EnvironmentObject private var i18n: MobileI18n
    let onAccept: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text(i18n.t("disclosure.title"))
                        .font(.largeTitle.bold())
                        .foregroundStyle(PBTheme.textPrimary)
                        .padding(.bottom, 4)

                    section(i18n.t("disclosure.what.title"), i18n.t("disclosure.what.body"))
                    section(i18n.t("disclosure.traffic.title"), i18n.t("disclosure.traffic.body"))
                    section(i18n.t("disclosure.data.title"), i18n.t("disclosure.data.body"))
                    section(i18n.t("disclosure.sharing.title"), i18n.t("disclosure.sharing.body"))
                    section(i18n.t("disclosure.names.title"), i18n.t("disclosure.names.body"))

                    Link(destination: Links.privacyPolicy) {
                        HStack(spacing: 6) {
                            Text(i18n.t("disclosure.policy"))
                            Image(systemName: "arrow.up.right")
                                .font(.caption.weight(.semibold))
                        }
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(PBTheme.accent)
                    }
                    .padding(.top, 4)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(24)
            }

            Button(action: onAccept) {
                Text(i18n.t("disclosure.continue"))
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(PBTheme.accent)
            .controlSize(.large)
            .padding(24)
        }
        .background(PBTheme.canvas.ignoresSafeArea())
    }

    private func section(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.headline)
                .foregroundStyle(PBTheme.textPrimary)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(PBTheme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .warmCard(cornerRadius: 14, padding: 14)
    }
}
