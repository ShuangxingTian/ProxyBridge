import Foundation

struct ParsedProxyURL: Equatable {
    let kind: ProxyKind
    let host: String
    let port: Int
    let username: String
    let password: String
}

/// Parses proxy URLs such as `socks5://user:pass@host:1080`, `http://host:8080`, or bare `host:port`.
enum ProxyURLParser {
    static func parse(_ raw: String) -> ParsedProxyURL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let kind: ProxyKind
        let defaultPort: Int
        let normalized: String

        if let schemeRange = trimmed.range(of: "://") {
            let scheme = trimmed[..<schemeRange.lowerBound].lowercased()
            switch scheme {
            case "socks5", "socks5h", "socks":
                kind = .socks5
                defaultPort = 1080
            case "http", "https":
                kind = .http
                defaultPort = 8080
            default:
                return nil
            }
            normalized = trimmed
        } else {
            kind = .socks5
            defaultPort = 1080
            normalized = "socks5://\(trimmed)"
        }

        guard let components = URLComponents(string: normalized),
              let rawHost = components.host,
              !rawHost.isEmpty else {
            return parseAuthorityFallback(normalized: normalized, kind: kind, defaultPort: defaultPort)
        }

        let port = components.port ?? defaultPort
        guard (1...65535).contains(port) else { return nil }

        let host = stripBrackets(rawHost)
        let username = components.user?.removingPercentEncoding ?? components.user ?? ""
        let password = components.password?.removingPercentEncoding ?? components.password ?? ""
        return ParsedProxyURL(kind: kind, host: host, port: port, username: username, password: password)
    }

    private static func parseAuthorityFallback(normalized: String, kind: ProxyKind, defaultPort: Int) -> ParsedProxyURL? {
        guard let schemeRange = normalized.range(of: "://") else { return nil }
        let rest = String(normalized[schemeRange.upperBound...])
        let authority = rest.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: true).first.map(String.init) ?? rest
        guard !authority.isEmpty else { return nil }

        var username = ""
        var password = ""
        var hostPort = authority

        if let atIndex = authority.lastIndex(of: "@") {
            let userInfo = String(authority[..<atIndex])
            hostPort = String(authority[authority.index(after: atIndex)...])
            if let colonIndex = userInfo.firstIndex(of: ":") {
                username = String(userInfo[..<colonIndex]).removingPercentEncoding ?? String(userInfo[..<colonIndex])
                let rawPass = String(userInfo[userInfo.index(after: colonIndex)...])
                password = rawPass.removingPercentEncoding ?? rawPass
            } else {
                username = userInfo.removingPercentEncoding ?? userInfo
            }
        }

        let host: String
        let port: Int

        if hostPort.hasPrefix("[") {
            guard let closeIndex = hostPort.firstIndex(of: "]") else { return nil }
            host = String(hostPort[hostPort.index(after: hostPort.startIndex)..<closeIndex])
            let after = String(hostPort[hostPort.index(after: closeIndex)...])
            if after.isEmpty {
                port = defaultPort
            } else if after.hasPrefix(":"), let parsedPort = Int(after.dropFirst()) {
                port = parsedPort
            } else {
                return nil
            }
        } else if let colonIndex = hostPort.lastIndex(of: ":") {
            host = String(hostPort[..<colonIndex])
            guard let parsedPort = Int(hostPort[hostPort.index(after: colonIndex)...]) else { return nil }
            port = parsedPort
        } else {
            host = hostPort
            port = defaultPort
        }

        let cleanHost = host.trimmingCharacters(in: .whitespaces)
        guard !cleanHost.isEmpty, (1...65535).contains(port) else { return nil }
        return ParsedProxyURL(kind: kind, host: cleanHost, port: port, username: username, password: password)
    }

    private static func stripBrackets(_ host: String) -> String {
        if host.hasPrefix("[") && host.hasSuffix("]") && host.count > 2 {
            return String(host.dropFirst().dropLast())
        }
        return host
    }
}
