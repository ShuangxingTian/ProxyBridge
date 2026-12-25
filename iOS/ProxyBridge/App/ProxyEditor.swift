import SwiftUI
import UIKit

struct ProxyEditor: View {
    @EnvironmentObject private var model: ConfigModel
    @EnvironmentObject private var i18n: MobileI18n
    @Environment(\.dismiss) private var dismiss

    @State private var proxy: ProxyConfig
    @State private var portText: String
    @State private var smartURLText = ""
    @State private var smartPasteMessage: String?
    @State private var smartPasteSuccess = false
    @State private var testResult: ProxyTestResult?

    init(proxy: ProxyConfig) {
        _proxy = State(initialValue: proxy)
        _portText = State(initialValue: String(proxy.port))
    }

    private var port: Int? {
        Int(portText).flatMap { (1...65535).contains($0) ? $0 : nil }
    }

    private var isValid: Bool {
        !proxy.host.trimmingCharacters(in: .whitespaces).isEmpty && port != nil
    }

    private var navigationTitleText: String {
        proxy.host.isEmpty && proxy.name.isEmpty ? i18n.t("proxy.addTitle") : proxy.displayName
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 8) {
                        TextField(i18n.t("proxy.smartPastePlaceholder"), text: $smartURLText)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .keyboardType(.URL)
                        Button(i18n.t("proxy.paste")) {
                            pasteFromClipboard()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }

                    Button {
                        applySmartURL(smartURLText)
                    } label: {
                        Label(i18n.t("proxy.apply"), systemImage: "wand.and.stars")
                            .font(.subheadline.weight(.medium))
                    }
                    .disabled(smartURLText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    if let smartPasteMessage {
                        Text(smartPasteMessage)
                            .font(.footnote)
                            .foregroundStyle(smartPasteSuccess ? PBTheme.proxyFg : PBTheme.blockFg)
                    }
                } header: {
                    Text(i18n.t("proxy.smartPasteSection"))
                } footer: {
                    Text(i18n.t("proxy.smartPasteFooter"))
                }
                .listRowBackground(PBTheme.card)

                Section {
                    TextField(i18n.t("proxy.name"), text: $proxy.name)
                    Picker(i18n.t("proxy.type"), selection: $proxy.kind) {
                        ForEach(ProxyKind.allCases, id: \.self) { Text($0.label) }
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(PBTheme.card)

                Section {
                    TextField(i18n.t("proxy.host"), text: $proxy.host)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                    TextField(i18n.t("proxy.port"), text: $portText)
                        .keyboardType(.numberPad)
                    Toggle(i18n.t("proxy.sendHostname"), isOn: $proxy.sendHostname)
                        .tint(PBTheme.accent)
                } header: {
                    Text(i18n.t("proxy.serverSection"))
                } footer: {
                    Text(i18n.t("proxy.sendHostnameFooter"))
                }
                .listRowBackground(PBTheme.card)

                Section {
                    TextField(i18n.t("proxy.username"), text: $proxy.username)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    SecureField(i18n.t("proxy.password"), text: $proxy.password)
                } header: {
                    Text(i18n.t("proxy.authSection"))
                } footer: {
                    Text(i18n.t("proxy.authFooter"))
                }
                .listRowBackground(PBTheme.card)

                Section {
                    HStack {
                        Button {
                            runTest()
                        } label: {
                            HStack(spacing: 6) {
                                if testResult == .testing {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Image(systemName: "bolt.horizontal")
                                }
                                Text(i18n.t("proxy.testLatency"))
                            }
                        }
                        .disabled(!isValid || testResult == .testing)

                        Spacer()

                        if let testResult {
                            switch testResult {
                            case .testing:
                                Text(i18n.t("proxies.testing"))
                                    .font(.footnote)
                                    .foregroundStyle(PBTheme.textSecondary)
                            case .success(let ms):
                                SemanticPill(
                                    text: i18n.latencyLabel(ms),
                                    fg: PBTheme.proxyFg,
                                    bg: PBTheme.proxyBg
                                )
                            case .failure(let message):
                                SemanticPill(
                                    text: i18n.testFailedLabel(message),
                                    fg: PBTheme.blockFg,
                                    bg: PBTheme.blockBg
                                )
                            }
                        }
                    }
                } header: {
                    Text(i18n.t("proxy.testSection"))
                } footer: {
                    Text(i18n.t("proxy.testFooter"))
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
                        proxy.host = proxy.host.trimmingCharacters(in: .whitespaces)
                        proxy.port = port ?? proxy.port
                        model.save(proxy)
                        dismiss()
                    }
                    .disabled(!isValid)
                }
            }
        }
    }

    private func pasteFromClipboard() {
        guard let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else {
            smartPasteSuccess = false
            smartPasteMessage = i18n.t("proxy.smartPasteEmpty")
            return
        }
        smartURLText = text
        applySmartURL(text)
    }

    private func applySmartURL(_ raw: String) {
        guard let parsed = ProxyURLParser.parse(raw) else {
            smartPasteSuccess = false
            smartPasteMessage = i18n.t("proxy.smartPasteInvalid")
            return
        }
        proxy.kind = parsed.kind
        proxy.host = parsed.host
        proxy.port = parsed.port
        portText = String(parsed.port)
        proxy.username = parsed.username
        proxy.password = parsed.password
        testResult = nil
        smartPasteSuccess = true
        smartPasteMessage = i18n.t("proxy.smartPasteApplied")
    }

    private func runTest() {
        guard let validPort = port else { return }
        var candidate = proxy
        candidate.host = proxy.host.trimmingCharacters(in: .whitespaces)
        candidate.port = validPort
        testResult = .testing
        Task {
            testResult = await MobileProxyTester.test(candidate)
        }
    }
}
