import SwiftUI

struct ProxiesView: View {
    @EnvironmentObject private var model: ConfigModel
    @EnvironmentObject private var i18n: MobileI18n
    @State private var editing: ProxyConfig?
    @State private var testResults: [UUID: ProxyTestResult] = [:]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if model.config.proxies.isEmpty {
                        VStack(spacing: 6) {
                            Image(systemName: "server.rack")
                                .font(.title2)
                                .foregroundStyle(PBTheme.textSecondary)
                            Text(i18n.t("proxies.empty"))
                                .font(.headline)
                                .foregroundStyle(PBTheme.textPrimary)
                            Text(i18n.t("proxies.emptyHint"))
                                .font(.footnote)
                                .foregroundStyle(PBTheme.textSecondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 24)
                        .listRowBackground(PBTheme.card)
                    }

                    ForEach(Array(model.config.proxies.enumerated()), id: \.element.id) { index, proxy in
                        proxyRow(proxy: proxy, isDefault: index == 0)
                            .listRowBackground(PBTheme.card)
                    }
                    .onDelete { offsets in
                        let removedIds = offsets.map { model.config.proxies[$0].id }
                        for id in removedIds { testResults.removeValue(forKey: id) }
                        model.deleteProxies(at: offsets)
                    }
                    .onMove { model.moveProxies(from: $0, to: $1) }
                } footer: {
                    Text(i18n.t("proxies.footer"))
                        .foregroundStyle(PBTheme.textSecondary)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(PBTheme.canvas.ignoresSafeArea())
            .navigationTitle(i18n.t("proxies.title"))
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { EditButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { editing = ProxyConfig() } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel(i18n.t("common.add"))
                }
            }
            .sheet(item: $editing) { proxy in
                ProxyEditor(proxy: proxy)
            }
        }
    }

    private func proxyRow(proxy: ProxyConfig, isDefault: Bool) -> some View {
        HStack(spacing: 12) {
            Button { editing = proxy } label: {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text(proxy.displayName)
                            .font(.body.weight(.medium))
                            .foregroundStyle(PBTheme.textPrimary)
                            .lineLimit(1)
                        if isDefault {
                            SemanticPill(
                                text: i18n.t("proxies.defaultBadge"),
                                fg: PBTheme.accent,
                                bg: PBTheme.accentSoft
                            )
                        }
                    }

                    HStack(spacing: 6) {
                        SemanticPill(
                            text: proxy.kind.label,
                            fg: PBTheme.directFg,
                            bg: PBTheme.directBg
                        )
                        Text("\(proxy.host):\(proxy.port)")
                            .font(.footnote)
                            .foregroundStyle(PBTheme.textSecondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            latencyControl(for: proxy)
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func latencyControl(for proxy: ProxyConfig) -> some View {
        let result = testResults[proxy.id]
        HStack(spacing: 6) {
            if let result {
                switch result {
                case .testing:
                    ProgressView()
                        .controlSize(.small)
                case .success(let ms):
                    SemanticPill(
                        text: i18n.latencyLabel(ms),
                        fg: PBTheme.proxyFg,
                        bg: PBTheme.proxyBg
                    )
                case .failure(let message):
                    SemanticPill(
                        text: message,
                        fg: PBTheme.blockFg,
                        bg: PBTheme.blockBg
                    )
                    .frame(maxWidth: 96, alignment: .trailing)
                }
            }

            Button {
                runTest(for: proxy)
            } label: {
                Image(systemName: "bolt.horizontal.circle")
                    .font(.title3)
                    .foregroundStyle(PBTheme.accent)
            }
            .buttonStyle(.borderless)
            .disabled(result == .testing)
            .accessibilityLabel(i18n.t("proxies.test"))
        }
    }

    private func runTest(for proxy: ProxyConfig) {
        testResults[proxy.id] = .testing
        Task {
            let outcome = await MobileProxyTester.test(proxy)
            testResults[proxy.id] = outcome
        }
    }
}
