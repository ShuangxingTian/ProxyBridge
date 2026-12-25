import Foundation

struct ProxyRule: Identifiable, Codable {
    var localId: String
    var name: String
    let processNames: String
    let targetHosts: String
    let targetPorts: String
    let ruleProtocol: String
    let action: String
    var enabled: Bool
    // opt in to rules matching connections to 127.0.0.0/8 and ::1 (off by default)
    var includeLocalhost: Bool = false

    // localId is the stable gui side identity, ruleId in the extension is not stable
    var id: String { localId }

    enum CodingKeys: String, CodingKey {
        case localId
        case name
        case processNames
        case targetHosts
        case targetPorts
        case ruleProtocol = "protocol"
        case action
        case enabled
        case includeLocalhost
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.localId = try c.decodeIfPresent(String.self, forKey: .localId) ?? UUID().uuidString
        self.name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        self.processNames = try c.decode(String.self, forKey: .processNames)
        self.targetHosts = try c.decode(String.self, forKey: .targetHosts)
        self.targetPorts = try c.decode(String.self, forKey: .targetPorts)
        self.ruleProtocol = try c.decode(String.self, forKey: .ruleProtocol)
        self.action = try c.decode(String.self, forKey: .action)
        self.enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        self.includeLocalhost = try c.decodeIfPresent(Bool.self, forKey: .includeLocalhost) ?? false
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        // drop localId on export so imported rules get fresh ids
        try c.encode(name, forKey: .name)
        try c.encode(processNames, forKey: .processNames)
        try c.encode(targetHosts, forKey: .targetHosts)
        try c.encode(targetPorts, forKey: .targetPorts)
        try c.encode(ruleProtocol, forKey: .ruleProtocol)
        try c.encode(action, forKey: .action)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(includeLocalhost, forKey: .includeLocalhost)
    }

    init(
        localId: String = UUID().uuidString,
        name: String = "",
        processNames: String,
        targetHosts: String,
        targetPorts: String,
        ruleProtocol: String,
        action: String,
        enabled: Bool,
        includeLocalhost: Bool = false
    ) {
        self.localId = localId
        self.name = name
        self.processNames = processNames
        self.targetHosts = targetHosts
        self.targetPorts = targetPorts
        self.ruleProtocol = ruleProtocol
        self.action = action
        self.enabled = enabled
        self.includeLocalhost = includeLocalhost
    }

    // UserDefaults stores rules as plain dictionaries, these bridge to that
    init(dict: [String: Any]) {
        self.localId = dict["localId"] as? String ?? UUID().uuidString
        self.name = dict["name"] as? String ?? ""
        self.processNames = dict["processNames"] as? String ?? ""
        self.targetHosts = dict["targetHosts"] as? String ?? ""
        self.targetPorts = dict["targetPorts"] as? String ?? ""
        self.ruleProtocol = dict["protocol"] as? String ?? "BOTH"
        self.action = dict["action"] as? String ?? "DIRECT"
        self.enabled = dict["enabled"] as? Bool ?? true
        self.includeLocalhost = dict["includeLocalhost"] as? Bool ?? false
    }

    func toDict() -> [String: Any] {
        return [
            "localId": localId,
            "name": name,
            "processNames": processNames,
            "targetHosts": targetHosts,
            "targetPorts": targetPorts,
            "protocol": ruleProtocol,
            "action": action,
            "enabled": enabled,
            "includeLocalhost": includeLocalhost
        ]
    }
}
