import Foundation
import NetworkExtension

struct RuleManager {
    
    static func addRule(
        session: NETunnelProviderSession,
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
        session: NETunnelProviderSession,
        completion: @escaping (Bool, String) -> Void
    ) {
        sendMessage(session: session, action: "clearRules", params: [:]) { success, result in
            let message = success
                ? "Cleared \(result?["cleared"] as? Int ?? 0) rule(s)"
                : (result?["message"] as? String ?? "Unknown error")
            completion(success, message)
        }
    }
    
    private static func sendMessage(
        session: NETunnelProviderSession,
        action: String,
        params: [String: Any],
        completion: @escaping (Bool, [String: Any]?) -> Void
    ) {
        var message = params
        message["action"] = action
        
        guard let data = try? JSONSerialization.data(withJSONObject: message) else {
            completion(false, nil)
            return
        }
        
        do {
            try session.sendProviderMessage(data) { response in
            guard let responseData = response,
                  let result = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
                  let status = result["status"] as? String else {
                completion(false, nil)
                return
            }
            
            completion(status == "ok", result)
            }
        } catch { completion(false, nil) }
    }
    
    static func resyncRules(
        session: NETunnelProviderSession,
        completion: @escaping (Bool, Int) -> Void
    ) {
        applyRulesFromUserDefaults(session: session, completion: completion)
    }

    static func loadRulesFromUserDefaults(
        session: NETunnelProviderSession,
        completion: @escaping (Bool, Int) -> Void
    ) {
        applyRulesFromUserDefaults(session: session, completion: completion)
    }

    // the whole saved list goes to the extension in one message and replaces the
    // running list atomically, so there is no moment where rules are missing
    private static func applyRulesFromUserDefaults(
        session: NETunnelProviderSession,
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

    // replaces the extension's rule list with these rules (as saved by the app). also used
    // by the command line, which has its rules in memory instead of in the preferences
    // rules with the action "DEFAULT" are given defaultAction (a proxy id, or DIRECT) first
    static func applyRules(
        session: NETunnelProviderSession,
        rules savedRules: [[String: Any]],
        defaultAction: String,
        configs: [[String: Any]]? = nil,
        completion: @escaping (Bool, Int) -> Void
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
        sendMessage(session: session, action: configs == nil ? "setRules" : "replaceRouting",
                    params: params) { success, result in
            let count = result?["count"] as? Int ?? -1
            let complete = success && count == payload.count && (result?["skipped"] as? Int ?? 0) == 0
            DispatchQueue.main.async { completion(complete, max(count, 0)) }
        }
    }


}
