import SwiftUI

struct RulesView: View {
    @EnvironmentObject private var model: ConfigModel
    @EnvironmentObject private var i18n: MobileI18n
    @State private var editing: ProxyRule?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker(i18n.t("rules.defaultSection"), selection: Binding(
                        get: { model.config.defaultAction },
                        set: { model.setDefaultAction($0) }
                    )) {
                        ForEach(RuleAction.allCases, id: \.self) { Text(i18n.actionLabel($0)) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(PBTheme.card)
                } header: {
                    Text(i18n.t("rules.defaultSection"))
                } footer: {
                    Text(i18n.t("rules.defaultFooter"))
                        .foregroundStyle(PBTheme.textSecondary)
                }

                Section {
                    Picker(i18n.t("rules.fallbackSection"), selection: Binding(
                        get: { model.config.proxyFallbackPolicy },
                        set: { model.setProxyFallbackPolicy($0) }
                    )) {
                        ForEach(ProxyFallbackPolicy.allCases, id: \.self) { Text(i18n.fallbackPolicyLabel($0)) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(PBTheme.card)
                } header: {
                    Text(i18n.t("rules.fallbackSection"))
                } footer: {
                    Text(i18n.t("rules.fallbackFooter"))
                        .foregroundStyle(PBTheme.textSecondary)
                }

                Section {
                    if model.config.rules.isEmpty {
                        VStack(spacing: 6) {
                            Image(systemName: "list.bullet.rectangle")
                                .font(.title2)
                                .foregroundStyle(PBTheme.textSecondary)
                            Text(i18n.t("rules.empty"))
                                .font(.headline)
                                .foregroundStyle(PBTheme.textPrimary)
                            Text(i18n.t("rules.emptyHint"))
                                .font(.footnote)
                                .foregroundStyle(PBTheme.textSecondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 24)
                        .listRowBackground(PBTheme.card)
                    }

                    ForEach(model.config.rules) { rule in
                        Button { editing = rule } label: {
                            RuleRow(rule: rule, proxyName: resolvedProxyName(for: rule.proxyId))
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(PBTheme.card)
                    }
                    .onDelete { model.deleteRules(at: $0) }
                    .onMove { model.moveRules(from: $0, to: $1) }
                } header: {
                    Text(i18n.t("rules.title"))
                } footer: {
                    Text(i18n.t("rules.footer"))
                        .foregroundStyle(PBTheme.textSecondary)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(PBTheme.canvas.ignoresSafeArea())
            .navigationTitle(i18n.t("rules.title"))
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { EditButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { editing = ProxyRule() } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel(i18n.t("common.add"))
                }
            }
            .sheet(item: $editing) { rule in
                RuleEditor(rule: rule)
            }
        }
    }

    private func resolvedProxyName(for id: UUID?) -> String {
        if let id {
            if let exact = model.config.proxies.first(where: { $0.id == id }) {
                return exact.displayName
            }
            return i18n.t("proxy.missing")
        }
        return model.config.proxies.first?.displayName ?? i18n.defaultProxyFallback()
    }
}

private struct RuleRow: View {
    @EnvironmentObject private var i18n: MobileI18n
    let rule: ProxyRule
    let proxyName: String

    private var titleText: String {
        if !rule.name.isEmpty { return rule.name }
        return rule.hosts.isEmpty ? i18n.t("rules.allTraffic") : rule.hosts
    }

    private var details: String {
        let ports = rule.ports.isEmpty ? i18n.t("rules.anyPort") : rule.ports
        let proto = i18n.protocolLabel(rule.proto)
        if rule.action == .proxy {
            return "\(ports) · \(proto) · \(i18n.proxySummary(proxyName))"
        }
        return "\(ports) · \(proto)"
    }

    var body: some View {
        let colors = PBTheme.colors(for: rule.action)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(titleText)
                    .font(.body.weight(.medium))
                    .foregroundStyle(PBTheme.textPrimary)
                    .lineLimit(1)
                Text(details)
                    .font(.footnote)
                    .foregroundStyle(PBTheme.textSecondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            SemanticPill(
                text: i18n.actionLabel(rule.action),
                fg: colors.fg,
                bg: colors.bg
            )
        }
        .opacity(rule.enabled ? 1 : 0.45)
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}
