import SwiftUI

struct MenuBarPopoverView: View {
    @ObservedObject var viewModel: ProxyBridgeViewModel
    let onOpenMain: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header: Status & Bypass Toggle
            HStack(spacing: 10) {
                Circle()
                    .fill(viewModel.isPaused ? Color.orange : Color.green)
                    .frame(width: 9, height: 9)

                VStack(alignment: .leading, spacing: 1) {
                    Text("ProxyBridge")
                        .font(.system(size: 13.5, weight: .semibold))
                    Text(viewModel.isPaused ? "Paused (All Direct)" : "Routing Active")
                        .font(.system(size: 11))
                        .foregroundColor(.secondary)
                }

                Spacer()

                Toggle("", isOn: Binding(
                    get: { !viewModel.isPaused },
                    set: { enabled in viewModel.setPaused(!enabled) }
                ))
                .toggleStyle(.switch)
                .labelsHidden()
                .controlSize(.small)
            }

            Divider()

            // Active Profile Switcher
            VStack(alignment: .leading, spacing: 4) {
                Text("Profile")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.secondary)

                Picker("Profile", selection: Binding(
                    get: { viewModel.activeProfile },
                    set: { name in viewModel.switchProfile(to: name) }
                )) {
                    ForEach(viewModel.profiles, id: \.self) { name in
                        Text(name).tag(name)
                    }
                }
                .labelsHidden()
                .pickerStyle(.menu)
            }

            // Default Proxy Quick Selector
            if !viewModel.proxyConfigs.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Default Proxy")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.secondary)

                    ForEach(viewModel.proxyConfigs.prefix(4)) { proxy in
                        let isSelected = viewModel.effectiveDefaultProxy?.id == proxy.id
                        let latency = (viewModel.proxyHealth[proxy.id]?["latencyMs"] as? Int)
                        Button(action: { viewModel.setDefaultProxy(proxy.id) }) {
                            HStack(spacing: 8) {
                                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                    .font(.system(size: 12))
                                    .foregroundColor(isSelected ? .accentColor : .secondary)
                                Text(proxy.name.isEmpty ? "\(proxy.type.uppercased()) \(proxy.host):\(proxy.port)" : proxy.name)
                                    .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                                    .lineLimit(1)
                                Spacer()
                                if let ms = latency {
                                    Text("\(ms) ms")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundColor(ms > 150 ? .orange : .green)
                                }
                            }
                            .padding(.vertical, 4)
                            .padding(.horizontal, 6)
                            .background(isSelected ? Color.accentColor.opacity(0.10) : Color.clear)
                            .cornerRadius(6)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            // Quick DNS Toggle
            HStack {
                Text("DNS Proxy")
                    .font(.system(size: 12))
                Spacer()
                Toggle("", isOn: Binding(
                    get: { viewModel.isDNSEnabled },
                    set: { _ in viewModel.toggleDNS() }
                ))
                .toggleStyle(.switch)
                .labelsHidden()
                .controlSize(.small)
            }

            Divider()

            // Footer Actions
            HStack(spacing: 8) {
                Button(action: onOpenMain) {
                    Text("Open ProxyBridge")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)

                Button("Quit", action: onQuit)
                    .controlSize(.small)
            }
        }
        .padding(14)
        .frame(width: 280)
    }
}
