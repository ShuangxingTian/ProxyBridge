import Foundation
import Darwin

struct ProxyTestStep {
    let key: String
    let ok: Bool
    let detail: String

    func toDict() -> [String: Any] {
        ["key": key, "ok": ok, "detail": detail]
    }
}

struct ProxyTestResult {
    let status: String // "ok" | "warn" | "error"
    let latencyMs: Int?
    let udpSupported: Bool
    let exitIp: String?
    let exitRegion: String?
    let checkedAt: String
    let steps: [ProxyTestStep]

    func toDict() -> [String: Any] {
        [
            "status": status,
            "latencyMs": latencyMs ?? NSNull(),
            "udpSupported": udpSupported,
            "exitIp": exitIp ?? NSNull(),
            "exitRegion": exitRegion ?? NSNull(),
            "checkedAt": checkedAt,
            "steps": steps.map { $0.toDict() }
        ]
    }
}

enum ProxyTester {
    static let defaultExitIpEndpoint = "https://api.ip.sb/geoip"

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    static func test(
        config: ProxyBridgeViewModel.ProxyConfig,
        targetHost: String = "www.google.com",
        targetPort: Int = 80,
        checkExitIp: Bool = true,
        exitIpEndpoint: String = defaultExitIpEndpoint
    ) async -> ProxyTestResult {
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let result = runSync(
                    config: config,
                    targetHost: targetHost.trimmingCharacters(in: .whitespacesAndNewlines),
                    targetPort: targetPort,
                    checkExitIp: checkExitIp,
                    exitIpEndpoint: exitIpEndpoint
                )
                continuation.resume(returning: result)
            }
        }
    }

    private static func runSync(
        config: ProxyBridgeViewModel.ProxyConfig,
        targetHost: String,
        targetPort: Int,
        checkExitIp: Bool,
        exitIpEndpoint: String
    ) -> ProxyTestResult {
        let checkedAt = timeFormatter.string(from: Date())
        let proxyHost = config.host
        let proxyPort = config.port
        let isSocks5 = config.type.lowercased() == "socks5"
        let hasAuth = !(config.username ?? "").isEmpty && !(config.password ?? "").isEmpty
        var steps: [ProxyTestStep] = []

        // Step 1: Reach the proxy server
        guard let (fd1, connectMs) = openConnection(host: proxyHost, port: proxyPort) else {
            steps.append(ProxyTestStep(key: "step1", ok: false, detail: "Could not connect to \(proxyHost):\(proxyPort)"))
            steps.append(ProxyTestStep(key: "step2", ok: false, detail: "Skipped — proxy unreachable"))
            steps.append(ProxyTestStep(key: "step3", ok: false, detail: "—"))
            if isSocks5 {
                steps.append(ProxyTestStep(key: "step4", ok: false, detail: "—"))
            }
            if checkExitIp {
                steps.append(ProxyTestStep(key: "step5", ok: false, detail: "—"))
            }
            return ProxyTestResult(
                status: "error",
                latencyMs: nil,
                udpSupported: false,
                exitIp: nil,
                exitRegion: nil,
                checkedAt: checkedAt,
                steps: steps
            )
        }
        steps.append(ProxyTestStep(key: "step1", ok: true, detail: String(format: "TCP connected to %@:%d (%.0f ms)", proxyHost, proxyPort, connectMs)))

        // Step 2: Tunnel through proxy to target
        var connected = false
        var step2Detail = ""
        if isSocks5 {
            if socks5Handshake(fd1, config: config, hasAuth: hasAuth) {
                let (ok, reason) = socks5Connect(fd1, host: targetHost, port: targetPort)
                connected = ok
                if !ok { step2Detail = "SOCKS5 CONNECT failed: \(reason)" }
            } else {
                step2Detail = "SOCKS5 handshake or authentication failed"
            }
        } else {
            let (ok, firstLine) = httpConnect(fd1, config: config, host: targetHost, port: targetPort)
            connected = ok
            if !ok { step2Detail = "HTTP CONNECT failed: \(firstLine)" }
        }

        if connected {
            let request = "GET / HTTP/1.0\r\nHost: \(targetHost)\r\nConnection: close\r\n\r\n"
            _ = sendAll(fd1, Array(request.utf8))
            let response = String(bytes: recvBytes(fd1, 512), encoding: .utf8) ?? ""
            let firstLine = response.split(whereSeparator: { $0 == "\r" || $0 == "\n" }).first.map(String.init) ?? "connected"
            step2Detail = "\(firstLine) via \(config.type.uppercased()) → \(targetHost):\(targetPort)"
        }
        Darwin.close(fd1)
        steps.append(ProxyTestStep(key: "step2", ok: connected, detail: step2Detail))

        // Step 3: Fresh latency probe
        var latencyMs: Int?
        if let (fd3, ms3) = openConnection(host: proxyHost, port: proxyPort) {
            let rounded = Int(ms3.rounded())
            latencyMs = rounded
            steps.append(ProxyTestStep(key: "step3", ok: true, detail: "\(rounded) ms round-trip"))
            Darwin.close(fd3)
        } else {
            steps.append(ProxyTestStep(key: "step3", ok: false, detail: "Could not measure latency"))
        }

        // Step 4: SOCKS5 UDP ASSOCIATE support
        var udpSupported = false
        if isSocks5 {
            if let (fd4, _) = openConnection(host: proxyHost, port: proxyPort) {
                if socks5Handshake(fd4, config: config, hasAuth: hasAuth) {
                    let (granted, info) = socks5UDPAssociate(fd4)
                    udpSupported = granted
                    steps.append(ProxyTestStep(
                        key: "step4",
                        ok: granted,
                        detail: granted ? "UDP ASSOCIATE granted (relay \(info))" : "UDP ASSOCIATE rejected: \(info)"
                    ))
                } else {
                    steps.append(ProxyTestStep(key: "step4", ok: false, detail: "Handshake failed"))
                }
                Darwin.close(fd4)
            } else {
                steps.append(ProxyTestStep(key: "step4", ok: false, detail: "Could not connect to proxy"))
            }
        } else {
            steps.append(ProxyTestStep(key: "step4", ok: false, detail: "HTTP proxies carry TCP only (UDP falls back to Direct)"))
        }

        // Step 5: Optional Exit IP & Region check (only on explicit user test)
        var exitIp: String?
        var exitRegion: String?
        if checkExitIp {
            if connected {
                let endpoint = exitIpEndpoint.trimmingCharacters(in: .whitespacesAndNewlines)
                let urlStr = endpoint.isEmpty ? defaultExitIpEndpoint : endpoint
                if let info = fetchExitIp(via: config, endpoint: urlStr) {
                    exitIp = info.ip
                    exitRegion = info.region
                    let text = info.region.map { "\($0) · \(info.ip)" } ?? info.ip
                    steps.append(ProxyTestStep(key: "step5", ok: true, detail: text))
                } else {
                    steps.append(ProxyTestStep(key: "step5", ok: false, detail: "Failed to query \(urlStr)"))
                }
            } else {
                steps.append(ProxyTestStep(key: "step5", ok: false, detail: "Skipped — tunnel failed"))
            }
        }

        let status: String
        if !connected {
            status = "error"
        } else if let ms = latencyMs, ms > 150 {
            status = "warn"
        } else {
            status = "ok"
        }

        return ProxyTestResult(
            status: status,
            latencyMs: latencyMs,
            udpSupported: udpSupported,
            exitIp: exitIp,
            exitRegion: exitRegion,
            checkedAt: checkedAt,
            steps: steps
        )
    }

    // MARK: - Optional Exit IP Lookup (via proxy)

    private static func fetchExitIp(via config: ProxyBridgeViewModel.ProxyConfig, endpoint: String) -> (ip: String, region: String?)? {
        guard let url = URL(string: endpoint) else { return nil }
        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.timeoutIntervalForRequest = 6
        sessionConfig.timeoutIntervalForResource = 8

        var proxyDict: [AnyHashable: Any] = [:]
        if config.type.lowercased() == "socks5" {
            proxyDict["SOCKSEnable"] = 1
            proxyDict["SOCKSProxy"] = config.host
            proxyDict["SOCKSPort"] = config.port
            if let u = config.username, !u.isEmpty { proxyDict["SOCKSUser"] = u }
            if let p = config.password, !p.isEmpty { proxyDict["SOCKSPass"] = p }
        } else {
            proxyDict["HTTPEnable"] = 1
            proxyDict["HTTPProxy"] = config.host
            proxyDict["HTTPPort"] = config.port
            proxyDict["HTTPSEnable"] = 1
            proxyDict["HTTPSProxy"] = config.host
            proxyDict["HTTPSPort"] = config.port
        }
        sessionConfig.connectionProxyDictionary = proxyDict

        let session = URLSession(configuration: sessionConfig)
        defer { session.finishTasksAndInvalidate() }

        let semaphore = DispatchSemaphore(value: 0)
        var parsed: (String, String?)?
        var req = URLRequest(url: url, timeoutInterval: 6)
        req.setValue("ProxyBridge-ProxyTester", forHTTPHeaderField: "User-Agent")
        if config.type.lowercased() == "http",
           let u = config.username, !u.isEmpty,
           let p = config.password, !p.isEmpty {
            let cred = Data("\(u):\(p)".utf8).base64EncodedString()
            req.setValue("Basic \(cred)", forHTTPHeaderField: "Proxy-Authorization")
        }

        let task = session.dataTask(with: req) { data, response, error in
            defer { semaphore.signal() }
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let ip = (json["ip"] as? String) ?? (json["query"] as? String),
                  !ip.isEmpty else {
                return
            }
            let country = (json["country_code"] as? String) ?? (json["country"] as? String) ?? ""
            let regionName = (json["country"] as? String) ?? (json["region"] as? String) ?? (json["city"] as? String) ?? ""
            let combined: String?
            if !regionName.isEmpty && !country.isEmpty && regionName != country {
                combined = "\(regionName) \(country)"
            } else if !regionName.isEmpty {
                combined = regionName
            } else if !country.isEmpty {
                combined = country
            } else {
                combined = nil
            }
            parsed = (ip, combined)
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + 8)
        return parsed
    }

    // MARK: - BSD Sockets

    private static func openConnection(host: String, port: Int, timeout: Int = 5) -> (Int32, Double)? {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM

        var result: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, String(port), &hints, &result) == 0 else { return nil }
        defer { freeaddrinfo(result) }

        let start = Date()
        var candidate = result
        while let addr = candidate {
            let fd = socket(addr.pointee.ai_family, addr.pointee.ai_socktype, addr.pointee.ai_protocol)
            if fd >= 0 {
                var tv = timeval(tv_sec: timeout, tv_usec: 0)
                setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
                setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
                if connect(fd, addr.pointee.ai_addr, addr.pointee.ai_addrlen) == 0 {
                    return (fd, Date().timeIntervalSince(start) * 1000)
                }
                Darwin.close(fd)
            }
            candidate = addr.pointee.ai_next
        }
        return nil
    }

    private static func sendAll(_ fd: Int32, _ bytes: [UInt8]) -> Bool {
        guard !bytes.isEmpty else { return true }
        return bytes.withUnsafeBytes { raw -> Bool in
            var sent = 0
            let base = raw.baseAddress!
            while sent < bytes.count {
                let n = send(fd, base + sent, bytes.count - sent, 0)
                if n <= 0 { return false }
                sent += n
            }
            return true
        }
    }

    private static func recvBytes(_ fd: Int32, _ maxLen: Int) -> [UInt8] {
        var buf = [UInt8](repeating: 0, count: maxLen)
        let n = recv(fd, &buf, maxLen, 0)
        return n > 0 ? Array(buf[0..<n]) : []
    }

    private static func recvExact(_ fd: Int32, _ n: Int) -> [UInt8]? {
        var out = [UInt8]()
        while out.count < n {
            var buf = [UInt8](repeating: 0, count: n - out.count)
            let r = recv(fd, &buf, n - out.count, 0)
            if r <= 0 { return nil }
            out.append(contentsOf: buf[0..<r])
        }
        return out
    }

    // MARK: - SOCKS5

    private static func socks5Handshake(_ fd: Int32, config: ProxyBridgeViewModel.ProxyConfig, hasAuth: Bool) -> Bool {
        let greeting: [UInt8] = hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]
        guard sendAll(fd, greeting), let resp = recvExact(fd, 2), resp[0] == 0x05 else { return false }

        if resp[1] == 0x00 { return true }
        if resp[1] == 0x02 {
            let user = Array((config.username ?? "").utf8)
            let pass = Array((config.password ?? "").utf8)
            guard user.count <= 255, pass.count <= 255 else { return false }
            var req: [UInt8] = [0x01, UInt8(user.count)]
            req += user
            req.append(UInt8(pass.count))
            req += pass
            guard sendAll(fd, req), let ar = recvExact(fd, 2), ar[1] == 0x00 else { return false }
            return true
        }
        return false
    }

    private static func socks5Connect(_ fd: Int32, host: String, port: Int) -> (Bool, String) {
        var req: [UInt8] = [0x05, 0x01, 0x00, 0x03, UInt8(min(host.utf8.count, 255))]
        req += Array(host.utf8.prefix(255))
        req.append(UInt8(port >> 8))
        req.append(UInt8(port & 0xFF))
        guard sendAll(fd, req), let head = recvExact(fd, 4), head[0] == 0x05 else { return (false, "no reply") }
        if head[1] != 0x00 { return (false, "REP=0x\(String(format: "%02x", head[1])) (\(socksReason(head[1])))") }
        return (consumeBoundAddress(fd, atyp: head[3]) != nil, "")
    }

    private static func socks5UDPAssociate(_ fd: Int32) -> (Bool, String) {
        let req: [UInt8] = [0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
        guard sendAll(fd, req), let head = recvExact(fd, 4), head[0] == 0x05 else { return (false, "no reply") }
        if head[1] != 0x00 { return (false, "REP=0x\(String(format: "%02x", head[1])) (\(socksReason(head[1])))") }
        guard let relay = consumeBoundAddress(fd, atyp: head[3]) else { return (false, "bad reply") }
        return (true, relay)
    }

    private static func consumeBoundAddress(_ fd: Int32, atyp: UInt8) -> String? {
        var host = ""
        switch atyp {
        case 0x01:
            guard let a = recvExact(fd, 4) else { return nil }
            host = "\(a[0]).\(a[1]).\(a[2]).\(a[3])"
        case 0x04:
            guard let a = recvExact(fd, 16) else { return nil }
            var parts: [String] = []
            for i in stride(from: 0, to: 16, by: 2) {
                parts.append(String(format: "%x", (UInt16(a[i]) << 8) | UInt16(a[i + 1])))
            }
            host = parts.joined(separator: ":")
        case 0x03:
            guard let l = recvExact(fd, 1)?.first, let d = recvExact(fd, Int(l)) else { return nil }
            host = String(bytes: d, encoding: .utf8) ?? "?"
        default:
            return nil
        }
        guard let p = recvExact(fd, 2) else { return nil }
        return "\(host):\((Int(p[0]) << 8) | Int(p[1]))"
    }

    // MARK: - HTTP CONNECT

    private static func httpConnect(_ fd: Int32, config: ProxyBridgeViewModel.ProxyConfig, host: String, port: Int) -> (Bool, String) {
        let target = host.contains(":") ? "[\(host)]" : host
        var req = "CONNECT \(target):\(port) HTTP/1.1\r\nHost: \(target):\(port)\r\n"
        if let u = config.username, !u.isEmpty, let p = config.password, !p.isEmpty {
            let cred = Data("\(u):\(p)".utf8).base64EncodedString()
            req += "Proxy-Authorization: Basic \(cred)\r\n"
        }
        req += "\r\n"
        guard sendAll(fd, Array(req.utf8)) else { return (false, "write failed") }
        let response = String(bytes: recvBytes(fd, 1024), encoding: .utf8) ?? ""
        let firstLine = response.split(whereSeparator: { $0 == "\r" || $0 == "\n" }).first.map(String.init) ?? "no response"
        return (response.contains(" 200"), firstLine)
    }

    private static func socksReason(_ rep: UInt8) -> String {
        switch rep {
        case 0x01: return "general failure"
        case 0x02: return "not allowed by ruleset"
        case 0x03: return "network unreachable"
        case 0x04: return "host unreachable"
        case 0x05: return "connection refused"
        case 0x06: return "TTL expired"
        case 0x07: return "command not supported"
        case 0x08: return "address type not supported"
        default: return "unknown"
        }
    }
}
