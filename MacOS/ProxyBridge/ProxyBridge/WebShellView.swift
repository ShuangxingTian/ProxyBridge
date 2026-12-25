import SwiftUI
import WebKit

// Serves the bundled unified ui/ directory over a custom scheme (`proxybridge://app/...`)
// so ES modules load cleanly with zero file:// CORS restrictions inside WKWebView.
final class ProxyBridgeSchemeHandler: NSObject, WKURLSchemeHandler {
    private static let scheme = "proxybridge"

    private let uiRoot: URL? = {
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("ui"),
           FileManager.default.fileExists(atPath: bundled.appendingPathComponent("index.html").path) {
            return bundled
        }
        // Fallback for running from a dev build directory without a bundled Resources/ui copy
        let sourceRelative = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // ProxyBridge/
            .deletingLastPathComponent() // ProxyBridge/
            .deletingLastPathComponent() // MacOS/
            .deletingLastPathComponent() // repo root
            .appendingPathComponent("ui")
        if FileManager.default.fileExists(atPath: sourceRelative.appendingPathComponent("index.html").path) {
            return sourceRelative
        }
        return nil
    }()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let requestURL = urlSchemeTask.request.url,
              requestURL.scheme == Self.scheme,
              let root = uiRoot else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        var path = requestURL.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let relative = String(path.dropFirst())
        let targetURL = root.appendingPathComponent(relative).standardizedFileURL
        let rootPath = root.standardizedFileURL.path

        // Guard against path traversal outside uiRoot
        guard targetURL.path.hasPrefix(rootPath),
              let data = try? Data(contentsOf: targetURL) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        let response = HTTPURLResponse(
            url: requestURL,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mimeType(for: targetURL.pathExtension),
                "Content-Length": "\(data.count)",
                "Cache-Control": "no-cache"
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}

struct WebShellView: NSViewRepresentable {
    @ObservedObject var viewModel: ProxyBridgeViewModel

    @MainActor
    final class Coordinator {
        let schemeHandler = ProxyBridgeSchemeHandler()
        let bridge: WebBridgeHandler

        init(viewModel: ProxyBridgeViewModel) {
            self.bridge = WebBridgeHandler(viewModel: viewModel)
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(viewModel: viewModel)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: "proxybridge")
        config.userContentController.add(context.coordinator.bridge, name: "proxybridge")
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        context.coordinator.bridge.webView = webView

        if let url = URL(string: "proxybridge://app/index.html") {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {}
}
