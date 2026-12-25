import NetworkExtension
import SwiftUI

enum AppLanguage: String, CaseIterable, Identifiable {
    case system
    case zhHans = "zh-CN"
    case en

    var id: String { rawValue }
}

enum AppThemeMode: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    var id: String { rawValue }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

@MainActor
final class MobileI18n: ObservableObject {
    private static let languageKey = "appLanguage"
    private static let themeKey = "appTheme"

    @Published var language: AppLanguage {
        didSet { UserDefaults.standard.set(language.rawValue, forKey: Self.languageKey) }
    }

    @Published var themeMode: AppThemeMode {
        didSet { UserDefaults.standard.set(themeMode.rawValue, forKey: Self.themeKey) }
    }

    init() {
        let savedLang = UserDefaults.standard.string(forKey: Self.languageKey) ?? AppLanguage.system.rawValue
        let savedTheme = UserDefaults.standard.string(forKey: Self.themeKey) ?? AppThemeMode.system.rawValue
        self.language = AppLanguage(rawValue: savedLang) ?? .system
        self.themeMode = AppThemeMode(rawValue: savedTheme) ?? .system
    }

    var isChinese: Bool {
        switch language {
        case .zhHans:
            return true
        case .en:
            return false
        case .system:
            return Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") == true
        }
    }

    func t(_ key: String) -> String {
        if isChinese, let zh = Self.zhStrings[key] {
            return zh
        }
        return Self.enStrings[key] ?? key
    }

    func statusLabel(_ status: NEVPNStatus) -> String {
        switch status {
        case .connected: return t("status.on")
        case .connecting: return t("status.connecting")
        case .disconnecting: return t("status.disconnecting")
        case .reasserting: return t("status.reconnecting")
        case .disconnected, .invalid: return t("status.off")
        @unknown default: return t("status.off")
        }
    }

    func actionLabel(_ action: RuleAction) -> String {
        switch action {
        case .proxy: return t("action.proxy")
        case .direct: return t("action.direct")
        case .block: return t("action.block")
        }
    }

    func fallbackPolicyLabel(_ policy: ProxyFallbackPolicy) -> String {
        switch policy {
        case .block: return t("action.block")
        case .direct: return t("action.direct")
        }
    }

    func protocolLabel(_ proto: RuleProtocol) -> String {
        switch proto {
        case .any: return t("proto.any")
        case .tcp: return "TCP"
        case .udp: return "UDP"
        }
    }

    func languageOptionLabel(_ option: AppLanguage) -> String {
        switch option {
        case .system: return t("option.system")
        case .zhHans: return "简体中文"
        case .en: return "English"
        }
    }

    func themeOptionLabel(_ option: AppThemeMode) -> String {
        switch option {
        case .system: return t("option.system")
        case .light: return t("theme.light")
        case .dark: return t("theme.dark")
        }
    }

    func latencyLabel(_ ms: Int) -> String {
        "\(ms) ms"
    }

    func proxySummary(_ proxyName: String) -> String {
        isChinese ? "代理：\(proxyName)" : "Proxy: \(proxyName)"
    }

    func defaultProxyFallback() -> String {
        t("proxy.none")
    }

    func testFailedLabel(_ message: String) -> String {
        isChinese ? "失败：\(message)" : "Failed: \(message)"
    }

    private static let enStrings: [String: String] = [
        // Tabs
        "tab.status": "Status",
        "tab.rules": "Rules",
        "tab.proxies": "Proxies",

        // Common
        "common.save": "Save",
        "common.cancel": "Cancel",
        "common.add": "Add",
        "common.optional": "Optional",
        "option.system": "System",

        // Status
        "status.title": "ProxyBridge",
        "status.on": "On",
        "status.off": "Off",
        "status.connecting": "Connecting",
        "status.disconnecting": "Turning off",
        "status.reconnecting": "Reconnecting",
        "status.tunnelToggle": "VPN Tunnel",
        "status.statProxies": "Proxies",
        "status.statRules": "Rules",
        "status.statDefault": "Default",
        "status.hintEmpty": "Add a proxy in the Proxies tab, then create rules to choose which traffic uses it.",
        "status.hintActive": "Rules apply to the whole device. iOS does not say which app a connection belongs to, so rules match the destination only.",

        // Appearance & Language
        "prefs.title": "Appearance & Language",
        "prefs.theme": "Theme",
        "prefs.language": "Language",
        "theme.light": "Light",
        "theme.dark": "Dark",

        // About
        "about.title": "About",
        "about.version": "Version",
        "about.website": "Website",
        "about.github": "GitHub",
        "about.privacy": "Privacy Policy",
        "about.footer": "Traffic is sent only to the proxies you add. ProxyBridge collects no data and has no analytics.",

        // Proxies
        "proxies.title": "Proxies",
        "proxies.empty": "No proxies yet",
        "proxies.emptyHint": "Tap + to add a SOCKS5 or HTTP proxy server.",
        "proxies.footer": "The first proxy is the default one, used by rules that do not name a proxy.",
        "proxies.defaultBadge": "Default",
        "proxies.test": "Test",
        "proxies.testing": "Testing…",
        "proxy.none": "no proxy",
        "proxy.missing": "missing proxy",
        "proxy.addTitle": "New Proxy",
        "proxy.name": "Name (optional)",
        "proxy.type": "Type",
        "proxy.serverSection": "Server",
        "proxy.host": "Host",
        "proxy.port": "Port",
        "proxy.sendHostname": "Send host name to proxy",
        "proxy.sendHostnameFooter": "On: the proxy gets the site's name when the phone looked it up through the system DNS, and the IP address otherwise. Off: the proxy always gets the IP address.",
        "proxy.authSection": "Authentication",
        "proxy.username": "User name",
        "proxy.password": "Password",
        "proxy.authFooter": "Optional. Leave the user name empty if the proxy needs no login.",
        "proxy.smartPasteSection": "Smart Paste",
        "proxy.smartPastePlaceholder": "socks5://user:pass@host:1080",
        "proxy.paste": "Paste",
        "proxy.apply": "Apply",
        "proxy.smartPasteApplied": "Proxy details filled from URL.",
        "proxy.smartPasteInvalid": "Could not parse proxy URL. Use host:port or socks5://user:pass@host:port.",
        "proxy.smartPasteEmpty": "Clipboard is empty.",
        "proxy.smartPasteFooter": "Supports socks5://, socks5h://, http://, https://, or bare host:port.",
        "proxy.testSection": "Connection Test",
        "proxy.testLatency": "Test Latency",
        "proxy.testFooter": "Runs only when you tap Test. No background checks are made.",

        // Rules
        "rules.title": "Rules",
        "rules.defaultSection": "Default Action",
        "rules.defaultFooter": "Used for traffic that matches no rule. Rules are checked from top to bottom.",
        "rules.fallbackSection": "When Proxy Unavailable",
        "rules.fallbackFooter": "Applies only when a Proxy rule cannot use its target proxy (missing proxy, no proxies, or HTTP proxy for UDP). Explicit Direct rules always go direct.",
        "rules.empty": "No rules yet",
        "rules.emptyHint": "Tap + to route domains, IPs, or ports.",
        "rules.footer": "Drag to reorder or swipe to delete.",
        "rules.allTraffic": "All traffic",
        "rules.anyPort": "any port",
        "rules.addTitle": "New Rule",
        "rule.name": "Name (optional)",
        "rule.enabled": "Enabled",
        "rule.hostsSection": "Hosts",
        "rule.hostsPlaceholder": "github.com; *.example.com; 10.0.0.0/8",
        "rule.hostsFooter": "Domains, IP addresses or CIDR blocks separated by semicolons. Leave empty to match any host. A domain only matches when the app looked it up through the system DNS, so apps with their own encrypted DNS are matched by IP only.",
        "rule.portsSection": "Ports and protocol",
        "rule.portsPlaceholder": "443; 80",
        "rule.portsFooter": "Leave the ports empty to match any port.",
        "rule.protocol": "Protocol",
        "rule.actionSection": "Action",
        "rule.proxy": "Proxy",
        "rule.defaultProxy": "Default proxy",
        "rule.httpUdpWarning": "An HTTP proxy cannot carry UDP. UDP traffic follows the fallback policy.",
        "rule.httpUdpWarningBlock": "An HTTP proxy cannot carry UDP. Under the current fallback policy, UDP traffic matched by this rule will be blocked.",
        "rule.httpUdpWarningDirect": "An HTTP proxy cannot carry UDP. Under the current fallback policy, UDP traffic matched by this rule will go direct.",

        // Actions & Protocols
        "action.proxy": "Proxy",
        "action.direct": "Direct",
        "action.block": "Block",
        "proto.any": "TCP and UDP",

        // Disclosure
        "disclosure.title": "Before you start",
        "disclosure.what.title": "What it does",
        "disclosure.what.body": "ProxyBridge sends the network traffic of this device through the SOCKS5 or HTTP proxies you add, using an iOS VPN connection. iOS asks you to allow it the first time you turn it on.",
        "disclosure.traffic.title": "Your traffic",
        "disclosure.traffic.body": "Traffic you send through a proxy goes to that proxy, and whoever runs it can see it. Traffic you send direct goes straight to its destination. None of it is sent to us. Name lookups go to the DNS servers of your network, or to public ones if none can be found.",
        "disclosure.data.title": "Data we collect",
        "disclosure.data.body": "None. ProxyBridge has no account, no analytics, no advertising and no tracking. Your proxies, passwords and rules stay on this device.",
        "disclosure.sharing.title": "Sharing",
        "disclosure.sharing.body": "We do not sell, use or disclose any data to third parties.",
        "disclosure.names.title": "Site names",
        "disclosure.names.body": "To match rules written for a domain, ProxyBridge reads the names in this device's DNS lookups while it is on. They are kept in memory only and are never stored or sent anywhere.",
        "disclosure.policy": "Read the privacy policy",
        "disclosure.continue": "Continue"
    ]

    private static let zhStrings: [String: String] = [
        // Tabs
        "tab.status": "状态",
        "tab.rules": "规则",
        "tab.proxies": "代理",

        // Common
        "common.save": "保存",
        "common.cancel": "取消",
        "common.add": "添加",
        "common.optional": "可选",
        "option.system": "跟随系统",

        // Status
        "status.title": "ProxyBridge",
        "status.on": "已开启",
        "status.off": "已关闭",
        "status.connecting": "正在连接",
        "status.disconnecting": "正在关闭",
        "status.reconnecting": "正在重连",
        "status.tunnelToggle": "VPN 隧道",
        "status.statProxies": "代理",
        "status.statRules": "规则",
        "status.statDefault": "默认",
        "status.hintEmpty": "请先在「代理」页添加代理服务器，然后创建规则决定哪些流量走代理。",
        "status.hintActive": "规则作用于整个设备。由于 iOS 不提供连接所属应用信息，规则仅按目标地址匹配。",

        // Appearance & Language
        "prefs.title": "外观与语言",
        "prefs.theme": "外观",
        "prefs.language": "语言",
        "theme.light": "浅色",
        "theme.dark": "深色",

        // About
        "about.title": "关于",
        "about.version": "版本",
        "about.website": "官方网站",
        "about.github": "GitHub",
        "about.privacy": "隐私政策",
        "about.footer": "流量仅会发送至你自行添加的代理服务器。ProxyBridge 不收集任何数据，也不包含统计分析。",

        // Proxies
        "proxies.title": "代理",
        "proxies.empty": "暂无代理",
        "proxies.emptyHint": "点击右上角 + 添加 SOCKS5 或 HTTP 代理服务器。",
        "proxies.footer": "第一个代理为默认代理，未指定代理的规则将使用它。",
        "proxies.defaultBadge": "默认",
        "proxies.test": "测速",
        "proxies.testing": "测试中…",
        "proxy.none": "无代理",
        "proxy.missing": "代理不存在",
        "proxy.addTitle": "添加代理",
        "proxy.name": "名称（可选）",
        "proxy.type": "协议",
        "proxy.serverSection": "服务器",
        "proxy.host": "地址",
        "proxy.port": "端口",
        "proxy.sendHostname": "向代理发送域名",
        "proxy.sendHostnameFooter": "开启：当系统 DNS 解析了域名时将域名发给代理，否则发送 IP。关闭：始终向代理发送 IP 地址。",
        "proxy.authSection": "认证信息",
        "proxy.username": "用户名",
        "proxy.password": "密码",
        "proxy.authFooter": "可选。如果代理无需登录，请留空用户名。",
        "proxy.smartPasteSection": "智能粘贴",
        "proxy.smartPastePlaceholder": "socks5://user:pass@host:1080",
        "proxy.paste": "粘贴",
        "proxy.apply": "解析填充",
        "proxy.smartPasteApplied": "已从链接自动填充代理信息。",
        "proxy.smartPasteInvalid": "无法解析代理链接，请使用 host:port 或 socks5://user:pass@host:port。",
        "proxy.smartPasteEmpty": "剪贴板为空。",
        "proxy.smartPasteFooter": "支持 socks5://、socks5h://、http://、https:// 以及 host:port 格式。",
        "proxy.testSection": "连通性测试",
        "proxy.testLatency": "测试延迟",
        "proxy.testFooter": "仅在你点击测试时发起探测，不会在后台自动检测。",

        // Rules
        "rules.title": "规则",
        "rules.defaultSection": "默认动作",
        "rules.defaultFooter": "用于未命中任何规则的流量。规则按从上到下顺序匹配。",
        "rules.fallbackSection": "代理不可用时",
        "rules.fallbackFooter": "仅当代理规则的目标代理不可用（节点不存在、未配置代理或 HTTP 代理遇到 UDP）时生效。显式直连规则始终直连。",
        "rules.empty": "暂无规则",
        "rules.emptyHint": "点击右上角 + 为域名、IP 或端口创建分流规则。",
        "rules.footer": "拖动排序，左滑删除。",
        "rules.allTraffic": "所有流量",
        "rules.anyPort": "任意端口",
        "rules.addTitle": "添加规则",
        "rule.name": "名称（可选）",
        "rule.enabled": "启用",
        "rule.hostsSection": "目标地址",
        "rule.hostsPlaceholder": "github.com; *.example.com; 10.0.0.0/8",
        "rule.hostsFooter": "多个域名、IP 或 CIDR 请用分号分隔，留空匹配任意地址。域名仅在应用使用系统 DNS 解析时匹配，使用自带加密 DNS 的应用仅能按 IP 匹配。",
        "rule.portsSection": "端口与协议",
        "rule.portsPlaceholder": "443; 80",
        "rule.portsFooter": "端口留空匹配任意端口。",
        "rule.protocol": "协议",
        "rule.actionSection": "动作",
        "rule.proxy": "代理",
        "rule.defaultProxy": "默认代理",
        "rule.httpUdpWarning": "HTTP 代理不支持转发 UDP，UDP 流量将按回退策略处理。",
        "rule.httpUdpWarningBlock": "HTTP 代理不支持转发 UDP，当前回退策略下命中此规则的 UDP 流量将被拦截。",
        "rule.httpUdpWarningDirect": "HTTP 代理不支持转发 UDP，当前回退策略下命中此规则的 UDP 流量将直连。",

        // Actions & Protocols
        "action.proxy": "代理",
        "action.direct": "直连",
        "action.block": "拦截",
        "proto.any": "TCP 和 UDP",

        // Disclosure
        "disclosure.title": "开始使用前",
        "disclosure.what.title": "工作原理",
        "disclosure.what.body": "ProxyBridge 通过 iOS VPN 连接将本设备的网络流量转发到你添加的 SOCKS5 或 HTTP 代理。首次开启时 iOS 会请求你授予 VPN 权限。",
        "disclosure.traffic.title": "关于流量",
        "disclosure.traffic.body": "走代理的流量会发送到对应代理服务器，代理运营方可看到这些流量；直连流量直接发往目标地址。不会发送给我们。域名解析会发往当前网络的 DNS 或公共 DNS。",
        "disclosure.data.title": "数据收集",
        "disclosure.data.body": "不收集任何数据。ProxyBridge 无账号系统、无统计分析、无广告、无追踪。你的代理、密码与规则仅保存在本机。",
        "disclosure.sharing.title": "数据共享",
        "disclosure.sharing.body": "我们不会向任何第三方出售、使用或披露数据。",
        "disclosure.names.title": "域名读取",
        "disclosure.names.body": "为了匹配按域名编写的规则，ProxyBridge 会在开启期间读取本机 DNS 查询中的域名。它们仅保存在内存中，不会被存储或发送到任何地方。",
        "disclosure.policy": "阅读隐私政策",
        "disclosure.continue": "继续"
    ]
}
