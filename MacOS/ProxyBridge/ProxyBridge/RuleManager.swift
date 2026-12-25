import Foundation
import NetworkExtension

/// Abstraction over `NETunnelProviderSession` so IPC timeout, error propagation,
/// and old-extension compatibility can be unit-tested without a live extension.
protocol ProviderMessageTransport: AnyObject {
    func sendProviderMessage(_ messageData: Data, responseHandler: ((Data?) -> Void)?) throws
}

extension NETunnelProviderSession: ProviderMessageTransport {}

struct RuleManager {
    static let defaultTimeout: TimeInterval = 10.0

    static func addRule(
        session: ProviderMessageTransport,
        processNames: String,
        targetHosts: String,
        targetPorts: String,
        protocol: String,
        action: String,
        enabled: Bool = true,
        includeLocalhost: Bool = false,
        completion: @escaping (Bool, String, UInt32?) -> Void
    ) {
        sendMessage(
            session: session,
            action: "addRule",
            params: [
                "processNames": processNames,
                "targetHosts": targetHosts,
                "targetPorts": targetPorts,
                "ruleProtocol": `protocol`,
                "ruleAction": action,
                "enabled": enabled,
                "includeLocalhost": includeLocalhost
            ]
        ) { success, result in
            if success, let result = result, result["status"] as? String == "ok" {
                let ruleId = (result["ruleId"] as? NSNumber).map { UInt32($0.intValue) }
                completion(true, "Rule added successfully", ruleId)
            } else {
                completion(false, result?["message"] as? String ?? "Unknown error", nil)
            }
        }
    }

    static func clearRules(
        session: ProviderMessageTransport,
        timeout: TimeInterval = defaultTimeout,
        completion: @escaping (Bool, String) -> Void
    ) {
        sendMessage(session: session, action: "clearRules", params: [:], timeout: timeout) { success, result in
            let message = success
                ? "Cleared \(result?["cleared"] as? Int ?? 0) rule(s)"
                : (result?["message"] as? String ?? "Unknown error")
            completion(success, message)
        }
    }

    /// Sends a message to the network extension with a hard timeout so callers
    /// never hang waiting for an unresponsive or outdated extension.
    /// Completion is guaranteed to run at most once.
    static func sendMessage(
        session: ProviderMessageTransport,
        action: String,
        params: [String: Any],
        timeout: TimeInterval = defaultTimeout,
        completion: @escaping (Bool, [String: Any]?) -> Void
    ) {
        var message = params
        message["action"] = action

        guard let data = try? JSONSerialization.data(withJSONObject: message) else {
            completion(false, ["status": "error", "message": "Failed to encode IPC message for '\(action)'"])
            return
        }

        let lock = NSLock()
        var finished = false
        var timeoutItem: DispatchWorkItem?

        let finish: (Bool, [String: Any]?) -> Void = { ok, payload in
            lock.lock()
            if finished {
                lock.unlock()
                return
            }
            finished = true
            let item = timeoutItem
            timeoutItem = nil
            lock.unlock()
            item?.cancel()
            completion(ok, payload)
        }

        if timeout > 0 {
            let item = DispatchWorkItem {
                finish(false, [
                    "status": "error",
                    "message": "Timed out waiting for network extension response to '\(action)'"
                ])
            }
            lock.lock()
            timeoutItem = item
            lock.unlock()
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + timeout, execute: item)
        }

        do {
            try session.sendProviderMessage(data) { response in
                guard let responseData = response else {
                    finish(false, [
                        "status": "error",
                        "message": "Network extension did not handle '\(action)' (extension may be outdated or disconnected)"
                    ])
                    return
                }
                guard let result = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
                      let status = result["status"] as? String else {
                    finish(false, [
                        "status": "error",
                        "message": "Malformed response from network extension for '\(action)'"
                    ])
                    return
                }
                finish(status == "ok", result)
            }
        } catch {
            finish(false, [
                "status": "error",
                "message": "Failed to send '\(action)' to network extension: \(error.localizedDescription)"
            ])
        }
    }

    static func resyncRules(
        session: ProviderMessageTransport,
        completion: @escaping (Bool, Int) -> Void
    ) {
        applyRulesFromUserDefaults(session: session, completion: completion)
    }

    static func loadRulesFromUserDefaults(
        session: ProviderMessageTransport,
        completion: @escaping (Bool, Int) -> Void
    ) {
        applyRulesFromUserDefaults(session: session, completion: completion)
    }

    // the whole saved list goes to the extension in one message and replaces the
    // running list atomically, so there is no moment where rules are missing
    private static func applyRulesFromUserDefaults(
        session: ProviderMessageTransport,
        completion: @escaping (Bool, Int) -> Void
    ) {
        let rules = UserDefaults.standard.array(forKey: "proxyRules") as? [[String: Any]] ?? []
        applyRules(session: session, rules: rules, defaultAction: savedDefaultAction(), completion: completion)
    }

    // what a rule set to "Default" means for the active profile, from the saved proxies and default
    private struct SavedProxyId: Decodable { let id: String }
    static func savedDefaultAction() -> String {
        var ids: [String] = []
        if let data = UserDefaults.standard.data(forKey: "proxyConfigs"),
           let saved = try? JSONDecoder().decode([SavedProxyId].self, from: data) {
            ids = saved.map { $0.id }
        }
        return DefaultProxy.effectiveAction(defaultId: UserDefaults.standard.string(forKey: "defaultProxyId"), proxyIds: ids)
    }

    /// Backwards-compatible overload used by CLI and ViewModel.
    static func applyRules(
        session: ProviderMessageTransport,
        rules savedRules: [[String: Any]],
        defaultAction: String,
        configs: [[String: Any]]? = nil,
        timeout: TimeInterval = defaultTimeout,
        completion: @escaping (Bool, Int) -> Void
    ) {
        applyRules(
            session: session,
            rules: savedRules,
            defaultAction: defaultAction,
            configs: configs,
            timeout: timeout
        ) { ok, count, _ in
            completion(ok, count)
        }
    }

    /// Replaces the extension's rule list (and optionally proxy configs atomically via `replaceRouting`),
    /// propagating a human-readable error message on rejection, partial apply, or timeout.
    static func applyRules(
        session: ProviderMessageTransport,
        rules savedRules: [[String: Any]],
        defaultAction: String,
        configs: [[String: Any]]? = nil,
        timeout: TimeInterval = defaultTimeout,
        completion: @escaping (Bool, Int, String?) -> Void
    ) {
        let rules = DefaultProxy.resolve(savedRules, to: defaultAction)
        let payload: [[String: Any]] = rules.map { rule in
            [
                "processNames": rule["processNames"] as? String ?? "",
                "targetHosts": rule["targetHosts"] as? String ?? "",
                "targetPorts": rule["targetPorts"] as? String ?? "",
                "ruleProtocol": rule["protocol"] as? String ?? "BOTH",
                "ruleAction": rule["action"] as? String ?? "DIRECT",
                "enabled": rule["enabled"] as? Bool ?? true,
                "includeLocalhost": rule["includeLocalhost"] as? Bool ?? false
            ]
        }

        var params: [String: Any] = ["rules": payload]
        if let configs { params["configs"] = configs }
        let action = configs == nil ? "setRules" : "replaceRouting"
        sendMessage(session: session, action: action, params: params, timeout: timeout) { success, result in
            let count = result?["count"] as? Int ?? -1
            let skipped = result?["skipped"] as? Int ?? 0
            let complete = success && count == payload.count && skipped == 0
            let errMsg: String?
            if complete {
                errMsg = nil
            } else if let msg = result?["message"] as? String, !msg.isEmpty {
                errMsg = msg
            } else if skipped > 0 || (success && count != payload.count) {
                errMsg = "Extension only applied \(max(count, 0))/\(payload.count) rule(s) (skipped \(skipped))"
            } else {
                errMsg = "Routing update failed. Check that the network extension is up to date."
            }
            DispatchQueue.main.async {
                completion(complete, max(count, 0), errMsg)
            }
        }
    }
}
