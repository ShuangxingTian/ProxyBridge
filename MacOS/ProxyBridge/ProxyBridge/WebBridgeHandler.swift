import Foundation
import WebKit
import AppKit
import UniformTypeIdentifiers
import NetworkExtension

@MainActor
final class WebBridgeHandler: NSObject, WKScriptMessageHandler {
    private let viewModel: ProxyBridgeViewModel
    weak var webView: WKWebView?

    init(viewModel: ProxyBridgeViewModel) {
        self.viewModel = viewModel
        super.init()
        bindViewModelEvents()
    }

    private func bindViewModelEvents() {
        viewModel.onConnectionsAppended = { [weak self] items in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                let mapped = items.map { self.mapConnection($0) }
                self.pushEvent("connections_batch", payload: mapped)
            }
        }
        viewModel.onActivityAppended = { [weak self] items in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                for item in items {
                    self.pushEvent("activity", payload: self.mapActivity(item))
                }
            }
        }
        viewModel.onExternalStateChanged = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                self.pushEvent("state_patch", payload: self.profileStateDict())
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? Int,
              let method = body["method"] as? String else {
            return
        }
        let params = body["params"] as? [String: Any] ?? [:]

        Task { @MainActor [weak self] in
            guard let self = self else { return }
            do {
                let result = try await self.handle(method: method, params: params)
                self.sendResponse(id: id, result: result, error: nil)
            } catch {
                self.sendResponse(id: id, result: nil, error: error.localizedDescription)
            }
        }
    }

    private var savingRouting = false

    private func applyRouting(rules: [[String: Any]], configs: [ProxyBridgeViewModel.ProxyConfig],
                              defaultId: String?) async throws {
        let ids = configs.map { $0.id }
        guard Set(ids).count == ids.count, !ids.contains(""),
              defaultId.map({ ids.contains($0) }) ?? true,
              ProxyChain.problems(in: configs).isEmpty,
              configs.allSatisfy({ $0.isChain || (!$0.host.isEmpty && (1...65535).contains($0.port)) }),
              rules.allSatisfy({ rule in
                  guard let action = rule["action"] as? String else { return false }
                  return ["BLOCK", "DIRECT", "DEFAULT"].contains(action) || ids.contains(action)
              }) else { throw saveError("Invalid proxy, chain or rule target") }
        _ = try JSONEncoder().encode(configs)
        guard let session = viewModel.tunnelSession else { return }
        let action = DefaultProxy.effectiveAction(defaultId: defaultId, proxyIds: ids)
        let outcome: (Bool, String?) = await withCheckedContinuation { continuation in
            RuleManager.applyRules(session: session, rules: viewModel.isPaused ? [] : rules,
                                   defaultAction: action, configs: ProxyChain.messages(configs)) { accepted, _, message in
                continuation.resume(returning: (accepted, message))
            }
        }
        guard outcome.0 else {
            throw saveError(outcome.1 ?? "Routing update failed. Check that the network extension is up to date.")
        }
    }

    private func engineStateDict() -> [String: Any] {
        let status: String
        let connected: Bool
        let error: String?
        if let session = viewModel.tunnelSession {
            switch session.status {
            case .connected:
                connected = true
                status = viewModel.isPaused ? "stopped" : "running"
                error = nil
            case .connecting, .reasserting:
                connected = true
                status = "starting"
                error = nil
            case .disconnecting:
                connected = false
                status = "stopped"
                error = nil
            case .disconnected, .invalid:
                connected = false
                status = "disconnected"
                error = "Network extension is disconnected"
            @unknown default:
                connected = false
                status = "disconnected"
                error = "Unknown network extension status"
            }
        } else {
            connected = false
            status = viewModel.isProxyActive ? "starting" : "disconnected"
            error = viewModel.isProxyActive ? nil : "Network extension session is not connected"
        }
        return [
            "engineStatus": status,
            "engineConnected": connected,
            "engineEnabled": !viewModel.isPaused && connected,
            "engineError": error ?? NSNull()
        ]
    }

    private func saveError(_ message: String) -> NSError {
        NSError(domain: "ProxyBridge.Routing", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private func handle(method: String, params: [String: Any]) async throws -> Any {
        if savingRouting && ["save_rules", "save_proxies", "switch_profile", "rename_profile", "create_profile",
                             "import_profile", "delete_profile", "set_engine_enabled"].contains(method) {
            throw saveError("Another routing update is in progress")
        }
        switch method {
        case "get_initial_state":
            return initialStateDict()

        case "refresh_engine_status":
            return engineStateDict()

        case "set_engine_enabled":
            let enabled = params["enabled"] as? Bool ?? true
            if let session = viewModel.tunnelSession {
                savingRouting = true
                defer { savingRouting = false }
                if !enabled {
                    let outcome: (Bool, String) = await withCheckedContinuation { continuation in
                        RuleManager.clearRules(session: session) { ok, message in
                            continuation.resume(returning: (ok, message))
                        }
                    }
                    guard outcome.0 else {
                        throw saveError("Failed to pause routing: \(outcome.1)")
                    }
                } else {
                    let rules = UserDefaults.standard.array(forKey: "proxyRules") as? [[String: Any]] ?? []
                    let ids = viewModel.proxyConfigs.map { $0.id }
                    let action = DefaultProxy.effectiveAction(defaultId: viewModel.defaultProxyId, proxyIds: ids)
                    let outcome: (Bool, String?) = await withCheckedContinuation { continuation in
                        RuleManager.applyRules(session: session, rules: rules,
                                               defaultAction: action, configs: ProxyChain.messages(viewModel.proxyConfigs)) { ok, _, message in
                            continuation.resume(returning: (ok, message))
                        }
                    }
                    guard outcome.0 else {
                        throw saveError(outcome.1 ?? "Failed to resume routing")
                    }
                }
            }
            viewModel.setPaused(!enabled)
            return engineStateDict()

        case "update_setting":
            guard let key = params["key"] as? String else { return ["ok": false] }
            applySetting(key: key, value: params["value"])
            return ["ok": true]

        case "switch_profile":
            guard let name = params["name"] as? String, !name.isEmpty else {
                throw saveError("Profile name cannot be empty")
            }
            guard viewModel.profiles.contains(name) else {
                throw saveError("Profile '\(name)' does not exist")
            }
            viewModel.switchProfile(to: name)
            return profileStateDict()

        case "create_profile":
            guard let name = params["name"] as? String, !name.trimmingCharacters(in: .whitespaces).isEmpty else {
                throw saveError("Profile name cannot be empty")
            }
            let trimmed = name.trimmingCharacters(in: .whitespaces)
            guard !viewModel.profiles.contains(trimmed) else {
                throw saveError("Profile '\(trimmed)' already exists")
            }
            if let dupFrom = params["duplicateFrom"] as? String, !dupFrom.isEmpty {
                viewModel.duplicateProfile(from: dupFrom, to: trimmed)
            } else {
                viewModel.createProfile(trimmed)
            }
            return profileStateDict()

        case "rename_profile":
            guard let oldName = params["oldName"] as? String,
                  let newName = params["newName"] as? String,
                  !newName.trimmingCharacters(in: .whitespaces).isEmpty else {
                throw saveError("Invalid profile rename parameters")
            }
            viewModel.renameProfile(oldName, to: newName)
            return ["activeProfile": viewModel.activeProfile, "profiles": viewModel.profiles]

        case "delete_profile":
            guard let name = params["name"] as? String, viewModel.profiles.contains(name) else {
                throw saveError("Profile does not exist")
            }
            guard viewModel.profiles.count > 1 else {
                throw saveError("Cannot delete the last remaining profile")
            }
            viewModel.deleteProfile(name)
            return profileStateDict()

        case "import_profile":
            guard let jsonString = params["jsonString"] as? String,
                  let data = jsonString.data(using: .utf8),
                  viewModel.importProfile(from: data) else {
                throw saveError("Invalid profile JSON")
            }
            return profileStateDict()

        case "save_rules":
            guard let raw = params["rules"] as? [[String: Any]],
                  raw.allSatisfy({ $0["action"] is String && $0["protocol"] is String }) else {
                throw saveError("Invalid rule list")
            }
            savingRouting = true
            defer { savingRouting = false }
            let rules = raw.map { mapRuleFromWeb($0).toDict() }
            try await applyRouting(rules: rules, configs: viewModel.proxyConfigs, defaultId: viewModel.defaultProxyId)
            UserDefaults.standard.set(rules, forKey: "proxyRules")
            return ["ok": true]

        case "save_proxies":
            guard let raw = params["proxies"] as? [[String: Any]] else { throw saveError("Invalid proxy list") }
            savingRouting = true
            defer { savingRouting = false }
            let configs = try raw.map { item -> ProxyBridgeViewModel.ProxyConfig in
                guard let proxy = mapProxyFromWeb(item) else { throw saveError("Invalid proxy entry") }
                return proxy
            }
            let id = params["defaultProxyId"] as? String
            let rules = UserDefaults.standard.array(forKey: "proxyRules") as? [[String: Any]] ?? []
            try await applyRouting(rules: rules, configs: configs, defaultId: id)
            viewModel.replaceProxyConfigs(configs, defaultId: id, alreadyApplied: true)
            return ["ok": true]

        case "save_log_filters":
            let rawFilters = params["filters"] as? [[String: Any]] ?? []
            let filters = rawFilters.compactMap { dict -> LogFilter? in
                guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return nil }
                return try? JSONDecoder().decode(LogFilter.self, from: data)
            }
            viewModel.setLogFilters(filters)
            return ["ok": true]

        case "test_proxy":
            guard let proxyDict = params["proxy"] as? [String: Any],
                  let config = mapProxyFromWeb(proxyDict) else {
                return ProxyTestResult(
                    status: "error",
                    latencyMs: nil,
                    udpSupported: false,
                    exitIp: nil,
                    exitRegion: nil,
                    checkedAt: "",
                    steps: []
                ).toDict()
            }
            let targetHost = (params["targetHost"] as? String) ?? "www.google.com"
            let targetPort = (params["targetPort"] as? Int) ?? 80
            let checkExitIp = (params["checkExitIp"] as? Bool) ?? viewModel.exitIpCheckEnabled
            let exitIpEndpoint = (params["exitIpEndpoint"] as? String) ?? viewModel.exitIpEndpoint
            let result = await ProxyTester.test(
                config: config,
                targetHost: targetHost,
                targetPort: targetPort,
                checkExitIp: checkExitIp,
                exitIpEndpoint: exitIpEndpoint
            )
            let dict = result.toDict()
            viewModel.proxyHealth[config.id] = dict
            return dict

        case "list_running_apps":
            return listRunningApps()

        case "pick_app_file":
            return pickAppFile() ?? NSNull()

        case "clear_connections":
            viewModel.clearConnections()
            return ["ok": true]

        case "clear_activity":
            viewModel.clearActivityLogs()
            return ["ok": true]

        case "check_updates":
            let service = UpdateService()
            let info = await service.checkForUpdates()
            return [
                "isUpdateAvailable": info.isUpdateAvailable,
                "latestVersion": info.latestVersion,
                "downloadUrl": (info.downloadUrl as Any?) ?? NSNull(),
                "error": (info.error as Any?) ?? NSNull()
            ] as [String: Any]

        default:
            return ["ok": false, "error": "Unknown method: \(method)"]
        }
    }

    // MARK: - Settings

    private func applySetting(key: String, value: Any?) {
        switch key {
        case "dnsEnabled":
            let enabled = (value as? Bool) ?? true
            if viewModel.isDNSEnabled != enabled { viewModel.toggleDNS() }
        case "trafficLogging":
            let enabled = (value as? Bool) ?? true
            if viewModel.isTrafficLoggingEnabled != enabled { viewModel.toggleTrafficLogging() }
        case "autoClearLogs":
            let enabled = (value as? Bool) ?? true
            if viewModel.isLogAutoClear != enabled { viewModel.toggleLogAutoClear() }
        case "exitIpCheckEnabled":
            viewModel.exitIpCheckEnabled = (value as? Bool) ?? true
        case "exitIpEndpoint":
            viewModel.exitIpEndpoint = (value as? String) ?? ProxyTester.defaultExitIpEndpoint
        case "runAtStartup":
            LoginItem.setEnabled((value as? Bool) ?? false)
        case "closeToTray":
            UserDefaults.standard.set((value as? Bool) ?? false, forKey: "closeToMenuBar")
        default:
            break
        }
    }

    // MARK: - State Serialization

    private func initialStateDict() -> [String: Any] {
        var state = profileStateDict()
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "4.3.0"
        state["version"] = version
        state["platform"] = "macOS"
        state["exitIpCheckEnabled"] = viewModel.exitIpCheckEnabled
        state["exitIpEndpoint"] = viewModel.exitIpEndpoint
        state["runAtStartup"] = LoginItem.isEnabled
        state["closeToTray"] = UserDefaults.standard.bool(forKey: "closeToMenuBar")
        state["connections"] = viewModel.connections.map { mapConnection($0) }
        state["activityLogs"] = viewModel.activityLogs.map { mapActivity($0) }
        return state
    }

    private func profileStateDict() -> [String: Any] {
        let ruleDicts = UserDefaults.standard.array(forKey: "proxyRules") as? [[String: Any]] ?? []
        let rules = ruleDicts.map { mapRuleToWeb(ProxyRule(dict: $0)) }
        let proxies = viewModel.proxyConfigs.map { mapProxyToWeb($0) }
        let filters = viewModel.logFilters.compactMap { f -> [String: Any]? in
            guard let data = try? JSONEncoder().encode(f) else { return nil }
            return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        }
        var dict: [String: Any] = [
            "activeProfile": viewModel.activeProfile,
            "profiles": viewModel.profiles,
            "proxies": proxies,
            "defaultProxyId": viewModel.defaultProxyId ?? NSNull(),
            "rules": rules,
            "dnsEnabled": viewModel.isDNSEnabled,
            "trafficLogging": viewModel.isTrafficLoggingEnabled,
            "autoClearLogs": viewModel.isLogAutoClear,
            "logFilters": filters
        ]
        for (k, v) in engineStateDict() {
            dict[k] = v
        }
        return dict
    }

    // MARK: - Model Mapping

    private func mapConnection(_ c: ProxyBridgeViewModel.ConnectionLog) -> [String: Any] {
        let upper = c.proxy.uppercased()
        let routeKind: String
        if upper.contains("BLOCK") {
            routeKind = "block"
        } else if upper.hasPrefix("DIRECT") {
            routeKind = "direct"
        } else {
            routeKind = "proxy"
        }
        return [
            "id": c.id,
            "timestamp": c.timestamp,
            "protocol": c.connectionProtocol,
            "process": c.process,
            "destination": c.destination,
            "port": c.port,
            "routeKind": routeKind,
            "routeLabel": c.proxy,
            "matchedRuleId": NSNull(),
            "matchedRuleName": NSNull()
        ]
    }

    private func mapActivity(_ a: ProxyBridgeViewModel.ActivityLog) -> [String: Any] {
        [
            "id": a.id,
            "timestamp": a.timestamp,
            "level": a.level,
            "message": a.message
        ]
    }

    private func mapRuleToWeb(_ r: ProxyRule) -> [String: Any] {
        [
            "id": r.localId,
            "name": r.name,
            "processNames": r.processNames,
            "targetHosts": r.targetHosts,
            "targetPorts": r.targetPorts,
            "protocol": r.ruleProtocol,
            "action": r.action,
            "enabled": r.enabled,
            "includeLocalhost": r.includeLocalhost
        ]
    }

    private func mapRuleFromWeb(_ d: [String: Any]) -> ProxyRule {
        ProxyRule(
            localId: (d["id"] as? String) ?? (d["localId"] as? String) ?? UUID().uuidString,
            name: d["name"] as? String ?? "",
            processNames: d["processNames"] as? String ?? "*",
            targetHosts: d["targetHosts"] as? String ?? "*",
            targetPorts: d["targetPorts"] as? String ?? "*",
            ruleProtocol: d["protocol"] as? String ?? "TCP",
            action: d["action"] as? String ?? "DIRECT",
            enabled: d["enabled"] as? Bool ?? true,
            includeLocalhost: d["includeLocalhost"] as? Bool ?? false
        )
    }

    private func mapProxyToWeb(_ p: ProxyBridgeViewModel.ProxyConfig) -> [String: Any] {
        [
            "id": p.id,
            "name": p.name,
            "type": p.type,
            "host": p.host,
            "port": p.port,
            "username": p.username ?? "",
            "password": p.password ?? "",
            "sendDomain": p.sendDomain,
            "chain": p.chain ?? NSNull(),
            "health": viewModel.proxyHealth[p.id] ?? NSNull()
        ]
    }

    private func mapProxyFromWeb(_ d: [String: Any]) -> ProxyBridgeViewModel.ProxyConfig? {
        guard let id = d["id"] as? String,
              let type = d["type"] as? String else { return nil }
        let user = (d["username"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let pass = d["password"] as? String
        return ProxyBridgeViewModel.ProxyConfig(
            id: id,
            name: (d["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            type: type,
            host: (d["host"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            port: (d["port"] as? Int) ?? Int(d["port"] as? String ?? "0") ?? 0,
            username: (user?.isEmpty == false) ? user : nil,
            password: (pass?.isEmpty == false) ? pass : nil,
            sendDomain: d["sendDomain"] as? Bool ?? true,
            chain: d["chain"] as? [String]
        )
    }

    // MARK: - App Discovery

    private func listRunningApps() -> [[String: Any]] {
        var seen = Set<String>()
        var result: [[String: Any]] = []
        let apps = NSWorkspace.shared.runningApplications.sorted {
            ($0.localizedName ?? "") < ($1.localizedName ?? "")
        }
        for app in apps {
            guard app.activationPolicy == .regular || app.activationPolicy == .accessory else { continue }
            guard let name = app.localizedName, !name.isEmpty else { continue }
            let proc = app.bundleIdentifier ?? name
            guard seen.insert(proc).inserted else { continue }
            result.append([
                "name": name,
                "process": proc,
                "pid": Int(app.processIdentifier)
            ])
        }
        return result
    }

    private func pickAppFile() -> [String: Any]? {
        let panel = NSOpenPanel()
        panel.title = "Choose Application"
        panel.message = "Pick an app bundle; helper programs inside it will be covered automatically."
        panel.allowedContentTypes = [.applicationBundle]
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        let patterns = AppRulePattern.patterns(for: url)
        return [
            "name": AppRulePattern.displayName(of: url),
            "patterns": patterns,
            "process": patterns.first ?? AppRulePattern.displayName(of: url)
        ]
    }

    // MARK: - JS Messaging

    private func sendResponse(id: Int, result: Any?, error: String?) {
        var payload: [String: Any] = ["type": "response", "id": id]
        if let error = error {
            payload["error"] = error
        } else {
            payload["result"] = result ?? NSNull()
        }
        dispatchMessage(payload)
    }

    private func pushEvent(_ event: String, payload: Any) {
        dispatchMessage([
            "type": "event",
            "event": event,
            "payload": payload
        ])
    }

    private func dispatchMessage(_ object: [String: Any]) {
        guard let webView = webView,
              let data = try? JSONSerialization.data(withJSONObject: object),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__PROXYBRIDGE_ON_MESSAGE__ && window.__PROXYBRIDGE_ON_MESSAGE__(\(json));") { _, _ in }
    }
}
