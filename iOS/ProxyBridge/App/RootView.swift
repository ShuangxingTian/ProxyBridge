import SwiftUI

struct RootView: View {
    @EnvironmentObject private var i18n: MobileI18n
    @AppStorage("acceptedDisclosureVersion") private var acceptedVersion = 0

    var body: some View {
        TabView {
            StatusView()
                .tabItem { Label(i18n.t("tab.status"), systemImage: "power") }
            RulesView()
                .tabItem { Label(i18n.t("tab.rules"), systemImage: "list.bullet") }
            ProxiesView()
                .tabItem { Label(i18n.t("tab.proxies"), systemImage: "server.rack") }
        }
        .fullScreenCover(isPresented: Binding(get: { acceptedVersion < DisclosureView.version }, set: { _ in })) {
            DisclosureView { acceptedVersion = DisclosureView.version }
                .environmentObject(i18n)
        }
    }
}
