import Foundation
import Network

enum ProxyTestResult: Equatable {
    case testing
    case success(latencyMs: Int)
    case failure(String)
}

/// On-demand TCP / SOCKS5 handshake latency probe. Never runs automatically in the background.
enum MobileProxyTester {
    private static let timeoutSeconds: TimeInterval = 4.0

    static func test(_ proxy: ProxyConfig) async -> ProxyTestResult {
        let host = proxy.host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty, let port = NWEndpoint.Port(rawValue: UInt16(clamping: proxy.port)), (1...65535).contains(proxy.port) else {
            return .failure("Invalid host or port")
        }

        let start = CFAbsoluteTimeGetCurrent()
        return await withCheckedContinuation { continuation in
            let queue = DispatchQueue(label: "com.interceptsuite.proxybridge.proxytest")
            let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
            let gate = OnceResume(connection: connection, continuation: continuation)

            queue.asyncAfter(deadline: .now() + timeoutSeconds) {
                gate.finish(.failure("Timed out"))
            }

            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    switch proxy.kind {
                    case .http:
                        let elapsed = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))
                        gate.finish(.success(latencyMs: elapsed))
                    case .socks5:
                        performSocks5Handshake(connection: connection, proxy: proxy, start: start, gate: gate)
                    }
                case .failed(let error):
                    gate.finish(.failure(error.localizedDescription))
                case .cancelled:
                    gate.finish(.failure("Cancelled"))
                default:
                    break
                }
            }

            connection.start(queue: queue)
        }
    }

    private static func performSocks5Handshake(
        connection: NWConnection,
        proxy: ProxyConfig,
        start: CFAbsoluteTime,
        gate: OnceResume
    ) {
        let greeting: [UInt8] = proxy.hasCredentials
            ? [0x05, 0x02, 0x00, 0x02]
            : [0x05, 0x01, 0x00]

        connection.send(content: Data(greeting), completion: .contentProcessed { error in
            if let error {
                gate.finish(.failure(error.localizedDescription))
                return
            }

            connection.receive(minimumIncompleteLength: 2, maximumLength: 2) { data, _, _, recvError in
                if let recvError {
                    gate.finish(.failure(recvError.localizedDescription))
                    return
                }
                guard let data, data.count == 2, data[0] == 0x05 else {
                    gate.finish(.failure("Not a SOCKS5 proxy"))
                    return
                }

                let method = data[1]
                if method == 0x00 {
                    let elapsed = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))
                    gate.finish(.success(latencyMs: elapsed))
                } else if method == 0x02 {
                    sendSocks5Auth(connection: connection, proxy: proxy, start: start, gate: gate)
                } else if method == 0xFF {
                    gate.finish(.failure("Auth method rejected"))
                } else {
                    gate.finish(.failure("Unsupported SOCKS5 auth"))
                }
            }
        })
    }

    private static func sendSocks5Auth(
        connection: NWConnection,
        proxy: ProxyConfig,
        start: CFAbsoluteTime,
        gate: OnceResume
    ) {
        let userBytes = Array(proxy.username.utf8)
        let passBytes = Array(proxy.password.utf8)
        guard userBytes.count <= 255, passBytes.count <= 255 else {
            gate.finish(.failure("Credentials too long"))
            return
        }

        var packet: [UInt8] = [0x01, UInt8(userBytes.count)]
        packet.append(contentsOf: userBytes)
        packet.append(UInt8(passBytes.count))
        packet.append(contentsOf: passBytes)

        connection.send(content: Data(packet), completion: .contentProcessed { error in
            if let error {
                gate.finish(.failure(error.localizedDescription))
                return
            }

            connection.receive(minimumIncompleteLength: 2, maximumLength: 2) { data, _, _, recvError in
                if let recvError {
                    gate.finish(.failure(recvError.localizedDescription))
                    return
                }
                guard let data, data.count == 2, data[0] == 0x01, data[1] == 0x00 else {
                    gate.finish(.failure("Authentication failed"))
                    return
                }
                let elapsed = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))
                gate.finish(.success(latencyMs: elapsed))
            }
        })
    }
}

private final class OnceResume: @unchecked Sendable {
    private let lock = NSLock()
    private var completed = false
    private let connection: NWConnection
    private let continuation: CheckedContinuation<ProxyTestResult, Never>

    init(connection: NWConnection, continuation: CheckedContinuation<ProxyTestResult, Never>) {
        self.connection = connection
        self.continuation = continuation
    }

    func finish(_ result: ProxyTestResult) {
        lock.lock()
        guard !completed else {
            lock.unlock()
            return
        }
        completed = true
        lock.unlock()

        connection.stateUpdateHandler = nil
        connection.cancel()
        continuation.resume(returning: result)
    }
}
