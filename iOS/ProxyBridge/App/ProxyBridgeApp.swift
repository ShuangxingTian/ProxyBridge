import SwiftUI

@main
struct ProxyBridgeApp: App {
    @StateObject private var tunnel: TunnelManager
    @StateObject private var model: ConfigModel
    @StateObject private var i18n: MobileI18n

    init() {
        let tunnel = TunnelManager()
        _tunnel = StateObject(wrappedValue: tunnel)
        _model = StateObject(wrappedValue: ConfigModel(tunnel: tunnel))
        _i18n = StateObject(wrappedValue: MobileI18n())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(tunnel)
                .environmentObject(model)
                .environmentObject(i18n)
                .tint(PBTheme.accent)
                .preferredColorScheme(i18n.themeMode.colorScheme)
                .task { await tunnel.load() }
        }
    }
}
