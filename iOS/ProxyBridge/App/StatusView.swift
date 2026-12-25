import NetworkExtension
import SwiftUI

struct StatusView: View {
    @EnvironmentObject private var tunnel: TunnelManager
    @EnvironmentObject private var model: ConfigModel
    @EnvironmentObject private var i18n: MobileI18n

    private var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0"
    }

    private var statusDotColor: Color {
        switch tunnel.status {
        case .connected: return PBTheme.statusDotOn
        case .connecting, .reasserting, .disconnecting: return PBTheme.statusDotConnecting
        default: return PBTheme.statusDotOff
        }
    }

    private var statusPillColors: (fg: Color, bg: Color) {
        switch tunnel.status {
        case .connected: return (PBTheme.proxyFg, PBTheme.proxyBg)
        case .connecting, .reasserting, .disconnecting: return (PBTheme.warnFg, PBTheme.warnBg)
        default: return (PBTheme.directFg, PBTheme.directBg)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    heroCard
                    preferencesCard
                    aboutCard
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(PBTheme.canvas.ignoresSafeArea())
            .navigationTitle(i18n.t("status.title"))
        }
    }

    private var heroCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .center, spacing: 14) {
                ZStack {
                    Circle()
                        .fill(statusDotColor.opacity(tunnel.status == .connected ? 0.22 : 0.14))
                        .frame(width: 44, height: 44)
                    Circle()
                        .fill(statusDotColor)
                        .frame(width: 14, height: 14)
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text(i18n.t("status.tunnelToggle"))
                        .font(.headline)
                        .foregroundStyle(PBTheme.textPrimary)
                    SemanticPill(
                        text: i18n.statusLabel(tunnel.status),
                        fg: statusPillColors.fg,
                        bg: statusPillColors.bg
                    )
                }

                Spacer()

                Toggle("", isOn: Binding(
                    get: { tunnel.isOn },
                    set: { enabled in Task { await tunnel.setEnabled(enabled) } }
                ))
                .labelsHidden()
                .disabled(tunnel.isBusy)
                .tint(PBTheme.accent)
            }

            if let message = tunnel.errorMessage {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(PBTheme.blockFg)
                    Text(message)
                        .font(.footnote)
                        .foregroundStyle(PBTheme.blockFg)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(PBTheme.blockBg)
                )
            }

            Divider()
                .overlay(PBTheme.border)

            HStack(spacing: 12) {
                statCell(title: i18n.t("status.statProxies"), value: "\(model.config.proxies.count)")
                statDivider
                statCell(title: i18n.t("status.statRules"), value: "\(model.config.rules.count)")
                statDivider
                statCell(title: i18n.t("status.statDefault"), value: i18n.actionLabel(model.config.defaultAction))
            }

            Text(model.config.proxies.isEmpty ? i18n.t("status.hintEmpty") : i18n.t("status.hintActive"))
                .font(.footnote)
                .foregroundStyle(PBTheme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .warmCard(cornerRadius: 16, padding: 18)
    }

    private func statCell(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption)
                .foregroundStyle(PBTheme.textSecondary)
            Text(value)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PBTheme.textPrimary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var statDivider: some View {
        Rectangle()
            .fill(PBTheme.border)
            .frame(width: 1, height: 28)
    }

    private var preferencesCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(i18n.t("prefs.title"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PBTheme.textSecondary)

            VStack(alignment: .leading, spacing: 6) {
                Text(i18n.t("prefs.theme"))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PBTheme.textPrimary)
                Picker(i18n.t("prefs.theme"), selection: $i18n.themeMode) {
                    ForEach(AppThemeMode.allCases) { mode in
                        Text(i18n.themeOptionLabel(mode)).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(i18n.t("prefs.language"))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PBTheme.textPrimary)
                Picker(i18n.t("prefs.language"), selection: $i18n.language) {
                    ForEach(AppLanguage.allCases) { lang in
                        Text(i18n.languageOptionLabel(lang)).tag(lang)
                    }
                }
                .pickerStyle(.segmented)
            }
        }
        .warmCard()
    }

    private var aboutCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(i18n.t("about.title"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PBTheme.textSecondary)
                .padding(.bottom, 10)

            HStack {
                Text(i18n.t("about.version"))
                    .foregroundStyle(PBTheme.textPrimary)
                Spacer()
                Text(version)
                    .foregroundStyle(PBTheme.textSecondary)
            }
            .font(.subheadline)
            .padding(.vertical, 10)

            aboutDivider
            aboutLink(i18n.t("about.website"), destination: Links.website)
            aboutDivider
            aboutLink(i18n.t("about.github"), destination: Links.github)
            aboutDivider
            aboutLink(i18n.t("about.privacy"), destination: Links.privacyPolicy)

            Text(i18n.t("about.footer"))
                .font(.footnote)
                .foregroundStyle(PBTheme.textSecondary)
                .padding(.top, 12)
                .fixedSize(horizontal: false, vertical: true)
        }
        .warmCard()
    }

    private var aboutDivider: some View {
        Divider().overlay(PBTheme.border)
    }

    private func aboutLink(_ title: String, destination: URL) -> some View {
        Link(destination: destination) {
            HStack {
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(PBTheme.textPrimary)
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(PBTheme.textSecondary)
            }
            .padding(.vertical, 10)
        }
    }
}
