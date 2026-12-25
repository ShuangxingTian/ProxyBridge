// Unit tests for macOS routing validation (`AppProxyProvider.buildRoutingReplacement`)
// and `RuleManager` IPC timeout, error propagation, partial apply, and old-extension compatibility.
import Foundation

var failures = 0
var passed = 0

func check(_ name: String, _ condition: Bool, _ detail: String = "") {
    if condition {
        passed += 1
    } else {
        failures += 1
        print("FAIL \(name)\(detail.isEmpty ? "" : " (\(detail))")")
    }
}

final class MockTransport: ProviderMessageTransport {
    let behavior: (Data, ((Data?) -> Void)?) throws -> Void
    private(set) var callCount = 0
    private(set) var lastAction: String?

    init(_ behavior: @escaping (Data, ((Data?) -> Void)?) throws -> Void) {
        self.behavior = behavior
    }

    func sendProviderMessage(_ messageData: Data, responseHandler: ((Data?) -> Void)?) throws {
        callCount += 1
        if let obj = try? JSONSerialization.jsonObject(with: messageData) as? [String: Any] {
            lastAction = obj["action"] as? String
        }
        try behavior(messageData, responseHandler)
    }
}

func jsonData(_ obj: [String: Any]) -> Data {
    try! JSONSerialization.data(withJSONObject: obj)
}

func sampleRule(action: String) -> [String: Any] {
    [
        "processNames": "curl",
        "targetHosts": "example.com",
        "targetPorts": "443",
        "ruleProtocol": "TCP",
        "ruleAction": action,
        "enabled": true,
        "includeLocalhost": false
    ]
}

func sampleAppRule(action: String) -> [String: Any] {
    [
        "processNames": "curl",
        "targetHosts": "example.com",
        "targetPorts": "443",
        "protocol": "TCP",
        "action": action,
        "enabled": true,
        "includeLocalhost": false
    ]
}

func sampleProxy(id: String, host: String = "127.0.0.1", port: Int = 1080) -> [String: Any] {
    [
        "id": id,
        "proxyType": "socks5",
        "proxyHost": host,
        "proxyPort": port,
        "sendDomainToProxy": true
    ]
}

func sampleChain(id: String, hops: [[String: Any]]) -> [String: Any] {
    [
        "id": id,
        "proxyType": "chain",
        "proxyHost": "",
        "proxyPort": 0,
        "chainHops": hops
    ]
}

// MARK: 1. AppProxyProvider.buildRoutingReplacement validation
do {
    let p1 = sampleProxy(id: "p1", port: 1080)
    let p2 = sampleProxy(id: "p2", port: 1081)
    let chain = sampleChain(id: "c1", hops: [p1, p2])

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "c1"), sampleRule(action: "DIRECT")], rawConfigs: [p1, p2, chain], replaceBoth: true) {
    case .success(let val):
        check("valid replaceRouting succeeds", val.rules.count == 2 && val.configs?.count == 3)
    case .failure(let err):
        check("valid replaceRouting succeeds", false, err.message)
    }

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [["bad": 1]], rawConfigs: [p1], replaceBoth: true) {
    case .success:
        check("invalid rule rejected", false)
    case .failure(let err):
        check("invalid rule rejected", err.message.contains("Invalid rule"))
    }

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "p1")], rawConfigs: [p1, p1], replaceBoth: true) {
    case .success:
        check("duplicate proxy id rejected", false)
    case .failure(let err):
        check("duplicate proxy id rejected", err.message.contains("Duplicate"))
    }

    let shortChain = sampleChain(id: "c_short", hops: [p1])
    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "c_short")], rawConfigs: [p1, shortChain], replaceBoth: true) {
    case .success:
        check("short chain rejected", false)
    case .failure(let err):
        check("short chain rejected", err.message.contains("Invalid proxy or chain"))
    }

    let nestedChain = sampleChain(id: "c_nested", hops: [chain, p1])
    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "c_nested")], rawConfigs: [p1, p2, chain, nestedChain], replaceBoth: true) {
    case .success:
        check("nested chain rejected", false)
    case .failure(let err):
        check("nested chain rejected", err.message.contains("Invalid proxy or chain"))
    }

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "missing_proxy")], rawConfigs: [p1], replaceBoth: true) {
    case .success:
        check("dangling rule action rejected", false)
    case .failure(let err):
        check("dangling rule action rejected", err.message.contains("missing_proxy"))
    }

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "DIRECT")], rawConfigs: nil, replaceBoth: true) {
    case .success:
        check("replaceRouting without configs rejected", false)
    case .failure(let err):
        check("replaceRouting without configs rejected", err.message.contains("Missing proxy configs"))
    }

    switch AppProxyProvider.buildRoutingReplacement(rawRules: [sampleRule(action: "DIRECT")], rawConfigs: nil, replaceBoth: false) {
    case .success(let val):
        check("setRules without configs succeeds", val.rules.count == 1 && val.configs == nil)
    case .failure(let err):
        check("setRules without configs succeeds", false, err.message)
    }
}

// MARK: 2. RuleManager.applyRules with mock transports
func waitApply(
    transport: ProviderMessageTransport,
    rules: [[String: Any]] = [sampleAppRule(action: "DIRECT")],
    configs: [[String: Any]]? = [sampleProxy(id: "p1")],
    timeout: TimeInterval = 0.5
) -> (ok: Bool, count: Int, error: String?, callbacks: Int) {
    let lock = NSLock()
    var callbacks = 0
    var result: (Bool, Int, String?) = (false, -1, nil)
    let group = DispatchGroup()
    group.enter()
    RuleManager.applyRules(
        session: transport,
        rules: rules,
        defaultAction: "DIRECT",
        configs: configs,
        timeout: timeout
    ) { ok, count, err in
        lock.lock()
        callbacks += 1
        result = (ok, count, err)
        let first = callbacks == 1
        lock.unlock()
        if first { group.leave() }
    }
    let waited = group.wait(timeout: .now() + 2.0)
    // Give any stray late callback a moment to verify at-most-once semantics.
    RunLoop.current.run(until: Date().addingTimeInterval(0.08))
    check("callback delivered within wait", waited == .success)
    return (result.0, result.1, result.2, callbacks)
}

// Pump main queue in background so DispatchQueue.main.async completions execute.
DispatchQueue.global().async {
    // No-op: RunLoop.current.run handles main queue below.
}

func runSync(_ body: @escaping () -> Void) {
    let done = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
        body()
        done.signal()
    }
    while done.wait(timeout: .now() + 0.01) == .timedOut {
        RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01))
    }
}

runSync {
    // Normal replaceRouting ok
    let okTransport = MockTransport { _, handler in
        handler?(jsonData(["status": "ok", "count": 1, "skipped": 0]))
    }
    let r1 = waitApply(transport: okTransport)
    check("applyRules ok", r1.ok && r1.count == 1 && r1.error == nil && r1.callbacks == 1)
    check("uses replaceRouting when configs supplied", okTransport.lastAction == "replaceRouting")

    // Old extension returns nil
    let oldExt = MockTransport { _, handler in
        handler?(nil)
    }
    let r2 = waitApply(transport: oldExt)
    check("old extension nil fails cleanly", !r2.ok && r2.error?.contains("outdated") == true && r2.callbacks == 1)

    // Explicit error JSON propagated
    let errExt = MockTransport { _, handler in
        handler?(jsonData(["status": "error", "message": "Duplicate proxy config id 'p1'"]))
    }
    let r3 = waitApply(transport: errExt)
    check("explicit error message propagated", !r3.ok && r3.error == "Duplicate proxy config id 'p1'" && r3.callbacks == 1)

    // Partial apply rejected
    let partialExt = MockTransport { _, handler in
        handler?(jsonData(["status": "ok", "count": 0, "skipped": 1]))
    }
    let r4 = waitApply(transport: partialExt)
    check("partial apply rejected", !r4.ok && r4.error?.contains("skipped") == true && r4.callbacks == 1)

    // Timeout fires exactly once and ignores late response
    let slowExt = MockTransport { _, handler in
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.12) {
            handler?(jsonData(["status": "ok", "count": 1, "skipped": 0]))
        }
    }
    let r5 = waitApply(transport: slowExt, timeout: 0.05)
    check("timeout fires once and fails cleanly", !r5.ok && r5.error?.contains("Timed out") == true && r5.callbacks == 1)

    // Thrown transport error fails cleanly
    struct Boom: Error, LocalizedError {
        var errorDescription: String? { "IPC pipe broken" }
    }
    let throwExt = MockTransport { _, _ in
        throw Boom()
    }
    let r6 = waitApply(transport: throwExt)
    check("thrown transport error fails cleanly", !r6.ok && r6.error?.contains("IPC pipe broken") == true && r6.callbacks == 1)
}

print(failures == 0 ? "routing ipc tests: ALL PASS (\(passed) checks)" : "routing ipc tests: \(failures) FAILED")
exit(failures == 0 ? 0 : 1)
