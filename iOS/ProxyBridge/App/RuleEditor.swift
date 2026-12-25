import SwiftUI

struct RuleEditor: View {
    @EnvironmentObject private var model: ConfigModel
    @EnvironmentObject private var i18n: MobileI18n
    @Environment(\.dismiss) private var dismiss
    @State private var rule: ProxyRule

    init(rule: ProxyRule) {
        _rule = State(initialValue: rule)
    }

    private var udpWillBypassProxy: Bool {
        let chosen = rule.proxyId == nil ? model.config.proxies.first : model.config.proxies.first(where: { $0.id == rule.proxyId })
        return chosen?.kind == .http && rule.proto != .tcp
    }

    private var navigationTitleText: String {
        if !rule.name.isEmpty { return rule.name }
        if !rule.hosts.isEmpty { return rule.hosts }
        return i18n.t("rules.addTitle")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(i18n.t("rule.name"), text: $rule.name)
                    Toggle(i18n.t("rule.enabled"), isOn: $rule.enabled)
                        .tint(PBTheme.accent)
                }
                .listRowBackground(PBTheme.card)

                Section {
                    TextField(i18n.t("rule.hostsPlaceholder"), text: $rule.hosts, axis: .vertical)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                } header: {
                    Text(i18n.t("rule.hostsSection"))
                } footer: {
                    Text(i18n.t("rule.hostsFooter"))
                }
                .listRowBackground(PBTheme.card)

                Section {
                    TextField(i18n.t("rule.portsPlaceholder"), text: $rule.ports)
                        .keyboardType(.numbersAndPunctuation)
                    Picker(i18n.t("rule.protocol"), selection: $rule.proto) {
                        ForEach(RuleProtocol.allCases, id: \.self) { Text(i18n.protocolLabel($0)) }
                    }
                } header: {
                    Text(i18n.t("rule.portsSection"))
                } footer: {
                    Text(i18n.t("rule.portsFooter"))
                }
                .listRowBackground(PBTheme.card)

                Section {
                    Picker(i18n.t("rule.actionSection"), selection: $rule.action) {
                        ForEach(RuleAction.allCases, id: \.self) { Text(i18n.actionLabel($0)) }
                    }
                    .pickerStyle(.segmented)

                    if rule.action == .proxy {
                        Picker(i18n.t("rule.proxy"), selection: $rule.proxyId) {
                            Text(i18n.t("rule.defaultProxy")).tag(UUID?.none)
                            if let missing = rule.proxyId, !model.config.proxies.contains(where: { $0.id == missing }) {
                                Text(i18n.t("proxy.missing")).tag(UUID?.some(missing))
                            }
                            ForEach(model.config.proxies) { Text($0.displayName).tag(UUID?.some($0.id)) }
                        }
                        if udpWillBypassProxy {
                            HStack(alignment: .top, spacing: 6) {
                                Image(systemName: "info.circle.fill")
                                    .font(.footnote)
                                    .foregroundStyle(PBTheme.warnFg)
                                Text(i18n.t(model.config.proxyFallbackPolicy == .direct ? "rule.httpUdpWarningDirect" : "rule.httpUdpWarningBlock"))
                                    .font(.footnote)
                                    .foregroundStyle(PBTheme.warnFg)
                            }
                        }
                    }
                } header: {
                    Text(i18n.t("rule.actionSection"))
                }
                .listRowBackground(PBTheme.card)
            }
            .scrollContentBackground(.hidden)
            .background(PBTheme.canvas.ignoresSafeArea())
            .navigationTitle(navigationTitleText)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(i18n.t("common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(i18n.t("common.save")) {
                        model.save(rule)
                        dismiss()
                    }
                }
            }
        }
    }
}
