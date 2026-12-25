// Verifies macOS ProxyRule.Matcher against tests/shared_rule_cases.json.
import Foundation

let cwd = FileManager.default.currentDirectoryPath
let sharedPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "\(cwd)/tests/shared_rule_cases.json"
let data = try Data(contentsOf: URL(fileURLWithPath: sharedPath))
let suite = try JSONDecoder().decode(SharedSuite.self, from: data)

var fails = 0
var passed = 0
func check(_ name: String, _ got: Bool, _ expected: Bool) {
    if got != expected {
        fails += 1
        print("FAIL shared/\(name): got \(got), expected \(expected)")
    } else {
        passed += 1
    }
}

func select(_ rules: [ProxyRule], _ ip: String, _ port: Int, _ proto: String, _ domains: [String]) -> ProxyRule? {
    AppProxyProvider.selectRule(rules.map { ($0, ProxyRule.Matcher($0)) },
        bundleId: "test", processName: "test", destination: ip, port: UInt16(port),
        connectionProtocol: proto == "UDP" ? .udp : .tcp, checkIpPort: true,
        domains: domains.map { $0.lowercased() })
}

for tc in suite.matchCases {
    let r = ProxyRule(ruleId: 1, processNames: "*", targetHosts: tc.pattern, targetPorts: tc.ports,
                      ruleProtocol: tc.proto == "UDP" ? .udp : .tcp, action: "BLOCK", enabled: true, includeLocalhost: true)
    let hit = select([r], tc.ip, tc.port, tc.proto, tc.domains)
    check(tc.id, hit?.ruleId == 1 && hit?.action == "BLOCK", tc.expect)
}
for pc in suite.priorityCases {
    let rules = pc.rules.enumerated().map { idx, item in
        ProxyRule(ruleId: UInt32(idx + 1), processNames: "*", targetHosts: item.hosts, targetPorts: item.ports,
                  ruleProtocol: item.proto == "TCP" ? .tcp : (item.proto == "UDP" ? .udp : .both),
                  action: item.action, enabled: item.enabled)
    }
    let sample = pc.sample
    let hit = select(rules, sample.ip, sample.port, sample.proto, sample.domains)
    check(pc.id, hit?.ruleId == UInt32(pc.expectRule) && hit?.action == pc.expectAction, true)
}
precondition(!suite.matchCases.isEmpty && !suite.priorityCases.isEmpty)
print(fails == 0 ? "shared rules tests (macOS): ALL PASS (\(passed) cases)" : "shared rules tests (macOS): \(fails) FAILED")
exit(fails == 0 ? 0 : 1)
